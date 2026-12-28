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

/* ---------- 2. Dashboard totals: cancelled orders never count, orders come from BigQuery ---------- */

const today = () => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles'}).format(new Date());

test('a cancelled order never counts on the Dashboard, and one cancelled after import drops out', async () => {
  const t = setup(), lead = await t.login('lead');
  await t.crm('orgs/import', {csv: STORES}, lead);
  const d = addDays(today(), -10);
  const csv = s => `Order #,Submitted Date,Client,Status,Grand Total\n81,${d},Alpha Leaf - Fictional,Invoiced,1700\n82,${d},Alpha Leaf - Fictional,${s},5000`;
  await t.crm('orders/import', {csv: csv('Cancelled')}, lead);
  let a = (await t.crm('cadence', undefined, lead)).body.rows.find(r => r.id === 'WA - 1');
  assert.equal(a.r90, 1700); // $6,700 before the fix
  await t.crm('orders/import', {csv: csv('Invoiced')}, lead);
  assert.equal((await t.crm('cadence', undefined, lead)).body.rows.find(r => r.id === 'WA - 1').r90, 6700);
  await t.crm('orders/import', {csv: csv('Void')}, lead); // the same order, cancelled after it came in
  a = (await t.crm('cadence', undefined, lead)).body.rows.find(r => r.id === 'WA - 1');
  assert.equal(a.r90, 1700);
  assert.deepEqual((await t.crm('org?id=WA - 1', undefined, lead)).body.orders.map(o => o.orderNo), ['81']);
});

async function fakeGoogle(rowsFor) {
  const {generateKeyPairSync} = await import('node:crypto');
  const pem = generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey.export({type: 'pkcs8', format: 'pem'});
  const real = globalThis.fetch, seen = [];
  globalThis.fetch = async (input, init = {}) => {
    const u = String(input);
    if (u.startsWith('https://oauth2.googleapis.com/token')) return Response.json({access_token: 'tok'});
    if (u.startsWith('https://bigquery.googleapis.com/')) { const b = JSON.parse(init.body); seen.push(b); return rowsFor(b); }
    throw new Error('unexpected fetch ' + u);
  };
  return {key: JSON.stringify({client_email: 'site@x.iam.gserviceaccount.com', private_key: pem}), seen, restore: () => { globalThis.fetch = real; }};
}
const bqRows = rows => Response.json({jobComplete: true, jobReference: {jobId: 'j'}, rows: rows.map(r => ({f: r.map(v => ({v}))}))});

test('orders sync from BigQuery replaces the true-up window: removed orders go, cancelled skip, older and NJ orders stay', async () => {
  const g = await fakeGoogle(() => bqRows([
    ['91', 'Alpha Leaf - Fictional', addDays(today(), -5), '1200', 'Invoiced', 'Sam'],
    ['92', 'Bravo Buds - Fictional', addDays(today(), -2), '800', 'Submitted', 'Sam'],
    ['93', 'Bravo Buds - Fictional', addDays(today(), -3), '999', 'Cancelled', 'Sam'],
  ]));
  try {
    const t = setup({GOOGLE_SA_KEY: g.key}), lead = await t.login('lead'), rep = await t.login('rep');
    await t.crm('orgs/import', {csv: STORES}, lead);
    // Already here: 90 was deleted in Cultivera since; 50 is older than the window; 60 is NJ.
    await t.crm('orders/import', {csv: `Order #,Submitted Date,Client,Status,Grand Total\n90,${addDays(today(), -6)},Alpha Leaf - Fictional,Invoiced,4000\n50,${addDays(today(), -300)},Alpha Leaf - Fictional,Invoiced,700`}, lead);
    await t.crm('orders/import', {market: 'NJ', csv: `Order #,Submitted Date,Client,Status,Grand Total\n60,${addDays(today(), -4)},Jersey Shop,Invoiced,300`}, lead);
    const r = await t.crm('orders/sync', {}, lead);
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.count, r.body.removed, r.body.skipped], [2, 1, 1]);
    assert.match(g.seen[0].query, /order_summary/); assert.equal(g.seen[0].queryParameters.find(p => p.name === 'from').parameterValue.value, addDays(today(), -120));
    const nos = t.db.prepare('SELECT order_no FROM crm_orders ORDER BY order_no').all().map(x => x.order_no);
    assert.deepEqual(nos, ['50', '60', '91', '92']);
    const me = (await t.crm('me', undefined, rep)).body;
    assert.equal(me.ordersSync.ok, true); assert.equal(me.ordersSync.count, 2);
    // Once a day: a second automatic sync is skipped; only Managers and Admins can force one.
    assert.equal((await t.crm('orders/sync', {auto: true}, rep)).body.skipped, 'fresh');
    assert.equal((await t.crm('orders/sync', {}, rep)).status, 403);
  } finally { g.restore(); }
});

