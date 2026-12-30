// Sungrown VMI workflow API (/api/vmi/*).
// Staff side (/vmi/team/) uses the shared staff sign-in from the returns workspace (cookie sg_staff).
// Buyer side (/vmi/order/#<link>) uses a private per-order link; only its hash is stored.
// This repository is public: store names, buyer emails, POs and prices live only in D1.
import {staffSession, staffDirectory, rolesOf} from '../returns/core.mjs';
import {mailConnection} from '../returns/mail-authorization.mjs';
import {csvRows as planCsv, parsePlan, readPlan, planSource, matchSpecialist, readSheetTab} from './plan.mjs';
import {parseContacts, matchContact, CONTACTS_SHEET, CONTACTS_TAB} from './contacts.mjs';
import {parsePO, splitProduct, matchRecommendation} from './po.mjs';
import {sendMail, emailEnabled, addresses, loadMailState, mailMode, mailTest, testAddress, MAIL_KEY} from './mail.mjs';

const DAY = 86400000;
const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow'}});
function fail(message, status = 400) { throw Object.assign(new Error(message), {status}); }
const q = (env, sql, ...args) => env.RETURNS_DB.prepare(sql).bind(...args);
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const clean = (s, n = 2000) => String(s ?? '').trim().slice(0, n);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
const linkToken = () => hex(crypto.getRandomValues(new Uint8Array(24)));
const money = n => '$' + Number(n || 0).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
// Everyone signed in can see VMI orders and comment. Building, sending and reminders need a working VMI role;
// Fulfillment can also mark approved orders as keyed into Cultivera.
export const WORK_ROLES = ['vmi', 'rep', 'manager', 'lead'];
export const KEY_ROLES = [...WORK_ROLES, 'fulfillment'];
const OPEN = ['sent', 'viewed'];
const LINK_DAYS = 21;

export const SCHEMA = `CREATE TABLE IF NOT EXISTS vmi_groups(id TEXT PRIMARY KEY,week TEXT NOT NULL,name TEXT NOT NULL,link_hash TEXT,ids TEXT NOT NULL,data TEXT,created TEXT NOT NULL,updated TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS vmi_groups_link ON vmi_groups(link_hash);
CREATE TABLE IF NOT EXISTS vmi_contacts(name TEXT PRIMARY KEY,data TEXT NOT NULL,at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS vmi_orders(id TEXT PRIMARY KEY,week TEXT NOT NULL,store TEXT NOT NULL,status TEXT NOT NULL,link_hash TEXT,data TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS vmi_orders_week ON vmi_orders(week);
CREATE UNIQUE INDEX IF NOT EXISTS vmi_orders_link ON vmi_orders(link_hash);
CREATE TABLE IF NOT EXISTS vmi_events(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,at TEXT NOT NULL,who TEXT NOT NULL,side TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS vmi_events_order ON vmi_events(order_id,at);
CREATE TABLE IF NOT EXISTS vmi_accounts(store TEXT PRIMARY KEY,data TEXT NOT NULL,updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS vmi_files(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,name TEXT NOT NULL,data TEXT NOT NULL,at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS vmi_links(hash TEXT PRIMARY KEY,kind TEXT NOT NULL,ref TEXT NOT NULL,created TEXT NOT NULL)`;
// vmi_links: extra buyer links handed out by reminders. A reminder adds a link and the one in the
// proposal keeps working; sending again (Resend) or Clear PO replaces them all.
let ready = false;
async function ensure(env) { if (ready) return; for (const sql of SCHEMA.split(';').map(s => s.trim()).filter(Boolean)) await q(env, sql).run(); ready = true; }

/* ---------- dates (Pacific) ---------- */
const pacific = d => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'}).format(d);
export function weekOf(value) { const d = new Date((value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : pacific(new Date())) + 'T12:00:00Z'); const dow = d.getUTCDay(); d.setUTCDate(d.getUTCDate() - ((dow + 6) % 7)); return d.toISOString().slice(0, 10); }
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const longDate = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', {weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC'});
const shortDate = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'});
// Approve by end of day Tuesday (the target we train buyers on); Wednesday is late; Thursday 2 PM PT is last call.
export const deadline = week => 'end of day ' + longDate(addDays(week, 1));
export const lastCall = week => longDate(addDays(week, 3)) + ' at 2:00 PM PT';
export const lateAfter = week => addDays(week, 1);

/* ---------- records ---------- */
const load = async (env, id) => { const r = await q(env, 'SELECT * FROM vmi_orders WHERE id=?', id).first(); if (!r) fail('Order not found.', 404); return {id: r.id, week: r.week, store: r.store, status: r.status, ...JSON.parse(r.data), _updated: r.updated}; };
async function save(env, o, expected) {
  const {id, week, store, status, _updated, ...data} = o; const at = now();
  const r = await q(env, 'UPDATE vmi_orders SET status=?,data=?,updated=? WHERE id=? AND updated=?', status, JSON.stringify(data), at, id, expected ?? _updated).run();
  if (!r.meta.changes) fail('Someone else just changed this order. Refresh and try again.', 409);
  o._updated = at; return o;
}
async function event(env, orderId, who, side, kind, text) { await q(env, 'INSERT INTO vmi_events VALUES(?,?,?,?,?,?,?)', uid(), orderId, now(), clean(who, 120), side, kind, clean(text, 4000)).run(); }
const events = async (env, id) => (await q(env, 'SELECT at,who,side,kind,text FROM vmi_events WHERE order_id=? ORDER BY at', id).all()).results;
const account = async (env, store) => { const r = await q(env, 'SELECT data FROM vmi_accounts WHERE store=?', store).first(); return r ? JSON.parse(r.data) : {}; };

/* ---------- order maths ---------- */
const baseUnits = (o, i) => o.po ? o.po.lines[i].units : (o.rec?.lines.filter(l => l.rec > 0)[i]?.rec || 0);
export function proposalLines(o) {
  if (o.po) return o.po.lines.map((l, i) => { const r = o.rec ? matchRecommendation(l.product, o.rec.lines) : null; return {i, product: l.product, ...splitProduct(l.product), units: l.units, unit: l.unit, listUnit: l.listUnit, rec: r ? r.rec : null, upd: r ? r.upd : null, oh: r ? r.oh : null}; });
  if (o.rec) return o.rec.lines.filter(l => l.rec > 0).map((l, i) => ({i, product: l.product, ...splitProduct(l.product), units: l.rec, unit: null, rec: l.rec, upd: l.upd, oh: l.oh}));
  return [];
}
export function applyDecisions(o) {
  const lines = proposalLines(o), dec = o.decisions || {};
  const rows = lines.map(l => { const d = dec[l.i] || {}; const final = d.dec === 'rm' ? 0 : d.dec === 'adj' && Number.isFinite(d.adj) ? d.adj : l.units; return {...l, dec: d.dec || '', adj: d.adj ?? null, note: d.note || '', final}; });
  const changed = rows.filter(r => r.dec === 'rm' || (r.dec === 'adj' && r.adj !== null && r.adj !== r.units));
  const total = rows.reduce((a, r) => a + r.final * (r.unit || 0), 0);
  return {rows, changed, units: rows.reduce((a, r) => a + r.final, 0), total: o.po ? Math.round(total * 100) / 100 : null};
}
function summary(o) {
  const out = []; const recSel = (o.rec?.lines || []).filter(l => l.rec > 0);
  if (o.rec) {
    const units = recSel.reduce((a, l) => a + l.rec, 0);
    out.push(`Sungrown's dashboard recommends ${units} units across ${recSel.length} products for about ${o.rec.targetDays || 14} days of cover, from your Headset sales and inventory${o.rec.asOf ? ' (' + o.rec.asOf + ')' : ''}.`);
    const fast = [...recSel].sort((a, b) => (b.upd || 0) - (a.upd || 0)).slice(0, 3).filter(l => l.upd > 0);
    if (fast.length) out.push('Fastest sellers, restocked first: ' + fast.map(l => `${splitProduct(l.product).strain} (${l.upd}/day)`).join(', ') + '.');
    const full = o.rec.lines.filter(l => /fully stocked/i.test(l.status || '')).length;
    if (full) out.push(`${full} product${full > 1 ? 's are' : ' is'} fully stocked, so ${full > 1 ? 'they are' : 'it is'} not on this order.`);
  }
  if (o.po) {
    const lines = proposalLines(o); const off = lines.filter(l => l.rec !== null && l.rec !== l.units);
    out.push(`This order: ${o.po.units} units across ${o.po.lines.length} products, ${money(o.po.total)}${o.po.discount ? ' after ' + money(o.po.discount) + ' in discounts' : ''}.`);
    if (o.rec && off.length) out.push(`${off.length} line${off.length > 1 ? 's differ' : ' differs'} from the recommendation; both numbers are on your order page.`);
  }
  if (o.note) out.push(o.note);
  return out;
}

