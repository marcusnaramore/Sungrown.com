// Sungrown Performance API (/api/performance/*): scorecards, goals, rocks, Level 10s, one-on-ones, quarterlies.
// Sign-in is the shared staff session. This repository is public: every real number, name and goal lives only in D1.
//
// Storage: perf_docs holds the setup file (measures, boards, meetings) and one block of automatic numbers per quarter.
// perf_state holds everything people type, one row per value, so two people can edit at once. perf_history keeps every change.
// Keys:  cell/<first day of week part>/<measure>   goal|prop/<quarter>/<measure>   rock|own|nrock/<quarter>/<rock>
//        name|gone|meas/<measure>  cover/<region>  person|lead/<name>  meet/<id>  item/<id>  txt/<meeting>|<part>|<person>  log/<meeting>|<date>  closed/<quarter>
import {staffSession, staffDirectory, rolesOf} from '../returns/core.mjs';
import {pull} from './auto.mjs';
import {demoSetup} from './demo.mjs';
import {bounds, shiftQuarter, quarterOf, quarterName, isQuarter, isDate, segOf, addDays} from '../public/performance/weeks.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow'}});
function fail(message, status = 400) { throw Object.assign(new Error(message), {status}); }
const q = (env, sql, ...args) => env.RETURNS_DB.prepare(sql).bind(...args);
const uid = () => crypto.randomUUID();
const norm = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
export const today = env => env.PERFORMANCE_TODAY || new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles'}).format(new Date());

export const SCHEMA = `CREATE TABLE IF NOT EXISTS perf_state(k TEXT PRIMARY KEY,v TEXT,who TEXT NOT NULL,at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS perf_state_at ON perf_state(at);
CREATE TABLE IF NOT EXISTS perf_history(id TEXT PRIMARY KEY,k TEXT NOT NULL,old TEXT,v TEXT,who TEXT NOT NULL,at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS perf_history_k ON perf_history(k,at);
CREATE TABLE IF NOT EXISTS perf_docs(k TEXT PRIMARY KEY,v TEXT NOT NULL,who TEXT NOT NULL,at TEXT NOT NULL)`;
const ready = new WeakSet();
async function ensure(env) { if (ready.has(env.RETURNS_DB)) return; await env.RETURNS_DB.batch(SCHEMA.split(';').map(s => env.RETURNS_DB.prepare(s.trim()))); ready.add(env.RETURNS_DB); }

/* ---------- documents ---------- */
const doc = async (env, k) => { const r = await q(env, 'SELECT v,at,who FROM perf_docs WHERE k=?', k).first(); return r ? {v: JSON.parse(r.v), at: r.at, who: r.who} : null; };
const putDoc = (env, k, v, who, at = new Date().toISOString()) => q(env, 'INSERT INTO perf_docs VALUES(?,?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v,who=excluded.who,at=excluded.at', k, JSON.stringify(v), who, at);
const stateRow = async (env, k) => { const r = await q(env, 'SELECT v,at FROM perf_state WHERE k=?', k).first(); return r ? {v: JSON.parse(r.v), at: r.at} : null; };
const prefix = async (env, p) => (await q(env, 'SELECT k,v,at FROM perf_state WHERE k>=? AND k<?', p, p.slice(0, -1) + String.fromCharCode(p.charCodeAt(p.length - 1) + 1)).all()).results.map(r => ({k: r.k, v: JSON.parse(r.v), at: r.at}));

/* ---------- who someone is ---------- */
// Leadership rows, rocks and boards all carry ids starting "LD." (and "X." for their helper rows), so one test covers them.
export const isLead = id => /^(LD|X)\./.test(id);
const boardOf = id => String(id).split('.')[0];

