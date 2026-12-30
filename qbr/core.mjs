// Sungrown QBR API (/api/qbr/*). One short quarterly business review per Preferred Partner.
// Sign-in is the shared staff session. This repository is public: accounts, sales, notes and the quarter's focus live only in D1.
// qbr_docs keys: share/<token> and sharekey/<quarter>/<Sungrown ID> (the buyer's view-only copy); focus/<quarter>   pic/<quarter>/<name>   numbers/<quarter>   qbr/<quarter>/<Sungrown ID>
import {staffSession, rolesOf} from '../returns/core.mjs';
import {bigQuery, norm} from '../performance/auto.mjs';
import {WORK_ROLES, ADMIN_ROLES, CONTACT_ROLES} from '../crm/core.mjs';
import {DEFAULT_FOCUS, PARTS, STATUS, VMI, RESULT, MAX_STEPS, planQuarter, quartersFor, bounds, shiftQuarter, isQuarter, quarterOf} from '../public/qbr/model.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow'}});
function fail(message, status = 400) { throw Object.assign(new Error(message), {status}); }
const q = (env, sql, ...args) => env.RETURNS_DB.prepare(sql).bind(...args);
const today = env => env.QBR_TODAY || new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles'}).format(new Date());
const clean = (s, n) => String(s ?? '').trim().slice(0, n);
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

export const SCHEMA = 'CREATE TABLE IF NOT EXISTS qbr_docs(k TEXT PRIMARY KEY,v TEXT NOT NULL,who TEXT NOT NULL,at TEXT NOT NULL)';
const ready = new WeakSet();
async function ensure(env) { if (ready.has(env.RETURNS_DB)) return; await q(env, SCHEMA).run(); ready.add(env.RETURNS_DB); }
const get = async (env, k) => { const r = await q(env, 'SELECT v,who,at FROM qbr_docs WHERE k=?', k).first(); return r ? {v: JSON.parse(r.v), who: r.who, at: r.at} : null; };
const put = (env, k, v, who, at = new Date().toISOString()) => q(env, 'INSERT INTO qbr_docs VALUES(?,?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v,who=excluded.who,at=excluded.at', k, JSON.stringify(v), who, at).run();
const docsOf = async (env, quarter) => (await q(env, 'SELECT k,v,who,at FROM qbr_docs WHERE k>=? AND k<?', `qbr/${quarter}/`, `qbr/${quarter}0`).all()).results.map(r => ({id: r.k.split('/').slice(2).join('/'), v: JSON.parse(r.v), who: r.who, at: r.at}));

/* ---------- accounts: the CRM store list, with a group's stores rolled into one account ---------- */
const preferred = o => /preferred|key account/i.test(o.segment || '') || /^y/i.test(o.partner || '');
const isVmi = o => /^(yes|auto)$/i.test(String(o.vmiStatus || '').trim());
export async function accounts(env) {
  let rows = []; try { rows = (await q(env, 'SELECT id,name,kind,data FROM crm_orgs ORDER BY name').all()).results; } catch { return []; }
  const orgs = rows.map(r => ({...JSON.parse(r.data), id: r.id, name: r.name, kind: r.kind})).filter(o => !o.closed && !/closed/i.test(o.segment || ''));
  const parents = new Map(orgs.filter(o => o.kind === 'parent').map(o => [norm(o.name), {org: o, members: []}])), out = [];
  for (const o of orgs) if (o.kind !== 'parent') { const p = o.rollsUp && parents.get(norm(o.parentName)); if (p) p.members.push(o); else out.push({org: o, members: [o]}); }
  for (const p of parents.values()) if (p.members.length) out.push(p);
  return out.map(({org, members}) => { const all = [org, ...members]; return {id: org.id, name: org.name, rep: org.rep || [...new Set(members.map(m => m.rep).filter(Boolean))].join(', '), buyer: org.contact || members.find(m => m.contact)?.contact || '', preferred: all.some(preferred), vmi: members.every(m => isVmi(m) || !m.vmiStatus && isVmi(org)), stores: members.length, own: members.map(m => norm(m.name)), names: members.flatMap(m => [m.name, ...(m.aliases || [])]).map(norm).filter(Boolean)}; }).sort((a, b) => a.name.localeCompare(b.name));
}

