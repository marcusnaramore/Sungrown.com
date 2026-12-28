import {test} from 'node:test'; import assert from 'node:assert/strict'; import {DatabaseSync} from 'node:sqlite'; import {readFile} from 'node:fs/promises';
import {handle as returns} from '../returns/core.mjs'; import {handle as perf, refreshNumbers, validSetup, setupFor} from '../performance/core.mjs'; import {adapter} from '../returns/dev.mjs'; import {demoSetup} from '../performance/demo.mjs';
import {salesNumbers, storeMap, storesFromSheet, vendorNumbers} from '../performance/auto.mjs';
import {weeksOf, bounds, segOf, segEnd, isoWeek, shiftQuarter, quarterOf, lastSunday, daysBetween, addDays} from '../public/performance/weeks.js';
// Fictional people and numbers only.
const DAY = '2026-12-22';
async function setup({load = true} = {}) {
  const db = new DatabaseSync(':memory:'); for (const f of ['0001_returns', '0002_delivery_receipts', '0003_launch_policy_proposal', '0004_confirm_monthly_cap_and_manual_exceptions', '0005_catalog_trust_credits']) db.exec(await readFile(`migrations/${f}.sql`, 'utf8'));
  const env = {RETURNS_MODE: 'preview', RETURNS_DB: adapter(db), PERFORMANCE_TODAY: DAY}, who = {};
  const login = async role => { if (who[role]) return who[role]; const r = await returns(new Request('http://t/api/returns/demo-login', {method: 'POST', headers: {origin: 'http://t', 'content-type': 'application/json'}, body: JSON.stringify({email: role + '@demo.example'})}), env); return who[role] = {cookie: r.headers.get('set-cookie').split(';')[0], csrf: (await r.json()).staff.csrf}; };
  const call = async (role, path, body, extra = {}) => { const a = role ? await login(role) : {}; const r = await perf(new Request('http://t/api/performance/' + path, body === undefined ? {headers: {cookie: a.cookie || ''}} : {method: 'POST', headers: {cookie: a.cookie || '', origin: 'http://t', 'x-csrf-token': a.csrf || '', ...extra}, body: JSON.stringify(body)}), env); return {status: r.status, ...(await r.json())}; };
  const save = async (role, k, v, base) => { if (base === undefined) base = (await call('lead', 'state')).vers[k] || null; return call(role, 'save', {changes: [{k, v, base}]}); };
  if (load) assert.equal((await call('lead', 'setup?demo=1', {})).status, 200);
  return {env, db, call, save};
}

test('weeks: quarters split the week they share, and every day counts once', () => {
  for (const q of ['2026Q3', '2026Q4', '2027Q1', '2027Q2', '2028Q1']) { const own = weeksOf(q).flatMap(w => w.segs.filter(s => s.own)), b = bounds(q); assert.equal(own.reduce((a, s) => a + daysBetween(s.from, s.to) + 1, 0), b.days); assert.equal(own[0].from, b.from); assert.equal(own.at(-1).to, b.to); own.forEach(s => { assert.equal(segOf(s.to), s.from); assert.equal(segEnd(s.from), s.to); }); }
  const w = weeksOf('2026Q4'); assert.deepEqual([w[0].wk, w.at(-1).wk, w.length], [40, 53, 14]); assert.deepEqual(w[0].segs.map(s => s.from), ['2026-09-28', '2026-10-01']);
  assert.deepEqual(weeksOf('2027Q1')[0].segs.map(s => [s.from, s.own]), [['2026-12-28', false], ['2027-01-01', true]]);
  assert.equal(shiftQuarter('2026Q4', 1), '2027Q1'); assert.equal(shiftQuarter('2026Q1', -1), '2025Q4'); assert.equal(quarterOf('2026-12-31'), '2026Q4'); assert.equal(isoWeek('2027-01-04'), 1); assert.equal(lastSunday('2026-12-27'), '2026-12-20'); assert.equal(lastSunday('2026-12-28'), '2026-12-27');
});

