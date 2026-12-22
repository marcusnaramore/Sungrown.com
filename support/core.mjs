// Sungrown customer service board API (/api/support/*), used by /support/team/.
// Replaces the Asana "CSL : Customer Service Log". One owner per ticket moves and closes it;
// everyone signed in can see every ticket, comment and suggest next steps.
// Portal requests (support tiles) and returns become tickets automatically; the old Asana log is imported.
// This repository is public: store names, notes and people live only in D1.
import {staffSession, staffDirectory, rolesOf} from '../returns/core.mjs';

const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow'}});
function fail(message, status = 400) { throw Object.assign(new Error(message), {status}); }
const q = (env, sql, ...args) => env.RETURNS_DB.prepare(sql).bind(...args);
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const clean = (s, n = 2000) => String(s ?? '').trim().slice(0, n);
const slug = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

export const STAGES = ['new', 'progress', 'resolved'];
export const FAMILIES = ['Returns', 'Delivery', 'Product', 'Accounting', 'Order', 'Sales', 'Marketing', 'Other'];
export const PRIORITIES = ['Super-High', 'High', 'Medium', 'Low'];
const MANAGE = ['lead', 'manager'];

export const SCHEMA = `CREATE TABLE IF NOT EXISTS support_tickets(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,source TEXT NOT NULL,source_id TEXT,stage TEXT NOT NULL,family TEXT NOT NULL,store TEXT,created TEXT NOT NULL,closed TEXT,updated TEXT NOT NULL,data TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS support_source ON support_tickets(source,source_id);
CREATE INDEX IF NOT EXISTS support_stage ON support_tickets(stage,closed);
CREATE INDEX IF NOT EXISTS support_store ON support_tickets(store);
CREATE TABLE IF NOT EXISTS support_events(id TEXT PRIMARY KEY,ticket_id TEXT NOT NULL,at TEXT NOT NULL,who TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,data TEXT);
CREATE INDEX IF NOT EXISTS support_events_ticket ON support_events(ticket_id,at)`;
const ready = new WeakSet();
async function ensure(env) {
  if (ready.has(env)) return;
  for (const sql of SCHEMA.split(';').map(s => s.trim()).filter(Boolean)) await q(env, sql).run();
  ready.add(env);
}

/* ---------- records ---------- */
const ref = seq => 'CS-' + (1000 + seq);
function view(r) { const d = JSON.parse(r.data); return {id: r.id, ref: ref(r.seq), source: r.source, sourceId: r.source_id, stage: r.stage, family: r.family, store: r.store || '', created: r.created, closed: r.closed, updated: r.updated, ...d}; }
async function load(env, id) { const r = await q(env, 'SELECT * FROM support_tickets WHERE id=?', id).first(); if (!r || r.stage === 'deleted') fail('Ticket not found. It may have been deleted.', 404); return view(r); }
async function insert(env, t) {
  const {source, sourceId = null, stage = 'new', family = 'Other', store = '', created = now(), closed = null, ...data} = t;
  const id = uid();
  const r = await q(env, 'INSERT OR IGNORE INTO support_tickets(id,source,source_id,stage,family,store,created,closed,updated,data) VALUES(?,?,?,?,?,?,?,?,?,?)', id, source, sourceId, stage, family, store, created, closed, now(), JSON.stringify(data)).run();
  return r.meta.changes ? id : null;
}
async function save(env, t, expected) {
  const {id, ref: _r, source, sourceId: _s, stage, family, store, created, closed, updated, ...data} = t;
  const at = now();
  const r = await q(env, 'UPDATE support_tickets SET stage=?,family=?,store=?,closed=?,data=?,updated=? WHERE id=? AND updated=?', stage, family, store || '', closed || null, JSON.stringify(data), at, id, expected ?? updated).run();
  if (!r.meta.changes) fail('Someone else just changed this ticket. Refresh and try again.', 409);
  return {...t, updated: at};
}
async function event(env, ticketId, who, kind, text, data = null) { await q(env, 'INSERT INTO support_events VALUES(?,?,?,?,?,?,?)', uid(), ticketId, now(), clean(who, 120), kind, clean(text, 4000), data ? JSON.stringify(data) : null).run(); }
const events = async (env, id) => (await q(env, 'SELECT id,at,who,kind,text,data FROM support_events WHERE ticket_id=? ORDER BY at', id).all()).results.map(e => ({...e, data: e.data ? JSON.parse(e.data) : null}));