async function context(env, s, setup) {
  const roles = rolesOf(s), admin = roles.includes('lead');
  const [persons, covers, leads, meets] = [await prefix(env, 'person/'), await prefix(env, 'cover/'), await prefix(env, 'lead/'), await prefix(env, 'meet/')];
  const mail = {}; for (const p of persons) mail[p.k.slice(7)] = p.v;
  const people = [...new Set([...(setup.people || []), ...persons.filter(p => p.v !== null).map(p => p.k.slice(7))])].filter(n => mail[n] !== null || !(n in mail));
  const person = people.find(n => mail[n] && norm(mail[n]) === norm(s.email)) || people.find(n => !mail[n] && norm(n) === norm(s.name)) || '';
  const team = admin || roles.some(r => ['rep', 'marketing', 'manager'].includes(r)) && (!roles.includes('manager') || (s.teams || []).some(t => ['sales', 'marketing'].includes(t)));
  const mgr = admin || roles.includes('manager') && (s.teams || []).some(t => ['sales', 'marketing'].includes(t));
  // Two levels: 1 opens the leadership scorecard, Level 10 and quarterly; 2 also shows the rows marked `sec` (cash, labor, profit).
  const level = admin ? 2 : person ? Number(leads.find(l => l.k.slice(5) === person)?.v) || 0 : 0, lead = level > 0, full = level > 1;
  const all = {...setup.measures}; for (const a of await prefix(env, 'meas/')) if (a.v) all[a.k.slice(5)] = a.v;
  const secret = new Set(Object.values(all).filter(m => m.sec).map(m => m.cat)), hidden = m => !m || m.sec || secret.has(m.cat) || (m.r || []).some(x => hidden(all[x]));
  // Anything on the leadership scorecard that isn't known to be open stays hidden, so a removed row can't slip through.
  const seesM = id => !isLead(id) || full || lead && !hidden(all[id]);
  const cover = Object.fromEntries(Object.entries(setup.regions || {}).map(([k, r]) => [k, r.who])); for (const c of covers) if (c.v) cover[c.k.slice(6)] = c.v;
  const boards = [...Object.keys(cover).filter(k => person && cover[k] === person), ...(roles.includes('marketing') ? ['MK', 'TM'] : [])];
  const meetings = {...(setup.meetings || {})}; for (const m of meets) if (m.v) meetings[m.k.slice(5)] = {...m.v}; else delete meetings[m.k.slice(5)];
  const owner = !!person && person === setup.owner;
  const sees = id => {
    if (id === 'Q') return team || people.includes(person) && !!person; if (id === 'LQ') return lead;
    const m = meetings[id]; if (!m) return false;
    if ((m.bs || []).includes('LD')) return lead;
    return m.priv ? owner || !!person && m.who.includes(person) : team || !!person && m.who.includes(person);
  };
  return {email: s.email, name: person || s.name || s.email, person, admin, mgr, lead, full, seesM, team, owner, boards, cover, meetings, people, mail, sees, roles};
}

/* ---------- what someone may read ---------- */
export function readable(c, k, v) {
  const i = k.indexOf('/'), kind = k.slice(0, i), id = k.slice(i + 1);
  const rest = id.slice(id.indexOf('/') + 1);
  if (['cell', 'goal', 'prop'].includes(kind)) return c.seesM(rest);
  if (['rock', 'own', 'nrock'].includes(kind)) return (!isLead(rest) || c.lead) && (!v?.m || c.seesM(v.m));
  if (['name', 'gone', 'meas'].includes(kind)) return c.seesM(id);
  if (kind === 'item') return !!v && !v.gone && (v.m || []).some(c.sees);
  if (kind === 'txt' || kind === 'log') return c.sees(id.split('|')[0]);
  if (kind === 'meet') return c.sees(id);
  if (kind === 'person' || kind === 'lead') return c.admin;
  return ['cover', 'closed'].includes(kind);
}
const shown = (c, k, v) => k.startsWith('item/') && v ? {...v, m: v.m.filter(c.sees)} : v;

export function setupFor(c, s) {
  const ok = c.seesM, pick = o => Object.fromEntries(Object.entries(o || {}).filter(([k]) => ok(k))), byQ = o => Object.fromEntries(Object.entries(o || {}).map(([k, x]) => [k, pick(x)]));
  const boards = Object.fromEntries(Object.entries(s.boards).filter(([k]) => k !== 'LD' || c.lead).map(([k, b]) => [k, {...b, ids: b.ids.filter(ok)}]));
  const quarterlies = Object.fromEntries(Object.entries(s.quarterlies || {}).filter(([k]) => c.sees(k)));
  return {quarter: s.quarter, owner: s.owner, regions: s.regions, groups: s.groups, boards, order: (s.order || Object.keys(boards)).filter(k => boards[k]), cats: Object.fromEntries(Object.entries(s.cats || {}).filter(([k]) => c.lead || !k.startsWith('LD'))),
    measures: pick(s.measures), goals: byQ(s.goals), prev: byQ(s.prev), rocks: Object.fromEntries(Object.entries(s.rocks || {}).map(([k, l]) => [k, l.filter(r => (c.lead || !isLead(r.id)) && (!r.m || ok(r.m)))])), goalRows: s.goalRows,
    meetings: Object.fromEntries(Object.entries(c.meetings).filter(([k]) => c.sees(k))), quarterlies};
}

