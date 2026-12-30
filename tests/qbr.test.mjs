import {test} from 'node:test'; import assert from 'node:assert/strict'; import {DatabaseSync} from 'node:sqlite'; import {readFile} from 'node:fs/promises';
import {handle as returns} from '../returns/core.mjs'; import {handle as crm} from '../crm/core.mjs'; import {adapter} from '../returns/dev.mjs';
import {handle, combine, refresh, cleanFocus, cleanDoc, accounts} from '../qbr/core.mjs';
import {planQuarter, quartersFor, review, suggestGoal, standards, recap, shelfPoints, strainCounts, dialogue, DEFAULT_FOCUS} from '../public/qbr/model.js';
// Fictional stores only.
async function setup() {
  const db = new DatabaseSync(':memory:'); for (const f of ['0001_returns', '0002_delivery_receipts', '0003_launch_policy_proposal', '0004_confirm_monthly_cap_and_manual_exceptions', '0005_catalog_trust_credits', '0012_crm', '0015_crm_history', '0016_qbr']) db.exec(await readFile(`migrations/${f}.sql`, 'utf8'));
  const env = {RETURNS_MODE: 'preview', RETURNS_DB: adapter(db), QBR_TODAY: '2026-12-29'}, who = {};
  const login = async r0 => who[r0] ||= await (async () => { const r = await returns(new Request('http://t/api/returns/demo-login', {method: 'POST', headers: {origin: 'http://t', 'content-type': 'application/json'}, body: JSON.stringify({email: r0 + '@demo.example'})}), env); return {cookie: r.headers.get('set-cookie').split(';')[0], csrf: (await r.json()).staff.csrf}; })();
  const call = async (role, path, body, h = {}, fn = handle, base = 'qbr') => { const a = role ? await login(role) : {}; const r = await fn(new Request(`http://t/api/${base}/${path}`, body === undefined ? {headers: {cookie: a.cookie || ''}} : {method: 'POST', headers: {cookie: a.cookie || '', origin: 'http://t', 'x-csrf-token': a.csrf || '', ...h}, body: JSON.stringify(body)}), env); return {status: r.status, ...(await r.json())}; };
  await call('lead', 'demo-seed', {}, {}, crm, 'crm'); return {env, db, call};
}
const step = {k: 'grow', t: 'Add shelf space', who: 'Sam', due: '2027-01-20'};