/* ---------- matching stores ---------- */
async function storeList(env) { try { return (await q(env, 'SELECT key,name,rep FROM stores ORDER BY name').all()).results; } catch { return []; } }
// Titles look like "Kush 21 - Burien: Rejected items 55621" or "Hwy 420 · Silverdale · no CBG". Longest store name found at the start wins.
export function matchStore(title, stores) {
  const t = slug(title); let best = null;
  for (const s of stores) { const n = slug(s.name); if (n.length >= 4 && (t === n || t.startsWith(n + ' ')) && (!best || n.length > slug(best.name).length)) best = s; }
  if (best) return best;
  const first = slug(String(title).split(/\s[-–·:|]\s|:/)[0]);
  const hits = first.length >= 4 ? stores.filter(s => slug(s.name).startsWith(first)) : [];
  return hits.length === 1 ? hits[0] : null;
}
const orderIn = text => (String(text).match(/\b(5\d{4}|7\d{4})\b/) || [])[1] || '';

/* ---------- Asana CSL import ---------- */
const FAMILY_CODE = {A: 'Accounting', D: 'Delivery', M: 'Marketing', O: 'Order', P: 'Product', R: 'Returns', S: 'Sales'};
export function familyOf(issueType, title = '') {
  const m = String(issueType || '').match(/^([A-Z])\s*-\s*/);
  if (m && FAMILY_CODE[m[1]]) return FAMILY_CODE[m[1]];
  if (/return/i.test(issueType) || /\breturn/i.test(title)) return 'Returns';
  return 'Other';
}
export function isoDay(v) {
  const s = String(v || '').trim(); let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if (/^\d{5}(\.\d+)?$/.test(s) && +s > 30000 && +s < 70000) return new Date(Date.UTC(1899, 11, 30) + Math.floor(+s) * 86400000).toISOString().slice(0, 10);
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return '';
}
// Asana notes carry profile links for @mentions; keep the words, drop the noise.
export const tidyNotes = s => String(s || '').replace(/https:\/\/app\.asana\.com\/\S*profile\/\d+/g, '@teammate').replace(/https:\/\/app\.asana\.com\/app\/asana\/-\/get_asset\?asset_id=\d+/g, '[attachment in Asana]').replace(/https:\/\/app\.asana\.com\/0\/\d+\/\d+/g, '[Asana link]').replace(/[ \t]+\n/g, '\n').trim();
function priorityOf(v) { const p = PRIORITIES.find(x => x.toLowerCase() === String(v || '').trim().toLowerCase()); return p || 'Medium'; }
export function asanaTicket(row, stores) {
  const taskId = clean(row['Task ID'], 40); const title = clean(row.Name, 300);
  if (!taskId || !title) return null;
  const created = isoDay(row['Created At']) || isoDay(row['Completed At']) || isoDay(row['Last Modified']) || '2024-01-01';
  const completed = isoDay(row['Completed At']);
  const section = String(row['Section/Column'] || '');
  const stage = completed ? 'resolved' : /progress/i.test(section) ? 'progress' : 'new';
  const st = matchStore(title, stores);
  const notes = tidyNotes(row.Notes);
  const issue = (notes.match(/Issue\s*[-:]\s*([\s\S]*?)(?:\n\s*\n|Resolution|Solution|$)/i) || [])[1];
  const resolution = (notes.match(/(?:Resolution|Solution)\s*[-:]\s*([\s\S]*)$/i) || [])[1];
  return {source: 'asana', sourceId: taskId, stage, family: familyOf(row['Issue Type'], title), store: st ? st.name : '', created: created + 'T17:00:00.000Z', closed: completed ? completed + 'T17:00:00.000Z' : null,
    title, type: clean(row['Issue Type'], 120), priority: priorityOf(row['Priority Status']),
    owner: row['Assignee Email'] ? {email: clean(row['Assignee Email'], 254).toLowerCase(), name: clean(row.Assignee, 120) || clean(row['Assignee Email'], 120)} : null,
    due: isoDay(row['Due Date']), storeKey: st ? st.key : '', storeText: st ? '' : clean(title.split(/\s[-–·:|]\s|:/)[0], 120), order: orderIn(title), rep: st?.rep || '',
    issue: clean(issue || (resolution ? '' : notes), 4000), resolution: clean(resolution, 4000), notes: clean(notes, 8000), tags: clean(row.Tags, 200)};
}
async function importAsana(env, rows, who) {
  if (!Array.isArray(rows) || rows.length > 500) fail('Send up to 500 rows at a time.');
  const stores = await storeList(env); let added = 0, updated = 0, skipped = 0, unmatched = 0;
  for (const row of rows) {
    const t = asanaTicket(row, stores); if (!t) { skipped++; continue; }
    if (!t.store) unmatched++;
    const existing = await q(env, "SELECT * FROM support_tickets WHERE source='asana' AND source_id=?", t.sourceId).first();
    if (!existing) { const id = await insert(env, {...t, imported: {at: now(), by: who}}); if (id) { added++; await event(env, id, 'Asana import', 'created', 'Imported from the Asana CSL log'); } continue; }
    // Re-import refreshes what Asana still owns (stage, dates, notes) but never undoes work done on the board.
    const cur = view(existing);
    if (cur.movedOnBoard) { skipped++; continue; }
    const {source, sourceId, ...rest} = t;
    await save(env, {...cur, ...rest, owner: rest.owner || cur.owner, store: rest.store || cur.store, storeKey: rest.storeKey || cur.storeKey}, existing.updated); updated++;
  }
  return {added, updated, skipped, unmatched};
}