test('automatic numbers: regions, segments, unique stores, split weeks, unmatched accounts', () => {
  const stores = storeMap(storesFromSheet([['Name', 'Territory', 'Segment', 'VMI Partner', 'Growth Account', 'Group / Parent Company', 'Store Name'], ['Alpha', 'North', '1 - Preferred Partner', 'Auto', 'Yes', 'Alpha Group', ''], ['Bravo', 'East', '2 - Partner', '', '', '', 'Bravo Old']]));
  const r = salesNumbers({stores, regions: {N: {territory: 'North'}, E: {territory: 'East'}}, groups: ['Alpha Group'], from: '2026-03-31', asOf: '2026-10-05',
    orders: [['alpha ', '2026-09-30|100|1;2026-10-01|50|2;2026-10-05|10|1'], ['Bravo Old', '2026-10-02|200|1'], ['Mystery', '2026-10-05|5|1']], lines: [['Alpha', '2026-10-01|Brand One|Thing|4|50']], firsts: [['Alpha', 'Thing', '2026-10-01']]}), n = r.numbers;
  assert.deepEqual(n.rev, {'2026-09-28': 100, '2026-10-01': 250, '2026-10-05': 15}); assert.equal(n['rev:N']['2026-10-01'], 50); assert.equal(n['rev:E']['2026-10-01'], 200); assert.equal(n.none['2026-10-05'], 5);
  assert.equal(n.st['2026-10-01'], 2); assert.equal(n.st['w2026-09-28'], 2, 'a store that ordered on both sides counts once for the whole week');
  assert.equal(n['seg:pp']['2026-10-01'], 50); assert.equal(n['seg:pa']['2026-10-01'], 200); assert.equal(n['seg:vmiA']['2026-10-01'], 50); assert.equal(n['grp:Alpha Group']['2026-10-01'], 50); assert.equal(n['brand:Brand One:N']['2026-10-01'], 50); assert.equal(n['first:Thing:N']['2026-10-01'], 1); assert.equal(n.a90['2026-10-05'], 3);
  assert.deepEqual(r.unmatched, [{name: 'Mystery', total: 5}]);
  const v = vendorNumbers([['Store', 'Event date', 'TMA credit', 'Event team', 'Revenue', 'Units', 'Revenue report', 'Data status'], ['A', '10/2/2026', 'Pat', '', '$1,200', '10', '1', 'OK'], ['B', '10/3/2026', 'Pat', '', '', '', '', 'Booking needs review'], ['C', '12/30/2026', 'Pat', '', '', '', '', '']], '2026-10-05');
  assert.deepEqual([v.vd['2026-10-01'], v['vrev:pat']['2026-10-01']], [1, 1200]);
});

test('sign-in and setup: nothing without a session, only Admins load the file, bad files are refused', async () => {
  const {call} = await setup({load: false}); assert.equal((await call(null, 'state')).status, 401); assert.equal((await call('rep', 'state')).empty, true); assert.equal((await call('rep', 'setup', demoSetup(DAY))).status, 403);
  assert.equal((await call('lead', 'setup', {kind: 'other'})).status, 400); assert.throws(() => validSetup({...demoSetup(DAY), boards: {T: {ids: ['T.nope']}}}), /missing measure/); assert.equal((await call('lead', 'setup', demoSetup(DAY))).status, 200);
  assert.equal((await call('lead', 'setup', demoSetup(DAY), {'x-csrf-token': 'wrong'})).status, 403); assert.equal((await call('lead', 'setup', demoSetup(DAY), {origin: 'http://evil'})).status, 403);
});

test('leadership numbers never leave the server for anyone without leadership access', async () => {
  const {call, save} = await setup(); await save('lead', 'nrock/2027Q1/LD.xsecret', {b: 'LD', o: 'Taylor · Leadership', n: 'LEADROCK', s: 'sent'}); await save('lead', 'meas/LD.xpayroll', {b: 'LD', n: 'PAYROLLROW', cat: 'Cash', f: '$'}); await save('lead', 'txt/LL|seg|X', 'LLNOTE'); await save('lead', 'txt/LQ|2026Q4-pb|X', 'LQNOTE');
  assert.match(JSON.stringify(await call('lead', 'state')), /LEADROCK/);
  for (const role of ['rep', 'marketing', 'vmi', 'finance']) for (const path of ['state', 'changes?since=2020-01-01T00:00:00Z']) { const t = JSON.stringify(await call(role, path)); for (const w of ['LD.', 'Cash balance', 'LEADROCK', 'PAYROLLROW', 'LLNOTE', 'LQNOTE', 'Leadership sample issue', 'next year’s budget', 'Leadership Level 10']) assert.ok(!t.includes(w), `${role} ${path} leaks ${w}`); }
  assert.equal((await call('rep', 'history?k=cell/2026-10-05/LD.cash')).status, 404); assert.equal((await save('rep', 'cell/2026-10-05/LD.cash', 1)).status, 403);
  assert.equal((await save('rep', 'lead/Sam · Sales rep', 1)).status, 403); assert.equal((await save('lead', 'lead/Riley · Marketing', 2)).status, 200); assert.ok((await call('marketing', 'state')).setup.boards.LD, 'an Admin can grant it');
});