test('quarters: late December plans Q1; comparisons are last, prior and year-ago', () => {
  assert.equal(planQuarter('2026-12-29'), '2027Q1'); assert.equal(planQuarter('2026-12-01'), '2026Q4'); assert.equal(planQuarter('2027-02-10'), '2027Q1');
  assert.deepEqual(quartersFor('2027Q1'), {last: '2026Q4', prior: '2026Q3', year: '2025Q4'});
});
test('numbers: a group adds up its stores; SKUs and strains are per store; aliases match; strangers are left out', () => {
  const list = [{id: 'G', own: ['north', 'south'], names: ['north', 'n old', 'south']}, {id: 'S', own: ['solo'], names: ['solo', 'south']}];
  const r = combine(list, [['North', '2026Q4', '100', '3', '2026-12-20'], ['South', '2026Q4', '50', '2', '2026-12-28'], ['N Old', '2026Q3', '10', '1', '2026-09-01'], ['Who', '2026Q4', '999', '9', '2026-12-28']], [['North', '2026Q4', 'Brand|Elite Cartridge|10|100|12;Drops|Gummy A|5|30|3;Drops|Gummy B|5|30|2'], ['South', '2026Q4', 'Brand|Elite Cartridge|20|200|8']]);
  const x = r.by.G['2026Q4']; assert.equal(r.asOf, '2026-12-28'); assert.deepEqual([x.rev, x.orders, x.stores], [150, 5, 2]); assert.deepEqual(x.lines['Elite Cartridge'], [30, 300, 10]); assert.deepEqual(x.lines.Drops.slice(0, 2), [10, 60]); assert.equal(x.skus, 13); assert.equal(r.by.G['2026Q3'].rev, 10); assert.equal(r.by.S, undefined);
});
test('review, goal, standards and recap', () => {
  const n = (u, rev) => ({rev, orders: 5, stores: 1, skus: 60, lines: {'Elite Cartridge': [u, 0, 14], 'Cadet Cartridge': [u, 0, 6], Drops: [7, 0, 2]}}), r = review({'2026Q4': n(100, 900), '2026Q3': n(80, 1000)}, '2027Q1', DEFAULT_FOCUS);
  assert.deepEqual([r.grow.now, r.grow.vsPrior, r.grow.vsYear, r.fix.now], [200, 0.25, null, 7]); assert.equal(suggestGoal(r), 230);
  assert.deepEqual(standards(r, {status: 'done', vmi: 'on'}).map(s => s.ok), [true, true, true, true, false]);
  assert.match(shelfPoints(r, {...DEFAULT_FOCUS, grow: {...DEFAULT_FOCUS.grow, shelf: 12}}).join(), /Elite: 14 strains ordered.*Cadet: 6 strains ordered/);
  assert.equal(strainCounts(r, {...DEFAULT_FOCUS, grow: {...DEFAULT_FOCUS.grow, shelf: 12}}).enough, true); assert.equal(strainCounts(r, {...DEFAULT_FOCUS, grow: {...DEFAULT_FOCUS.grow, shelf: 14}}).enough, false);
  const t = recap({name: 'Shop'}, {goal: 230, steps: [step], notes: 'SECRET', feedback: 'PRIVATE'}, '2027Q1', r, {...DEFAULT_FOCUS, note: 'INTERNAL'}); assert.match(t, /Add shelf space \(Sam, by Jan 20\)/); assert.doesNotMatch(t, /SECRET|INTERNAL|PRIVATE/);
});
test('access: signed-in sales and VMI only; VMI is view only; only managers set the focus', async () => {
  const {call} = await setup(); assert.equal((await call(null, 'state')).status, 401); assert.equal((await call('marketing', 'state')).status, 200); assert.equal((await call('fulfillment', 'state')).status, 403); assert.equal((await call('vmi', 'state')).status, 200);
  assert.equal((await call('vmi', 'save', {})).status, 403); assert.equal((await call('rep', 'focus', {q: '2027Q1', focus: DEFAULT_FOCUS})).status, 403); assert.equal((await call('lead', 'focus', {q: '2027Q1', focus: DEFAULT_FOCUS})).status, 200);
  assert.equal((await call('rep', 'save', {}, {origin: 'http://evil'})).status, 403); assert.equal((await call('rep', 'save', {}, {'x-csrf-token': 'no'})).status, 403);
});
test('save: five steps at most, done needs a step, edits don’t overwrite each other, finished QBRs keep their numbers', async () => {
  const {call, env} = await setup(), id = 'WA - 901', q = '2027Q1', go = (doc, base = null) => call('rep', 'save', {q, id, doc, base}); await call('rep', 'state');
  assert.equal((await go({status: 'done'})).status, 400); assert.equal((await go({status: 'todo', steps: Array(6).fill(step)})).status, 400); assert.equal((await go({status: 'todo', goal: 'x'})).status, 400);
  const a = await go({status: 'booked', steps: [step]}); assert.equal(a.status, 200); assert.equal((await go({status: 'todo'})).status, 409);
  const b = await go({status: 'done', steps: [step], goal: 500}, a.ver); assert.ok(b.doc.kept.numbers['2026Q4']);
  env.RETURNS_DB.prepare("UPDATE qbr_docs SET v='{\"asOf\":\"\",\"by\":{}}' WHERE k='numbers/2027Q1'").runSync?.();
  const s = await call('rep', 'state'); assert.ok(s.docs[id].kept.numbers['2026Q4']); assert.ok(s.accounts.some(x => x.id === id), 'an added account shows even if it isn’t Preferred');
  const n = await call('rep', 'state?q=2027Q2'); assert.equal(n.prev[id].goal, 500); assert.equal(n.prev[id].steps[0].t, step.t);
  assert.equal((await call('rep', 'save', {q, id: 'NOPE', doc: {status: 'todo'}, base: null})).status, 404);
});
test('refresh reads the right dates, rolls up groups and keeps the last numbers when nothing comes back', async () => {
  const {env} = await setup(), list = await accounts(env), g = list.find(a => a.id === 'PC - 901'); assert.equal(g.stores, 2); assert.ok(!list.some(a => a.id === 'WA - 903'));
  let seen; const fake = rows => async (e, sql, args) => { seen = args; return /order_summary/.test(sql) ? rows : []; };
  await assert.rejects(refresh(env, '2027Q1', 'x', true, fake([])), /last numbers were kept/);
  assert.ok((await refresh(env, '2027Q1', 'x', true, fake([['Cascade North - Fictional', '2026Q4', '10', '1', '2026-12-28']]))).ok); assert.deepEqual(seen, {a: '2026-07-01', b: '2026-12-31', c: '2025-10-01', d: '2025-12-31'});
});
test('focus shares add up to 100', () => { assert.throws(() => cleanFocus({...DEFAULT_FOCUS, fix: {...DEFAULT_FOCUS.fix, share: 30}}), /100%/); assert.equal(cleanDoc({status: 'todo'}).goal, null); });
test('deck pictures: stored apart, staff only, images only', async () => {
  const {call, env} = await setup(), q = '2027Q1', png = 'data:image/png;base64,iVBORw0KGgo=', story = {slides: [{kind: 'lineup', title: 'x', img: 'site', groups: [{name: 'Elite', core: [['Made Up', 'Indica'], ['Other', '<b>']]}]}]};
  assert.equal((await call('lead', 'focus', {q, focus: {...DEFAULT_FOCUS, story, images: {site: 'data:text/html;base64,AAAA'}}})).status, 400);
  assert.equal((await call('lead', 'focus', {q, focus: {...DEFAULT_FOCUS, story, images: {site: png}}})).status, 200); assert.equal((await call('lead', 'focus', {q, focus: {...DEFAULT_FOCUS, story}})).status, 200);
  const s = await call('rep', 'state'); assert.ok(!JSON.stringify(s).includes('base64')); assert.deepEqual(s.focus.story.slides[0].groups[0].core, [['Made Up', 'Indica'], ['Other', '']]);
  const get = async cookie => handle(new Request(`http://t/api/qbr/pic?q=${q}&n=site`, {headers: {cookie}}), env); assert.equal((await get('')).status, 401);
  const r = await returns(new Request('http://t/api/returns/demo-login', {method: 'POST', headers: {origin: 'http://t', 'content-type': 'application/json'}, body: JSON.stringify({email: 'rep@demo.example'})}), env), ok = await get(r.headers.get('set-cookie').split(';')[0]); assert.equal(ok.headers.get('content-type'), 'image/png'); assert.equal((await ok.arrayBuffer()).byteLength, 8);
});
test('opening deck: pictures only by name, notes never reach a finished QBR’s copy, saved with the focus', async () => {
  const story = {name: 'Demo', slides: [{kind: 'cover', title: 'Hello', note: 'REPONLY'}], questions: [{t: 'What do you think?'}]};
  assert.throws(() => cleanFocus({...DEFAULT_FOCUS, story: {...story, slides: [{title: 'x', img: 'https://evil.example/a.png'}]}}), /Picture names/); assert.throws(() => cleanFocus({...DEFAULT_FOCUS, story: {slides: []}}), /1 to 18/);
  const {call} = await setup(), q = '2027Q1'; assert.equal((await call('lead', 'focus', {q, focus: {...DEFAULT_FOCUS, story}})).focus.story.slides[0].note, 'REPONLY'); await call('rep', 'state');
  const d = await call('rep', 'save', {q, id: 'WA - 901', doc: {status: 'done', steps: [step], feedback: 'More Cadet'}, base: null}); assert.equal(d.doc.kept.focus.story, null); assert.equal((await call('rep', 'state')).focus.story.questions.length, 1);
});
test('deck answers: saved with the QBR, tidied, and shown beside their questions', () => {
  const d = cleanDoc({status: 'todo', answers: {excited: ['Galaxy', '', 'x'.repeat(200)], 'shelf-0': ' About half ', 'Bad Key': 'no', empty: []}}); assert.deepEqual(Object.keys(d.answers), ['excited', 'shelf-0']); assert.equal(d.answers.excited[1].length, 80); assert.equal(d.answers['shelf-0'], 'About half'); assert.deepEqual(cleanDoc({status: 'todo'}).answers, {});
  const story = {slides: [{kind: 'cover', title: 'x'}, {kind: 'poll', id: 'excited', title: 'Which?', ask: 'Why?', items: [{t: 'Galaxy'}]}, {kind: 'open', id: 'shelf', items: [{t: 'How many?'}]}]};
  assert.deepEqual(dialogue(story, d.answers).map(x => x.q + x.a.slice(0, 6)), ['Which?Galaxy', 'Why?', 'How many?About ']);
});
test('buyer link: no sign-in, only what the slides show, and it can be turned off', async () => {
  const {call, env} = await setup(), q = '2027Q1', png = 'data:image/png;base64,iVBORw0KGgo=', id = 'WA - 901';
  const story = {slides: [{kind: 'cover', title: 'Hello', img: 'logo', note: 'REPONLY'}, {kind: 'poll', id: 'x', title: 'QUESTION', ask: 'WHY', items: [{t: 'A', img: 'hidden'}]}]};
  await call('lead', 'focus', {q, focus: {...DEFAULT_FOCUS, note: 'INTERNAL', story, images: {logo: png, hidden: png}}}); await call('rep', 'state'); await call('rep', 'save', {q, id, doc: {status: 'booked', notes: 'SECRET', feedback: 'PRIVATE', answers: {x: ['A']}}, base: null});
  assert.equal((await call('vmi', 'share', {q, id})).status, 403); assert.equal((await call('rep', 'share', {q, id: 'NOPE'})).status, 404);
  const {share} = await call('rep', 'share', {q, id}); assert.match(share.t, /^[0-9a-f]{48}$/); assert.equal(share.until, '2027-02-27'); assert.equal((await call('rep', 'share', {q, id})).share.t, share.t); assert.equal((await call('rep', 'state')).shares[id].t, share.t); assert.deepEqual((await call('vmi', 'state')).shares, {});
  const d = await call(null, 'shared?k=' + share.t), raw = JSON.stringify(d); assert.equal(d.status, 200); assert.equal(d.slides.length, 1); assert.doesNotMatch(raw, /REPONLY|QUESTION|WHY|INTERNAL|SECRET|PRIVATE|"rev"|"orders"/);
  for (const l of Object.values(d.last.lines)) assert.deepEqual(l.slice(0, 2), [0, 0]);
  const pic = async n => (await handle(new Request(`http://t/api/qbr/shared-pic?k=${share.t}&n=${n}`), env)).status; assert.equal(await pic('logo'), 200); assert.equal(await pic('hidden'), 404); assert.equal((await call(null, 'state')).status, 401);
  assert.equal((await call(null, 'shared?k=' + 'a'.repeat(48))).status, 404); env.QBR_TODAY = '2027-03-01'; assert.equal((await call(null, 'shared?k=' + share.t)).status, 404); env.QBR_TODAY = '2026-12-29';
  await call('rep', 'share', {q, id, off: true}); assert.equal((await call(null, 'shared?k=' + share.t)).status, 404);
});
test('marketing: sees QBRs and buyer feedback, never buyer names or internal notes, and can’t change anything', async () => {
  const {call} = await setup(), q = '2027Q1', id = 'WA - 901'; await call('rep', 'state'); await call('rep', 'save', {q, id, doc: {status: 'booked', buyer: 'BUYERNAME', notes: 'SECRET', feedback: 'Loves Galaxy', answers: {x: ['A']}, steps: [step]}, base: null});
  const s = await call('marketing', 'state'), raw = JSON.stringify(s); assert.deepEqual(s.me.can, {contacts: false, edit: false, admin: false}); assert.equal(s.docs[id].feedback, 'Loves Galaxy'); assert.deepEqual(s.docs[id].answers, {x: ['A']}); assert.doesNotMatch(raw, /SECRET|BUYERNAME/); assert.ok(s.accounts.every(a => !('buyer' in a)));
  assert.equal((await call('rep', 'state')).docs[id].notes, 'SECRET');
  for (const p of ['save', 'share', 'focus', 'refresh']) assert.equal((await call('marketing', p, {q, id})).status, 403);
});
