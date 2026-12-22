import {test} from 'node:test'; import assert from 'node:assert/strict'; import {DatabaseSync} from 'node:sqlite'; import {readFile} from 'node:fs/promises';
import {handle as returns} from '../returns/core.mjs'; import {handle as support, asanaTicket, matchStore, familyOf, isoDay, tidyNotes, _importAsana, _syncPortal} from '../support/core.mjs'; import {adapter} from '../returns/dev.mjs';
// Fictional stores, people and tickets only. The real Asana log is imported in production, never committed.

const migrationNames = ['0001_returns.sql', '0002_delivery_receipts.sql', '0003_launch_policy_proposal.sql', '0004_confirm_monthly_cap_and_manual_exceptions.sql', '0005_catalog_trust_credits.sql'];
const migrations = await Promise.all(migrationNames.map(n => readFile(new URL('../migrations/' + n, import.meta.url), 'utf8')));
function setup(extra = {}) {
  const db = new DatabaseSync(':memory:'); for (const m of migrations) db.exec(m);
  const env = {RETURNS_MODE: 'preview', RETURNS_DB: adapter(db), ...extra};
  const call = (fn, base) => async (path, body, auth) => { const r = await fn(new Request(`https://preview.example/api/${base}/` + path, {method: body === undefined ? 'GET' : 'POST', headers: {origin: 'https://preview.example', ...(body !== undefined ? {'content-type': 'application/json'} : {}), ...(auth ? {cookie: auth.cookie, 'x-csrf-token': auth.csrf} : {})}, body: body === undefined ? undefined : JSON.stringify(body)}), env); return {status: r.status, body: await r.json()}; };
  const t = {db, env, returns: call(returns, 'returns'), support: call(support, 'support')};
  t.login = async role => { const r = await t.returns('demo-login', {email: role + '@demo.example'}); assert.equal(r.status, 200); return {cookie: (r.body && r.headers?.get?.('set-cookie')) || '', csrf: r.body.staff.csrf}; };
  return t;
}
async function login(t, role) {
  const r = await returns(new Request('https://preview.example/api/returns/demo-login', {method: 'POST', headers: {origin: 'https://preview.example', 'content-type': 'application/json'}, body: JSON.stringify({email: role + '@demo.example'})}), t.env);
  assert.equal(r.status, 200); const b = await r.json(); return {cookie: r.headers.get('set-cookie').split(';')[0], csrf: b.staff.csrf};
}
const STORES = [{key: 'L1:cedar', name: 'Cedar Retail - North', rep: 'Sam'}, {key: 'L2:cedar-s', name: 'Cedar Retail - South', rep: 'Sam'}, {key: 'L3:juniper', name: 'Juniper Leaf', rep: 'Pat'}];

test('Asana rows become tickets: family, stage, dates, store, order, notes', () => {
  assert.equal(familyOf('P - Incorrect Data Label'), 'Product'); assert.equal(familyOf('A - Credit Memo Request'), 'Accounting'); assert.equal(familyOf('Returns Inquiry'), 'Returns'); assert.equal(familyOf('', 'Something'), 'Other');
  assert.equal(isoDay('2026-10-22'), '2026-10-22'); assert.equal(isoDay('6/27/2025'), '2025-06-27'); assert.equal(isoDay('-12-1126'), ''); assert.equal(isoDay('46000'), '2025-12-09');
  assert.equal(matchStore('Cedar Retail - South - Order #90010 - Missing items', STORES).key, 'L2:cedar-s');
  assert.equal(matchStore('Juniper Leaf: rejected items 90020', STORES).key, 'L3:juniper');
  assert.equal(matchStore('Unknown Shop - something', STORES), null);
  assert.equal(tidyNotes('Thanks https://app.asana.com/1/123/profile/456'), 'Thanks @teammate');
  const t = asanaTicket({'Task ID': '111', Name: 'Cedar Retail - North - Order #55235 - Wrong labels', 'Created At': '2026-10-22', 'Completed At': '', 'Section/Column': 'Resolution In Progress', Assignee: 'Casey Ops', 'Assignee Email': 'Casey@demo.example', 'Due Date': '2026-10-30', Notes: 'Issue - Wrong labels on 40 units\n\nSolution - Send new labels', 'Priority Status': 'High', 'Issue Type': 'P - Product Issue - Strain Labels / Packaging'}, STORES);
  assert.equal(t.stage, 'progress'); assert.equal(t.family, 'Product'); assert.equal(t.store, 'Cedar Retail - North'); assert.equal(t.order, '55235'); assert.equal(t.owner.email, 'casey@demo.example');
  assert.match(t.issue, /Wrong labels on 40 units/); assert.equal(t.resolution, 'Send new labels'); assert.equal(t.priority, 'High'); assert.equal(t.due, '2026-10-30');
  assert.equal(asanaTicket({'Task ID': '112', Name: 'Old one', 'Created At': '2025-01-02', 'Completed At': '2025-01-05'}, STORES).stage, 'resolved');
  assert.equal(asanaTicket({'Task ID': '', Name: 'x'}, STORES), null);
});