/* ---------- what someone may change ---------- */
const text = (v, n, what) => { if (typeof v !== 'string' || v.length > n) fail(`${what} is too long.`); return v; };
const number = v => { if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1e12)) fail('Enter a number.'); return v; };
const NO = m => fail(m, 403);

// Returns the value to store, or throws. old = the stored value (null if none).
async function check(env, c, setup, k, v, old, added) {
  const i = k.indexOf('/'), kind = k.slice(0, i), id = k.slice(i + 1);
  if (i < 1 || k.length > 300) fail('Unknown change.');
  const measure = m => { const x = setup.measures[m] || added[m]; if (!x) fail('That measure no longer exists.', 404); return x; };
  const rules = m => { if (isLead(m)) { if (!c.lead || !c.full && (setup.measures[m] || added[m]) && !c.seesM(m)) NO('This is for leadership only.'); return {mgr: c.full, edit: true}; } return {mgr: c.mgr, edit: c.mgr || c.boards.includes(boardOf(m))}; };
  const open = async quarter => { if (!isQuarter(quarter)) fail('Unknown quarter.'); if ((await stateRow(env, 'closed/' + quarter))?.v) NO(`${quarterName(quarter)} is closed, so its numbers are locked. A manager can reopen it.`); };
  const manager = m => { if (!m) NO('Only managers can change this.'); };
  const [a, ...r] = id.split('/'), rest = r.join('/');

  if (kind === 'cell') {
    if (!isDate(a) || segOf(a) !== a) fail('Unknown week.'); const m = measure(rest), p = rules(rest);
    if (m.r) fail('This row is calculated from other rows.');
    if (!m.t) manager(p.mgr); else if (!p.edit) NO('You can only enter numbers on your own scorecard.');
    await open(quarterOf(a)); return number(v);
  }
  if (kind === 'goal') { measure(rest); manager(rules(rest).mgr); await open(a); return number(v); }
  if (kind === 'prop') {
    measure(rest); await open(a); const p = rules(rest); if (!v || !['sent', 'ok', 'back'].includes(v.s)) fail('Unknown status.'); const n = number(v.v); if (!(n > 0)) fail('Enter a goal above zero.');
    if (!p.mgr) { if (!p.edit) NO('You can only submit goals for your own scorecard.'); if (v.s !== 'sent') NO('A manager approves goals.'); if (old?.s === 'ok') NO('This goal is approved. Ask a manager to reopen it.'); }
    return {v: n, s: v.s, by: v.s === 'sent' ? c.name : old?.by || c.name, ...(v.s === 'ok' ? {ok: c.name} : {})};
  }
  if (kind === 'nrock') {
    await open(a); const p = rules(rest); if (v === null) { if (!p.mgr && !(old?.o === c.person && old?.s !== 'ok')) NO('Only a manager can remove this rock.'); return null; }
    if (!v || typeof v !== 'object' || !['sent', 'ok'].includes(v.s)) fail('Unknown status.'); if (boardOf(rest) !== v.b || !setup.boards[v.b]) fail('Unknown scorecard.'); if (v.m) { measure(v.m); if (!c.seesM(v.m)) NO('This is for leadership only.'); } if (v.m && isLead(v.m) && !isLead(rest)) NO('This is for leadership only.');
    if (!p.mgr) { if (!c.person || v.o !== c.person || old && old.o !== c.person) NO('You can only add rocks for yourself.'); if (v.s !== 'sent') NO('A manager approves rocks.'); if (old?.s === 'ok') NO('This rock is approved. Ask a manager to change it.'); }
    if (!text(v.n, 300, 'The rock').trim()) fail('Name the rock.'); if (v.t != null && !(number(v.t) > 0)) fail('Enter a target above zero.');
    return {b: v.b, o: text(v.o, 80, 'The owner'), n: v.n.trim(), ...(v.m ? {m: v.m} : {}), ...(v.t != null ? {t: v.t} : {}), s: v.s, by: old?.by || c.name};
  }
  if (kind === 'rock' || kind === 'own') {
    const p = rules(rest), rk = (setup.rocks?.[a] || []).find(x => x.id === rest) || (await stateRow(env, `nrock/${a}/${rest}`))?.v; if (!rk) fail('That rock no longer exists.', 404); await open(a);
    if (kind === 'own') { manager(p.mgr); return text(v ?? '', 80, 'The owner'); }
    const who = (await stateRow(env, `own/${a}/${rest}`))?.v || rk.o; if (!p.mgr && !p.edit && !(c.person && who === c.person)) NO('You can only update your own rocks.');
    if (rk.t && !rk.m) return number(v); if (!['', 'done', 'no'].includes(v)) fail('Unknown status.'); return v;
  }
  if (kind === 'name') { measure(id); manager(rules(id).mgr); return v === null ? null : text(v, 120, 'The name'); }
  if (kind === 'gone') { measure(id); manager(rules(id).mgr); return v ? 1 : null; }
  if (kind === 'meas') {
    manager(rules(id).mgr); if (setup.measures[id]) fail('That measure already exists.', 409); if (v === null) return null;
    if (!v || v.b !== boardOf(id) || !setup.boards[v.b] || !/^[A-Z]+\.x[\w-]{4,40}$/.test(id)) fail('Unknown scorecard.');
    if (!text(v.n, 120, 'The name').trim() || !text(v.cat, 80, 'The category').trim()) fail('Enter a name and a category.'); if (!['n', '$', '2', '$2'].includes(v.f)) fail('Unknown format.');
    const x = {b: v.b, n: v.n.trim(), cat: v.cat.trim(), f: v.f, src: text(v.src || '', 300, 'The source')}; if (v.last) x.last = 1;
    if (v.r) { if (!Array.isArray(v.r) || v.r.length !== 2) fail('Pick two rows.'); for (const m of v.r) { if (measure(m).r) fail('Pick rows that aren’t calculated themselves.'); if (isLead(m) && !isLead(id)) NO('This is for leadership only.'); } x.r = v.r; } else if (v.a) x.a = text(v.a, 160, 'The number'); else x.t = 1;
    return x;
  }
  if (kind === 'cover') { manager(c.mgr); if (!setup.regions[id]) fail('Unknown region.'); return text(v, 80, 'The name'); }
  if (kind === 'person') { if (!c.admin) NO('Only Admins can do this.'); text(id, 80, 'The name'); return v === null ? null : text(v, 200, 'The email').trim().toLowerCase(); }
  if (kind === 'lead') { if (!c.admin) NO('Only Admins can do this.'); if (![null, 1, 2].includes(v)) fail('Unknown access level.'); return v; }
  if (kind === 'closed') { if (!isQuarter(id)) fail('Unknown quarter.'); manager(c.mgr); if (v && bounds(id).to >= today(env)) fail(`${quarterName(id)} isn't over yet.`); return v ? {by: c.name} : null; }
  if (kind === 'meet') {
    const m = c.meetings[id]; if (m ? !(c.sees(id) && (m.priv || c.mgr)) : !c.mgr) NO('Only managers can add meetings.'); if (['Q', 'LQ'].includes(id) || (m || v)?.bs?.includes('LD')) NO('This meeting can’t be changed here.');
    if (v === null) return null; if (!Array.isArray(v.who) || v.who.length !== 2 || v.who.some(p => !c.people.includes(p)) || v.who[0] === v.who[1]) fail('Pick two people.'); if (!setup.boards[v.bs?.[0]]) fail('Pick a scorecard.');
    if (m && !c.owner && !v.who.includes(c.person)) NO('Only the people in this one-on-one can change it.');
    return {n: v.who.map(p => p.split(' ')[0]).join(' and '), g: 'One-on-ones', who: v.who, when: text(v.when || 'Weekly one-on-one', 80, 'The time'), bs: [v.bs[0]], priv: 1, ro: v.who[0]};
  }
  if (kind === 'item') {
    if (!v || !['h', 'd', 'i'].includes(v.t) || !Array.isArray(v.m)) fail('Unknown item.'); if (old && !old.m.some(c.sees)) NO('This belongs to a meeting you’re not in.');
    const hidden = (old?.m || []).filter(m => !c.sees(m)), asked = [...new Set(v.m)].filter(m => !hidden.includes(m)); if (asked.some(m => !c.sees(m))) NO('This belongs to a meeting you’re not in.'); const m = [...asked, ...hidden]; if (!m.length) fail('Pick a meeting.');
    if (!text(v.n, 600, 'The text').trim()) fail('Write something first.'); if (v.due && !isDate(v.due)) fail('Pick a date.');
    return {t: v.t, n: v.n.trim(), o: text(v.o || '', 80, 'The owner'), due: v.due || '', m, ord: number(Number(v.ord) || 0), ...(v.done ? {done: 1} : {}), ...(v.gone ? {gone: 1} : {}), ...(v.out ? {out: text(v.out, 1000, 'The decision')} : {}), by: old?.by || c.name};
  }
  if (kind === 'txt') { const [m, part, who] = id.split('|'); if (!c.sees(m) || !part || !who) NO('This belongs to a meeting you’re not in.'); return v ? text(v, 1000, 'The text') : null; }
  if (kind === 'log') { const [m, d] = id.split('|'); if (!c.sees(m) || !isDate(d)) NO('This belongs to a meeting you’re not in.'); return {r: text(String(v?.r || ''), 5, 'The rating'), by: c.name}; }
  return fail('Unknown change.');
}