/* ---------- email ---------- */
function shell(body) { return `<div style="font:15px/1.55 Arial,Helvetica,sans-serif;color:#17201B;max-width:620px">${body}<p style="color:#5B665F;font-size:13px;margin-top:22px">Sungrown VMI Team · vmi@sungrown.com</p></div>`; }
function button(href, label) { return `<p><a href="${esc(href)}" style="display:inline-block;background:#F0962E;color:#17201B;text-decoration:none;font-weight:bold;padding:12px 18px;border-radius:8px">${esc(label)}</a></p>`; }
export function proposalEmail(o, link, specialist) {
  const first = (o.buyerName || '').split(' ')[0] || 'there';
  const total = o.po ? money(o.po.total) : '';
  const subject = `Sungrown VMI Proposal · ${o.store}${o.po?.orderNo ? ' · #' + o.po.orderNo : ''} · Week of ${shortDate(o.week)}`;
  const bullets = summary(o);
  const text = [`Hi ${first},`, '', `This is ${specialist} from the Sungrown VMI team. Your proposal for the week of ${shortDate(o.week)} is ready${total ? ': ' + total : ''}.`, '', ...bullets.map(b => '• ' + b), '', `Review and approve: ${link}`, '', `Please approve by ${deadline(o.week)}. Inventory isn't held until you approve, so approvals after Tuesday are late and may lose items that sell out. Last-minute changes close ${lastCall(o.week)}. One click approves everything; if you want changes, adjust or remove any line on the page.`, '', `Thanks,`, `${specialist}, Sungrown VMI Team`].join('\n');
  const html = shell(`<p>Hi ${esc(first)},</p><p>This is ${esc(specialist)} from the Sungrown VMI team. Your proposal for the week of ${esc(shortDate(o.week))} is ready${total ? ': <b>' + esc(total) + '</b>' : ''}.</p><ul>${bullets.map(b => `<li>${esc(b)}</li>`).join('')}</ul>${button(link, 'Review and approve your order')}<p>Please approve by <b>${esc(deadline(o.week))}</b>. Inventory isn't held until you approve, so approvals after Tuesday are late and may lose items that sell out. Last-minute changes close ${esc(lastCall(o.week))}. One click approves everything; if you want changes, adjust or remove any line on the page.</p><p>Thanks,<br>${esc(specialist)}, Sungrown VMI Team</p>`);
  return {subject, text, html};
}
export function reminderEmail(o, link, kind) {
  const first = (o.buyerName || '').split(' ')[0] || 'there'; const total = o.po ? ' (' + money(o.po.total) + ')' : '';
  return reminderBody(first, kind, link, `Your approval is still pending for ${o.store}${total}. Could you please approve or adjust it today?`, `Just a heads-up: today at 2:00 PM PT is last call for ${o.store}${total}. Could you please approve or adjust it before then? After 2 PM, we'll roll it into next week's cycle.`, 'order',
    kind === 'wed' ? `Friendly reminder: your Sungrown VMI order for ${o.store}` : `Last call today at 2 PM: your Sungrown VMI order for ${o.store}`);
}
// Wednesday is a friendly nudge (ask, button, the Tuesday best-case note, thanks); Thursday is a friendly last call before 2 PM.
function reminderBody(first, kind, link, wedAsk, thuLine, what, subject) {
  const wed = kind === 'wed', ask = wed ? wedAsk : thuLine, label = wed ? 'Review and approve' : 'Approve before 2 PM';
  const thuNote = 'For future weeks, Tuesday afternoon is our best-case approval time. It gives our team the most room to build and deliver on schedule.';
  const note = `A quick note for future weeks: Tuesday afternoon is our best-case approval time. It gives our team the most room to build and deliver your ${what} on schedule. Changes are still open until Thursday at 2:00 PM PT.`, close = wed ? 'Thanks for helping our team stay ahead!' : 'Thank you, we appreciate you!';
  const text = `Hi ${first},\n\n${ask}\n\n${label}: ${link}\n\n${wed ? note : thuNote}\n\n${close}\nSungrown VMI Team`;
  const html = shell(`<p>Hi ${esc(first)},</p><p>${esc(ask)}</p>${button(link, label)}<p>${esc(wed ? note : thuNote)}</p><p>${esc(close)}<br>Sungrown VMI Team</p>`);
  return {subject, text, html};
}

/* ---------- views ---------- */
/* ---------- the six stages the team works in ----------
   1 Ready to build -> 2 Order built -> 3 Order sent -> 4 Approval / edits received
   -> 5 Approval / edits input to Cultivera -> 6 Marked approved on Cultivera. Or Cancelled, with a reason.
   Stored as status (assigned, ready, sent, viewed, approved, cancelled) plus the keyed and confirmed marks.
   Older orders may say skipped or no-response: both read as Cancelled. */
export const CANCEL_REASONS = {'no-response': "Buyer didn't respond", 'no-need': 'Buyer does not see a need to replenish', 'no-budget': 'Buyer does not have current budget', other: 'Other'};
export function stageOf(o) {
  if (['cancelled', 'skipped', 'no-response'].includes(o.status)) return 'cancelled';
  if (o.confirmed) return 'confirmed';
  if (o.status === 'approved') return o.keyed ? 'inputted' : 'received';
  if (['sent', 'viewed'].includes(o.status)) return 'sent';
  return o.status === 'ready' ? 'built' : 'build';
}
function cancelOrder(o, code, note, by) {
  if (!CANCEL_REASONS[code]) fail('Choose a reason for cancelling.');
  note = clean(note, 300); if (code === 'other' && !note) fail('Add a note for "Other".');
  o.status = 'cancelled'; o.skip = {at: now(), code, reason: CANCEL_REASONS[code] + (note ? ': ' + note : ''), note, by};
  return o;
}

function staffView(o) {
  const a = applyDecisions(o);
  return {id: o.id, week: o.week, store: o.store, status: o.status, specialist: o.specialist, rep: o.rep, buyerName: o.buyerName, buyers: o.buyers || [], cc: o.cc || [], note: o.note || '', auto: !!o.auto,
    rec: o.rec ? {lines: o.rec.lines.length, selected: o.rec.lines.filter(l => l.rec > 0).length, units: o.rec.lines.reduce((x, l) => x + (l.rec || 0), 0), at: o.rec.at, by: o.rec.by, asOf: o.rec.asOf || ''} : null,
    po: o.po ? {orderNo: o.po.orderNo, store: o.po.store, lines: o.po.lines.length, units: o.po.units, total: o.po.total, discount: o.po.discount, file: o.po.fileName, at: o.po.at, by: o.po.by} : null,
    lead: o.lead || null, contact: o.contact || null, sent: o.sent || null, reminders: o.reminders || [], approval: o.approval || null, keyed: o.keyed || null, confirmed: o.confirmed || null, cultCancelled: o.cultCancelled || null, reinstate: o.reinstate || null, skip: o.skip || null, viewed: o.viewed || null, stage: stageOf(o),
    total: o.po ? o.po.total : null, changes: a.changed.length, lastBuyer: o.lastBuyer || null, updated: o._updated};
}
function buyerView(o, evs) {
  const a = applyDecisions(o);
  return {store: o.store, week: o.week, deadline: deadline(o.week), lastCall: lastCall(o.week), lateAfter: lateAfter(o.week), status: o.status, orderNo: o.po?.orderNo || '', specialist: o.specialist?.name || 'Sungrown VMI', rep: o.rep || '', hasPO: !!o.po, hasRec: !!o.rec,
    summary: summary(o), rows: a.rows.map(({i, brand, line, strain, product, units, unit, listUnit, rec, upd, oh, dec, adj, note}) => ({i, brand, line, strain, product, units, unit, listUnit, rec, upd, oh, dec, adj, note})),
    discount: o.po?.discount || 0, poTotal: o.po?.total ?? null, approval: o.approval ? {at: o.approval.at, as: o.approval.as, by: o.approval.by, signature: o.approval.signature ? {name: o.approval.signature.name, at: o.approval.signature.at} : null} : null, skip: o.skip || null, rules: (o.rules || '').split('\n').filter(Boolean),
    comments: evs.filter(e => e.kind === 'comment').map(e => ({at: e.at, who: e.who, side: e.side, text: e.text}))};
}

async function approveOrder(env, o, {decisions, future, who, staffer, side, sign}) {
  const n = proposalLines(o).length; if (!n) fail('There is nothing to approve yet.');
  const signature = sign ? {...sign, sentTo: addresses(o.buyers || []), linkSent: o.sent?.at || null} : null;
  const b = {decisions, future};
  const d = {}; for (const [k, v] of Object.entries(b.decisions || o.decisions || {})) { const i = Number(k); if (Number.isInteger(i) && i >= 0 && i < n && v?.dec === '' && clean(v.note, 300)) v.dec = 'ok'; if (Number.isInteger(i) && i >= 0 && i < n && ['ok', 'adj', 'rm'].includes(v?.dec)) d[i] = {dec: v.dec, adj: v.dec === 'adj' ? Math.max(0, Math.min(9999, Math.round(Number(v.adj) || 0))) : null, note: clean(v.note, 300)}; }
  for (let i = 0; i < n; i++) if (!d[i]) d[i] = {dec: 'ok', adj: null, note: ''};
  o.decisions = d; const a = applyDecisions(o);
  o.approval = {at: now(), as: a.changed.length ? 'With edits' : 'As-is', by: signature ? signature.name : who, future: !!b.future, units: a.units, total: a.total, entered: staffer ? staffer.name : null};
  if (signature) { // fingerprint of exactly what was approved, so the record can be checked later
    signature.orderNo = o.po?.orderNo || ''; signature.units = a.units; signature.total = a.total;
    signature.fingerprint = (await sha(JSON.stringify({store: o.store, orderNo: signature.orderNo, lines: a.rows.map(r => [r.product, r.final]), by: signature.name, at: signature.at}))).slice(0, 16);
    o.approval.signature = signature;
  }
  o.status = 'approved';
  if (!a.changed.length && !a.rows.some(r => r.note)) o.keyed = {at: now(), by: 'Nothing to input (approved as proposed)'}; // line notes still get a look at step 4
  o = await save(env, o); await event(env, o.id, who, side, 'approved', (a.changed.length ? `Approved with ${a.changed.length} change${a.changed.length > 1 ? 's' : ''}` : 'Approved as proposed') + (signature ? ` · signed by ${signature.name}` : ''));
  return o;
}
function signatureFrom(req, b) {
  const sn = clean(b.signature?.name, 120);
  if (b.signature?.agree !== true || sn.split(' ').length < 2 || sn.length < 4) fail('To approve, type your full name and confirm you are authorized to approve this order.');
  return {name: sn, at: now(), ip: clean(req.headers.get('cf-connecting-ip') || '', 64), device: clean(req.headers.get('user-agent') || '', 160)};
}

/* ---------- finalized weeks ----------
   Once a week is finalized, its orders are read-only for the team (comments and the Cultivera steps 5 and 6
   still work, since those happen afterwards) and buyers can no longer change them. Admins and managers reopen it. */