/* ---------- numbers from BigQuery (Cultivera orders), cancelled and void orders left out ---------- */
const LIVE = "NOT REGEXP_CONTAINS(LOWER(IFNULL(status,'')),'cancel|void')", QTR = "FORMAT_DATE('%YQ%Q',submitted_date)";
const RANGE = '(submitted_date BETWEEN @a AND @b OR submitted_date BETWEEN @c AND @d)';
export const SQL = {
  orders: t => `SELECT client_name, ${QTR}, CAST(ROUND(SUM(grand_total)) AS STRING), CAST(COUNT(DISTINCT order_id) AS STRING), FORMAT_DATE('%F',MAX(submitted_date)) FROM \`${t}.order_summary\` WHERE ${RANGE} AND ${LIVE} GROUP BY 1,2`,
  lines: t => `SELECT client_name, qq, STRING_AGG(CONCAT(b,'|',p,'|',u,'|',r,'|',s),';') FROM (SELECT client_name, ${QTR} qq, REGEXP_REPLACE(IFNULL(product_line,''),r'[|;]',' ') b, REGEXP_REPLACE(IFNULL(sub_product_line,''),r'[|;]',' ') p, CAST(SUM(units) AS STRING) u, CAST(ROUND(SUM(line_total)) AS STRING) r, CAST(COUNT(DISTINCT strain) AS STRING) s FROM \`${t}.order_details\` WHERE ${RANGE} AND ${LIVE} GROUP BY 1,2,3,4) GROUP BY 1,2`,
};
// Sums a group's stores. Orders and units add up; SKUs and strains are averages per store that ordered.
export function combine(list, orders, lines) {
  const owner = new Map(); for (const a of list) for (const n of a.own) owner.set(n, a.id); for (const a of list) for (const n of a.names) if (!owner.has(n)) owner.set(n, a.id);
  const out = {}, at = (id, k) => (out[id] ||= {})[k] ||= {rev: 0, orders: 0, stores: 0, skus: 0, lines: {}}; let asOf = '';
  for (const [n, k, rev, c, d] of orders) { if (d > asOf) asOf = d; const id = owner.get(norm(n)); if (!id) continue; const x = at(id, k); x.rev += +rev || 0; x.orders += +c || 0; x.stores++; }
  for (const [n, k, str] of lines) {
    const id = owner.get(norm(n)); if (!id) continue; const x = at(id, k);
    for (const e of String(str).split(';')) { const [b, p, u, r, s] = e.split('|'); x.skus += +s || 0; for (const l of new Set([b, p])) if (l) { const y = x.lines[l] ||= [0, 0, 0]; y[0] += +u || 0; y[1] += +r || 0; y[2] += +s || 0; } }
  }
  for (const a of Object.values(out)) for (const x of Object.values(a)) { const s = Math.max(1, x.stores); x.skus = Math.round(x.skus / s); for (const y of Object.values(x.lines)) y[2] = Math.round(y[2] / s); }
  return {asOf, by: out};
}
export async function refresh(env, quarter, who, force, query = bigQuery) {
  const have = await get(env, 'numbers/' + quarter), k = quartersFor(quarter); if (have && Date.now() - Date.parse(have.at) < (force ? 6e4 : 12 * 36e5)) return {skipped: 'fresh'};
  const t = `${env.BIGQUERY_PROJECT || 'sungrown'}.${env.BIGQUERY_DATASET || 'sungrown_data'}`; if (!/^[\w.-]+$/.test(t)) fail('Bad BigQuery settings.', 500);
  const args = {a: bounds(k.prior).from, b: bounds(k.last).to, c: bounds(k.year).from, d: bounds(k.year).to}, list = await accounts(env);
  if (!list.length) fail('Load the store list in the CRM first.', 409);
  const orders = await query(env, SQL.orders(t), args), lines = await query(env, SQL.lines(t), args);
  if (!orders.length) fail('No orders came back, so the last numbers were kept.', 502);
  const r = combine(list, orders, lines); await put(env, 'numbers/' + quarter, r, who); return {ok: true, asOf: r.asOf};
}