/* ---------- setup file ---------- */
export function validSetup(s) {
  const bad = m => fail('This file can’t be used: ' + m);
  if (!s || s.kind !== 'sungrown-performance-setup' || s.version !== 1) bad('it isn’t a Performance setup file.');
  if (!isQuarter(s.quarter) || !s.measures || !s.boards || !s.regions || !s.meetings) bad('parts are missing.');
  for (const [k, m] of Object.entries(s.measures)) { if (!m.n || !m.f || !(m.a || m.r || m.t)) bad(`measure ${k} is incomplete.`); if (m.r && m.r.some(x => !s.measures[x])) bad(`measure ${k} points at a missing row.`); }
  for (const [k, b] of Object.entries(s.boards)) for (const i of b.ids) if (!s.measures[i]) bad(`scorecard ${k} lists a missing measure (${i}).`);
  return s;
}
async function install(env, me, file) {
  const {auto, cells = {}, items = [], ...setup} = validSetup(file), at = new Date().toISOString(), again = !!(await doc(env, 'setup'));
  // Typed numbers and agenda items only fill gaps, so loading the file again never overwrites anyone's work.
  const st = [putDoc(env, 'setup', setup, me, at)], put = (k, v) => q(env, 'INSERT INTO perf_state VALUES(?,?,?,?) ON CONFLICT(k) DO NOTHING', k, JSON.stringify(v), me, at);
  for (const k in cells) st.push(put('cell/' + k, number(cells[k])));
  if (!again) for (const {id, ...x} of items) st.push(put('item/' + id, x));
  const have = await doc(env, 'auto/' + setup.quarter);
  if (auto?.numbers && (!have || have.v.asOf < auto.asOf)) st.push(putDoc(env, 'auto/' + setup.quarter, auto, me, at));
  for (let i = 0; i < st.length; i += 100) await env.RETURNS_DB.batch(st.slice(i, i + 100));
  return {measures: Object.keys(setup.measures).length, cells: Object.keys(cells).length, again};
}