const weekKey = w => 'vmi_week_final:' + w;
async function weekFinal(env, week) {
  const r = await q(env, 'SELECT data FROM configuration WHERE key=?', weekKey(week)).first().catch(() => null);
  return r ? JSON.parse(r.data) : null;
}
async function guardWeek(env, week) {
  const f = await weekFinal(env, week);
  if (f) fail(`The week of ${shortDate(week)} was finalized by ${f.by}. Reopen it on the Board to change anything.`, 409);
}

/* ---------- one buyer, several locations ----------
   Stores that share the same buyer email(s) in a week form a group (Happy Crop Shoppe, Apex, Kush21…).
   The team can send them together: one email, every PO attached, one private link that opens all locations.
   The buyer can open each location like a normal order page, or sign once to approve every open location. */
export const groupKey = o => addresses(o.buyers || []).map(e => e.toLowerCase()).sort().join(',');
function groupName(orders) {
  const chain = orders.find(o => o.contact && /\ball\W*$/i.test(o.contact.name));
  if (chain) return chain.contact.name.replace(/[-–—\s]*all\W*$/i, '').trim();
  const heads = orders.map(o => o.store.split(/\s+[-–—]\s+/)[0].trim());
  return heads.every(h => h === heads[0]) ? heads[0] : heads.join(' / ').slice(0, 80);
}
async function weekGroups(env, week, stats) {
  const {results} = await q(env, 'SELECT * FROM vmi_orders WHERE week=?', week).all();
  const map = new Map(); if (stats) { stats.orders = 0; stats.noEmail = 0; }
  for (const r of results) {
    const o = await withContact(env, {id: r.id, week: r.week, store: r.store, status: r.status, ...JSON.parse(r.data), _updated: r.updated});
    if (stageOf(o) === 'cancelled') continue;
    const k = groupKey(o); if (stats) { stats.orders++; if (!k) stats.noEmail++; } if (!k) continue;
    if (!map.has(k)) map.set(k, []); map.get(k).push(o);
  }
  return [...map.entries()].filter(([, os]) => os.length > 1).map(([key, os]) => ({key, name: groupName(os), buyers: addresses(os[0].buyers), cc: [...new Set(os.flatMap(o => addresses(o.cc || [])))], buyerName: os.find(o => o.buyerName)?.buyerName || '',
    orders: os.sort((a, b) => a.store.localeCompare(b.store))})).sort((a, b) => a.name.localeCompare(b.name));
}
const groupRow = o => { const a = applyDecisions(o); return {id: o.id, store: o.store, stage: stageOf(o), orderNo: o.po?.orderNo || '', hasPO: !!o.po, units: o.po ? a.units : null, total: o.po ? a.total : null, approval: o.approval ? {as: o.approval.as, at: o.approval.at, by: o.approval.by} : null, skip: o.skip ? {reason: o.skip.reason} : null, groupId: o.groupId || null}; };
async function groupView(env, group, asBuyer) {
  const os = []; for (const id of group.ids) { try { os.push(await load(env, id)); } catch {} }
  const rows = os.map(groupRow);
  return {name: group.name, week: group.week, deadline: deadline(group.week), lastCall: lastCall(group.week), lateAfter: lateAfter(group.week), buyerName: os.find(o => o.buyerName)?.buyerName || '', specialist: os[0]?.specialist?.name || '', locations: asBuyer ? rows.map(({groupId, ...r}) => r) : rows};
}
async function approveGroup(env, req, group, b) {
  const sign = signatureFrom(req, b); let n = 0;
  for (const id of group.ids) {
    let o; try { o = await load(env, id); } catch { continue; }
    if (o.approval || o.skip || stageOf(o) === 'cancelled' || !o.po) continue;
    await approveOrder(env, o, {decisions: o.decisions, future: b.future, who: sign.name, staffer: null, side: 'buyer', sign}); n++;
  }
  if (!n) fail('Every location is already approved or closed.', 409);
  return {...(await groupView(env, group, true)), approved: n};
}
export function groupEmail(g, orders, link, specialist) {
  const first = (g.buyerName || '').split(' ')[0] || 'there';
  const sum = orders.reduce((a, o) => a + (o.po?.total || 0), 0);
  const subject = `Sungrown VMI Proposals · ${g.name} · ${orders.length} locations · Week of ${shortDate(g.week)}`;
  const list = orders.map(o => `${o.store}${o.po?.orderNo ? ' · #' + o.po.orderNo : ''}: ${o.po?.units ?? ''} units, ${money(o.po?.total || 0)}`);
  const text = [`Hi ${first},`, '', `This is ${specialist} from the Sungrown VMI team. Your proposals for ${orders.length} locations for the week of ${shortDate(g.week)} are ready (${money(sum)} in all):`, '', ...list.map(l => '• ' + l), '', `Review and approve every location from one page: ${link}`, '', `Please approve by ${deadline(g.week)}. Inventory isn't held until you approve, so approvals after Tuesday are late and may lose items that sell out. Last-minute changes close ${lastCall(g.week)}. You can approve all locations at once, or open each one to adjust lines. The Cultivera POs are attached.`, '', 'Thanks,', specialist, 'Sungrown VMI Team'].join('\n');
  const html = shell(`<p>Hi ${esc(first)},</p><p>This is ${esc(specialist)} from the Sungrown VMI team. Your proposals for <b>${orders.length} locations</b> for the week of ${esc(shortDate(g.week))} are ready (<b>${esc(money(sum))}</b> in all):</p><table style="border-collapse:collapse;width:100%;font-size:14px">${orders.map(o => `<tr><td style="padding:6px 0;border-bottom:1px solid #e6e2d8">${esc(o.store)}${o.po?.orderNo ? ` <span style="color:#6b7478">#${esc(o.po.orderNo)}</span>` : ''}</td><td style="padding:6px 0;border-bottom:1px solid #e6e2d8;text-align:right">${o.po?.units ?? ''} units</td><td style="padding:6px 0 6px 12px;border-bottom:1px solid #e6e2d8;text-align:right"><b>${esc(money(o.po?.total || 0))}</b></td></tr>`).join('')}</table>${button(link, 'Review and approve all locations')}<p>Please approve by <b>${esc(deadline(g.week))}</b>. Inventory isn't held until you approve, so approvals after Tuesday are late and may lose items that sell out. Last-minute changes close ${esc(lastCall(g.week))}. Approve every location at once, or open each one to adjust lines. The Cultivera POs are attached.</p><p>Thanks,<br>${esc(specialist)}<br>Sungrown VMI Team</p>`);
  return {subject, text, html};
}
function groupReminderEmail(g, orders, link, kind) {
  const first = (g.buyerName || '').split(' ')[0] || 'there', names = orders.map(o => o.store).join(', '), n = orders.length;
  return reminderBody(first, kind, link, `Your approval is still pending for ${n} location${n === 1 ? '' : 's'} (${names}). Could you please approve or adjust ${n === 1 ? 'it' : 'them'} today?`, `Just a heads-up: today at 2:00 PM PT is last call for ${names}. Could you please approve or adjust ${n === 1 ? 'it' : 'them'} before then? After 2 PM, we'll roll ${n === 1 ? 'it' : 'them'} into next week's cycle.`, n === 1 ? 'order' : 'orders',
    kind === 'wed' ? `Friendly reminder: your Sungrown VMI orders for ${g.name}` : `Last call today at 2 PM: your Sungrown VMI orders for ${g.name}`);
}
const addLink = async (env, kind, ref, tok) => q(env, 'INSERT OR REPLACE INTO vmi_links(hash,kind,ref,created) VALUES(?,?,?,?)', await sha(tok), kind, ref, now()).run();
const dropLinks = (env, kind, ref) => q(env, 'DELETE FROM vmi_links WHERE kind=? AND ref=?', kind, ref).run();
async function saveGroupLink(env, id, week, name, ids, tok) {
  await dropLinks(env, 'group', id);
  const t = now(), data = JSON.stringify({expires: new Date(Date.now() + LINK_DAYS * DAY).toISOString()});
  await q(env, 'INSERT INTO vmi_groups(id,week,name,link_hash,ids,data,created,updated) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,link_hash=excluded.link_hash,ids=excluded.ids,data=excluded.data,updated=excluded.updated', id, week, name, await sha(tok), JSON.stringify(ids), data, t, t).run();
}
async function sendGroup(env, url, me, b) {
  const week = weekOf(b.week); const g = (await weekGroups(env, week)).find(x => x.key === b.key);
  if (!g) fail('That group is no longer on the board this week.', 404);
  const ready = g.orders.filter(o => o.po && ['built', 'sent'].includes(stageOf(o)));
  if (!ready.length) fail('Upload the Cultivera PO for at least one location first.');
  if (!b.resend && ready.every(o => o.sent && o.groupId)) fail('These were already sent together. Use Resend to issue a new link.', 409);
  const id = ready.find(o => o.groupId)?.groupId || uid(), tok = linkToken();
  const base = (env.VMI_PUBLIC_ORIGIN || url.origin).replace(/\/$/, ''), link = `${base}/vmi/order/#g${tok}`;
  const mail = groupEmail({...g, week}, ready, link, ready[0].specialist?.name || me.name);
  const files = []; for (const o of ready) { const f = o.po.fileId ? await q(env, 'SELECT name,data FROM vmi_files WHERE id=?', o.po.fileId).first() : null; if (f) files.push({name: f.name, base64: f.data}); }
  if (mailTest(env) && b.manual !== true) {
    const peek = groupEmail({...g, week}, ready, `${base}/vmi/team/#group/${encodeURIComponent(g.key)}`, ready[0].specialist?.name || me.name);
    await sendMail(env, {to: g.buyers, cc: g.cc, subject: peek.subject, text: peek.text, html: peek.html, attachments: files, messageId: (await sha(id + '|grouptest|' + Date.now())).slice(0, 32)});
    for (const r of ready) await event(env, r.id, me.name, 'staff', 'history', `Test email for the ${g.name} group sent to ${testAddress(env)} (live, it would go to ${g.buyers.join(', ') || 'no buyer email'}). Nothing was sent to the store and the order did not change.`);
    return {test: true, emailed: true, to: testAddress(env), sentCount: ready.length, skipped: []};
  }
  const manual = b.manual === true || !emailEnabled(env); let result = {sent: false};
  if (!manual) result = await sendMail(env, {to: g.buyers, cc: g.cc, subject: mail.subject, text: mail.text, html: mail.html, attachments: files, messageId: (await sha(id + '|group|' + Date.now())).slice(0, 32)});
  await saveGroupLink(env, id, week, g.name, ready.map(o => o.id), tok);
  for (const r of ready) {
    let o = await withContact(env, await load(env, r.id));
    o.groupId = id; o.sent = {at: now(), by: me.name, email: result.sent ? 'emailed' : 'sent manually', manual: !result.sent, resend: !!b.resend, group: g.name}; o.linkExpires = new Date(Date.now() + LINK_DAYS * DAY).toISOString();
    if (o.auto) { o.status = 'approved'; o.approval = {at: now(), as: 'As-is', by: 'Auto-approved'}; o.keyed = {at: now(), by: 'Nothing to input (approved as proposed)'}; } else if (['assigned', 'ready', 'sent', 'viewed'].includes(o.status)) o.status = 'sent';
    await save(env, o); await event(env, o.id, me.name, 'staff', 'history', `Sent together with ${ready.length - 1} other ${g.name} location${ready.length === 2 ? '' : 's'} ${result.sent ? 'by email to ' + g.buyers.join(', ') : 'manually'} (one link for all)`);
  }
  return {link, emailed: !!result.sent, sentCount: ready.length, skipped: g.orders.filter(o => !ready.includes(o)).map(o => ({store: o.store, stage: stageOf(o)})),
    draft: result.sent ? null : {to: g.buyers, cc: g.cc, subject: mail.subject, text: mail.text, html: mail.html, attachments: files}};
}