test('one-on-ones are private to the two people and the owner; shared issues show only where shared', async () => {
  const {call, save} = await setup(); await save('lead', 'item/a1', {t: 'i', n: 'PRIVATE', m: ['o2'], ord: 1}); await save('lead', 'txt/o2|seg|Jamie Fictional', 'GOODNEWS');
  const rep = JSON.stringify(await call('rep', 'state')); assert.ok(!rep.includes('PRIVATE') && !rep.includes('GOODNEWS') && !rep.includes('Jamie and Taylor')); assert.ok(rep.includes('Sam and Taylor'));
  assert.equal((await save('rep', 'item/a1', {t: 'i', n: 'x', m: ['L10'], ord: 1})).status, 403); assert.equal((await save('rep', 'txt/o2|seg|x', 'hi')).status, 403); assert.equal((await save('rep', 'item/a2', {t: 'i', n: 'x', m: ['o2']})).status, 403);
  // s3 sits on the Level 10 and Sam's one-on-one. Marketing sees it without learning about the one-on-one, and editing it keeps it there.
  const mk = (await call('marketing', 'state')).state['item/s3']; assert.deepEqual(mk.m, ['L10']); assert.equal((await save('marketing', 'item/s3', {...mk, n: 'Edited'})).status, 200); assert.deepEqual((await call('lead', 'state')).state['item/s3'].m, ['L10', 'o1']);
  assert.equal((await save('rep', 'item/a3', {t: 'i', n: 'New', o: '', due: '', m: ['L10'], ord: Date.now() / 1000})).status, 200, 'the page’s sort position is accepted');
  assert.equal((await save('rep', 'person/Jamie Fictional', 'rep@demo.example')).status, 403, 'only Admins say who is who');
  const view = await call('vmi', 'state'); assert.deepEqual(Object.keys(view.setup.meetings), []); assert.ok(!Object.keys(view.state).some(k => k.startsWith('item/'))); assert.ok(view.setup.boards.N, 'everyone can see region scorecards');
});

test('typing numbers: own scorecard only; managers may type over automatic numbers; calculated rows never', async () => {
  const {call, save} = await setup(), k = m => 'cell/2026-10-05/' + m;
  assert.equal((await save('rep', k('N.visits'), 9)).status, 200); assert.equal((await save('rep', k('E.visits'), 9)).status, 403); assert.equal((await save('rep', k('N.rev'), 9)).status, 403); assert.equal((await save('lead', k('N.rev'), 9)).status, 200); assert.equal((await save('lead', k('T.aos'), 9)).status, 400); assert.equal((await save('marketing', k('MK.em'), 9)).status, 200); assert.equal((await save('vmi', k('N.visits'), 9)).status, 403);
  assert.equal((await save('rep', k('N.visits'), '9')).status, 400); assert.equal((await save('rep', 'cell/2026-10-06/N.visits', 9)).status, 400, 'not the first day of a week part');
  const s = await call('rep', 'state'); assert.equal(s.state[k('N.visits')], 9); assert.equal((await call('rep', 'history?k=' + k('N.visits'))).history[0].who, 'Sam · Sales rep');
});

test('two people on one value: the second save is refused, not lost silently', async () => {
  const {call} = await setup(), k = 'cell/2026-10-05/N.visits', base = (await call('rep', 'state')).vers[k]; await new Promise(r => setTimeout(r, 3));
  assert.equal((await call('rep', 'save', {changes: [{k, v: 1, base}]})).status, 200); const r = await call('lead', 'save', {changes: [{k, v: 2, base}]}); assert.equal(r.status, 409); assert.match(r.error, /Someone else/); assert.equal((await call('lead', 'state')).state[k], 1);
  const mix = await call('rep', 'save', {changes: [{k: 'txt/L10|seg|Sam · Sales rep', v: 'hello', base: null}, {k: 'cell/2026-10-05/E.visits', v: 1, base: null}]}); assert.equal(mix.status, 403); assert.ok(!(await call('rep', 'state')).state['txt/L10|seg|Sam · Sales rep'], 'all or nothing');
});