/* ---------- portal requests and returns become tickets ---------- */
const KIND_FAMILY = {delivery: 'Delivery', label: 'Product', billing: 'Accounting', other: 'Other', discuss: 'Sales', slow_sellers: 'Sales', extended_window: 'Sales'};
const KIND_TITLE = {delivery: 'Order or delivery issue', label: 'Labels or packaging', billing: 'Invoice or credit question', other: 'Something else', discuss: 'Wants to talk with their rep', slow_sellers: 'Slow sellers', extended_window: '180-day window request'};
async function syncPortal(env) {
  let reqs = [], claims = [];
  try { reqs = (await q(env, "SELECT r.seq,r.id,r.data FROM rep_requests r LEFT JOIN support_tickets t ON t.source='request' AND t.source_id=r.id WHERE t.id IS NULL ORDER BY r.seq LIMIT 200").all()).results; } catch {}
  for (const r of reqs) {
    const d = JSON.parse(r.data); const kind = d.kind || 'other';
    const id = await insert(env, {source: 'request', sourceId: r.id, stage: 'new', family: KIND_FAMILY[kind] || 'Other', store: d.store || '', created: d.created || now(),
      title: `${d.store || 'Store'}${d.orderNumber ? ' · order ' + d.orderNumber : ''} · ${KIND_TITLE[kind] || 'Request'}`, type: KIND_TITLE[kind] || kind, priority: 'Medium', owner: null,
      storeKey: d.storeKey || '', order: d.orderNumber || '', rep: d.rep || '', issue: d.note || '', resolution: '', contact: {name: d.contact || '', email: d.email || ''}, link: '/admin/returns/?view=requests'});
    if (id) await event(env, id, 'Support page', 'created', `Sent from sungrown.com/support by ${d.contact || 'a buyer'}${d.email ? ' (' + d.email + ')' : ''}`);
  }
  try { claims = (await q(env, 'SELECT c.seq,c.id,c.data FROM claims c ORDER BY c.seq DESC LIMIT 500').all()).results; } catch {}
  for (const c of claims) {
    const d = JSON.parse(c.data), stage = /closed/i.test(d.status || '') ? 'resolved' : d.decision ? 'progress' : 'new';
    const existing = await q(env, "SELECT * FROM support_tickets WHERE source='return' AND source_id=?", c.id).first();
    if (existing && existing.stage === 'deleted') continue;
    if (existing) { const t = view(existing), owner = d.owner ? {email: String(d.owner).toLowerCase(), name: d.ownerName || d.owner} : null, cents = d.decision === 'approved' && Number.isFinite(d.approvedCents) ? d.approvedCents : d.requestedCents; if (existing.stage !== stage || t.returnStatus !== d.status || (t.owner?.email || null) !== (owner?.email || null) || t.resolution !== (d.nextAction || '') || t.cents !== cents) await save(env, {...t, stage, closed: stage === 'resolved' ? (t.closed || now()) : null, returnStatus: d.status, owner, resolution: d.nextAction || '', cents, title: `${d.store || 'Store'} · return SG-${1000 + c.seq}${Number.isFinite(cents) ? ' · $' + (cents / 100).toFixed(2) : ''}`}, existing.updated); continue; }
    const cents = d.decision === 'approved' && Number.isFinite(d.approvedCents) ? d.approvedCents : d.requestedCents;
    const id = await insert(env, {source: 'return', sourceId: c.id, stage, family: 'Returns', store: d.store || '', created: d.created || now(), closed: stage === 'resolved' ? now() : null,
      title: `${d.store || 'Store'} · return SG-${1000 + c.seq}${Number.isFinite(cents) ? ' · $' + (cents / 100).toFixed(2) : ''}`, type: 'Return', cents, priority: d.path === 'large' ? 'High' : 'Medium',
      owner: d.owner ? {email: String(d.owner).toLowerCase(), name: d.ownerName || d.owner} : null, storeKey: d.storeKey || '', rep: d.rep || '', order: '',
      issue: d.issue ? `${d.issue}${d.product ? '\n' + d.product : ''}` : (d.product || ''), resolution: d.nextAction || '', returnStatus: d.status});
    if (id) await event(env, id, 'Returns portal', 'created', 'Return submitted on sungrown.com/returns.');
  }
}