/* ---------- buyer emails from the Master Sheet (VMI Contact Database) ---------- */
let contactCache = null;
async function contacts(env) {
  if (contactCache && contactCache.at > Date.now() - 30000) return contactCache.list;
  const list = (await q(env, "SELECT data FROM vmi_contacts WHERE name<>'__meta'").all()).results.map(r => JSON.parse(r.data));
  contactCache = {at: Date.now(), list}; return list;
}
// Fill buyers, cc and greeting from the sheet when the order has none yet, or when they came from the sheet
// before (so sheet updates flow through). Addresses typed on the order or under Accounts are never replaced.
async function withContact(env, o) {
  if (o.buyers?.length && !o.contact) return o;
  const c = matchContact(o.store, await contacts(env));
  if (!c) return o;
  const next = {buyers: c.buyers, cc: c.cc, buyerName: (!o.buyerName || o.contact) ? (c.greet || o.buyerName || '') : o.buyerName, contact: {name: c.name, how: c.how}};
  if (JSON.stringify([o.buyers, o.cc, o.buyerName, o.contact]) === JSON.stringify([next.buyers, next.cc, next.buyerName, next.contact])) return o;
  return Object.assign(o, next); // saved with the order's next change; recomputed on every read until then
}
async function syncContacts(env, me, b) {
  let table, source;
  if (typeof b.csv === 'string' && b.csv.trim()) { table = planCsv(b.csv.slice(0, 3000000)); source = 'upload'; }
  else { table = await readSheetTab(env, env.VMI_CONTACTS_SHEET_ID || CONTACTS_SHEET, env.VMI_CONTACTS_TAB || CONTACTS_TAB, 'Master Store & Product Data Sheet'); source = 'sheet'; }
  if (!table) fail('The Master Sheet is not connected yet. Upload the VMI Contact Database tab as a CSV.', 409);
  const {contacts: list, problems} = parseContacts(table);
  if (!list.length) fail(problems[0] || 'No contacts found in that tab.');
  const t = now();
  await env.RETURNS_DB.batch([env.RETURNS_DB.prepare('DELETE FROM vmi_contacts'), ...list.map(c => env.RETURNS_DB.prepare('INSERT OR REPLACE INTO vmi_contacts VALUES(?,?,?)').bind(c.name, JSON.stringify(c), t))]);
  await q(env, "INSERT OR REPLACE INTO vmi_contacts VALUES('__meta',?,?)", JSON.stringify({at: t, by: me.name, source, count: list.length}), t).run();
  contactCache = null;
  return contactStatus(env, problems);
}
async function contactStatus(env, problems = []) {
  const list = await contacts(env);
  const meta = await q(env, "SELECT data FROM vmi_contacts WHERE name='__meta'").first();
  const week = weekOf();
  const stores = [...new Set((await q(env, "SELECT store FROM vmi_orders WHERE week>=? AND status IN ('assigned','ready','sent','viewed')", addDays(week, -7)).all()).results.map(r => r.store))].sort();
  const matches = stores.map(s => { const c = matchContact(s, list); return {store: s, contact: c?.name || null, how: c?.how || null, buyers: c?.buyers || []}; });
  return {count: list.length, last: meta ? JSON.parse(meta.data) : null, problems: problems.slice(0, 30), matches};
}

/* ---------- import the VMI Plan from the lead engine sheet ---------- */
// Preview groups the plan by Proposal Monday; import creates one board entry per store + week.
// Stores already on the board that week are skipped, so importing twice is safe. If such an entry has
// no lead value yet, the plan's lead value is attached so lead -> proposal -> approval can be compared.
async function importPlan(env, me, b, commit) {
  let table, source;
  if (typeof b.csv === 'string' && b.csv.trim()) { table = planCsv(b.csv.slice(0, 2000000)); source = 'upload'; }
  else ({table, source} = await readPlan(env));
  if (!table) fail('The lead engine is not connected yet. Upload the VMI Plan tab as a CSV, or ask an Admin to connect it.', 409);
  const {rows, problems} = parsePlan(table);
  const from = weekOf(b.from);
  const only = Array.isArray(b.weeks) ? b.weeks.filter(w => /^\d{4}-\d{2}-\d{2}$/.test(w)) : null;
  const plan = rows.filter(r => r.week >= from && (!only || only.includes(r.week)));
  const people = Object.entries(await staffDirectory(env)).map(([email, m]) => ({email, name: m.name || email, roles: rolesOf(m)}));
  const pool = [...people.filter(p => p.roles.some(r => ['vmi', 'lead'].includes(r))), ...people];
  const weeks = new Map();
  for (const r of plan) {
    if (!weeks.has(r.week)) {
      const onBoard = new Map((await q(env, 'SELECT id,store,data FROM vmi_orders WHERE week=?', r.week).all()).results.map(x => [x.store.toLowerCase(), x]));
      weeks.set(r.week, {week: r.week, label: r.weekLabel, rows: [], onBoard, seen: new Set()});
    }
    weeks.get(r.week).rows.push(r);
  }
  const out = []; let added = 0, linked = 0;
  for (const w of [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week))) {
    const summary = {week: w.week, label: w.label, deadline: deadline(w.week), stores: 0, new: 0, onBoard: 0, paused: 0, leadValue: 0, bySpecialist: {}, unmatched: []};
    for (const r of w.rows) {
      const key = r.store.toLowerCase(); if (w.seen.has(key)) continue; w.seen.add(key);
      summary.stores++; summary.leadValue += r.leadValue || 0;
      const spec = matchSpecialist(r.specialist, pool) || {email: me.email, name: me.name};
      const name = spec.name || 'Unassigned'; summary.bySpecialist[name] = (summary.bySpecialist[name] || 0) + 1;
      if (!spec.email && r.specialist && !summary.unmatched.includes(r.specialist)) summary.unmatched.push(r.specialist);
      const lead = {value: r.leadValue, type: r.leadType || '', sungrownId: r.sungrownId || '', weekLabel: r.weekLabel || '', source: source === 'upload' ? 'lead engine (CSV upload)' : 'lead engine', at: now(), by: me.name};
      const existing = w.onBoard.get(key);
      if (existing) {
        summary.onBoard++;
        if (commit) { const d = JSON.parse(existing.data); if (!d.lead) { d.lead = lead; await q(env, 'UPDATE vmi_orders SET data=?,updated=? WHERE id=?', JSON.stringify(d), now(), existing.id).run(); linked++; } }
        continue;
      }
      const acct = await account(env, r.store);
      if (acct.pauseUntil && acct.pauseUntil > w.week) { summary.paused++; continue; }
      summary.new++;
      if (!commit) continue;
      const o = {specialist: {email: spec.email, name}, rep: clean(r.rep, 120) || acct.rep || '', buyerName: acct.buyerName || '', buyers: addresses(acct.buyers || []), cc: addresses(acct.cc || []), rules: acct.rules || '', auto: !!acct.auto, decisions: {}, lead};
      await q(env, 'INSERT INTO vmi_orders VALUES(?,?,?,?,?,?,?,?)', uid(), w.week, clean(r.store, 160), 'assigned', null, JSON.stringify(o), now(), now()).run();
      added++;
    }
    summary.bySpecialist = Object.entries(summary.bySpecialist).map(([name, count]) => ({name, count})).sort((a, b) => b.count - a.count);
    out.push(summary);
  }
  return {source, connected: !!planSource(env), from, weeks: out, problems: problems.slice(0, 20), added, linked};
}