test('import is idempotent and never undoes board work', async () => {
  const t = setup({RETURNS_MODE: 'live'});
  await support(new Request('https://x.example/api/support/config'), t.env); // creates tables
  const rows = [{'Task ID': '201', Name: 'Shop A - Missing JSON link', 'Created At': '2026-11-01', 'Section/Column': 'New Tickets', 'Issue Type': 'O - Missing JSON Link'}, {'Task ID': '202', Name: 'Shop B - Check request', 'Created At': '2025-05-01', 'Completed At': '2025-05-03', 'Issue Type': 'A - Refund Request'}];
  assert.deepEqual(await _importAsana(t.env, rows, 'admin'), {added: 2, updated: 0, skipped: 0, unmatched: 2});
  assert.deepEqual(await _importAsana(t.env, rows, 'admin'), {added: 0, updated: 2, skipped: 0, unmatched: 2});
  t.db.prepare("UPDATE support_tickets SET data=json_set(data,'$.movedOnBoard',json('true')) WHERE source_id='201'").run();
  assert.equal((await _importAsana(t.env, [{...rows[0], 'Completed At': '2026-11-05'}], 'admin')).skipped, 1, 'tickets worked on the board are left alone');
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM support_tickets").get().n, 2);
  assert.equal(t.db.prepare("SELECT stage FROM support_tickets WHERE source_id='201'").get().stage, 'new');
});

test('board: owners move tickets; everyone else comments and suggests; support-page requests arrive as tickets', async () => {
  const t = setup();
  const lead = await login(t, 'lead'), ops = await login(t, 'fulfillment'), rep = await login(t, 'rep'), view = await login(t, 'marketing');
  assert.equal((await t.support('demo-seed', {}, lead)).status, 200);
  // A buyer request from the support page becomes a ticket
  await t.returns('stores');
  const r = await t.returns('rep-request', {kind: 'delivery', storeKey: 'L900001:cedar-retail-demo', store: 'Cedar Retail · Demo', name: 'Jenna', email: 'jenna@cedar.example', orderNumber: '90123', note: 'Missing 2 cases', idempotency: crypto.randomUUID()});
  assert.equal(r.status, 201, JSON.stringify(r.body));
  let b = await t.support('board', undefined, rep);
  assert.equal(b.status, 200);
  const fromPage = b.body.cards.find(c => c.source === 'request');
  assert.ok(fromPage, 'support page request shows on the board'); assert.equal(fromPage.family, 'Delivery'); assert.equal(fromPage.order, '90123');
  const mine = b.body.cards.find(c => c.owner?.email === 'fulfillment@demo.example' && c.stage === 'new');
  // Not the owner: can't move, can suggest and comment
  assert.equal((await t.support(`tickets/${mine.id}/move`, {stage: 'progress'}, rep)).status, 403);
  assert.equal((await t.support(`tickets/${mine.id}/suggest`, {text: 'Check the pick ticket'}, rep)).status, 200);
  assert.equal((await t.support(`tickets/${mine.id}/comment`, {text: '@Casey the store called again'}, view)).status, 200, 'view-only people can comment');
  assert.equal((await t.support(`tickets/${mine.id}/move`, {stage: 'progress'}, view)).status, 403);
  // Owner accepts the suggestion and moves it
  let d = (await t.support('tickets/' + mine.id, undefined, ops)).body;
  assert.equal(d.canMove, true);
  const sug = d.events.find(e => e.kind === 'suggestion');
  assert.equal((await t.support(`tickets/${mine.id}/decide`, {eventId: sug.id, accept: true}, ops)).status, 200);
  assert.equal((await t.support(`tickets/${mine.id}/move`, {stage: 'progress'}, ops)).status, 200);
  d = (await t.support('tickets/' + mine.id, undefined, rep)).body;
  assert.equal(d.ticket.stage, 'progress'); assert.match(d.ticket.resolution, /Check the pick ticket/); assert.equal(d.canMove, false);
  // Managers can reassign and move anything
  assert.equal((await t.support(`tickets/${mine.id}/owner`, {email: 'rep@demo.example'}, lead)).status, 200);
  assert.equal((await t.support(`tickets/${mine.id}/move`, {stage: 'resolved'}, rep)).status, 200, 'new owner can close it');
  // Create, archive search, stats, import guarded
  const n = await t.support('tickets', {title: 'Juniper · order 90200 · late delivery', family: 'Delivery', priority: 'High'}, rep);
  assert.equal(n.status, 201);
  assert.equal((await t.support('import/asana', {rows: []}, lead)).status, 403, 'preview never takes real data');
  assert.equal((await t.support('import/asana', {rows: []}, rep)).status, 403);
  assert.equal((await t.support('stats', undefined, rep)).status, 200);
  assert.equal((await t.support('board')).status, 401);
});