test('goals and rocks: reps submit, managers approve, approved ones are fixed', async () => {
  const {save} = await setup(), g = 'prop/2027Q1/N.rev', r = 'nrock/2027Q1/N.xabcde', me = 'Sam · Sales rep';
  assert.equal((await save('rep', g, {v: 500000, s: 'ok'})).status, 403); assert.equal((await save('rep', g, {v: 500000, s: 'sent'})).status, 200); assert.equal((await save('rep', 'prop/2027Q1/E.rev', {v: 5, s: 'sent'})).status, 403); assert.equal((await save('lead', g, {v: 500000, s: 'ok'})).status, 200); assert.equal((await save('rep', g, {v: 1, s: 'sent'})).status, 403); assert.equal((await save('rep', 'goal/2027Q1/N.rev', 1)).status, 403);
  assert.equal((await save('rep', r, {b: 'N', o: me, n: 'Ten doors', t: 10, s: 'ok'})).status, 403); assert.equal((await save('rep', r, {b: 'N', o: 'Jamie Fictional', n: 'x', s: 'sent'})).status, 403); assert.equal((await save('rep', r, {b: 'N', o: me, n: 'Ten doors', t: 10, s: 'sent'})).status, 200); assert.equal((await save('lead', r, {b: 'N', o: me, n: 'Ten doors', t: 10, s: 'ok'})).status, 200); assert.equal((await save('rep', r, null)).status, 403);
  assert.equal((await save('rep', 'rock/2026Q4/N.r2', 7)).status, 200); assert.equal((await save('rep', 'rock/2026Q4/MK.r1', 'done')).status, 403); assert.equal((await save('marketing', 'rock/2026Q4/MK.r1', 'done')).status, 200);
});

test('closing a quarter locks it, and only once it is over', async () => {
  const {env, save} = await setup(); assert.equal((await save('lead', 'closed/2026Q4', 1)).status, 400); env.PERFORMANCE_TODAY = '2027-01-15'; assert.equal((await save('rep', 'closed/2026Q4', 1)).status, 403); assert.equal((await save('lead', 'closed/2026Q4', 1)).status, 200);
  assert.equal((await save('rep', 'cell/2026-10-05/N.visits', 5)).status, 403); assert.equal((await save('lead', 'goal/2026Q4/N.rev', 5)).status, 403); assert.equal((await save('rep', 'rock/2026Q4/N.r2', 9)).status, 403); assert.equal((await save('rep', 'cell/2027-01-01/N.visits', 5)).status, 200);
  assert.equal((await save('lead', 'closed/2026Q4', null)).status, 200); assert.equal((await save('rep', 'cell/2026-10-05/N.visits', 5)).status, 200);
});

test('loading the setup file again keeps what people typed', async () => {
  const {call, save} = await setup(), k = 'cell/2026-10-05/N.visits'; await save('rep', k, 77); await save('lead', 'item/s1', {t: 'h', n: 'Changed', m: ['L10']}); assert.equal((await call('lead', 'setup?demo=1', {})).again, true);
  const s = (await call('lead', 'state')).state; assert.equal(s[k], 77); assert.equal(s['item/s1'].n, 'Changed');
});

test('refresh: saves new numbers, keeps the last ones on trouble, and waits between tries', async () => {
  const {env, call} = await setup(), c = {name: 'x', mgr: true}, s = demoSetup(DAY), clear = () => env.RETURNS_DB.prepare("DELETE FROM perf_docs WHERE k LIKE 'try/%'").bind().run(), good = structuredClone(s.auto); good.numbers.rev['2026-12-14'] = 12345;
  assert.equal((await refreshNumbers(env, c, s, '2026Q4', true, async () => good)).ok, true); assert.equal((await call('rep', 'state')).auto.numbers.rev['2026-12-14'], 12345); assert.match((await refreshNumbers(env, c, s, '2026Q4', true, async () => good)).skipped, /just checked/);
  await clear(); const low = structuredClone(good); for (const k in low.numbers.rev) low.numbers.rev[k] = 1; assert.match((await refreshNumbers(env, c, s, '2026Q4', true, async () => low)).error, /far lower/);
  await clear(); assert.match((await refreshNumbers(env, c, s, '2026Q4', true, async () => { throw Object.assign(new Error('BigQuery is not open'), {status: 502}); })).error, /not open/); const st = await call('rep', 'state'); assert.equal(st.auto.numbers.rev['2026-12-14'], 12345); assert.ok(!/BigQuery/.test(st.autoError), 'only managers see the detail');
});