test('orders sync says exactly what access is missing when BigQuery refuses the site', async () => {
  const g = await fakeGoogle(() => new Response('{}', {status: 403}));
  try {
    const t = setup({GOOGLE_SA_KEY: g.key}), lead = await t.login('lead');
    const r = await t.crm('orders/sync', {}, lead);
    assert.equal(r.status, 502); assert.match(r.body.error, /site@x\.iam\.gserviceaccount\.com/); assert.match(r.body.error, /BigQuery Job User/);
    const s = (await t.crm('me', undefined, lead)).body.ordersSync; assert.equal(s.ok, false); assert.match(s.error, /Data Viewer/);
  } finally { g.restore(); }
});

/* ---------- 3. Logging a call on a phone ---------- */

test('phone: Call, Visit and Sample come first on a deal, contacts are tappable, board filters sit behind one button', async () => {
  const {telHref, contactLinks, quickLog, filterDrawer} = await import('../public/crm/views.js');
  assert.equal(telHref('(206) 555-0100'), 'tel:+12065550100'); assert.equal(telHref('1-206-555-0100 ext 12'), 'tel:+12065550100'); assert.equal(telHref('front desk'), '');
  const c = contactLinks({phone: '(206) 555-0100', email: 'pat@example.com'});
  assert.match(c, /href="tel:\+12065550100"/); assert.match(c, /href="sms:\+12065550100"/); assert.match(c, /href="mailto:pat@example.com"/);
  const q = quickLog([{id: 'p1', name: 'Pat', leadBuyer: true}]);
  assert.deepEqual([...q.matchAll(/data-q="(\w+)"/g)].map(m => m[1]), ['call', 'visit', 'sample']);
  assert.match(q, /value="p1" selected/);
  assert.match(filterDrawer('<select></select>', 2), /<details class="filterbox"><summary[^>]*>Filters · 2 on<\/summary>/);
  // In the deal panel the quick buttons and tappable contacts come before the first field, and the fields fold away on a phone.
  const src = await readFile(new URL('../public/crm/crm.js', import.meta.url), 'utf8');
  const panel = src.slice(src.indexOf('async function dealPanel'), src.indexOf('/* ---------- Lead engine'));
  const drawn = panel.slice(panel.indexOf('openDrawer('));
  assert.match(drawn, /foldable\('Deal details', facts \+ fields/); // the value field and the rest live in "fields"
  assert.ok(drawn.includes('quickLog(') && drawn.indexOf('quickLog(') < drawn.indexOf("foldable('Deal details'"), 'quick log before the deal fields');
  assert.ok(drawn.includes('contactLinks(') && drawn.indexOf('contactLinks(') < drawn.indexOf("foldable('Deal details'"), 'tappable contacts before the deal fields');
  const board = src.slice(src.indexOf('async function dealsView'), src.indexOf('async function dealPanel'));
  assert.match(board, /filterDrawer\(/);
});

/* ---------- 4. Who can see and copy buyer contacts ---------- */

test('buyer emails and phones: Sales, Managers, Admins and VMI see them; exports are Sales, Managers and Admins only, and logged', async () => {
  const t = setup(), lead = await t.login('lead'), rep = await t.login('rep'), vmi = await t.login('vmi'), other = await t.login('marketing');
  await t.crm('orgs/import', {csv: STORES}, lead);
  await t.crm('org', {id: 'WA - 1', contact: 'Pat Example', contactEmail: 'pat@example.com', phone: '(206) 555-0111'}, lead);
  await t.crm('people/import', {csv: 'Person - ID,Person - Name,Person - Organization,Person - Email,Person - Phone,Person - Organization ID\n2101,Pat Example,Alpha Leaf - Fictional,pat@example.com,(206) 555-0100,1001'}, lead);
  const recent = addDays(today(), -3);
  await t.crm('pipedrive/import', {kind: 'deals', csv: `Deal - ID,Deal - Title,Deal - Value,Deal - Pipeline,Deal - Stage,Deal - Status,Deal - Owner,Deal - Organization,Deal - Organization ID,Deal - Update time,Deal - Deal created\n801,Alpha,1000,WA - Monthly Orders,1: Working This Week,open,Sam,Alpha Leaf - Fictional,1001,${recent},${recent}`}, lead);
  const dealId = (await t.crm('deals?pipeline=wa-monthly', undefined, lead)).body.deals[0].id;
  const pid = (await t.crm('people/list', undefined, lead)).body.people[0].id;
  const seen = async who => {
    const list = (await t.crm('people/list', undefined, who)).body.people[0], one = (await t.crm('person?id=' + pid, undefined, who)).body.person;
    const deal = (await t.crm('deal?id=' + dealId, undefined, who)).body.people[0], org = (await t.crm('org?id=WA - 1', undefined, who)).body;
    return [list.email, list.phone, (one.emails || []).join(), (one.phones || []).join(), deal.email, deal.phone, org.people[0].emails?.join() || '', org.org.contactEmail || ''];
  };
  const full = ['pat@example.com', '(206) 555-0100', 'pat@example.com', '(206) 555-0100', 'pat@example.com', '(206) 555-0100', 'pat@example.com', 'pat@example.com'];
  for (const who of [lead, rep, vmi]) assert.deepEqual(await seen(who), full);
  assert.deepEqual(await seen(other), ['', '', '', '', '', '', '', '']); // view only, contractors, other teams: names and roles, no email or phone
  assert.equal((await t.crm('person?id=' + pid, undefined, other)).body.person.name, 'Pat Example');
  assert.equal((await t.crm('me', undefined, vmi)).body.staff.can.contacts, true); assert.equal((await t.crm('me', undefined, vmi)).body.staff.can.export, false);
  // Exports: CSV and Google Sheets go through the server, which checks the role and logs each one.
  const rows = [['Name', 'Email'], ['Pat Example', 'pat@example.com']];
  for (const who of [vmi, other]) { assert.equal((await t.crm('export/csv', {title: 'People', rows}, who)).status, 403); assert.equal((await t.crm('export/sheet', {title: 'People', rows}, who)).status, 403); }
  const csv = await t.crm('export/csv', {title: 'People', rows}, rep);
  assert.equal(csv.status, 200); assert.equal(csv.body.csv, 'Name,Email\r\nPat Example,pat@example.com\r\n');
  assert.equal((await t.crm('exports', undefined, rep)).status, 403);
  const log = (await t.crm('exports', undefined, lead)).body.exports;
  assert.deepEqual(log.map(e => [e.who, e.kind, e.title, e.rows]), [['Sam · Sales rep', 'csv', 'People', 1]]);
});

/* ---------- Smaller items that touch the CRM ---------- */

test('the /crm/ page gets the same page protections as /performance/ and returns', async () => {
  const h = await readFile(new URL('../public/_headers', import.meta.url), 'utf8');
  const block = path => { const i = h.split('\n').findIndex(l => l.trim() === path); assert.ok(i >= 0, path + ' has no block'); const out = []; for (const l of h.split('\n').slice(i + 1)) { if (!/^\s/.test(l)) break; out.push(l.trim()); } return out; };
  const crm = block('/crm/*');
  assert.deepEqual(crm, block('/performance/*'));
  assert.ok(crm.some(l => /frame-ancestors 'none'/.test(l)) && crm.includes('Cache-Control: no-store') && crm.includes('X-Robots-Tag: noindex, nofollow'));
});

test('Google Sheets export without a service account says so plainly instead of a generic error', async () => {
  const t = setup({CRM_EXPORT_SHEET_ID: 'sheet-id'}), lead = await t.login('lead');
  const r = await t.crm('export/sheet', {title: 'Organizations', rows: [['a'], ['b']]}, lead);
  assert.equal(r.status, 409); assert.match(r.body.error, /No Google service account/);
});

test('the CRM has a Help tab and its menu links to the other staff tools', async () => {
  const src = await readFile(new URL('../public/crm/crm.js', import.meta.url), 'utf8');
  assert.match(src, /\['help', 'Help'\]/); assert.match(src, /help: helpView/);
  for (const link of ['/vmi/team/', '/performance/', '/support/team/', '/academy/']) assert.ok(src.includes(`['${link}', `), link);
});

/* ---------- Retest fixes R1 to R5 (Dec 27) ---------- */

test('R1: edits made before this update are protected: the first import after it lists every difference for approval', async () => {
  const t = setup(), lead = await t.login('lead'), rep = await t.login('rep');
  await t.crm('orgs/import', {csv: STORES}, lead);
  // Before the update: imports were unreviewed and an edit left no marker. Recreate that state.
  t.db.exec("DELETE FROM crm_settings WHERE key='import-reviewed'");
  const row = t.db.prepare("SELECT data FROM crm_orgs WHERE id='WA - 1'").get(), data = JSON.parse(row.data);
  t.db.prepare("UPDATE crm_orgs SET data=? WHERE id='WA - 1'").run(JSON.stringify({...data, rep: 'Taylor · Leadership', cadence: '3'}));
  const pv = (await t.crm('orgs/preview', {csv: STORES}, lead)).body;
  assert.equal(pv.firstReview, true);
  assert.deepEqual(pv.conflicts.map(c => c.field).sort(), ['cadence', 'rep']);
  // Approve the file's cadence, keep the app's rep.
  const im = (await t.crm('orgs/import', {csv: STORES, accept: ['WA - 1|cadence']}, lead)).body;
  assert.equal(im.conflictCount, 1);
  let a = (await t.crm('org?id=WA - 1', undefined, lead)).body.org;
  assert.deepEqual([a.rep, a.cadence], ['Taylor · Leadership', '2']);
  // From now on the kept rep is protected like any edit made here; the next import is a normal one.
  const again = (await t.crm('orgs/preview', {csv: STORES}, lead)).body;
  assert.equal(again.firstReview, false); assert.deepEqual(again.conflicts.map(c => c.field), ['rep']);
  // Deals: a deal a rep moved before the update keeps its stage on the first Pipedrive import after it.
  const recent = addDays(today(), -3);
  const deals = `Deal - ID,Deal - Title,Deal - Value,Deal - Pipeline,Deal - Stage,Deal - Status,Deal - Owner,Deal - Organization,Deal - Organization ID,Deal - Update time,Deal - Deal created\n901,Alpha,1000,WA - Monthly Orders,1: Working This Week,open,Sam,Alpha Leaf - Fictional,1001,${recent},${recent}`;
  await t.crm('pipedrive/import', {kind: 'deals', csv: deals}, lead);
  t.db.exec("DELETE FROM crm_settings WHERE key='import-reviewed'");
  const d = (await t.crm('deals?pipeline=wa-monthly', undefined, rep)).body.deals[0];
  const raw = JSON.parse(t.db.prepare('SELECT data FROM crm_deals WHERE id=?').get(d.id).data); delete raw.appEdited;
  t.db.prepare("UPDATE crm_deals SET stage='approved',data=? WHERE id=?").run(JSON.stringify({...raw, value: 2500}), d.id);
  t.db.prepare("INSERT INTO crm_events VALUES('e1',?,?,'Sam · Sales rep','change','Moved from 1: Working This Week to 4: Approved - This Week.')").run(d.id, new Date().toISOString()); // what an edit before the update left behind
  const r = (await t.crm('pipedrive/import', {kind: 'deals', csv: deals}, lead)).body;
  assert.deepEqual(r.conflicts.map(c => c.field).sort(), ['stage', 'value']);
  const after = (await t.crm('deal?id=' + d.id, undefined, rep)).body.deal;
  assert.deepEqual([after.stage, after.value], ['approved', 2500]);
});

test('R2: view-only people get no buyer emails or phones from edit history or from the import status', async () => {
  const t = setup(), lead = await t.login('lead'), other = await t.login('marketing'), vmi = await t.login('vmi');
  await t.crm('orgs/import', {csv: STORES}, lead);
  await t.crm('org', {id: 'WA - 1', contactEmail: 'pat@example.com', phone: '(206) 555-0111', cadence: '3'}, lead);
  const csv = 'Person - ID,Person - Name,Person - Organization,Person - Email,Person - Phone,Person - Organization ID\n2101,Pat Example,Alpha Leaf - Fictional,pat@example.com,(206) 555-0100,1001';
  await t.crm('people/import', {csv}, lead);
  const pid = (await t.crm('people/list', undefined, lead)).body.people[0].id;
  await t.crm('person', {id: pid, phones: '(206) 555-0199'}, lead);
  await t.crm('people/import', {csv}, lead); // leaves a phone conflict in the import status
  assert.equal((await t.crm('history?kind=person&id=' + pid, undefined, other)).status, 403);
  assert.equal((await t.crm('history?kind=person&id=' + pid, undefined, vmi)).status, 200);
  const h = (await t.crm('history?kind=org&id=WA - 1', undefined, other)).body.history;
  assert.ok(h.some(x => x.field === 'cadence' && x.after === '3'));
  for (const x of h.filter(x => ['contactEmail', 'phone', 'groupContact'].includes(x.field))) assert.deepEqual([x.before, x.after], ['', '']);
  assert.ok(h.some(x => x.field === 'contactEmail'));
  const me = (await t.crm('me', undefined, other)).body;
  assert.ok(!JSON.stringify(me).includes('555-0'), 'no phone numbers in me');
  assert.equal(me.peopleImport.conflicts, 1); assert.equal(me.peopleImport.conflictList, undefined);
});

test('R3: a sync that would remove more than 5% of the window (at least 10 orders) changes nothing unless a Manager or Admin overrides it', async () => {
  const rows = Array.from({length: 3}, (_, i) => [String(1000 + i), 'Alpha Leaf - Fictional', addDays(today(), -5), '100', 'Invoiced', 'Sam']);
  const g = await fakeGoogle(() => bqRows(rows));
  try {
    const t = setup({GOOGLE_SA_KEY: g.key}), lead = await t.login('lead'), rep = await t.login('rep');
    await t.crm('orgs/import', {csv: STORES}, lead);
    const csv = 'Order #,Submitted Date,Client,Status,Grand Total\n' + Array.from({length: 200}, (_, i) => `${1000 + i},${addDays(today(), -(i % 100) - 1)},Alpha Leaf - Fictional,Invoiced,100`).join('\n');
    await t.crm('orders/import', {csv}, lead);
    const r = await t.crm('orders/sync', {}, lead);
    assert.equal(r.status, 409); assert.match(r.body.error, /197 of 200/);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM crm_orders').get().n, 200);
    const s = (await t.crm('me', undefined, lead)).body.ordersSync; assert.equal(s.ok, false); assert.notEqual(s.day, today());
    assert.notEqual((await t.crm('orders/sync', {auto: true}, rep)).body.skipped, 'fresh'); // the automatic sync tries again
    assert.equal((await t.crm('orders/sync', {force: true}, rep)).status, 403);
    const f = await t.crm('orders/sync', {force: true}, lead);
    assert.equal(f.status, 200); assert.equal(f.body.removed, 197);
    // A normal day: 2 of 200 gone is fine.
    rows.length = 0; for (let i = 0; i < 198; i++) rows.push([String(2000 + i), 'Alpha Leaf - Fictional', addDays(today(), -(i % 100) - 1), '100', 'Invoiced', 'Sam']);
    await t.crm('orders/sync', {force: true}, lead);
    rows.splice(0, 2);
    assert.equal((await t.crm('orders/sync', {}, lead)).status, 200);
  } finally { g.restore(); }
});

test('R4: the automatic sync waits until 7:15 AM Pacific, after the bot and its check finish', async () => {
  const g = await fakeGoogle(() => bqRows([['91', 'Alpha Leaf - Fictional', '2027-01-04', '1200', 'Invoiced', 'Sam']]));
  try {
    const t = setup({GOOGLE_SA_KEY: g.key, CRM_TEST_NOW: '2027-01-05T13:00:00Z'}), lead = await t.login('lead'); // 5:00 AM PT
    await t.crm('orgs/import', {csv: STORES}, lead);
    assert.equal((await t.crm('orders/sync', {auto: true}, lead)).body.skipped, 'early');
    assert.equal(g.seen.length, 0);
    assert.equal((await t.crm('orders/sync', {}, lead)).status, 200); // "Sync now" still works early
    t.env.CRM_TEST_NOW = '2027-01-05T15:20:00Z'; // 7:20 AM PT, and the early manual sync doesn't count as today's
    const r = (await t.crm('orders/sync', {auto: true}, lead)).body; assert.equal(r.ok, true); assert.equal(r.day, '2027-01-05');
    assert.equal((await t.crm('orders/sync', {auto: true}, lead)).body.skipped, 'fresh');
  } finally { g.restore(); }
});

test('R5: a field someone cleared or unticked stays that way, and the import lists the difference', async () => {
  const t = setup(), lead = await t.login('lead'), rep = await t.login('rep');
  const csv = STORES.replace('Pipedrive ID', 'Pipedrive ID,Growth Account').replace(',1001', ',1001,yes').replace(',1002', ',1002,');
  await t.crm('orgs/import', {csv}, lead);
  assert.equal((await t.crm('org?id=WA - 1', undefined, lead)).body.org.growth, true);
  await t.crm('org', {id: 'WA - 1', growth: false, cadence: ''}, lead);
  const r = (await t.crm('orgs/import', {csv}, lead)).body;
  assert.deepEqual(r.conflicts.filter(c => c.id === 'WA - 1').map(c => c.field).sort(), ['cadence', 'growth']);
  const a = (await t.crm('org?id=WA - 1', undefined, lead)).body.org;
  assert.deepEqual([a.growth, a.cadence], [false, '']);
  // Contacts too: a phone cleared here doesn't come back.
  const pc = 'Person - ID,Person - Name,Person - Organization,Person - Email,Person - Phone,Person - Organization ID\n2101,Pat Example,Alpha Leaf - Fictional,pat@example.com,(206) 555-0100,1001';
  await t.crm('people/import', {csv: pc}, lead);
  const pid = (await t.crm('people/list', undefined, rep)).body.people[0].id;
  await t.crm('person', {id: pid, phones: ''}, rep);
  const pr = (await t.crm('people/import', {csv: pc}, lead)).body;
  assert.deepEqual(pr.conflicts.map(c => [c.field, c.app, c.file]), [['phones', '', '(206) 555-0100']]);
  assert.deepEqual((await t.crm('person?id=' + pid, undefined, rep)).body.person.phones, []);
});

/* ---------- Notes and the phone menu (Marcus, Dec 27) ---------- */

test('notes are hidden from view-only people: activity notes, deal comments, store and contact notes, quotes in learnings and insights', async () => {
  const t = setup(), lead = await t.login('lead'), rep = await t.login('rep'), other = await t.login('marketing'), vmi = await t.login('vmi');
  await t.crm('orgs/import', {csv: STORES}, lead);
  await t.crm('org', {id: 'WA - 1', notes: 'Buyer cell 206-555-0177'}, lead);
  const recent = addDays(today(), -1);
  await t.crm('pipedrive/import', {kind: 'deals', csv: `Deal - ID,Deal - Title,Deal - Value,Deal - Pipeline,Deal - Stage,Deal - Status,Deal - Owner,Deal - Organization,Deal - Organization ID,Deal - Update time,Deal - Deal created\n811,Alpha,1000,WA - Monthly Orders,1: Working This Week,open,Sam,Alpha Leaf - Fictional,1001,${recent},${recent}`}, lead);
  const d = (await t.crm('deals?pipeline=wa-monthly', undefined, rep)).body.deals[0];
  await t.crm('activity', {dealId: d.id, type: 'visit', done: true, note: 'Running low on stock of Elites; call Pat at 206-555-0177 to reorder.'}, rep);
  await t.crm('deal', {id: d.id, _updated: d._updated, note: 'Pat prefers texts 206-555-0177'}, rep);
  await t.crm('people/import', {csv: 'Person - ID,Person - Name,Person - Organization,Person - Organization ID\n2101,Pat Example,Alpha Leaf - Fictional,1001'}, lead);
  const pid = (await t.crm('people/list', undefined, lead)).body.people[0].id;
  await t.crm('person', {id: pid, notes: 'Cell 206-555-0177'}, rep);
  await t.crm('activity', {personId: pid, type: 'call', done: true, note: 'Pat says call 206-555-0177'}, rep);
  const views = async who => JSON.stringify([
    await t.crm('deal?id=' + d.id, undefined, who), await t.crm('org?id=WA - 1', undefined, who), await t.crm('person?id=' + pid, undefined, who),
    await t.crm('activities?owner=all&show=done', undefined, who), await t.crm('insights?rep=rep@demo.example', undefined, who), await t.crm('insights?rep=all', undefined, who),
    await t.crm('history?kind=org&id=WA - 1', undefined, who)]);
  for (const who of [rep, vmi, lead]) assert.ok((await views(who)).includes('555-0177'), 'notes visible');
  const seen = await views(other);
  assert.ok(!seen.includes('555-0177'), 'no notes for view only');
  assert.ok(!seen.includes('Running low'), 'no note quotes for view only');
  const deal = (await t.crm('deal?id=' + d.id, undefined, other)).body;
  assert.equal(deal.activities.length, 1); assert.equal(deal.activities[0].type, 'visit'); // the activity itself still shows
  assert.ok((await t.crm('org?id=WA - 1', undefined, other)).body.notes.learnings.some(l => l.topic === 'stock')); // topic and count, no quote
});

test('phone: the CRM menu is one scrolling line, with the market switch first', async () => {
  const css = await readFile(new URL('../public/crm/crm.css', import.meta.url), 'utf8');
  const m = css.match(/@media\s*\(max-width:\s*820px\)\s*\{([\s\S]*?)\}\s*\}/g) || [];
  const rules = m.join('\n');
  assert.match(rules, /\.top nav\{[^}]*flex-wrap:nowrap/); assert.match(rules, /\.top nav\{[^}]*overflow-x:auto/);
  assert.match(rules, /\.top nav\{[^}]*width:100%/); assert.match(rules, /\.top nav \.mkt\{[^}]*order:-1/);
});

/* ---------- Dec 28: Planner books, People sorting, Data tab, live Pipedrive, Dashboard growers ---------- */

test('Planner finds a rep\'s stores when the Users page name differs from the store list, and can plan any store-list book', async () => {
  const t = setup(), lead = await t.login('lead'), rep = await t.login('rep');
  // The store list says "Sam Example"; the Users page has this person as "Sam · Sales rep".
  await t.crm('orgs/import', {csv: STORES.replaceAll('Sam · Sales rep', 'Sam Example')}, lead);
  const p = (await t.crm('planner?rep=rep@demo.example', undefined, rep)).body;
  assert.equal(p.storeCount, 2);
  assert.deepEqual(p.books.map(b => [b.name, b.count, b.email]), [['Sam Example', 2, 'rep@demo.example']]);
  const b = (await t.crm('planner?book=' + encodeURIComponent('Sam Example'), undefined, lead)).body;
  assert.equal(b.storeCount, 2); assert.equal(b.rep, 'rep@demo.example'); assert.equal(b.repName, 'Sam Example');
  const none = (await t.crm('planner', undefined, lead)).body; assert.equal(none.storeCount, 0); assert.equal(none.books.length, 1);
  // Insights use the same books.
  const ins = (await t.crm('insights?rep=all', undefined, lead)).body.reps.find(r => r.email === 'rep@demo.example');
  assert.ok(ins, 'rep listed in insights');
});

test('People: every list shows it can be sorted, and People starts A to Z by name', async () => {
  const css = await readFile(new URL('../public/crm/crm.css', import.meta.url), 'utf8');
  assert.match(css, /th\.sorth:not\(\[aria-sort=ascending\]\):not\(\[aria-sort=descending\]\)::after\{content:" \\2195"/);
  const src = await readFile(new URL('../public/crm/crm.js', import.meta.url), 'utf8');
  const view = src.slice(src.indexOf('async function peopleView'), src.indexOf('async function personPanel'));
  assert.match(view, /sorts\['#people:plist'\] = \{c: 0, dir: 1\}/); assert.match(view, /<div class="scroll"><table class="stack"><thead>/);
});

test('Data tab: every upload and sync lives on one Managers-and-Admins tab, not on Organizations or People', async () => {
  const src = await readFile(new URL('../public/crm/crm.js', import.meta.url), 'utf8');
  assert.match(src, /\['data', 'Data'\]/); assert.match(src, /data: dataView/); assert.match(src, /k !== 'data' \|\| me\.can\.admin/);
  const part = a => src.slice(src.indexOf(a), src.indexOf('\n}\n', src.indexOf(a)));   // one function, to its closing brace
  const orgs = part('async function orgsView'), ppl = part('async function peopleView'), data = part('async function dataView');
  for (const call of ["'orgs/import'", "'orders/sync'", "'pipedrive/import'", "'people/import'", 'importSwitches(', 'exportLog(', 'pipedriveLiveBlock(']) {
    assert.ok(data.includes(call), 'Data has ' + call); assert.ok(!orgs.includes(call) && !ppl.includes(call), 'moved off Organizations/People: ' + call);
  }
});

test('Pipedrive live updates: activities added, changed and deleted in Pipedrive arrive through the webhook', async () => {
  const t = setup({PIPEDRIVE_WEBHOOK_USER: 'hook', PIPEDRIVE_WEBHOOK_PASSWORD: 's3cret-long'}), lead = await t.login('lead'), rep = await t.login('rep');
  await t.crm('orgs/import', {csv: STORES}, lead);
  const recent = addDays(today(), -2);
  await t.crm('pipedrive/import', {kind: 'deals', csv: `Deal - ID,Deal - Title,Deal - Value,Deal - Pipeline,Deal - Stage,Deal - Status,Deal - Owner,Deal - Organization,Deal - Organization ID,Deal - Update time,Deal - Deal created\n821,Alpha,1000,WA - Monthly Orders,1: Working This Week,open,Sam,Alpha Leaf - Fictional,1001,${recent},${recent}`}, lead);
  const hook = async (payload, auth = 'hook:s3cret-long') => { const r = await crm(new Request('https://preview.example/api/crm/pipedrive/webhook', {method: 'POST', headers: {'content-type': 'application/json', ...(auth ? {authorization: 'Basic ' + btoa(auth)} : {})}, body: JSON.stringify(payload)}), t.env); return {status: r.status, body: await r.json()}; };
  const v2 = (action, data) => ({meta: {action, entity: 'activity', entity_id: String(data.id), version: '2.0'}, data});
  assert.equal((await hook(v2('create', {id: 5501}), null)).status, 401);
  assert.equal((await hook(v2('create', {id: 5501}), 'hook:wrong')).status, 401);
  assert.equal((await hook(v2('create', {id: 5501, subject: 'Call buyer', type: 'call', done: false, due_date: today(), owner_name: 'Sam', deal_id: 821, org_id: 1001, note: '<p>Ask about Elites</p>'}))).status, 200);
  let a = t.db.prepare("SELECT * FROM crm_activities WHERE id='pd-5501'").get(); const d = JSON.parse(a.data);
  assert.equal(a.org_id, 'WA - 1'); assert.ok(a.deal_id); assert.equal(a.done, 0); assert.equal(d.note, 'Ask about Elites'); assert.equal(a.owner, 'rep@demo.example');
  await hook({meta: {action: 'updated', object: 'activity', id: 5501, v: 1}, current: {id: 5501, subject: 'Call buyer', type: 'call', done: true, due_date: today(), marked_as_done_time: today() + ' 17:00:00', owner_name: 'Sam', deal_id: 821, org_id: 1001, note: 'Approved'}});
  a = t.db.prepare("SELECT * FROM crm_activities WHERE id='pd-5501'").get(); assert.equal(a.done, 1); assert.equal(JSON.parse(a.data).note, 'Approved');
  // Edited in the CRM: a later Pipedrive change or delete doesn't touch it.
  await t.crm('activity', {id: 'pd-5501', note: 'Approved, 3 cases'}, rep);
  await hook(v2('change', {id: 5501, subject: 'Call buyer', type: 'call', done: false, due_date: today(), owner_name: 'Sam', note: 'reopened'}));
  await hook(v2('delete', {id: 5501}));
  a = t.db.prepare("SELECT * FROM crm_activities WHERE id='pd-5501'").get(); assert.equal(JSON.parse(a.data).note, 'Approved, 3 cases'); assert.equal(a.done, 1);
  // A new one, then deleted in Pipedrive.
  await hook(v2('create', {id: 5502, subject: 'Visit', type: 'meeting', done: false, due_date: today(), owner_name: 'Sam', org_id: 1002}));
  assert.ok(t.db.prepare("SELECT id FROM crm_activities WHERE id='pd-5502'").get());
  await hook(v2('delete', {id: 5502}));
  assert.equal(t.db.prepare("SELECT id FROM crm_activities WHERE id='pd-5502'").get(), undefined);
  // Switched off at cutover: ignored. Deals are ignored here.
  await t.crm('settings/imports', {kind: 'pipedrive', off: true}, lead);
  assert.match((await hook(v2('create', {id: 5503, subject: 'x', due_date: today()}))).body.ignored, /off/);
  assert.equal(t.db.prepare("SELECT id FROM crm_activities WHERE id='pd-5503'").get(), undefined);
  assert.equal((await hook({meta: {action: 'create', entity: 'deal'}, data: {id: 1}})).body.ignored, 'not an activity');
  const live = (await t.crm('me', undefined, lead)).body; assert.equal(live.pipedriveLiveReady, true); assert.ok(live.pipedriveLive.count >= 5);
});

test('Dashboard: biggest growers (new stores included) come before biggest declines', async () => {
  const {movers} = await import('../public/crm/views.js');
  const rows = [{id: 'a', r90: 5000, rp90: 1000}, {id: 'b', r90: 900, rp90: 4000}, {id: 'c', r90: 2500, rp90: 0}, {id: 'd', r90: 100, rp90: 150}, {id: 'e', r90: 0, rp90: 0}];
  const m = movers(rows, 10);
  assert.deepEqual(m.growers.map(r => r.id), ['a', 'c']); assert.deepEqual(m.drops.map(r => r.id), ['b', 'd']);
  const src = await readFile(new URL('../public/crm/crm.js', import.meta.url), 'utf8');
  assert.ok(src.indexOf('Biggest growers') > 0 && src.indexOf('Biggest growers') < src.indexOf('<h2 style="margin:0">Biggest declines'));
});