/* ---------- what gets saved ---------- */
export function cleanDoc(d) {
  if (!d || typeof d !== 'object') fail('Nothing to save.');
  if (!(d.status in STATUS)) fail('Unknown status.'); if (d.vmi && !(d.vmi in VMI)) fail('Unknown VMI answer.'); if (d.date && !isDate(d.date)) fail('Pick a date.');
  const n = (v, what) => { if (v === null || v === undefined || v === '') return null; if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e7) fail(`Enter ${what} as a number.`); return v; };
  if ((d.steps || []).length > MAX_STEPS) fail(`Keep it to ${MAX_STEPS} next steps.`);
  const steps = (d.steps || []).map(s => ({k: PARTS.includes(s.k) || s.k === 'vmi' ? s.k : '', t: clean(s.t, 200), who: clean(s.who, 80), due: isDate(s.due) ? s.due : ''})).filter(s => s.t);
  const last = (d.last || []).slice(0, MAX_STEPS).map(s => ({t: clean(s.t, 200), r: s.r in RESULT ? s.r : ''})).filter(s => s.t);
  const shelf = Object.fromEntries(Object.entries(d.shelf || {}).slice(0, 8).map(([k, v]) => [clean(k, 80), n(v, 'the shelf count')]).filter(([, v]) => v !== null));
  // What the buyer tapped or said during the deck: "<slide id>" holds choices, "<slide id>-<n>" holds words.
  const answers = Object.fromEntries(Object.entries(d.answers || {}).filter(([k]) => PIC.test(k)).slice(0, 30).map(([k, v]) => [k, Array.isArray(v) ? v.slice(0, 8).map(x => clean(x, 80)).filter(Boolean) : clean(v, 1000)]).filter(([, v]) => v.length));
  if (d.status === 'done' && !steps.length) fail('Add at least one next step before marking this QBR done.');
  return {status: d.status, date: d.date || '', buyer: clean(d.buyer, 120), vmi: d.vmi || '', goal: n(d.goal, 'the goal'), shelf, steps, last, answers, feedback: clean(d.feedback, 1000), notes: clean(d.notes, 2000)};
}
const PIC = /^[a-z0-9-]{1,40}$/, PIC_HEAD = /^data:image\/(png|jpeg|webp);base64,/;
// Pictures run to 700 KB of text, so these avoid slow whole-string matching: the site has a small time budget per request.
const isPic = d => typeof d === 'string' && d.length <= 700000 && PIC_HEAD.test(d) && !/[^A-Za-z0-9+/=]/.test(d.slice(d.indexOf(',') + 1));
// The opening deck: slides the buyer sees, a rep-only note per slide, and the questions to ask afterwards.
const KINDS = ['cover', 'text', 'gap', 'shelf', 'pair', 'list', 'numbers', 'lineup', 'web', 'roadmap', 'duo', 'tease', 'poll', 'open', 'heroes'];
const TYPES = ['Sativa', 'Hybrid-Sativa', 'Hybrid', 'Hybrid-Indica', 'Indica'];
export function cleanStory(s) {
  if (!s) return null; if (!Array.isArray(s.slides) || !s.slides.length || s.slides.length > 18) fail('The opening deck needs 1 to 18 slides.');
  // A picture is a name. The picture itself is stored apart from the focus and only signed-in staff can load it.
  const img = v => { if (!v) return ''; if (!PIC.test(v)) fail('Picture names can use lowercase letters, numbers and dashes.'); return v; };
  const strains = l => (Array.isArray(l) ? l : []).slice(0, 12).map(x => [clean(x?.[0], 60), TYPES.includes(x?.[1]) ? x[1] : '']).filter(x => x[0]);
  return {name: clean(s.name, 80), slides: s.slides.map(x => ({kind: KINDS.includes(x.kind) ? x.kind : 'text', id: PIC.test(x.id || '') ? x.id : '', one: !!x.one, ask: clean(x.ask, 160), tag: clean(x.tag, 60), title: clean(x.title, 160), body: clean(x.body, 500), items: (Array.isArray(x.items) ? x.items : []).slice(0, 6).map(i => ({...(['enough', 'short'].includes(i.when) ? {when: i.when} : {}), tag: clean(i.tag, 60), t: clean(i.t, 160), d: clean(i.d, 240), step: clean(i.step, 200), after: clean(i.after, 80), img: img(i.img), ...(i.gems ? {gems: true} : {}), still: img(i.still), alt: clean(i.alt, 160)})).filter(i => i.t), img: img(x.img), still: img(x.still), groups: (Array.isArray(x.groups) ? x.groups : []).slice(0, 2).map(g => ({name: clean(g.name, 40), when: clean(g.when, 60), img: img(g.img), alt: clean(g.alt, 160), core: strains(g.core), rot: strains(g.rot)})), alt: clean(x.alt, 160), fine: clean(x.fine, 240), note: clean(x.note, 900)})),
    questions: (Array.isArray(s.questions) ? s.questions : []).slice(0, 4).map(x => ({t: clean(x.t, 240), note: clean(x.note, 400)})).filter(x => x.t)};
}
export function cleanFocus(f) {
  if (!f || typeof f !== 'object') fail('This isn’t a quarter focus.'); const out = {};
  for (const p of PARTS) { const x = f[p]; if (!x || !clean(x.title, 80)) fail('Each of the three focus areas needs a title.'); const list = (v, m, len) => (Array.isArray(v) ? v : []).map(s => clean(s, len)).filter(Boolean).slice(0, m); out[p] = {title: clean(x.title, 80), lines: list(x.lines, 8, 80), share: Math.max(0, Math.min(100, Number(x.share) || 0)), say: clean(x.say, 400), asks: list(x.asks, 5, 120), ...(p === 'grow' ? {shelf: Math.max(0, Math.min(99, Math.round(Number(x.shelf) || 0)))} : {})}; }
  if (PARTS.reduce((a, p) => a + out[p].share, 0) !== 100) fail('The three shares need to add up to 100%.');
  return {...out, vmi: {say: clean(f.vmi?.say, 400)}, note: clean(f.note, 600), story: cleanStory(f.story)};
}