/* ---------- board views ---------- */
const OPEN_RESOLVED_DAYS = 30;
function card(t, counts = {}) {
  return {id: t.id, ref: t.ref, returnStatus: t.returnStatus || '', sourceId: t.source === 'return' ? t.sourceId : undefined, stage: t.stage, family: t.family, store: t.store || t.storeText || '', title: t.title, priority: t.priority, owner: t.owner, due: t.due || '', created: t.created, closed: t.closed, source: t.source, order: t.order || '', comments: counts[t.id]?.comments || 0, suggestions: counts[t.id]?.suggestions || 0};
}
async function counts(env, ids) {
  const out = {}; if (!ids.length) return out;
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const rows = (await q(env, `SELECT ticket_id,kind,COUNT(*) n FROM support_events WHERE ticket_id IN (${part.map(() => '?').join(',')}) AND kind IN ('comment','suggestion') GROUP BY ticket_id,kind`, ...part).all()).results;
    for (const r of rows) { out[r.ticket_id] ||= {}; out[r.ticket_id][r.kind === 'comment' ? 'comments' : 'suggestions'] = r.n; }
  }
  return out;
}

/* ---------- demo data (preview only, fictional) ---------- */
async function demoSeed(env) {
  const have = await q(env, "SELECT COUNT(*) n FROM support_tickets WHERE source='demo'").first(); if (have.n) return;
  const P = {ops: {email: 'fulfillment@demo.example', name: 'Casey · Fulfillment'}, fin: {email: 'finance@demo.example', name: 'Morgan · Finance'}, own: {email: 'owner@demo.example', name: 'Alex · Returns owner'}, rep: {email: 'rep@demo.example', name: 'Sam · Sales rep'}};
  const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const rows = [
    ['new', 'Delivery', 'High', 'Cedar Retail · Demo · order 90123 · 2 cases short on delivery', P.ops, day(1), 'Store reports 2 cases of gummies missing from order 90123.', 'Confirm what shipped, then send the missing cases or credit them on the next invoice.', 'Cedar Retail · Demo'],
    ['new', 'Product', 'High', 'Juniper Retail · Demo · data labels missing CBG', P.ops, day(2), 'COA shows CBG but the barcode labels don’t. 27 units on hand.', 'Mail updated labels to the store.', 'Juniper Retail · Demo'],
    ['new', 'Order', 'Super-High', 'Cascade Retail · Demo · order 90140 · JSON link missing items', P.ops, day(0), 'The store’s JSON link is missing several items.', 'Add the missing items and resend the link.', 'Cascade Retail · Demo'],
    ['progress', 'Product', 'High', 'Cedar Retail · Demo · order 90101 · wrong front labels on 40 units', P.rep, day(3), 'Units arrived with another strain’s front labels.', 'Send 40 correct front labels.', 'Cedar Retail · Demo'],
    ['progress', 'Accounting', 'High', 'Juniper Retail · Demo · approved returns ($1,044.29) · apply credits', P.fin, day(5), 'Q3 returns approved; credits need to be applied.', 'Apply on the next Cultivera invoice and record the order number.', 'Juniper Retail · Demo'],
    ['resolved', 'Order', 'Medium', 'Cascade Retail · Demo · cancel order 90088 during audit', P.ops, day(-6), 'Store under audit; asked to cancel, not reschedule.', 'Order cancelled.', 'Cascade Retail · Demo'],
  ];
  for (const [stage, family, priority, title, owner, due, issue, resolution, store] of rows) {
    const id = await insert(env, {source: 'demo', sourceId: uid(), stage, family, store, closed: stage === 'resolved' ? now() : null, title, type: family, priority, owner, due, storeKey: '', order: orderIn(title), issue, resolution});
    if (id) await event(env, id, 'Preview', 'created', 'Fictional preview ticket');
  }
}