/* ---------- demo data (preview only, fictional) ---------- */
async function demoSeed(env, me) {
  const week = weekOf();
  const {results} = await q(env, 'SELECT id FROM vmi_orders WHERE week=?', week).all(); if (results.length) return;
  const people = Object.entries(await staffDirectory(env)); const spec = people.find(([, m]) => rolesOf(m).includes('vmi')) || [me.email, me];
  // Evergreen Leaf and North Fork Greens share a buyer, to show sending several locations together.
  const stores = [['Evergreen Leaf - Fictional', 'sent'], ['Harbor Buds - Fictional', 'viewed'], ['Cascade Dispensary - Fictional', 'approved'], ['Ridge Cannabis - Fictional', 'assigned'], ['North Fork Greens - Fictional', 'sent'], ['Valley Craft - Fictional', 'skipped']];
  const lines = [['Full Spec - Cadet - Cartridge - 1g - (H) Emergen C', 20, 7.5, 1.3, 1], ['Full Spec - Cadet - Cartridge - 1g - (S) Lemon Tree Midnight', 20, 7.5, 1.1, 1], ['Full Spec - Elite - Cartridge - 1g - (I) Perfect Punch', 10, 11.5, .4, 1], ['Drops - Rosin Gummies - 20 Pack - Edible - 100mg - (Balanced) Lime/Dosi Punch (DOH)', 5, 6.65, .1, 1], ['Drops - CBD Rosin Gummies - 20 Pack - Edible - 100mg - (Daydreamy) Cranberry / Mac #4 (DOH)', 10, 6.65, .6, 0], ['Full Spec - Elite Duality - All-In-One - 1g - (H) Pink Love Potion', 10, 11, 1.5, 2]];
  for (const [n, [store, status]] of stores.entries()) {
    const po = {orderNo: String(90100 + n), store, lines: lines.map(([product, units, unit], k) => ({n: k + 1, product, units, unit, total: units * unit, listUnit: null})), discount: 0, fileName: 'fictional-po.pdf', at: now(), by: spec[1].name || spec[0]};
    po.units = po.lines.reduce((a, l) => a + l.units, 0); po.total = po.subtotal = po.lines.reduce((a, l) => a + l.total, 0);
    const rec = {lines: lines.map(([product, units, , upd, oh], k) => ({product, rec: k === 5 ? 25 : k === 3 ? 10 : units, upd, oh, status: 'Selected for Restock'})).concat([{product: 'Full Spec - Cadet - Cartridge - 1g - (H) Candy Apple', rec: 0, upd: 1, oh: 21, status: 'Fully Stocked'}]), targetDays: 14, asOf: 'fictional data', at: now(), by: po.by};
    const o = {specialist: {email: spec[0], name: spec[1].name || spec[0]}, rep: 'Sam · Sales rep', buyerName: store.startsWith('Evergreen') || store.startsWith('North Fork') ? 'Jamie Fictional' : 'Alex Fictional', buyers: [store.startsWith('Evergreen') || store.startsWith('North Fork') ? 'buyer@demo.example' : store.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '') + '@demo.example'], cc: [], rec, po: status === 'assigned' ? null : po, decisions: {}, rules: 'Fictional rule: deliveries Mon–Thu 8 AM–3 PM\nFictional rule: no Thrills',
      sent: ['sent', 'viewed', 'approved'].includes(status) ? {at: now(), by: po.by} : null, approval: status === 'approved' ? {at: now(), as: 'As-is', by: 'Jamie Fictional'} : null, keyed: status === 'approved' ? {at: now(), by: 'Nothing to input (approved as proposed)'} : null, skip: status === 'skipped' ? {reason: 'Below the order minimum (fictional)', at: now()} : null};
    await q(env, 'INSERT INTO vmi_orders VALUES(?,?,?,?,?,?,?,?)', uid(), week, store, status, null, JSON.stringify(o), now(), now()).run();
  }
}