/* ---------- demo (preview only, fictional) ---------- */
async function demoNumbers(env, quarter) {
  const k = quartersFor(quarter), list = await accounts(env), by = {};
  list.forEach((a, i) => { const mk = f => ({rev: Math.round(9000 * (i + 1) * f), orders: 6 + i, stores: a.stores, skus: 48 + i * 6, lines: {'Elite Cartridge': [Math.round(300 * (i + 1) * f), 3000, 9 + i], 'Cadet Cartridge': [Math.round(260 * (i + 1) * f), 1900, 8 + i], 'Equilibrium Edibles': [60, 300, 2], Drops: [140, 900, 6]}}); by[a.id] = {[k.last]: mk(1), [k.prior]: mk(i % 2 ? 1.1 : 0.9), [k.year]: mk(0.8)}; });
  await put(env, 'numbers/' + quarter, {asOf: today(env), by}, 'demo');
}

/* ---------- the buyer's copy: anyone with the link can view, so it holds only what the slides show ---------- */
const SHARE_DAYS = 60, TOKEN = /^[0-9a-f]{48}$/;
async function sharedBy(env, t) { const r = TOKEN.test(t || '') ? await get(env, 'share/' + t) : null; if (!r || r.v.until < today(env)) fail('This link has expired. Ask your Sungrown rep for a new one.', 404); return r.v; }
async function sharedDeck(env, {q: quarter, id, name}) {
  const f = (await get(env, 'focus/' + quarter))?.v; if (!f?.story) fail('This presentation isn’t available right now.', 404);
  const kept = (await get(env, `qbr/${quarter}/${id}`))?.v.kept, n = (kept?.numbers || (await get(env, 'numbers/' + quarter))?.v.by[id])?.[quartersFor(quarter).last];
  // Strain counts only: no dollars, units, answers, rep notes or question slides.
  return {quarter, name, grow: {lines: f.grow.lines, shelf: f.grow.shelf}, last: n ? {stores: n.stores, lines: Object.fromEntries(f.grow.lines.map(l => [l, [0, 0, n.lines?.[l]?.[2] || 0]]))} : null,
    slides: f.story.slides.filter(s => !['poll', 'open'].includes(s.kind)).map(({note, ask, ...s}) => s)};
}
async function picture(env, quarter, n) {
  if (!PIC.test(n || '')) fail('Not found.', 404); const r = await get(env, `pic/${quarter}/${n}`), m = r && r.v.match(PIC_HEAD); if (!m) fail('Not found.', 404);
  const s = atob(r.v.slice(r.v.indexOf(',') + 1)), bytes = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return new Response(bytes, {headers: {'content-type': 'image/' + m[1], 'cache-control': 'private, max-age=600', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'content-security-policy': "default-src 'none'"}});
}

