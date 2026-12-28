// Fixes from the Dec 27 panel review, before the CRM pilot. Each test failed before its fix.
// Fictional stores, people and orders only.
import {test} from 'node:test'; import assert from 'node:assert/strict'; import {DatabaseSync} from 'node:sqlite'; import {readFile} from 'node:fs/promises';
import {handle as returns} from '../returns/core.mjs'; import {handle as crm} from '../crm/core.mjs'; import {adapter} from '../returns/dev.mjs';
import {addDays} from '../crm/engine.mjs';

const migrationNames = ['0001_returns.sql', '0002_delivery_receipts.sql', '0003_launch_policy_proposal.sql', '0004_confirm_monthly_cap_and_manual_exceptions.sql', '0005_catalog_trust_credits.sql', '0008_vmi.sql', '0010_vmi_contacts.sql', '0011_vmi_groups.sql', '0012_crm.sql', '0015_crm_history.sql'];
const migrations = await Promise.all(migrationNames.map(n => readFile(new URL('../migrations/' + n, import.meta.url), 'utf8')));
export function setup(extra = {}) {
  const db = new DatabaseSync(':memory:'); for (const m of migrations) db.exec(m);
  const env = {RETURNS_MODE: 'preview', RETURNS_DB: adapter(db), ...extra};
  const call = (fn, base) => async (path, body, auth) => { const r = await fn(new Request(`https://preview.example/api/${base}/` + path, {method: body === undefined ? 'GET' : 'POST', headers: {origin: 'https://preview.example', ...(body !== undefined ? {'content-type': 'application/json'} : {}), ...(auth ? {cookie: auth.cookie, 'x-csrf-token': auth.csrf} : {})}, body: body === undefined ? undefined : JSON.stringify(body)}), env); return {status: r.status, body: await r.json()}; };
  const t = {db, env, crm: call(crm, 'crm')};
  t.login = async role => { const r = await returns(new Request('https://preview.example/api/returns/demo-login', {method: 'POST', headers: {origin: 'https://preview.example', 'content-type': 'application/json'}, body: JSON.stringify({email: role + '@demo.example'})}), env); const b = await r.json(); return {cookie: r.headers.get('set-cookie').split(';')[0], csrf: b.staff.csrf}; };
  return t;
}

const STORES = `State,Sungrown ID,Name,Rep Name,Buyer Type,Group / Parent Company,Desired Cadence (Weeks),Address,VMI Week,Pipedrive ID
WA,WA - 1,Alpha Leaf - Fictional,Sam · Sales rep,,,2,,,1001
WA,WA - 2,Bravo Buds - Fictional,Sam · Sales rep,,,4,9 Elm St,,1002`;

/* ---------- 1. Re-imports keep work done in the app ---------- */

test('store re-import: an edited store keeps its app values, only blanks fill, conflicts are listed, edits have history', async () => {
  const t = setup(), lead = await t.login('lead');
  await t.crm('orgs/import', {csv: STORES}, lead);
  assert.equal((await t.crm('org', {id: 'WA - 1', rep: 'Taylor · Leadership', cadence: '3', address: '1 Main St'}, lead)).status, 200);
  // The sheet still has the old rep and cadence, no address, and now a VMI week. Bravo changed rep in the sheet and was never edited here.
  const again = STORES.replace(',2,,,1001', ',2,,Blue,1001').replace('WA,WA - 2,Bravo Buds - Fictional,Sam · Sales rep', 'WA,WA - 2,Bravo Buds - Fictional,Jordan · VMI specialist');
  const pv = (await t.crm('orgs/preview', {csv: again}, lead)).body;
  const fields = pv.conflicts.filter(c => c.id === 'WA - 1').map(c => c.field).sort();
  assert.deepEqual(fields, ['cadence', 'rep']); // address is blank in the file: no conflict, the app value just stays
  assert.deepEqual(pv.conflicts.find(c => c.field === 'rep'), {id: 'WA - 1', name: 'Alpha Leaf - Fictional', field: 'rep', app: 'Taylor · Leadership', file: 'Sam · Sales rep'});
  const im = (await t.crm('orgs/import', {csv: again}, lead)).body; assert.equal(im.conflicts.length, 2);
  const a = (await t.crm('org?id=WA - 1', undefined, lead)).body.org;
  assert.deepEqual([a.rep, a.cadence, a.address, a.vmiWeek], ['Taylor · Leadership', '3', '1 Main St', 'Blue']);
  assert.equal((await t.crm('org?id=WA - 2', undefined, lead)).body.org.rep, 'Jordan · VMI specialist'); // never edited: the sheet still rules
  const h = (await t.crm('history?kind=org&id=WA - 1', undefined, lead)).body.history;
  assert.ok(h.some(x => x.field === 'rep' && x.before === 'Sam · Sales rep' && x.after === 'Taylor · Leadership' && x.who === 'Taylor · Leadership'));
  assert.ok(h.some(x => x.field === 'vmiWeek' && x.after === 'Blue' && /import/i.test(x.who)));
  assert.equal((await t.crm('settings/imports', undefined, lead)).body.imports.stores.conflicts, 2);
});