test('changes feed returns only what changed since, and drops finished items', async () => {
  const {call, save} = await setup(), t = (await call('rep', 'state')).stamp; await new Promise(r => setTimeout(r, 5)); await save('lead', 'item/s2', {t: 'd', n: 'Sample to-do', m: ['L10'], done: 1, gone: 1}); const r = await call('rep', 'changes?since=' + new Date(Date.parse(t) + 1).toISOString()); assert.deepEqual(r.changes.map(c => [c.k, c.v]), [['item/s2', null]]);
});

test('Level 10 access opens the leadership meeting but never cash, labor or profit', async () => {
  const {call, save} = await setup(), who = 'lead/Riley · Marketing', k = m => 'cell/2026-10-05/' + m; assert.equal((await save('lead', who, 5)).status, 400); assert.equal((await save('lead', who, 1)).status, 200);
  await save('lead', 'meas/LD.xpayroll', {b: 'LD', n: 'PAYROLLROW', cat: 'Cash', f: '$'}); await save('lead', 'meas/LD.xratio', {b: 'LD', n: 'RATIOROW', cat: 'Other', f: '2', r: ['LD.cash', 'LD.kg']}); await save('lead', k('LD.xpayroll'), 987654); await save('lead', 'goal/2026Q4/LD.cash', 876543); await save('lead', 'nrock/2027Q1/LD.xrock1', {b: 'LD', o: 'Taylor · Leadership', n: 'CASHROCK', m: 'LD.cash', t: 5, s: 'sent'});
  await save('lead', 'meas/LD.xoldrow', {b: 'LD', n: 'OLDROW', cat: 'Cash', f: '$'}); await save('lead', k('LD.xoldrow'), 765432); await save('lead', 'meas/LD.xoldrow', null);
  const s = await call('marketing', 'state'); assert.ok(s.setup.meetings.LL && s.setup.quarterlies.LQ && s.setup.measures['LD.kg'] && s.state[k('LD.kg')]);
  for (const path of ['state', 'changes?since=2020-01-01T00:00:00Z']) { const t = JSON.stringify(await call('marketing', path)); for (const w of ['LD.cash', 'Cash balance', 'PAYROLLROW', 'RATIOROW', 'CASHROCK', 'OLDROW', '987654', '876543', '765432']) assert.ok(!t.includes(w), `${path} leaks ${w}`); }
  assert.equal((await call('marketing', 'history?k=' + k('LD.cash'))).status, 404); assert.equal((await save('marketing', k('LD.cash'), 1)).status, 403); assert.equal((await save('marketing', k('LD.kg'), 41)).status, 200); assert.equal((await save('marketing', 'goal/2026Q4/LD.kg', 1)).status, 403); assert.equal((await save('marketing', 'nrock/2027Q1/LD.xrock2', {b: 'LD', o: 'Riley · Marketing', n: 'x', m: 'LD.cash', t: 5, s: 'sent'})).status, 403); assert.equal((await save('marketing', who, 2)).status, 403);
  await save('lead', who, 2); assert.equal((await call('marketing', 'state')).state[k('LD.xpayroll')], 987654);
});

test('status: 100% is on track, 90 to 99% is close, below that is off track, judged on the percentage shown', async () => {
  const {standing, STANDING} = await import('../public/performance/weeks.js');
  assert.deepEqual([1.2, 1, 0.98, 0.9, 0.89, 0].map(standing), ['on', 'on', 'close', 'close', 'off', 'off']);
  assert.deepEqual([0.996, 0.994, 0.896, 0.894].map(standing), ['on', 'close', 'close', 'off'], 'a number shown as 100% or 90% is judged as 100% or 90%');
  assert.deepEqual(STANDING, {on: 'On track', close: 'Close', off: 'Off track'});
  const js = await readFile('public/performance/performance.js', 'utf8'); assert.ok(!/>= 1 \? '(on|On track)'/.test(js), 'the page has no second copy of the rule');
});

test('the Tools menu reaches every staff tool, and Users only for Admins', async () => {
  const {toolsFor} = await import('../public/performance/weeks.js'), {access} = await import('node:fs/promises');
  const all = toolsFor({admin: true}).map(t => t[0]); for (const p of ['/crm/', '/vmi/team/', '/support/team/', '/academy/', '/admin/users/']) assert.ok(all.includes(p), p);
  assert.ok(!toolsFor({admin: false}).some(t => t[0] === '/admin/users/')); for (const p of all) await access(`public${p}index.html`);
});