export async function handle(req, env) {
  try {
    const url = new URL(req.url), path = url.pathname.replace(/^\/api\/qbr\/?/, '').replace(/\/$/, ''), G = req.method === 'GET', P = req.method === 'POST', preview = env.RETURNS_MODE === 'preview';
    if (!env.RETURNS_DB) fail('QBR storage is not configured.', 503);
    if (!['GET', 'HEAD'].includes(req.method)) { if (req.headers.get('origin') !== url.origin) fail('Request origin is not allowed.', 403); if (Number(req.headers.get('content-length') || 0) > (path === 'focus' ? 3000000 : 100000)) fail('Too large.', 413); }
    const max = path === 'focus' ? 3000000 : 100000;
    const body = async () => { const raw = await req.text(); if (raw.length > max) fail('Too large.', 413); try { return JSON.parse(raw || '{}'); } catch { fail('Invalid request.'); } };
    if (path === 'config' && G) return json({mode: preview ? 'preview' : 'live', google: !!env.GOOGLE_CLIENT_ID});
    await ensure(env);
    if (path === 'shared' && G) return json(await sharedDeck(env, await sharedBy(env, url.searchParams.get('k'))));
    if (path === 'shared-pic' && G) { const x = await sharedBy(env, url.searchParams.get('k')), n = url.searchParams.get('n'), d = await sharedDeck(env, x); if (!d.slides.some(s => [s, ...s.items, ...s.groups].some(i => i.img === n || i.still === n))) fail('Not found.', 404); return picture(env, x.q, n); }
    const s = await staffSession(req, env), roles = rolesOf(s), has = l => roles.some(r => l.includes(r)), who = s.name || s.email;
    // Buyer names and call notes: the same people who can see them in the CRM.
    // Marketing sees the QBRs, the deck and the buyer's feedback, but not buyer names or internal notes, as in the CRM.
    const contacts = has(CONTACT_ROLES); if (!contacts && !roles.includes('marketing')) fail('QBRs are for Sales, Marketing, Managers, Admins and VMI specialists.', 403);
    const open = ({notes, buyer, ...d}) => contacts ? {...d, notes, buyer} : d;
    const can = {contacts, edit: has(WORK_ROLES), admin: has(ADMIN_ROLES)}, need = k => { if (!can[k]) fail(k === 'admin' ? 'Only Managers and Admins can do this.' : 'View only: ask an Admin to add you to the Sales Team.', 403); };
    const quarterIn = v => { if (!isQuarter(v)) fail('Unknown quarter.'); return v; }, now = planQuarter(today(env));

    if (path === 'state' && G) {
      const quarter = isQuarter(url.searchParams.get('q')) ? url.searchParams.get('q') : now;
      if (preview && !(await get(env, 'numbers/' + quarter))) await demoNumbers(env, quarter);
      const docs = await docsOf(env, quarter), before = await docsOf(env, shiftQuarter(quarter, -1)), nums = await get(env, 'numbers/' + quarter), focus = await get(env, 'focus/' + quarter);
      const mine = new Set(docs.map(d => d.id)), list = (await accounts(env)).filter(a => a.preferred || mine.has(a.id));
      const first = (await q(env, "SELECT MIN(k) k FROM qbr_docs WHERE k>='qbr/' AND k<'qbr0'").first())?.k?.split('/')[1] || now, quarters = []; for (let x = first < now ? first : now; x <= shiftQuarter(now, 1); x = shiftQuarter(x, 1)) quarters.push(x);
      const shares = can.edit ? Object.fromEntries(((await q(env, 'SELECT k,v FROM qbr_docs WHERE k>=? AND k<?', `sharekey/${quarter}/`, `sharekey/${quarter}0`).all()).results || []).map(x => [x.k.split('/')[2], JSON.parse(x.v)]).filter(x => x[1].until >= today(env))) : {};
      return json({me: {name: who, csrf: s.csrf, can}, today: today(env), quarter, quarters, focus: focus?.v || DEFAULT_FOCUS, focusSet: !!focus, focusVer: focus?.at || null, shares,
        accounts: list.map(({names, own, ...a}) => ({...open(a), numbers: nums?.v.by[a.id] || {}})),
        docs: Object.fromEntries(docs.map(d => [d.id, open(d.v)])), vers: Object.fromEntries(docs.map(d => [d.id, d.at])), prev: Object.fromEntries(before.map(d => [d.id, {goal: d.v.goal, steps: d.v.steps}])), asOf: nums?.v.asOf || '', pulled: nums?.at || ''});
    }
    if (path === 'find' && G) { const t = norm(url.searchParams.get('s')); return json({found: t.length < 2 ? [] : (await accounts(env)).filter(a => norm(a.name).includes(t)).slice(0, 8).map(a => ({id: a.id, name: a.name, rep: a.rep}))}); }
    if (path === 'save' && P) {
      need('edit'); const b = await body(), quarter = quarterIn(b.q), id = clean(b.id, 40), k = `qbr/${quarter}/${id}`;
      if (!(await accounts(env)).some(a => a.id === id)) fail('That account isn’t on the store list.', 404);
      const old = await get(env, k), v = cleanDoc(b.doc); if ((old?.at || null) !== (b.base || null)) fail('Someone else just changed this QBR. Reload to see their version.', 409);
      // A finished QBR keeps the numbers and focus it was run with, so it reads the same next quarter.
      if (v.status === 'done') v.kept = old?.v.kept || {numbers: (await get(env, 'numbers/' + quarter))?.v.by[id] || {}, asOf: (await get(env, 'numbers/' + quarter))?.v.asOf || '', focus: {...((await get(env, 'focus/' + quarter))?.v || DEFAULT_FOCUS), story: null}};
      const at = new Date().toISOString(), r = old ? await q(env, 'UPDATE qbr_docs SET v=?,who=?,at=? WHERE k=? AND at=?', JSON.stringify(v), who, at, k, old.at).run() : await q(env, 'INSERT INTO qbr_docs VALUES(?,?,?,?) ON CONFLICT(k) DO NOTHING', k, JSON.stringify(v), who, at).run();
      if (!r.meta.changes) fail('Someone else just changed this QBR. Reload to see their version.', 409);
      return json({ver: at, doc: v});
    }
    if (path === 'share' && P) {
      need('edit'); const b = await body(), quarter = quarterIn(b.q), a = (await accounts(env)).find(x => x.id === b.id), k = a && `sharekey/${quarter}/${a.id}`; if (!a) fail('That account isn’t on the store list.', 404);
      const old = (await get(env, k))?.v; if (old) for (const x of ['share/' + old.t, k]) await q(env, 'DELETE FROM qbr_docs WHERE k=?', x).run();
      if (b.off) return json({share: null});
      if (!(await get(env, 'focus/' + quarter))?.v.story) fail('Load this quarter’s deck first.');
      const t = old && old.until > today(env) ? old.t : [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join(''), until = new Date(Date.parse(today(env)) + SHARE_DAYS * 864e5).toISOString().slice(0, 10);
      await put(env, 'share/' + t, {q: quarter, id: a.id, name: a.name, until}, who); await put(env, k, {t, until}, who); return json({share: {t, until}});
    }
    if (path === 'focus' && P) { need('admin'); const b = await body(), v = cleanFocus(b.focus), quarter = quarterIn(b.q), pics = Object.entries(b.focus.images || {});
      if (pics.length > 20) fail('Use up to 20 pictures.'); for (const [n, d] of pics) if (!PIC.test(n) || !isPic(d)) fail(`The picture “${clean(n, 40)}” can’t be used. Use a PNG, JPEG or WebP under 500 KB.`);
      for (const [n, d] of pics) await put(env, `pic/${quarter}/${n}`, d, who); await put(env, 'focus/' + quarter, v, who); return json({focus: v}); }
    if (path === 'pic' && G) return picture(env, quarterIn(url.searchParams.get('q')), url.searchParams.get('n'));
    if (path === 'refresh' && P) { need('edit'); const b = await body(); return json(preview ? {skipped: 'preview'} : await refresh(env, quarterIn(b.q), who, !!b.force)); }
    return fail('Not found.', 404);
  } catch (e) {
    if (!e.status) console.error(e);
    return json({error: e.status ? e.message : 'Something went wrong. Please try again.'}, e.status || 500);
  }
}