/* ---------- handler ---------- */
export async function handle(req, env) {
  try {
    const url = new URL(req.url), path = url.pathname.replace(/^\/api\/support\/?/, '').replace(/\/$/, '');
    if (!env.RETURNS_DB) fail('Support storage is not configured.', 503);
    if (!['GET', 'HEAD'].includes(req.method)) { if (req.headers.get('origin') !== url.origin) fail('Request origin is not allowed.', 403); if (Number(req.headers.get('content-length') || 0) > 2500000) fail('Upload too large.', 413); }
    const body = async () => { const raw = await req.text(); if (raw.length > 2500000) fail('Upload too large.', 413); try { return JSON.parse(raw || '{}'); } catch { fail('Invalid request.'); } };
    await ensure(env);
    if (path === 'config') return json({mode: env.RETURNS_MODE === 'preview' ? 'preview' : 'live', google: !!env.GOOGLE_CLIENT_ID});

    const s = await staffSession(req, env);
    const roles = rolesOf(s);
    const manager = roles.some(r => MANAGE.includes(r));
    const viewOnly = roles.length === 1 && roles[0] === 'view';
    const me = {email: s.email, name: s.name || s.email, roles, csrf: s.csrf, manager, viewOnly, lead: roles.includes('lead')};
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.get('x-csrf-token') !== s.csrf) fail('Your session expired. Refresh and try again.', 403);
    const canMove = t => manager || (t.owner && t.owner.email === me.email) || (!t.owner && !viewOnly);

    if (path === 'me') return json({staff: me, mode: env.RETURNS_MODE === 'preview' ? 'preview' : 'live'});
    if (path === 'demo-seed' && req.method === 'POST') { if (env.RETURNS_MODE !== 'preview') fail('Not found.', 404); await demoSeed(env); return json({ok: true}); }

    if (path === 'board' && req.method === 'GET') {
      await syncPortal(env);
      const since = new Date(Date.now() - OPEN_RESOLVED_DAYS * 86400000).toISOString();
      const rows = (await q(env, "SELECT * FROM support_tickets WHERE stage NOT IN ('resolved','deleted') OR (stage='resolved' AND closed>=?) ORDER BY created DESC LIMIT 600", since).all()).results.map(view);
      const c = await counts(env, rows.map(r => r.id));
      const archived = (await q(env, "SELECT COUNT(*) n FROM support_tickets WHERE stage='resolved' AND (closed IS NULL OR closed<?)", since).first()).n;
      const people = Object.entries(await staffDirectory(env)).map(([email, m]) => ({email, name: m.name || email, roles: rolesOf(m)})).filter(p => !(p.roles.length === 1 && p.roles[0] === 'view'));
      return json({cards: rows.map(t => card(t, c)), archived, people, stores: (await storeList(env)).map(s => ({key: s.key, name: s.name, rep: s.rep}))});
    }
    if (path === 'archive' && req.method === 'GET') {
      const term = clean(url.searchParams.get('q'), 80); const fam = clean(url.searchParams.get('family'), 20);
      const like = '%' + term.replace(/[%_\\]/g, m => '\\' + m) + '%';
      const rows = (await q(env, `SELECT * FROM support_tickets WHERE stage='resolved' ${fam && FAMILIES.includes(fam) ? 'AND family=?' : 'AND ?=?'} AND (store LIKE ? ESCAPE '\\' OR data LIKE ? ESCAPE '\\') ORDER BY COALESCE(closed,created) DESC LIMIT 200`, ...(fam && FAMILIES.includes(fam) ? [fam] : [1, 1]), like, like).all()).results.map(view);
      return json({cards: rows.map(t => card(t))});
    }
    if (path === 'stats' && req.method === 'GET') {
      const byFamily = (await q(env, "SELECT family, COUNT(*) n, SUM(CASE WHEN stage!='resolved' THEN 1 ELSE 0 END) open FROM support_tickets WHERE stage!='deleted' GROUP BY family ORDER BY n DESC").all()).results;
      const byMonth = (await q(env, "SELECT substr(created,1,7) month, COUNT(*) n FROM support_tickets WHERE stage!='deleted' GROUP BY month ORDER BY month DESC LIMIT 18").all()).results.reverse();
      const topStores = (await q(env, "SELECT store, COUNT(*) n FROM support_tickets WHERE store!='' AND stage!='deleted' GROUP BY store ORDER BY n DESC LIMIT 12").all()).results;
      const days = (await q(env, "SELECT AVG(julianday(closed)-julianday(created)) d FROM support_tickets WHERE closed IS NOT NULL AND stage!='deleted' AND created>=?", new Date(Date.now() - 90 * 86400000).toISOString()).first()).d;
      return json({byFamily, byMonth, topStores, avgDaysToClose: days == null ? null : Math.round(days * 10) / 10});
    }
    const bySource = path.match(/^by-source\/(return|request)\/([\w-]{1,64})$/);
    if (bySource && req.method === 'GET') { await syncPortal(env); const r = await q(env, 'SELECT id FROM support_tickets WHERE source=? AND source_id=?', bySource[1], bySource[2]).first(); if (!r) fail('No ticket for that return yet.', 404); return json({id: r.id}); }
    const one = path.match(/^tickets\/([0-9a-f-]{36})(?:\/(\w+))?$/);
    if (one && req.method === 'GET' && !one[2]) {
      const t = await load(env, one[1]);
      const history = t.store ? (await q(env, "SELECT * FROM support_tickets WHERE store=? AND id!=? AND stage!='deleted' ORDER BY created DESC LIMIT 12", t.store, t.id).all()).results.map(view).map(x => card(x)) : [];
      const total = t.store ? (await q(env, "SELECT COUNT(*) n FROM support_tickets WHERE store=? AND stage!='deleted'", t.store).first()).n : 0;
      return json({ticket: t, events: await events(env, t.id), history, storeTotal: total, canMove: canMove(t)});
    }
    if (path === 'tickets' && req.method === 'POST') {
      if (viewOnly) fail('View-only accounts can comment but not create tickets.', 403);
      const b = await body(); const title = clean(b.title, 300); if (!title) fail('Give the ticket a title.');
      const family = FAMILIES.includes(b.family) ? b.family : 'Other';
      const stores = await storeList(env); const st = stores.find(x => x.key === b.storeKey) || matchStore(b.store || title, stores);
      const owner = b.ownerEmail ? {email: clean(b.ownerEmail, 254).toLowerCase(), name: clean(b.ownerName, 120) || clean(b.ownerEmail, 120)} : {email: me.email, name: me.name};
      const id = await insert(env, {source: 'staff', sourceId: uid(), stage: 'new', family, store: st ? st.name : clean(b.store, 120), title, type: clean(b.type, 120) || family, priority: priorityOf(b.priority), owner, due: isoDay(b.due), storeKey: st?.key || '', order: clean(b.order, 40) || orderIn(title), rep: st?.rep || '', issue: clean(b.issue, 4000), resolution: clean(b.resolution, 4000), createdBy: me.email});
      await event(env, id, me.name, 'created', `${me.name} created this ticket`);
      return json({id}, 201);
    }
    if (one && req.method === 'POST' && one[2]) {
      const b = await body(); let t = await load(env, one[1]); const action = one[2];
      if (action === 'comment') { const text = clean(b.text, 4000); if (!text) fail('Write a comment first.'); await event(env, t.id, me.name, 'comment', text); await save(env, t); }
      else if (action === 'suggest') { const text = clean(b.text, 1000); if (!text) fail('Write the next step first.'); await event(env, t.id, me.name, 'suggestion', text, {state: 'open', by: me.email}); await save(env, t); }
      else if (action === 'delete') {
        // Admins only. Removes test or mistaken tickets. A return or support-page request is deleted with its ticket,
        // so it leaves the payments ledger and reports; the ticket row stays as a hidden marker so imports and syncs don't bring it back.
        if (!me.lead) fail('Only Admins can delete tickets.', 403);
        if (b.confirm !== t.ref) fail('Confirm with the ticket number to delete it.');
        if (t.source === 'return' && t.sourceId) {
          const c = await q(env, 'SELECT seq,data FROM claims WHERE id=?', t.sourceId).first();
          if (c) {
            const d = JSON.parse(c.data);
            if (d.paymentDate || d.creditStatus) fail('This return has a recorded payment or credit, so it can’t be deleted. Ask Finance to reverse it first.', 409);
            await env.RETURNS_DB.batch([
              q(env, 'INSERT INTO events VALUES(?,?,?,?,?,?)', uid(), t.sourceId, me.email, 'deleted', now(), JSON.stringify({ref: 'SG-' + (1000 + c.seq), store: d.store, requestedCents: d.requestedCents ?? null, ticket: t.ref})),
              q(env, 'DELETE FROM claim_links WHERE claim_id=?', t.sourceId),
              q(env, 'DELETE FROM attachments WHERE claim_id=?', t.sourceId),
              q(env, "DELETE FROM outbox WHERE state IN ('pending','failed') AND (claim_id=? OR claim_id=? OR claim_id=?)", t.sourceId, 'team:' + t.sourceId, 'large-return:' + t.sourceId),
              q(env, 'DELETE FROM claims WHERE id=?', t.sourceId),
            ]);
          }
        }
        if (t.source === 'request' && t.sourceId) await q(env, 'DELETE FROM rep_requests WHERE id=?', t.sourceId).run();
        t.stage = 'deleted'; t.movedOnBoard = true; t.deletedBy = me.email; t.deletedAt = now();
        t = await save(env, t); await event(env, t.id, me.name, 'deleted', `${me.name} deleted this ticket`);
      }
      else {
        if (!canMove(t)) fail(`Only ${t.owner?.name || 'the owner'} or a manager can change this ticket. You can comment or suggest a next step.`, 403);
        if (b.version && b.version !== t.updated) fail('Someone else just changed this ticket. Refresh and try again.', 409);
        if (action === 'move') {
          if (!STAGES.includes(b.stage)) fail('Unknown stage.');
          if (t.source === 'return') fail('This ticket follows its return. Use the return actions on the ticket to move it along.');
          const from = t.stage; t.stage = b.stage; t.closed = b.stage === 'resolved' ? now() : null; t.movedOnBoard = true;
          if (!t.owner) t.owner = {email: me.email, name: me.name};
          t = await save(env, t); await event(env, t.id, me.name, 'move', `${me.name} moved this from ${label(from)} to ${label(b.stage)}`);
        } else if (action === 'owner') {
          if (t.source === 'return') fail('Assign a return’s owner with “Assign owner & next step” in the return actions.');
          const email = clean(b.email, 254).toLowerCase(); if (!email) fail('Choose an owner.');
          const people = await staffDirectory(env); const p = people[email];
          t.owner = {email, name: p?.name || clean(b.name, 120) || email}; t.movedOnBoard = true; t = await save(env, t);
          await event(env, t.id, me.name, 'owner', `${me.name} made ${t.owner.name} the owner`);
        } else if (action === 'edit') {
          for (const k of ['title', 'issue', 'resolution', 'order', 'type']) if (k in b) t[k] = clean(b[k], k === 'title' ? 300 : 4000);
          if ('priority' in b) t.priority = priorityOf(b.priority);
          if ('family' in b && FAMILIES.includes(b.family)) t.family = b.family;
          if ('due' in b) t.due = isoDay(b.due);
          if ('storeKey' in b) { const st = (await storeList(env)).find(x => x.key === b.storeKey); if (st) { t.storeKey = st.key; t.store = st.name; t.rep = st.rep || ''; t.storeText = ''; } }
          t.movedOnBoard = true; t = await save(env, t); await event(env, t.id, me.name, 'edit', `${me.name} updated the details`);
        } else if (action === 'decide') {
          const e = await q(env, "SELECT * FROM support_events WHERE id=? AND ticket_id=? AND kind='suggestion'", clean(b.eventId, 40), t.id).first(); if (!e) fail('Suggestion not found.', 404);
          const d = JSON.parse(e.data || '{}'); if (d.state !== 'open') fail('This suggestion was already handled.', 409);
          const accept = b.accept === true; d.state = accept ? 'accepted' : 'dismissed'; d.decidedBy = me.name;
          await q(env, 'UPDATE support_events SET data=? WHERE id=?', JSON.stringify(d), e.id).run();
          if (accept) t.resolution = (t.resolution ? t.resolution + '\n' : '') + '• ' + e.text;
          t = await save(env, t); await event(env, t.id, me.name, accept ? 'accept' : 'dismiss', `${me.name} ${accept ? 'accepted' : 'dismissed'}: ${e.text}`);
        } else fail('Not found.', 404);
      }
      return json({ok: true});
    }
    if (path === 'import/asana' && req.method === 'POST') {
      if (!me.lead) fail('Only Admins can import the Asana log.', 403);
      if (env.RETURNS_MODE === 'preview') fail('The preview never takes real data. Import on sungrown.com after signing in.', 403);
      const b = await body(); return json(await importAsana(env, b.rows, me.email));
    }
    fail('Not found.', 404);
  } catch (e) { return json({error: e.message || 'Something went wrong.'}, e.status || 500); }
}
const label = st => ({new: 'New tickets', progress: 'In progress', resolved: 'Resolved'})[st] || st;
export {importAsana as _importAsana, syncPortal as _syncPortal};