test('people re-import: an edited contact keeps its phone, a blank email fills, the conflict is listed', async () => {
  const t = setup(), lead = await t.login('lead'), rep = await t.login('rep');
  await t.crm('orgs/import', {csv: STORES}, lead);
  const csv = 'Person - ID,Person - Name,Person - Organization,Person - Email,Person - Phone,Person - Organization ID\n2101,Pat Example,Alpha Leaf - Fictional,,(206) 555-0100,1001';
  await t.crm('people/import', {csv}, lead);
  const p = (await t.crm('people/list', undefined, rep)).body.people[0];
  assert.equal((await t.crm('person', {id: p.id, phones: '(206) 555-0199'}, rep)).status, 200);
  const r = (await t.crm('people/import', {csv: csv.replace(',,(206)', ',pat@example.com,(206)')}, lead)).body;
  assert.deepEqual(r.conflicts, [{id: p.id, name: 'Pat Example', field: 'phones', app: '(206) 555-0199', file: '(206) 555-0100'}]);
  const after = (await t.crm('person?id=' + p.id, undefined, rep)).body.person;
  assert.deepEqual([after.phones, after.emails], [['(206) 555-0199'], ['pat@example.com']]);
  assert.ok((await t.crm('history?kind=person&id=' + p.id, undefined, rep)).body.history.some(x => x.field === 'phones' && x.after === '(206) 555-0199'));
});

test('Pipedrive re-import: a deal a rep approved at $2,500 stays approved, the conflict is listed', async () => {
  const t = setup(), lead = await t.login('lead'), rep = await t.login('rep');
  await t.crm('orgs/import', {csv: STORES}, lead);
  const recent = addDays(new Date().toISOString().slice(0, 10), -3);
  const deals = `Deal - ID,Deal - Title,Deal - Value,Deal - Pipeline,Deal - Stage,Deal - Status,Deal - Owner,Deal - Organization,Deal - Organization ID,Deal - Update time,Deal - Deal created
701,Alpha recover,1000,WA - Monthly Orders,1: Working This Week,open,Sam,Alpha Leaf - Fictional,1001,${recent},${recent}`;
  await t.crm('pipedrive/import', {kind: 'deals', csv: deals}, lead);
  const d = (await t.crm('deals?pipeline=wa-monthly', undefined, rep)).body.deals[0];
  assert.equal((await t.crm('deal', {id: d.id, stage: 'approved', value: 2500, _updated: d._updated}, rep)).status, 200);
  const r = (await t.crm('pipedrive/import', {kind: 'deals', csv: deals}, lead)).body;
  assert.deepEqual(r.conflicts.map(c => c.field).sort(), ['stage', 'value']);
  assert.deepEqual(r.conflicts.find(c => c.field === 'value'), {id: d.id, name: 'Alpha recover', field: 'value', app: '2500', file: '1000'});
  const after = (await t.crm('deal?id=' + d.id, undefined, rep)).body.deal;
  assert.deepEqual([after.stage, after.value], ['approved', 2500]);
  // An activity ticked done here stays done when Pipedrive still says to do.
  const acts = `Activity - ID,Activity - Subject,Activity - Type,Activity - Done,Activity - Due date,Activity - Assigned to user,Deal - ID\n9101,Call buyer,Call,To do,${recent},Sam,701`;
  await t.crm('pipedrive/import', {kind: 'activities', csv: acts}, lead);
  const a = (await t.crm('deal?id=' + d.id, undefined, rep)).body.activities[0];
  assert.equal((await t.crm('activity', {id: a.id, done: true, note: 'Approved'}, rep)).status, 200);
  await t.crm('pipedrive/import', {kind: 'activities', csv: acts}, lead);
  const a2 = (await t.crm('deal?id=' + d.id, undefined, rep)).body.activities[0];
  assert.deepEqual([a2.done, a2.note], [true, 'Approved']);
});

test('imports can be turned off at cutover; only Managers and Admins can switch them', async () => {
  const t = setup(), lead = await t.login('lead'), rep = await t.login('rep');
  assert.equal((await t.crm('settings/imports', {kind: 'stores', off: true}, rep)).status, 403);
  for (const kind of ['stores', 'people', 'pipedrive']) assert.equal((await t.crm('settings/imports', {kind, off: true}, lead)).status, 200);
  const r = await t.crm('orgs/import', {csv: STORES}, lead); assert.equal(r.status, 409); assert.match(r.body.error, /turned off/);
  assert.equal((await t.crm('orgs/preview', {csv: STORES}, lead)).status, 409);
  assert.equal((await t.crm('people/import', {csv: 'Person - ID,Person - Name\n1,A'}, lead)).status, 409);
  assert.equal((await t.crm('pipedrive/import', {kind: 'deals', csv: 'Deal - ID\n1'}, lead)).status, 409);
  await t.crm('settings/imports', {kind: 'stores', off: false}, lead);
  assert.equal((await t.crm('orgs/import', {csv: STORES}, lead)).status, 200);
});