/* ---------- automatic numbers ---------- */
const HOUR = 36e5;
async function refresh(env, c, setup, quarter, force, puller = pull) {
  const day = today(env); if (!isQuarter(quarter) || bounds(quarter).from >= day) return {skipped: 'not started'};
  if ((await stateRow(env, 'closed/' + quarter))?.v) return {skipped: 'closed'};
  const have = await doc(env, 'auto/' + quarter), tried = await doc(env, 'try/' + quarter);
  if (tried && Date.now() - Date.parse(tried.at) < (force ? 6e4 : HOUR / 2)) return {skipped: 'just checked', error: tried.v.error || ''};
  if (!force && have?.v.pulled && Date.now() - Date.parse(have.v.pulled) < 6 * HOUR) return {skipped: 'fresh'};
  await putDoc(env, 'try/' + quarter, {}, c.name).run();
  try {
    const r = await puller(env, setup, quarter, day), sum = n => Object.entries(n?.rev || {}).filter(([s]) => have && s < addDays(segOf(have.v.asOf), -7) && quarterOf(s) === quarter).reduce((a, [, v]) => a + v, 0), was = sum(have?.v.numbers), is = sum(r.numbers);
    if (was > 0 && is < was * 0.8) throw Object.assign(new Error('The new numbers were far lower than the last ones for the same weeks, so the last ones were kept.'), {status: 502});
    await putDoc(env, 'auto/' + quarter, {asOf: r.asOf, newest: r.newest, numbers: r.numbers, unmatched: r.unmatched, notes: r.notes, pulled: new Date().toISOString()}, 'automatic').run();
    return {ok: true, asOf: r.asOf, notes: r.notes};
  } catch (e) {
    const error = e.status ? e.message : 'The automatic numbers could not be refreshed.'; if (!e.status) console.error(e);
    await putDoc(env, 'try/' + quarter, {error}, c.name).run(); return {error};
  }
}
export {refresh as refreshNumbers};