/* ---------- handler ---------- */
export async function handle(req, env) {
  try {
    const url = new URL(req.url), path = url.pathname.replace(/^\/api\/vmi\/?/, '').replace(/\/$/, '');
    if (!env.RETURNS_DB) fail('VMI storage is not configured.', 503);
    if (!['GET', 'HEAD'].includes(req.method)) { if (req.headers.get('origin') !== url.origin) fail('Request origin is not allowed.', 403); if (Number(req.headers.get('content-length') || 0) > 2500000) fail('Upload too large.', 413); }
    const body = async () => { const raw = await req.text(); if (raw.length > 2500000) fail('Upload too large.', 413); try { return JSON.parse(raw || '{}'); } catch { fail('Invalid request.'); } };
    await ensure(env);
    env = {...env, VMI_MAIL_STATE: await loadMailState(env)};
    if (path === 'config') return json({mode: env.RETURNS_MODE === 'preview' ? 'preview' : 'live', google: !!env.GOOGLE_CLIENT_ID, email: emailEnabled(env)});

    /* ----- buyer side: private link ----- */
    if (path.startsWith('buyer')) {
      let o, staffer = null, group = null;
      const asOrder = clean(req.headers.get('x-vmi-order') || '', 40);
      const grpTok = clean(req.headers.get('x-vmi-group') || '', 100);
      if (grpTok) {
        // One buyer, several locations: one private link opens all of them (see sendGroup).
        if (!/^[a-f0-9]{48}$/.test(grpTok)) fail('This order link is not valid.', 404);
        const gh = await sha(grpTok); let g = await q(env, 'SELECT * FROM vmi_groups WHERE link_hash=?', gh).first();
        if (!g) { const x = await q(env, "SELECT ref FROM vmi_links WHERE hash=? AND kind='group'", gh).first(); if (x) g = await q(env, 'SELECT * FROM vmi_groups WHERE id=?', x.ref).first(); }
        if (!g) fail('This order link is not valid or has been replaced. Ask your Sungrown contact for a new one.', 404);
        group = {id: g.id, name: g.name, week: g.week, ids: JSON.parse(g.ids), ...JSON.parse(g.data || '{}')};
        if (group.expires && Date.parse(group.expires) < Date.now()) fail('This order link has expired. Ask your Sungrown contact for a new one.', 410);
        if (path === 'buyer/group' && req.method === 'GET') return json(await groupView(env, group, true));
        if (path === 'buyer/group/approve' && req.method === 'POST') { if (await weekFinal(env, group.week)) fail('Ordering for this week has closed. Contact your Sungrown rep if something needs to change.', 409); return json(await approveGroup(env, req, group, await body())); }
        if (!group.ids.includes(asOrder)) fail('That location is not part of this link.', 404);
        o = await load(env, asOrder);
      } else if (asOrder) {
        // A Sungrown staffer on the buyer page (Board -> Buyer page): signed in, acting for the buyer.
        const s = await staffSession(req, env);
        if (!rolesOf(s).some(r => WORK_ROLES.includes(r))) fail('View only: ask an Admin to add you to the VMI Specialist team.', 403);
        if (!/^[0-9a-f-]{36}$/.test(asOrder)) fail('Order not found.', 404);
        o = await load(env, asOrder); staffer = {name: s.name || s.email, email: s.email};
      } else {
        const tok = clean(req.headers.get('x-vmi-link') || '', 100);
        if (!/^[a-f0-9]{48}$/.test(tok)) fail('This order link is not valid.', 404);
        const th = await sha(tok); let r = await q(env, 'SELECT id FROM vmi_orders WHERE link_hash=?', th).first();
        if (!r) { const x = await q(env, "SELECT ref FROM vmi_links WHERE hash=? AND kind='order'", th).first(); if (x) r = {id: x.ref}; }
        if (!r) fail('This order link is not valid or has been replaced. Ask your Sungrown contact for a new one.', 404);
        o = await load(env, r.id);
        if (o.linkExpires && Date.parse(o.linkExpires) < Date.now()) fail('This order link has expired. Ask your Sungrown contact for a new one.', 410);
      }
      const side = staffer ? 'staff' : 'buyer';
      const locked = () => { if (o.approval || o.skip || stageOf(o) === 'cancelled') fail('This order is already closed.', 409); };
      if (path === 'buyer' && req.method === 'GET') {
        if (!staffer && o.status === 'sent') { o.status = 'viewed'; o.viewed = now(); o.lastBuyer = now(); o = await save(env, o); }
        return json({order: buyerView(o, await events(env, o.id)), staff: staffer, reasons: CANCEL_REASONS, group: group ? {name: group.name, count: group.ids.length} : null});
      }
      if (path === 'buyer/po' && req.method === 'GET') {
        const f = o.po?.fileId && await q(env, 'SELECT name,data FROM vmi_files WHERE id=?', o.po.fileId).first(); if (!f) fail('No PO file is attached.', 404);
        return new Response(Uint8Array.from(atob(f.data), c => c.charCodeAt(0)), {headers: {'content-type': 'application/pdf', 'content-disposition': `inline; filename="${f.name.replace(/"/g, '')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'}});
      }
      if (req.method === 'POST' && await weekFinal(env, o.week)) fail('Ordering for this week has closed. Contact your Sungrown rep if something needs to change.', 409);
      const b = await body(); const who = staffer ? `${staffer.name} (for ${o.buyerName || 'the buyer'})` : clean(b.name, 80) || o.buyerName || 'Buyer';
      if (!staffer) o.lastBuyer = now();
      if (path === 'buyer/decide' && req.method === 'POST') {
        locked(); const n = proposalLines(o).length; const d = {};
        for (const [k, v] of Object.entries(b.decisions || {})) { const i = Number(k); if (!Number.isInteger(i) || i < 0 || i >= n || !['ok', 'adj', 'rm', ''].includes(v?.dec)) continue; d[i] = {dec: v.dec, adj: v.dec === 'adj' ? Math.max(0, Math.min(9999, Math.round(Number(v.adj)))) : null, note: clean(v.note, 300)}; if (v.dec === 'adj' && !Number.isFinite(d[i].adj)) d[i].adj = baseUnits(o, i); }
        o.decisions = d; o = await save(env, o); return json({order: buyerView(o, await events(env, o.id))});
      }
      if (path === 'buyer/approve' && req.method === 'POST') {
        locked();
        // A buyer signs: typed full name + "I'm authorized". Staff recording a phone/text answer don't sign; it's logged as theirs.
        const sign = staffer ? null : signatureFrom(req, b);
        o = await approveOrder(env, o, {decisions: b.decisions, future: b.future, who, staffer, side, sign});
        return json({order: buyerView(o, await events(env, o.id))});
      }
      if ((path === 'buyer/cancel' || path === 'buyer/skip') && req.method === 'POST') {
        locked();
        // older pages send a free-text reason; treat it as "Other"
        const code = CANCEL_REASONS[b.code] && (staffer || b.code !== 'no-response') ? b.code : 'other', note = b.code ? b.note : (b.note || b.reason);
        cancelOrder(o, code, note, who); o = await save(env, o); await event(env, o.id, who, side, 'cancelled', o.skip.reason);
        return json({order: buyerView(o, await events(env, o.id))});
      }
      if (path === 'buyer/comment' && req.method === 'POST') {
        const text = clean(b.text, 2000); if (!text) fail('Write a comment first.');
        await event(env, o.id, who, side, 'comment', text); o = await save(env, o);
        return json({order: buyerView(o, await events(env, o.id))});
      }
      fail('Not found.', 404);
    }

    /* ----- staff side ----- */
    const s = await staffSession(req, env);
    const roles = rolesOf(s);
    const can = {work: roles.some(r => WORK_ROLES.includes(r)), key: roles.some(r => KEY_ROLES.includes(r)), comment: true};
    const me = {email: s.email, name: s.name || s.email, roles, csrf: s.csrf, can};
    if (!['GET', 'HEAD'].includes(req.method) && path !== 'demo-seed') {
      const act = (path.match(/^order\/[0-9a-f-]{36}\/([a-z-]+)$/) || [])[1];
      const need = act === 'comment' ? null : ['keyed', 'confirmed', 'cultcancel', 'reinstated'].includes(act) ? 'key' : 'work';
      if (need && !can[need]) fail(need === 'key' ? 'Your team cannot mark orders as keyed in.' : 'View only: you can see orders and comment. An Admin can add you to the VMI Specialist team on the Users page.', 403);
    }
    if (path === 'me') return json({staff: me, email: emailEnabled(env), mailTest: mailTest(env), testTo: testAddress(env), mode: env.RETURNS_MODE === 'preview' ? 'preview' : 'live'});
    if (path === 'week/finalize' && req.method === 'POST') {
      const b = await body(), week = weekOf(b.week);
      if (await weekFinal(env, week)) fail('This week is already finalized.', 409);
      const {results} = await q(env, 'SELECT * FROM vmi_orders WHERE week=?', week).all();
      let cancelled = 0;
      if (b.cancelUnanswered) for (const r of results) {
        const o = {id: r.id, week: r.week, store: r.store, status: r.status, ...JSON.parse(r.data), _updated: r.updated};
        if (stageOf(o) !== 'sent') continue;
        cancelOrder(o, 'no-response', '', me.name); await save(env, o); await event(env, o.id, me.name, 'staff', 'cancelled', o.skip.reason + ' (week finalized)'); cancelled++;
      }
      const data = {at: now(), by: me.name, cancelled};
      await q(env, 'INSERT INTO configuration(key,data) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data', weekKey(week), JSON.stringify(data)).run();
      return json({ok: true, final: data});
    }
    if (path === 'week/reopen' && req.method === 'POST') {
      if (!roles.some(r => ['lead', 'manager'].includes(r))) fail('Only Admins and managers can reopen a finalized week.', 403);
      const week = weekOf((await body()).week);
      await q(env, 'DELETE FROM configuration WHERE key=?', weekKey(week)).run();
      return json({ok: true});
    }
    if (path === 'reminders' && req.method === 'POST') { const b = await body(); await guardWeek(env, weekOf(b.week)); return json(await reminders(env, url, s, b)); }
    if (path === 'demo-seed' && req.method === 'POST') { if (env.RETURNS_MODE !== 'preview') fail('Not found.', 404); await demoSeed(env, me); return json({ok: true}); }

    if (path === 'people' && req.method === 'GET') {
      const people = Object.entries(await staffDirectory(env)).map(([email, m]) => ({email, name: m.name || email, roles: rolesOf(m)}));
      let stores = [];
      try { stores = (await q(env, 'SELECT name,rep,route FROM stores ORDER BY name').all()).results; } catch {}
      const accts = (await q(env, 'SELECT store,data FROM vmi_accounts').all()).results.map(r => ({store: r.store, ...JSON.parse(r.data)}));
      // Who can own a store: anyone on the Users page who does VMI work, plus specialists the lead engine named
      // who aren't on the Users page yet (kept by name until an Admin adds them).
      const specialists = people.filter(p => p.roles.some(r => ['vmi', 'lead', 'manager'].includes(r))).map(({email, name}) => ({email, name}));
      const first = s => String(s || '').toLowerCase().split(/[\s·]+/)[0];
      const recent = (await q(env, 'SELECT data FROM vmi_orders WHERE week>=?', addDays(weekOf(), -28)).all()).results.map(r => JSON.parse(r.data).specialist).filter(s => s && !s.email && s.name);
      for (const s of recent) if (!specialists.some(p => first(p.name) === first(s.name))) specialists.push({email: '', name: s.name, nameOnly: true});
      return json({specialists, people, stores, accounts: accts});
    }

    if (path === 'week' && req.method === 'GET') {
      const week = weekOf(url.searchParams.get('w'));
      const {results} = await q(env, 'SELECT * FROM vmi_orders WHERE week=? ORDER BY store', week).all();
      return json({week, deadline: deadline(week), lastCall: lastCall(week), lateAfter: lateAfter(week), final: await weekFinal(env, week), orders: results.map(r => staffView({id: r.id, week: r.week, store: r.store, status: r.status, ...JSON.parse(r.data), _updated: r.updated}))});
    }

    if (path === 'assign' && req.method === 'POST') {
      const b = await body(); const week = weekOf(b.week); await guardWeek(env, week); const rows = Array.isArray(b.rows) ? b.rows.slice(0, 300) : [];
      const existing = new Set((await q(env, 'SELECT store FROM vmi_orders WHERE week=?', week).all()).results.map(r => r.store.toLowerCase()));
      let added = 0;
      for (const row of rows) {
        const store = clean(row.store, 160); if (!store || existing.has(store.toLowerCase())) continue;
        const acct = await account(env, store);
        if (acct.pauseUntil && acct.pauseUntil > week) continue;
        const o = {specialist: row.specialist || row.specialistName ? {email: clean(row.specialist, 254), name: clean(row.specialistName, 120) || clean(row.specialist, 120)} : {email: me.email, name: me.name}, rep: clean(row.rep, 120) || acct.rep || '', buyerName: acct.buyerName || '', buyers: addresses(acct.buyers || []), cc: addresses(acct.cc || []), rules: acct.rules || '', auto: !!acct.auto, decisions: {}};
        await q(env, 'INSERT INTO vmi_orders VALUES(?,?,?,?,?,?,?,?)', uid(), week, store, 'assigned', null, JSON.stringify(o), now(), now()).run();
        existing.add(store.toLowerCase()); added++;
      }
      return json({added, week});
    }

    if (path === 'mail/mode' && req.method === 'POST') {
      if (!roles.includes('lead')) fail('Only Admins can change how VMI email is sent.', 403);
      if (env.RETURNS_MODE === 'preview') fail('Email settings only work on the live site.', 403);
      const b = await body(); const mode = ['off', 'test', 'live'].includes(b.mode) ? b.mode : fail('Choose off, test or live.');
      const testTo = mode === 'test' ? (addresses(b.testTo || me.email)[0] || fail('Enter a valid test address.')) : (env.VMI_MAIL_STATE?.testTo || me.email);
      if (mode !== 'off' && !(await mailConnection(env, 'vmi')).connected) fail('Connect vmi@sungrown.com first.');
      if (mode !== 'off' && env.VMI_EMAIL_ENABLED === 'false') fail('Email is switched off in Cloudflare (VMI_EMAIL_ENABLED=false). Remove that setting first.');
      await q(env, 'INSERT INTO configuration(key,data) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data', MAIL_KEY, JSON.stringify({mode, testTo, by: me.email, at: now()})).run();
      return json({mode, testTo});
    }
    if (path === 'mail' && req.method === 'GET') return json({...(await mailConnection(env, 'vmi')), enabled: emailEnabled(env), mode: mailMode(env), testTo: testAddress(env) || me.email, killed: env.VMI_EMAIL_ENABLED === 'false', setBy: env.VMI_MAIL_STATE?.by || '', setAt: env.VMI_MAIL_STATE?.at || '', from: env.VMI_FROM || 'Sungrown VMI Team <vmi@sungrown.com>', admin: roles.includes('lead'), canConnect: env.RETURNS_MODE !== 'preview' && /^[a-f0-9]{64}$/.test(env.RETURNS_MAIL_KEY || '')});
    if (path === 'mail/test' && req.method === 'POST') {
      if (!roles.includes('lead')) fail('Only Admins can test the VMI sender.', 403);
      if (env.RETURNS_MODE === 'preview') fail('Testing only works on the live site.', 403);
      try {
        const r = await sendMail(env, {to: [me.email], cc: [], subject: 'Sungrown VMI · sender test', text: `This is a test from the VMI tool. Proposals and reminders will come from ${env.VMI_FROM || 'Sungrown VMI Team <vmi@sungrown.com>'}, and replies go to ${env.VMI_REPLY_TO || 'vmi@sungrown.com'}. No order was changed.`, messageId: (await sha('vmi-test|' + me.email + '|' + Date.now())).slice(0, 32)});
        return json({ok: true, id: r.id, to: me.email});
      } catch (e) { fail(e.message || 'The test email did not send.', 502); }
    }
    // Cancelled orders still open in Cultivera, from any recent week (they're easy to miss once the week moves on).
    if (path === 'cultivera/cancels' && req.method === 'GET') {
      const {results} = await q(env, "SELECT * FROM vmi_orders WHERE week>=? AND status IN ('cancelled','skipped','no-response')", addDays(weekOf(), -56)).all();
      return json({orders: results.map(r => staffView({id: r.id, week: r.week, store: r.store, status: r.status, ...JSON.parse(r.data), _updated: r.updated})).filter(o => o.po && !o.cultCancelled).sort((a, b) => a.week.localeCompare(b.week) || a.store.localeCompare(b.store))});
    }
    if (path === 'groups' && req.method === 'GET') { const w = weekOf(url.searchParams.get('w')), stats = {}, gs = await weekGroups(env, w, stats); return json({week: w, ...stats, groups: gs.map(g => ({key: g.key, name: g.name, buyers: g.buyers, buyerName: g.buyerName, orders: g.orders.map(groupRow)}))}); }
    if (path === 'group/send' && req.method === 'POST') { const b = await body(); await guardWeek(env, weekOf(b.week)); return json(await sendGroup(env, url, me, b)); }
    if (path === 'contacts' && req.method === 'GET') return json(await contactStatus(env));
    if (path === 'contacts/sync' && req.method === 'POST') return json(await syncContacts(env, me, await body()));
    if ((path === 'plan/preview' || path === 'plan/import') && req.method === 'POST') return json(await importPlan(env, me, await body(), path === 'plan/import'));

    if (path === 'account' && req.method === 'POST') {
      const b = await body(); const store = clean(b.store, 160); if (!store) fail('Choose a store.');
      const data = {buyerName: clean(b.buyerName, 120), buyers: addresses(b.buyers), cc: addresses(b.cc), rep: clean(b.rep, 120), auto: !!b.auto, pauseUntil: /^\d{4}-\d{2}-\d{2}$/.test(b.pauseUntil || '') ? b.pauseUntil : '', rules: clean(b.rules, 2000), updatedBy: me.name};
      await q(env, 'INSERT INTO vmi_accounts(store,data,updated) VALUES(?,?,?) ON CONFLICT(store) DO UPDATE SET data=excluded.data,updated=excluded.updated', store, JSON.stringify(data), now()).run();
      // carry contact changes onto this store's open orders
      for (const r of (await q(env, "SELECT id FROM vmi_orders WHERE store=? AND status IN ('assigned','ready')", store).all()).results) { const o = await load(env, r.id); Object.assign(o, {buyerName: data.buyerName, buyers: data.buyers, cc: data.cc, rules: data.rules, auto: data.auto, rep: data.rep || o.rep}); await save(env, o); }
      return json({ok: true, account: data});
    }

    const m = path.match(/^order\/([0-9a-f-]{36})(?:\/([a-z-]+))?$/);
    if (!m) fail('Not found.', 404);
    let o = await withContact(env, await load(env, m[1])); const action = m[2] || '';
    if (req.method !== 'GET' && !['comment', 'keyed', 'confirmed', 'cultcancel', 'reinstated'].includes(action)) await guardWeek(env, o.week);
    if (!action && req.method === 'GET') {
      const evs = await events(env, o.id);
      return json({order: staffView(o), detail: {rows: applyDecisions(o).rows, summary: summary(o), rules: o.rules || '', events: evs, recLines: o.rec?.lines || [], poLines: o.po?.lines || []}});
    }
    if (req.method !== 'POST') fail('Not found.', 404);
    const b = await body();
    const reply = async () => { const evs = await events(env, o.id); return json({order: staffView(o), detail: {rows: applyDecisions(o).rows, summary: summary(o), rules: o.rules || '', events: evs, recLines: o.rec?.lines || [], poLines: o.po?.lines || []}}); };

    if (action === 'edit') {
      if (b.specialist || b.specialistName) { const was = o.specialist?.name; o.specialist = {email: clean(b.specialist, 254), name: clean(b.specialistName, 120) || clean(b.specialist, 120)}; if (was !== o.specialist.name) await event(env, o.id, me.name, 'staff', 'history', `Reassigned from ${was || 'nobody'} to ${o.specialist.name}`); }
      if (b.rep !== undefined) o.rep = clean(b.rep, 120);
      if (b.note !== undefined) o.note = clean(b.note, 600);
      if (b.buyers !== undefined) { const nb = addresses(b.buyers); if (nb.join() !== (o.buyers || []).join()) o.contact = null; o.buyers = nb; }
      if (b.cc !== undefined) { const nc = addresses(b.cc); if (nc.join() !== (o.cc || []).join()) o.contact = null; o.cc = nc; }
      if (b.buyerName !== undefined) o.buyerName = clean(b.buyerName, 120);
      o = await save(env, o, b.updated); return reply();
    }
    if (action === 'recommendation') {
      const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 600).map(l => ({product: clean(l.product, 240), rec: Math.max(0, Math.round(Number(l.rec) || 0)), upd: Number.isFinite(Number(l.upd)) ? Math.round(Number(l.upd) * 10) / 10 : null, oh: Number.isFinite(Number(l.oh)) ? Math.round(Number(l.oh)) : null, rop: Number.isFinite(Number(l.rop)) ? Number(l.rop) : null, status: clean(l.status, 60)})).filter(l => l.product);
      if (!lines.length) fail('No product rows were found in that file.');
      o.rec = {lines, targetDays: Math.max(1, Math.min(60, Number(b.targetDays) || 14)), asOf: clean(b.asOf, 40), at: now(), by: me.name, file: clean(b.fileName, 160)};
      if (o.status === 'assigned' && o.po) o.status = 'ready';
      o = await save(env, o, b.updated); await event(env, o.id, me.name, 'staff', 'history', `Order Assistant recommendation added (${lines.filter(l => l.rec > 0).length} products)`); return reply();
    }
    if (action === 'po') {
      if (o.approval) fail('This order is already approved. Reopen it before replacing the PO.', 409);
      const bytes = Uint8Array.from(atob(String(b.pdf || '')), c => c.charCodeAt(0));
      if (bytes.length < 200 || bytes.length > 1800000) fail('Upload the Cultivera PO as a PDF under 1.8 MB.');
      let po; try { po = await parsePO(bytes); } catch (e) { fail(e.message || 'That PDF could not be read.'); }
      const fileId = uid(); const name = clean(b.fileName, 160) || `PO-${po.orderNo}.pdf`;
      await q(env, 'INSERT INTO vmi_files VALUES(?,?,?,?,?)', fileId, o.id, name, String(b.pdf), now()).run();
      if (o.po?.fileId) await q(env, 'DELETE FROM vmi_files WHERE id=?', o.po.fileId).run();
      o.po = {...po, fileId, fileName: name, at: now(), by: me.name};
      o.decisions = {};
      if (['assigned', 'ready'].includes(o.status)) o.status = 'ready';
      const key = o.store.toLowerCase().split(/\s+-\s+/)[0].split(/\s+/).filter(w => w.length > 3);
      const warn = po.store && key.length && !key.some(w => po.store.toLowerCase().includes(w)) ? `This PO is addressed to "${po.store}". Check it belongs to ${o.store}.` : '';
      o = await save(env, o, b.updated); await event(env, o.id, me.name, 'staff', 'history', `Cultivera PO #${po.orderNo} attached: ${po.units} units, ${money(po.total)}`);
      const res = await reply(); const data = await res.json(); return json({...data, warning: warn});
    }
    if (action === 'compose' || action === 'send') {
      if (!o.po) fail('Upload the Cultivera PO first, so the buyer sees the real order.');
      if (action === 'send' && o.sent && !b.resend) fail('This proposal was already sent. Use Resend to issue a new link.', 409);
      const tok = linkToken(); const base = (env.VMI_PUBLIC_ORIGIN || url.origin).replace(/\/$/, '');
      const link = `${base}/vmi/order/#${tok}`; const mail = proposalEmail(o, action === 'compose' ? `${base}/vmi/order/#…` : link, o.specialist?.name || me.name);
      const file = o.po.fileId ? await q(env, 'SELECT name,data FROM vmi_files WHERE id=?', o.po.fileId).first() : null;
      if (action === 'compose') return json({to: o.buyers || [], cc: [...(o.cc || [])], subject: mail.subject, text: mail.text, html: mail.html, attachment: file?.name || '', email: emailEnabled(env)});
      if (mailTest(env) && b.manual !== true) {
        const peek = proposalEmail(o, `${base}/vmi/order/#staff=${o.id}`, o.specialist?.name || me.name);
        await sendMail(env, {to: o.buyers, cc: o.cc, subject: peek.subject, text: peek.text, html: peek.html, attachments: file ? [{name: file.name, base64: file.data}] : [], messageId: (await sha(o.id + '|test|' + Date.now())).slice(0, 32)});
        await event(env, o.id, me.name, 'staff', 'history', `Test email sent to ${testAddress(env)} (live, it would go to ${addresses(o.buyers).join(', ') || 'no buyer email'}). Nothing was sent to the store and the order did not change.`);
        const data = await (await reply()).json(); return json({...data, test: true, emailed: true, to: testAddress(env)});
      }
      const message = {to: o.buyers, cc: o.cc, subject: mail.subject, text: mail.text, html: mail.html, attachments: file ? [{name: file.name, base64: file.data}] : [], messageId: (await sha(o.id + '|proposal|' + Date.now())).slice(0, 32)};
      // manual: the specialist sends it from their own Gmail; we create the link and hand back the email to paste.
      const manual = b.manual === true || !emailEnabled(env);
      let result = {sent: false};
      if (!manual) { if (!addresses(o.buyers).length) fail('This store has no buyer email on file. Add one under Accounts, or use Send it myself.'); result = await sendMail(env, message); }
      await q(env, 'UPDATE vmi_orders SET link_hash=? WHERE id=?', await sha(tok), o.id).run(); await dropLinks(env, 'order', o.id);
      o = await withContact(env, await load(env, o.id));
      o.groupId = null; // sent on its own from now on
      o.sent = {at: now(), by: me.name, email: result.sent ? 'emailed' : 'sent manually', manual: !result.sent, resend: !!b.resend}; o.linkExpires = new Date(Date.now() + LINK_DAYS * DAY).toISOString();
      if (o.auto) { o.status = 'approved'; o.approval = {at: now(), as: 'As-is', by: 'Auto-approved'}; o.keyed = {at: now(), by: 'Nothing to input (approved as proposed)'}; } else if (['assigned', 'ready', 'sent', 'viewed'].includes(o.status)) o.status = 'sent';
      o = await save(env, o); await event(env, o.id, me.name, 'staff', 'history', result.sent ? `Proposal emailed to ${addresses(o.buyers).join(', ')}` : `Proposal ${b.resend ? 'resent' : 'sent'} manually by ${me.name} (new buyer link created)`);
      const res = await reply(); const data = await res.json();
      const draft = result.sent ? null : {to: addresses(o.buyers), cc: addresses(o.cc || []), subject: mail.subject, text: mail.text, html: mail.html, attachment: file ? {name: file.name, base64: file.data} : null};
      return json({...data, link, emailed: !!result.sent, draft});
    }
    if (action === 'comment') { const text = clean(b.text, 2000); if (!text) fail('Write a comment first.'); await event(env, o.id, me.name, 'staff', 'comment', text); return reply(); }
    if (action === 'clearpo') {
      // Take an uploaded PO off the order (a test file, the wrong store's PO). If it was already sent, the buyer's link stops working.
      if (o.approval) fail('This order is already approved. Reopen it before clearing the PO.', 409);
      if (!o.po) fail('There is no PO on this order.');
      const was = o.po.file || 'the PO', wasSent = !!o.sent;
      if (o.po.fileId) await q(env, 'DELETE FROM vmi_files WHERE id=?', o.po.fileId).run();
      o.po = null; o.decisions = {}; o.sent = null; o.groupId = null; o.viewed = null; if (stageOf(o) !== 'cancelled') o.status = 'assigned';
      o = await save(env, o, b.updated);
      if (wasSent) { await q(env, 'UPDATE vmi_orders SET link_hash=NULL WHERE id=?', o.id).run(); await dropLinks(env, 'order', o.id); }
      await event(env, o.id, me.name, 'staff', 'history', `Cleared the PO (${was})${wasSent ? '; the buyer link sent earlier no longer works' : ''}`);
      return reply();
    }
    // A cancelled order whose PO was built in Cultivera still has to be cancelled there by hand.
    if (action === 'reinstated') { o.reinstate = null; o = await save(env, o, b.updated); await event(env, o.id, me.name, 'staff', 'history', 'Reinstated in Cultivera'); return reply(); }
    if (action === 'cultcancel') { if (stageOf(o) !== 'cancelled' || !o.po) fail('Only cancelled orders with a Cultivera PO need this.'); o.cultCancelled = {at: now(), by: me.name}; o = await save(env, o, b.updated); await event(env, o.id, me.name, 'staff', 'history', `Cancelled in Cultivera${o.po.orderNo ? ' (#' + o.po.orderNo + ')' : ''}`); return reply(); }
    if (action === 'confirmed') { if (!o.keyed) fail('Input the approval or edits into Cultivera first.'); o.confirmed = {at: now(), by: me.name}; o = await save(env, o, b.updated); await event(env, o.id, me.name, 'staff', 'history', 'Marked approved on Cultivera'); return reply(); }
    if (action === 'keyed') { if (!o.approval) fail('The buyer has not approved yet.'); o.keyed = {at: now(), by: me.name}; o = await save(env, o, b.updated); await event(env, o.id, me.name, 'staff', 'history', 'Approval / edits input to Cultivera'); return reply(); }
    if (action === 'status') {
      const to = String(b.to || ''); const reason = clean(b.reason, 300);
      if (to === 'cancelled') cancelOrder(o, b.code || 'other', b.note ?? reason, me.name);
      else if (to === 'skipped') cancelOrder(o, 'no-need', reason, me.name);
      else if (to === 'no-response') cancelOrder(o, 'no-response', '', me.name);
      else if (to === 'approved') { const a = applyDecisions(o); o.approval = {at: now(), as: a.changed.length ? 'With edits' : 'As-is', by: me.name + ' (for buyer)', units: a.units, total: a.total}; o.status = 'approved'; if (!a.changed.length) o.keyed = {at: now(), by: 'Nothing to input (approved as proposed)'}; }
      else if (to === 'reopen') { if (o.cultCancelled) o.reinstate = {at: now(), by: me.name, cancelledAt: o.cultCancelled.at}; o.cultCancelled = null; o.approval = null; o.skip = null; o.keyed = null; o.confirmed = null; o.status = o.sent ? 'sent' : o.po ? 'ready' : 'assigned'; }
      else fail('Unknown status.');
      o = await save(env, o, b.updated); await event(env, o.id, me.name, 'staff', 'history', `Status: ${to}${reason ? ' (' + reason + ')' : ''}`); return reply();
    }
    if (action === 'remove') { if (o.sent) fail('This proposal was already sent. Cancel it instead.', 409); await q(env, 'DELETE FROM vmi_orders WHERE id=?', o.id).run(); await q(env, 'DELETE FROM vmi_files WHERE order_id=?', o.id).run(); return json({removed: true}); }
    fail('Not found.', 404);
  } catch (e) {
    if (!e.status) console.error('VMI unexpected error', e);
    return json({error: e.status ? e.message : 'Something went wrong. Try again.'}, e.status || 500);
  }
}

/* ---------- reminders (staff) ---------- */
async function reminders(env, url, s, b) {
  const kind = b.kind === 'thu' ? 'thu' : 'wed'; const week = weekOf(b.week); const dry = !!b.preview; const who = s.name || s.email;
  const {results} = await q(env, "SELECT * FROM vmi_orders WHERE week=? AND status IN ('sent','viewed')", week).all();
  const orders = results.map(r => ({id: r.id, week: r.week, store: r.store, status: r.status, ...JSON.parse(r.data), _updated: r.updated})).filter(o => !(o.reminders || []).some(x => x.kind === kind));
  const base = (env.VMI_PUBLIC_ORIGIN || url.origin).replace(/\/$/, '');
  const sample = reminderEmail(orders[0] || {store: '{store}', buyerName: '{buyer}'}, `${base}/vmi/order/#…`, kind);
  if (dry) return {kind, week, count: orders.length, stores: orders.map(o => ({id: o.id, store: o.store, status: o.status, total: o.po?.total ?? null, rep: o.rep, buyers: o.buyers || []})), sample: {subject: sample.subject, text: sample.text}, email: emailEnabled(env)};
  if (mailTest(env)) {
    const sent = [], failed = [];
    for (let o of orders.slice(0, 3)) {
      try { o = await withContact(env, o); const mail = reminderEmail(o, `${base}/vmi/order/#staff=${o.id}`, kind); await sendMail(env, {to: o.buyers, cc: [], subject: mail.subject, text: mail.text, html: mail.html, messageId: (await sha(o.id + '|remtest|' + Date.now())).slice(0, 32)}); sent.push(o.store); }
      catch (e) { failed.push({store: o.store, error: e.message}); }
    }
    return {kind, week, sent: [], failed, test: true, samples: sent, of: orders.length, to: testAddress(env), email: true};
  }
  const done = [], failed = [];
  // Locations sent together get one reminder with the shared link, not one email per store.
  const byGroup = new Map();
  for (const o of orders) if (o.groupId) { if (!byGroup.has(o.groupId)) byGroup.set(o.groupId, []); byGroup.get(o.groupId).push(o); }
  for (const [gid, os] of byGroup) {
    const g = await q(env, 'SELECT * FROM vmi_groups WHERE id=?', gid).first();
    if (!g) { byGroup.delete(gid); continue; }
    try {
      const open = []; for (const x of os) open.push(await withContact(env, x));
      if (!addresses(open[0].buyers).length) throw Error('No buyer email on file');
      const tok = linkToken(), mail = groupReminderEmail({name: g.name, buyerName: open.find(x => x.buyerName)?.buyerName || ''}, open, `${base}/vmi/order/#g${tok}`, kind);
      let result = {sent: false};
      if (emailEnabled(env)) result = await sendMail(env, {to: open[0].buyers, cc: [], subject: mail.subject, text: mail.text, html: mail.html, messageId: (await sha(gid + '|' + kind + '|' + week)).slice(0, 32)});
      await addLink(env, 'group', gid, tok); await q(env, 'UPDATE vmi_groups SET data=?,updated=? WHERE id=?', JSON.stringify({...JSON.parse(g.data || '{}'), expires: new Date(Date.now() + LINK_DAYS * DAY).toISOString()}), now(), gid).run();
      for (const x of open) {
        const y = await load(env, x.id); y.reminders = [...(y.reminders || []), {kind, at: now(), by: who, email: result.sent ? 'sent' : 'saved (email off)', group: g.name}];
        await save(env, y); await event(env, y.id, who, 'staff', 'history', `${kind === 'wed' ? 'Wednesday late notice' : 'Thursday last call'} ${result.sent ? 'emailed' : 'recorded (email off)'} with the other ${g.name} locations`);
        done.push(y.store);
      }
    } catch (e) { for (const x of os) failed.push({store: x.store, error: e.message}); }
  }
  for (let o of orders) {
    if (o.groupId && byGroup.has(o.groupId)) continue;
    try {
      o = await withContact(env, o);
      if (!addresses(o.buyers).length) throw Error('No buyer email on file');
      const tok = linkToken(); const mail = reminderEmail(o, `${base}/vmi/order/#${tok}`, kind);
      let result = {sent: false};
      if (emailEnabled(env)) result = await sendMail(env, {to: o.buyers, cc: [], subject: mail.subject, text: mail.text, html: mail.html, messageId: (await sha(o.id + '|' + kind + '|' + week)).slice(0, 32)});
      await addLink(env, 'order', o.id, tok);
      o = await load(env, o.id); o.reminders = [...(o.reminders || []), {kind, at: now(), by: who, email: result.sent ? 'sent' : 'saved (email off)'}]; o.linkExpires = new Date(Date.now() + LINK_DAYS * DAY).toISOString();
      await save(env, o); await event(env, o.id, who, 'staff', 'history', `${kind === 'wed' ? 'Wednesday late notice' : 'Thursday last call'} ${result.sent ? 'emailed' : 'recorded (email off)'}`);
      done.push(o.store);
    } catch (e) { failed.push({store: o.store, error: e.message}); }
  }
  return {kind, week, sent: done, failed, email: emailEnabled(env)};
}