test('returns are worked from the board: the ticket follows the return and can be found from old links', async () => {
  const t = setup();
  const lead = await login(t, 'lead'), owner = await login(t, 'owner');
  await t.returns('admin/claims', undefined, lead); // preview seeds fictional returns
  const b = await t.support('board', undefined, lead);
  const ret = b.body.cards.find(c => c.source === 'return');
  assert.ok(ret, 'returns appear as tickets'); assert.ok(ret.returnStatus);
  assert.equal((await t.support(`tickets/${ret.id}/move`, {stage: 'resolved'}, lead)).status, 400, 'stage follows the return');
  assert.equal((await t.support(`tickets/${ret.id}/owner`, {email: 'owner@demo.example'}, lead)).status, 400, 'owner is set on the return');
  assert.equal((await t.support('by-source/return/' + ret.sourceId, undefined, owner)).body.id, ret.id);
  // Assigning the return's owner updates the ticket
  const claim = (await t.returns('admin/claims/' + ret.sourceId, undefined, lead)).body.claim;
  const r = await t.returns('admin/claims/' + ret.sourceId, {action: 'assign', owner: 'owner@demo.example', nextAction: 'Review the lines', nextUpdate: '2030-01-01', version: claim.version}, lead);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = (await t.support('board', undefined, lead)).body.cards.find(c => c.id === ret.id);
  assert.equal(after.owner.email, 'owner@demo.example');
  assert.equal((await t.support('tickets/' + ret.id, undefined, lead)).body.ticket.resolution, 'Review the lines');
});

test('Admins delete test tickets; a deleted return leaves the board, ledger and reports and doesn’t come back', async () => {
  const t = setup();
  const lead = await login(t, 'lead'), owner = await login(t, 'owner');
  await t.returns('admin/claims', undefined, lead);
  const cards = (await t.support('board', undefined, lead)).body.cards;
  const ret = cards.find(c => c.source === 'return' && c.returnStatus !== 'Closed');
  assert.equal((await t.support(`tickets/${ret.id}/delete`, {confirm: ret.ref}, owner)).status, 403, 'Admins only');
  assert.equal((await t.support(`tickets/${ret.id}/delete`, {confirm: 'CS-0'}, lead)).status, 400, 'needs the ticket number');
  const r = await t.support(`tickets/${ret.id}/delete`, {confirm: ret.ref}, lead);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(t.db.prepare('SELECT COUNT(*) n FROM claims WHERE id=?').get(ret.sourceId).n, 0, 'the return is gone');
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM events WHERE claim_id=? AND kind='deleted'").get(ret.sourceId).n, 1, 'an audit record stays');
  const after = (await t.support('board', undefined, lead)).body.cards;
  assert.equal(after.some(c => c.id === ret.id), false, 'not recreated by the next sync');
  assert.equal((await t.support('tickets/' + ret.id, undefined, lead)).status, 404);
  const paid = after.find(c => c.source === 'return' && c.returnStatus === 'Closed');
  if (paid) assert.equal((await t.support(`tickets/${paid.id}/delete`, {confirm: paid.ref}, lead)).status, 409, 'a paid return can’t be deleted');
  const staffTicket = await t.support('tickets', {title: 'Test ticket', family: 'Other'}, lead);
  const ref = (await t.support('tickets/' + staffTicket.body.id, undefined, lead)).body.ticket.ref;
  assert.equal((await t.support(`tickets/${staffTicket.body.id}/delete`, {confirm: ref}, lead)).status, 200);
});

test('Asana tickets keep a marker so the board can show where they came from', async () => {
  const t = setup({RETURNS_MODE: 'live'});
  await support(new Request('https://x.example/api/support/config'), t.env);
  await _importAsana(t.env, [{'Task ID': '901', Name: 'Shop Z - Wrong labels', 'Created At': '2026-11-01', 'Section/Column': 'New Tickets'}], 'admin');
  const row = t.db.prepare("SELECT source FROM support_tickets WHERE source_id='901'").get();
  assert.equal(row.source, 'asana');
});