/* ---------- requests ---------- */
export async function handle(req, env) {
  try {
    const url = new URL(req.url), path = url.pathname.replace(/^\/api\/performance\/?/, '').replace(/\/$/, ''), G = req.method === 'GET', P = req.method === 'POST', preview = env.RETURNS_MODE === 'preview';
    if (!env.RETURNS_DB) fail('Performance storage is not configured.', 503);
    if (!['GET', 'HEAD'].includes(req.method)) { if (req.headers.get('origin') !== url.origin) fail('Request origin is not allowed.', 403); if (Number(req.headers.get('content-length') || 0) > 3000000) fail('Upload too large.', 413); }
    const body = async () => { const raw = await req.text(); if (raw.length > 3000000) fail('Upload too large.', 413); try { return JSON.parse(raw || '{}'); } catch { fail('Invalid request.'); } };
    if (path === 'config' && G) return json({mode: preview ? 'preview' : 'live', google: !!env.GOOGLE_CLIENT_ID});
    await ensure(env);
    const s = await staffSession(req, env), saved = await doc(env, 'setup');
    if (path === 'setup' && P) {
      if (!rolesOf(s).includes('lead')) NO('Only Admins can load the setup file.');
      return json(await install(env, s.name || s.email, preview && url.searchParams.get('demo') ? demoSetup(today(env)) : await body()));
    }
    if (!saved) { if (G && path === 'state') return json({empty: true, me: {name: s.name || s.email, csrf: s.csrf, admin: rolesOf(s).includes('lead')}}); fail('Performance isn’t set up yet.', 409); }
    const setup = saved.v, c = await context(env, s, setup);

    if (path === 'state' && G) {
      const day = today(env), now = quarterOf(day), quarter = isQuarter(url.searchParams.get('q')) ? url.searchParams.get('q') : now, stamp = new Date().toISOString();
      const from = segOf(bounds(shiftQuarter(quarter, -1)).from), to = addDays(bounds(quarter).to, 7);
      const rows = (await q(env, "SELECT k,v,at FROM perf_state WHERE (k<'cell/' OR k>='cell0') OR (k>=? AND k<?)", 'cell/' + from, 'cell/' + to + '~').all()).results.map(r => ({k: r.k, v: JSON.parse(r.v), at: r.at}));
      const state = {}, vers = {}; for (const r of rows) if (readable(c, r.k, r.v)) { vers[r.k] = r.at; if (r.v !== null) state[r.k] = shown(c, r.k, r.v); }
      const auto = await doc(env, 'auto/' + quarter) || await doc(env, 'auto/' + shiftQuarter(quarter, -1)), tried = await doc(env, 'try/' + quarter);
      const mine = setupFor(c, setup), used = new Set([...Object.values(mine.measures), ...Object.entries(state).filter(([k]) => k.startsWith('meas/')).map(([, v]) => v)].map(m => m.a).filter(Boolean));
      const numbers = {}; for (const k in auto?.v.numbers || {}) if (used.has(k) || used.has(k.replace(/:\w$/, ''))) numbers[k] = auto.v.numbers[k];
      const first = setup.quarter, quarters = []; for (let x = first; x <= shiftQuarter(now, 1); x = shiftQuarter(x, 1)) quarters.push(x); if (!quarters.length) quarters.push(first);
      return json({me: {name: c.name, person: c.person, email: c.email, csrf: s.csrf, admin: c.admin, mgr: c.mgr, lead: c.lead, full: c.full, team: c.team, boards: c.boards}, today: day, quarter, quarters, setup: mine, people: c.people, state, vers, stamp,
        auto: auto ? {asOf: auto.v.asOf, pulled: auto.v.pulled || null, numbers, names: c.mgr ? Object.keys(auto.v.numbers).filter(k => /^(brand|prod|sales|first|ub):/.test(k) && !/:[A-Z]$/.test(k)) : [], unmatched: c.mgr ? auto.v.unmatched : [], notes: auto.v.notes || []} : null, autoError: c.mgr ? tried?.v.error || '' : tried?.v.error ? 'The automatic numbers could not be refreshed.' : '',
        directory: c.admin ? Object.entries(await staffDirectory(env)).map(([email, m]) => ({email, name: m.name || email})) : []});
    }
    if (path === 'changes' && G) {   // what changed since the page last looked: reads only the changed rows
      const since = String(url.searchParams.get('since') || ''), stamp = new Date().toISOString(); if (!/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(since)) fail('Unknown time.');
      const rows = (await q(env, 'SELECT k,v,at,who FROM perf_state WHERE at>=? ORDER BY at LIMIT 500', since).all()).results, out = [];
      for (const r of rows) { const v = JSON.parse(r.v); if (r.k.startsWith('item/') && (!v || v.gone)) { if (v && v.m.some(c.sees)) out.push({k: r.k, v: null, at: r.at}); } else if (readable(c, r.k, v)) out.push({k: r.k, v: shown(c, r.k, v), at: r.at}); }
      return json({changes: out, stamp});
    }
    if (path === 'save' && P) {
      const list = (await body()).changes; if (!Array.isArray(list) || !list.length || list.length > 200) fail('Nothing to save.');
      const at = new Date().toISOString(), added = Object.fromEntries((await prefix(env, 'meas/')).filter(r => r.v).map(r => [r.k.slice(5), r.v])), st = [], vers = {}, seen = new Set();
      for (const ch of list) {
        const k = String(ch.k || ''); if (seen.has(k)) fail('The same value was sent twice.'); seen.add(k);
        const row = await q(env, 'SELECT v,at FROM perf_state WHERE k=?', k).first(), old = row ? JSON.parse(row.v) : null, v = await check(env, c, setup, k, ch.v ?? null, old, added);
        if ((row?.at || null) !== (ch.base || null)) fail('Someone else just changed this. The page now shows their version, so check it and try again.', 409);
        if (k.startsWith('meas/') && v) added[k.slice(5)] = v;
        // A row that changed between the check and the write is left alone and reported below.
        st.push(row ? q(env, 'UPDATE perf_state SET v=?,who=?,at=? WHERE k=? AND at=?', JSON.stringify(v), c.name, at, k, row.at) : q(env, 'INSERT INTO perf_state VALUES(?,?,?,?) ON CONFLICT(k) DO NOTHING', k, JSON.stringify(v), c.name, at));
        st.push(q(env, 'INSERT INTO perf_history VALUES(?,?,?,?,?,?)', uid(), k, row?.v ?? null, JSON.stringify(v), c.name, at)); vers[k] = at;
      }
      const done = await env.RETURNS_DB.batch(st); if (done.some((r, i) => i % 2 === 0 && !r.meta.changes)) fail('Someone else just changed this. The page now shows their version, so check it and try again.', 409);
      return json({vers, stamp: at});
    }
    if (path === 'refresh' && P) { const b = await body(); return json(await refresh(env, c, setup, b.q, !!b.force && c.mgr)); }
    if (path === 'history' && G) {   // who changed one number, newest first
      const k = String(url.searchParams.get('k') || ''); if (!/^(cell|goal|prop)\//.test(k) || !readable(c, k, 1)) fail('Not found.', 404);
      return json({history: (await q(env, 'SELECT old,v,who,at FROM perf_history WHERE k=? ORDER BY at DESC LIMIT 10', k).all()).results.map(r => ({old: r.old && JSON.parse(r.old), v: JSON.parse(r.v), who: r.who, at: r.at}))});
    }
    if (path === 'setup' && G) { if (!c.admin) NO('Only Admins can do this.'); return json({...setup, exported: new Date().toISOString()}); }
    return fail('Not found.', 404);
  } catch (e) {
    if (!e.status) console.error(e);
    return json({error: e.status ? e.message : 'Something went wrong. Please try again.'}, e.status || 500);
  }
}
