import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { handle } from '../returns/core.mjs';
import { adapter } from '../returns/dev.mjs';
import { readCsv, shipmentRows, storeRows, isoDate } from '../public/returns/sheet-reader.js';

const names = ['0001_returns.sql', '0002_delivery_receipts.sql', '0003_launch_policy_proposal.sql', '0004_confirm_monthly_cap_and_manual_exceptions.sql', '0005_catalog_trust_credits.sql'];
const migrations = await Promise.all(names.map(n => readFile(new URL('../migrations/' + n, import.meta.url), 'utf8')));
const sha = s => createHash('sha256').update(s).digest('hex');

function setup(mode = 'preview') {
  const db = new DatabaseSync(':memory:');
  for (const m of migrations) db.exec(m);
  const env = { RETURNS_MODE: mode, RETURNS_DB: adapter(db) };
  const t = {
    db, env,
    async request(path, body, auth, headers = {}) {
      const r = await handle(new Request('https://preview.example/api/returns/' + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { origin: 'https://preview.example', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(auth ? { cookie: auth.cookie, 'x-csrf-token': auth.csrf } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body) }), env);
      return { status: r.status, body: await r.json() };
    },
    async login(role = 'owner') {
      const r = await handle(new Request('https://preview.example/api/returns/demo-login', { method: 'POST', headers: { origin: 'https://preview.example', 'content-type': 'application/json' }, body: JSON.stringify({ email: role + '@demo.example' }) }), env);
      const body = await r.json();
      return { cookie: r.headers.get('set-cookie').split(';')[0], csrf: body.staff.csrf };
    },
    // Live-mode staff session for an allowlisted account (live mode never uses demo roles).
    liveSession(email) {
      const raw = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, ''), csrf = 'c'.repeat(64);
      db.prepare('INSERT INTO staff_sessions VALUES(?,?,?,?)').run(sha(raw), email, Date.now() + 3600000, csrf);
      return { cookie: 'sg_staff=' + raw, csrf };
    },
  };
  return t;
}
const claim = (t, ref) => { const r = t.db.prepare('SELECT * FROM claims WHERE seq=?').get(Number(ref.slice(3)) - 1000); return { id: r.id, version: r.version, ...JSON.parse(r.data) }; };
const intake = (store, lines, more = {}) => ({ storeKey: store, email: 'buyer@cedar.example', issue: 'Leaking or clogged', note: '', lines, idempotency: crypto.randomUUID(), ...more });
const CEDAR = 'L900001:cedarretaildemo', JUNIPER = 'L900002:juniperretaildemo', CASCADE = 'L900003:cascaderetaildemo', TRIBAL = 'N:tamaracktribalretaildemo';

test('preview seeds fictional stores; lookup prices packages and applies each store window', async () => {
  const t = setup(); await t.login();
  const stores = (await t.request('stores')).body.stores;
  assert.equal(stores.length, 4);
  assert.ok(stores.every(s => s.name.includes('Demo')));
  assert.ok(stores.every(s => !('rep' in s) && !('license' in s)), 'public store list exposes names only');
  let r = (await t.request('lookup', { storeKey: CEDAR, tsid: '9000000000000101' })).body;
  assert.equal(r.found, true); assert.equal(r.unitCents, 1200); assert.equal(r.windowDays, 90); assert.equal(r.withinWindow, true);
  r = (await t.request('lookup', { storeKey: CEDAR, tsid: '9000-0000-0000-0102' })).body; // formatting is ignored
  assert.equal(r.found, true); assert.equal(r.withinWindow, false, '140 days is outside the 90-day window');
  assert.equal((await t.request('lookup', { storeKey: JUNIPER, tsid: '9000000000000201' })).body.withinWindow, true, '180-day store');
  assert.equal((await t.request('lookup', { storeKey: CASCADE, tsid: '9000000000000301' })).body.windowDays, null, 'always-paid store has no window');
  assert.equal((await t.request('lookup', { storeKey: TRIBAL, tsid: '9000000000000401' })).body.found, true, 'unlicensed store matches by name');
  assert.equal((await t.request('lookup', { storeKey: JUNIPER, tsid: '9000000000000101' })).body.found, false, 'another store’s package is never found');
});

test('barcode intake prices from order data and routes $200-or-less to the trust tier', async () => {
  const t = setup(); await t.login();
  const r = await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 2 }]));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const c = claim(t, r.body.ref);
  assert.equal(c.store, 'Cedar Retail · Demo');
  assert.equal(c.requestedCents, 2400); assert.equal(c.purchaseValueCents, 2400);
  assert.equal(c.path, 'quick'); assert.equal(c.trustTier, true); assert.equal(c.suggestedDisposition, 'onsite_destruction');
  assert.match(c.product, /2 × Demo Cart/);
  assert.equal(c.decision, 'pending', 'trust tier never auto-approves');
  assert.equal(c.lines[0].orderNumber, 'DEMO-101');
});

const allowDestroy = t => { const pol = JSON.parse(t.db.prepare("SELECT data FROM configuration WHERE key='policy'").get().data); pol.destructionEnabled = true; t.db.prepare("UPDATE configuration SET data=? WHERE key='policy'").run(JSON.stringify(pol)); };

test('a late item counts as $0 and never changes the process; quantities cannot exceed what shipped', async () => {
  const t = setup(), owner = await t.login(); allowDestroy(t);
  const good = { tsid: '9000000000000101', qty: 2 }, late = { tsid: '9000000000000102', qty: 99 };
  let c = claim(t, (await t.request('claims', intake(CEDAR, [good, late]))).body.ref);
  assert.equal(c.requestedCents, 2400, 'only the item inside the window is paid');
  assert.equal(c.lines[1].lineCents, 0); assert.equal(c.lines[1].valueCents, 13000, 'full value kept for staff, capped at the 10 units shipped');
  assert.deepEqual(c.flags, []); assert.equal(c.path, 'quick', 'same process as without the late item');
  const r = await t.request('admin/claims/' + c.id, { version: c.version, action: 'approve-destroy', approvedCents: 2400, message: 'Destroy at your store.', nextUpdate: '2026-12-30' }, owner);
  assert.equal(r.status, 200, 'no late exception or leadership needed: ' + JSON.stringify(r.body));
  const always = claim(t, (await t.request('claims', intake(CASCADE, [{ tsid: '9000000000000301', qty: 3 }]))).body.ref);
  assert.equal(always.flags.includes('late'), false); assert.equal(always.path, 'quick');
});

test('a return with only late items closes at $0 without asking Finance', async () => {
  const t = setup(), owner = await t.login(); allowDestroy(t);
  const ref = (await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000102', qty: 5 }]))).body.ref;
  let c = claim(t, ref);
  assert.equal(c.requestedCents, 0); assert.equal(c.path, 'quick');
  const r = await t.request('admin/claims/' + c.id, { version: c.version, action: 'approve-destroy', approvedCents: 0, message: 'Destroy at your store. No reimbursement is due.', nextUpdate: '2026-12-30' }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  c = claim(t, ref);
  assert.equal(c.status, 'Closed'); assert.equal(c.noReimbursement, true); assert.equal(c.paymentClockStart, undefined);
  assert.equal((await t.request('admin/credits', undefined, owner)).body.rows.some(x => x.ref === ref), false, 'not on the payments ledger');
});

test('paying for a late item anyway still needs a recorded late exception', async () => {
  const t = setup(), owner = await t.login();
  const ref = (await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 1 }, { tsid: '9000000000000102', qty: 1 }]))).body.ref;
  let c = claim(t, ref);
  const review = cents => ({ version: claim(t, ref).version, action: 'review', requestedCents: cents, purchaseValueCents: 2500, deliveryDate: c.deliveryDate, relatedGroup: c.relatedGroup, flags: [], checkProduct: true, checkQuantity: true, checkValue: true, checkTiming: true, checkDuplicates: true });
  const decide = more => ({ version: claim(t, ref).version, action: 'decision', decision: 'approved', message: 'Approved.', nextUpdate: '2026-12-30', ...more });
  assert.equal((await t.request('admin/claims/' + c.id, review(1200), owner)).status, 200);
  assert.deepEqual(claim(t, ref).flags, [], 'the priced amount needs no exception');
  assert.equal((await t.request('admin/claims/' + c.id, review(2500), owner)).status, 200);
  assert.deepEqual(claim(t, ref).flags, ['late']);
  assert.notEqual((await t.request('admin/claims/' + c.id, decide({ approvedCents: 2500 }), owner)).status, 200);
  assert.equal((await t.request('admin/claims/' + c.id, decide({ approvedCents: 2500, exceptionReason: 'Agreed with the rep' }), owner)).status, 200);
});

test('trust tier counts a store’s claims over a rolling 30 days so a return cannot be split under $200', async () => {
  const t = setup(); await t.login();
  const a = claim(t, (await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 12 }]))).body.ref);
  assert.equal(a.path, 'quick'); assert.equal(a.requestedCents, 14400);
  const b = claim(t, (await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 12 }]))).body.ref);
  assert.equal(b.relatedTotal, 28800); assert.equal(b.path, 'standard');
  // A claim from 40 days ago no longer counts.
  const old = JSON.parse(t.db.prepare('SELECT data FROM claims WHERE id=?').get(a.id).data);
  old.submissionDate = new Date(Date.now() - 40 * 86400000).toISOString();
  t.db.prepare('UPDATE claims SET data=? WHERE id=?').run(JSON.stringify(old), a.id);
  const c = claim(t, (await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 12 }]))).body.ref);
  assert.equal(c.relatedTotal, 28800, 'b + c only: a is outside the 30 days'); assert.equal(c.path, 'standard');
});

test('real imports are refused in the public preview', async () => {
  const t = setup(), lead = await t.login('lead');
  assert.equal((await t.request('admin/import/shipments', { rows: [{ tsid: '1234567', license: '1', delivered: '2026-11-01', units: 1, price: 1 }] }, lead)).status, 403);
  assert.equal((await t.request('admin/import/stores', { rows: [], importId: 'x', final: true }, lead)).status, 403);
});

test('live: OMS and 5RD imports, license-keyed lookup, staff-only lookup while intake is closed', async () => {
  const t = setup('live');
  t.env.RETURNS_STAFF = JSON.stringify({ 'lead@sungrown.example': { name: 'Lead', roles: ['lead', 'owner', 'finance'] }, 'rep@sungrown.example': { name: 'Rep', role: 'rep' } });
  const lead = t.liveSession('lead@sungrown.example'), rep = t.liveSession('rep@sungrown.example');
  const csv = 'Last Pull,9-17 to 11-17\nManifest TSID,Inventory TSID,Retained ID,Client,License No.,Order Number,Product,Product Line,Sub Product Line,Status,Original Price,Price,Transfered Units,Original Accepted Units,Accepted Units,Action Status,ReShip Order No,Dispose Inventory TSID,Return Inventory TSID,Is Finalized,Requires Action,Transferred Date,Manifested Date,Discount Amount\n'
    + '12074702195920584,12074376261602020,,Evergreen Market - Auburn,414714,53473,Full Spec - Elite - Cartridge - 1g,Full Spec,Elite,Accepted,180.0000,180.0000,15.000,15.000,15.000,n/a,,,,True,False,' + new Date(Date.now() - 10 * 86400000).toLocaleDateString('en-US') + ' 4:57:53 AM,8/13/2026,$0.00\n'
    + '12074702195920584,12074376261602020,,Evergreen Market - Auburn,414714,53473,Full Spec - Elite - Cartridge - 1g,Full Spec,Elite,Accepted,180.0000,180.0000,15.000,15.000,15.000,n/a,,,,True,False,' + new Date(Date.now() - 10 * 86400000).toLocaleDateString('en-US') + ' 4:57:53 AM,8/13/2026,$0.00\n'
    + '1,12074376261602021,,Evergreen Market - Auburn,414714,53474,Rejected item,Full Spec,Elite,Rejected,10,10,1,0,0,n/a,,,,True,False,11/01/2026 1:00:00 PM,,$0.00\n';
  const ships = shipmentRows(readCsv(csv));
  assert.equal(ships.length, 3); assert.equal(ships[0].tsid, '12074376261602020', 'all 17 digits survive');
  assert.equal((await t.request('admin/import/shipments', { rows: ships }, rep)).status, 403, 'reps cannot import');
  const imp = await t.request('admin/import/shipments', { rows: ships }, lead);
  assert.equal(imp.status, 200); assert.equal(t.db.prepare('SELECT COUNT(*) n FROM shipments').get().n, 2, 'exact duplicate rows collapse');
  const fiveRd = storeRows(readCsv('State,Sungrown ID,Name,Segment,Rep Name,License,Route,Group / Parent Company,Returns Policy Exceptions\nWA,1,Evergreen Market - All,PC 2 - Partner,X,,,,\nWA,2,Evergreen Market - Auburn,2 - Partner,Emmanuel Diaz,414714,WA - KC 07,,365\nWA,3,Old Store,5 - Closed,X,1,,,\nNJ,4,Jersey Store,4 - Prospect,X,2,,,\nWA,5,Fireweed Cannabis Company,2 - Partner,Shannon Smith,,WA - NW,,\n'));
  assert.deepEqual(fiveRd.map(s => s.name), ['Evergreen Market - Auburn', 'Fireweed Cannabis Company']);
  assert.equal((await t.request('admin/import/stores', { rows: fiveRd, importId: 'run1', final: true }, lead)).status, 200);
  const sum = (await t.request('admin/catalog', undefined, rep)).body;
  assert.equal(sum.stores.n, 2); assert.equal(sum.exceptions[0].return_window, '365'); assert.equal(sum.fallback, 'marcus@sungrown.com');
  const key = 'L414714:evergreenmarketauburn';
  assert.equal((await t.request('lookup', { storeKey: key, tsid: '12074376261602020' })).status, 503, 'public lookup stays closed until intake opens');
  const staffLookup = (await t.request('admin/lookup', { storeKey: key, tsid: '12074376261602020' }, rep)).body;
  assert.equal(staffLookup.found, true); assert.equal(staffLookup.unitCents, 1200); assert.equal(staffLookup.orderNumber, '53473'); assert.equal(staffLookup.windowDays, 365);
  assert.equal((await t.request('admin/lookup', { storeKey: key, tsid: '12074376261602021' }, rep)).body.found, false, 'rejected transfers are not returnable');
  // A second store import replaces the list: stores no longer in 5RD drop off.
  await t.request('admin/import/stores', { rows: fiveRd.slice(0, 1), importId: 'run2', final: true }, lead);
  assert.equal(t.db.prepare('SELECT COUNT(*) n FROM stores').get().n, 1);
  assert.equal(isoDate('46000'), '2025-12-09'); assert.equal(isoDate('8/17/2026 4:57:53 AM'), '2026-08-17');
});

test('rep requests reach the store’s rep (or the fallback), and the Sales Director approves 180 days', async () => {
  const t = setup('live');
  t.env.INTAKE_ENABLED = 'true';
  t.env.RETURNS_STAFF = JSON.stringify({ 'lead@sungrown.example': { name: 'Lead', roles: ['lead'] }, 'rep@sungrown.example': { name: 'Rep', role: 'rep' } });
  const lead = t.liveSession('lead@sungrown.example'), rep = t.liveSession('rep@sungrown.example');
  await t.request('admin/import/stores', { importId: 'r1', final: true, rows: [{ name: 'Store A', license: '111', rep: 'Chris Brendt' }, { name: 'Store B', license: '222', rep: 'Western Washington Rep' }] }, lead);
  await t.request('admin/rep-emails', { repEmails: { 'Chris Brendt': 'chris@sungrown.example' } }, lead);
  const ask = (storeKey, kind) => t.request('rep-request', { kind, storeKey, name: 'Buyer', email: 'buyer@store.example', note: 'Please call', idempotency: crypto.randomUUID() });
  assert.equal((await ask('L111:storea', 'slow_sellers')).status, 201);
  assert.equal((await ask('L222:storeb', 'extended_window')).status, 201);
  assert.equal((await t.request('rep-request', { kind: 'discuss', storeKey: 'L111:storea', name: 'Buyer', email: 'buyer@store.example', note: '', idempotency: crypto.randomUUID() })).status, 400, 'the open form needs a message');
  const to = t.db.prepare("SELECT recipient FROM outbox WHERE claim_id LIKE 'rep-request:%' ORDER BY rowid").all().map(r => r.recipient);
  assert.deepEqual(to, ['chris@sungrown.example', 'marcus@sungrown.com']);
  const list = (await t.request('admin/rep-requests', undefined, rep)).body.requests;
  const windowReq = list.find(r => r.kind === 'extended_window');
  assert.equal((await t.request('admin/rep-requests/' + windowReq.id, { action: 'approve', version: windowReq.version }, rep)).status, 403, 'reps cannot approve windows');
  assert.equal((await t.request('admin/rep-requests/' + windowReq.id, { action: 'approve', version: windowReq.version }, lead)).status, 200);
  assert.equal(t.db.prepare("SELECT return_window w FROM stores WHERE key='L222:storeb'").get().w, '180');
  // The approval survives the next 5RD import even before someone types 180 into 5RD.
  await t.request('admin/import/stores', { importId: 'r2', final: true, rows: [{ name: 'Store B', license: '222', rep: 'Western Washington Rep' }] }, lead);
  assert.equal(t.db.prepare("SELECT return_window w FROM stores WHERE key='L222:storeb'").get().w, '180');
});

test('support requests email the support inbox and copy the rep, with the order number', async () => {
  const t = setup('live');
  t.env.INTAKE_ENABLED = 'true';
  t.env.RETURNS_STAFF = JSON.stringify({ 'lead@sungrown.example': { name: 'Lead', roles: ['lead'] } });
  const lead = t.liveSession('lead@sungrown.example');
  await t.request('admin/import/stores', { importId: 's1', final: true, rows: [{ name: 'Store A', license: '111', rep: 'Chris Brendt' }, { name: 'Store B', license: '222', rep: 'Nobody' }] }, lead);
  await t.request('admin/rep-emails', { repEmails: { 'Chris Brendt': 'chris@sungrown.example' } }, lead);
  const send = (storeKey, kind, note) => t.request('rep-request', { kind, storeKey, name: 'Buyer', email: 'buyer@store.example', note, orderNumber: '55870', idempotency: crypto.randomUUID() });
  let r = await send('L111:storea', 'delivery', 'Missing 2 cases');
  assert.equal(r.status, 201); assert.match(r.body.message, /follow up by email/);
  assert.equal((await send('L222:storeb', 'billing', 'Invoice total is off')).status, 201);
  assert.equal((await send('L111:storea', 'other', '')).status, 400, 'support issues need a description');
  const rows = t.db.prepare("SELECT recipient, payload FROM outbox WHERE claim_id LIKE 'rep-request:%' ORDER BY rowid").all();
  assert.deepEqual(rows.map(x => x.recipient), ['marcus@sungrown.com', 'chris@sungrown.example', 'marcus@sungrown.com']);
  assert.match(JSON.parse(rows[0].payload).subject, /order 55870 · Order or delivery issue/);
  const list = (await t.request('admin/rep-requests', undefined, lead)).body.requests;
  const d = list.find(x => x.kind === 'delivery');
  assert.equal(d.orderNumber, '55870');
  assert.equal((await t.request('admin/rep-requests/' + d.id, { action: 'approve', version: d.version }, lead)).status, 400, 'no window approval on support issues');
});

test('credit settlement: pending on the next order, applied with an order number, buyer told both times', async () => {
  const t = setup(), owner = await t.login('owner'), finance = await t.login('finance'), lead = await t.login('lead');
  const ref = (await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 2 }], { paymentPreference: 'credit' }))).body.ref;
  let c = claim(t, ref);
  const act = async (auth, b) => { const r = await t.request('admin/claims/' + c.id, { version: c.version, ...b }, auth); assert.equal(r.status, 200, JSON.stringify(r.body)); c = claim(t, ref); return r; };
  await act(owner, { action: 'assign', owner: 'owner@demo.example', nextAction: 'Reviewing', nextUpdate: '2026-12-01' });
  await act(owner, { action: 'review', requestedCents: 2400, purchaseValueCents: 2400, deliveryDate: c.deliveryDate, flags: [], checkProduct: true, checkQuantity: true, checkValue: true, checkTiming: true, checkDuplicates: true });
  await act(owner, { action: 'decision', decision: 'approved', approvedCents: 2400, message: 'Approved', nextUpdate: '2026-12-01' });
  await act(owner, { action: 'transfer', jsonLink: 'https://transfers.example/return.json', manifest: { name: 'manifest.pdf', mime: 'application/pdf', body: btoa('fictional manifest') } });
  await act(owner, { action: 'records', receivedDate: '2026-11-10', recordsDate: '2026-11-10', records: 'Fictional records' });
  const first = (await t.request('admin/credits', undefined, finance)).body.rows.find(r => r.ref === ref);
  assert.equal(first.state, 'late', 'on the ledger as soon as payment is requested; records were in on Nov 10, so it is past the payment target'); assert.equal(first.method, 'credit'); assert.equal(first.color, 'red');
  await act(finance, { action: 'payment', method: 'credit', paymentDate: '2026-11-11', paidCents: 2400 });
  assert.equal(c.creditStatus, 'pending'); assert.equal(c.paymentDate, undefined); assert.match(c.nextAction, /pay the invoice total/);
  assert.equal((await t.request('admin/claims/' + c.id, { version: c.version, action: 'outcome' }, owner)).status, 400, 'cannot close before the credit is applied');
  assert.equal((await t.request('admin/claims/' + c.id, { version: c.version, action: 'credit-applied', orderNumber: 'ORD - 55001', appliedDate: '2026-11-12' }, owner)).status, 403, 'only Finance applies credits');
  await act(finance, { action: 'credit-applied', orderNumber: 'ORD - 55001', appliedDate: '2026-11-12' });
  assert.equal(c.creditOrder, 'ORD-55001'); assert.equal(c.status, 'Payment issued');
  await act(owner, { action: 'outcome' });
  assert.match(c.nextAction, /applied a \$24\.00 credit to order ORD-55001/);
  const kinds = t.db.prepare('SELECT payload FROM outbox WHERE claim_id=? ORDER BY rowid').all(c.id).map(m => JSON.parse(m.payload).subject.split(' · ')[1]);
  assert.ok(kinds.includes('Credit approved') && kinds.includes('Credit applied'));
  const mine = (await t.request('admin/credits', undefined, lead)).body.rows.find(r => r.ref === ref);
  assert.equal(mine.state, 'applied'); assert.equal(mine.color, 'green'); assert.equal(mine.appliedOrder, 'ORD-55001');
  const status = claim(t, ref);
  assert.equal(status.paymentReference, 'CREDIT-ORD-55001');
});

test('works on a database that never ran migration 0005; live policy is only changed by the migration', async () => {
  for (const mode of ['preview', 'live']) {
    const db = new DatabaseSync(':memory:');
    for (const m of migrations.slice(0, 4)) db.exec(m);
    const env = { RETURNS_MODE: mode, RETURNS_DB: adapter(db), RETURNS_STAFF: '{}' };
    const r = await handle(new Request('https://x.example/api/returns/stores', { headers: { origin: 'https://x.example' } }), env);
    assert.equal(r.status, 200);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='shipments'").get());
    const p = JSON.parse(db.prepare("SELECT data FROM configuration WHERE key='policy'").get().data);
    assert.equal(p.quickLimit, 20000);
  }
});

test('sign-in cookie works on both sungrown.com and www; failed callbacks show a readable page', async () => {
  const db = new DatabaseSync(':memory:');
  for (const m of migrations) db.exec(m);
  const env = { RETURNS_MODE: 'live', RETURNS_DB: adapter(db), GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', RETURNS_STAFF: '{}' };
  const start = await handle(new Request('https://sungrown.com/api/returns/auth/google'), env);
  assert.equal(start.status, 302);
  assert.match(start.headers.get('set-cookie'), /Domain=sungrown\.com/);
  const bad = await handle(new Request('https://www.sungrown.com/api/returns/auth/callback?state=nope&code=x'), env);
  assert.equal(bad.status, 401);
  assert.match(bad.headers.get('content-type'), /text\/html/);
  assert.match(await bad.text(), /Sign-in didn’t finish[\s\S]*Try again/);
  const preview = await handle(new Request('https://abc.sungrown-com.pages.dev/api/returns/auth/google'), env);
  assert.doesNotMatch(preview.headers.get('set-cookie'), /Domain=/, 'preview hosts keep host-only cookies');
});

test('over $1,500 (store, 30 days): leadership approves and the rep and leadership are emailed', async () => {
  const t = setup(); const owner = await t.login('owner'), lead = await t.login('lead');
  t.db.prepare("INSERT INTO shipments VALUES('big','900001','Cedar Retail · Demo','9000000000000999','DEMO-999','Demo Bulk (fictional)',500,1000,'Accepted',date('now','-5 days'),'x')").run();
  const ref = (await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000999', qty: 160 }]))).body.ref;
  let c = claim(t, ref);
  assert.equal(c.requestedCents, 160000); assert.equal(c.path, 'large');
  const mails = t.db.prepare("SELECT recipient, payload FROM outbox WHERE claim_id=?").all('large-return:' + c.id);
  assert.deepEqual(mails.map(m => m.recipient).sort(), ['lead@demo.example', 'rep@demo.example']);
  assert.match(JSON.parse(mails[0].payload).subject, /needs leadership approval/);
  const act = async (auth, b) => (await t.request('admin/claims/' + c.id, { version: claim(t, ref).version, ...b }, auth));
  await act(owner, { action: 'assign', owner: 'owner@demo.example', nextAction: 'Leadership + rep', nextUpdate: '2026-12-01' });
  await act(owner, { action: 'review', requestedCents: 160000, purchaseValueCents: 160000, deliveryDate: c.deliveryDate, flags: [], checkProduct: true, checkQuantity: true, checkValue: true, checkTiming: true, checkDuplicates: true });
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM outbox WHERE claim_id=?").get('large-return:' + c.id).n, 2, 'rep is emailed once, not on every save');
  const ownerTry = await act(owner, { action: 'decision', decision: 'approved', approvedCents: 160000, message: 'ok', nextUpdate: '2026-12-01' });
  assert.equal(ownerTry.status, 403); assert.match(ownerTry.body.error, /leadership approval/);
  assert.equal((await act(lead, { action: 'decision', decision: 'approved', approvedCents: 160000, message: 'ok', nextUpdate: '2026-12-01' })).status, 200);
});

test('live launch policy applies once from the deploy setting; preview is untouched', async () => {
  const db = new DatabaseSync(':memory:');
  for (const m of migrations) db.exec(m);
  const env = { RETURNS_MODE: 'live', RETURNS_DB: adapter(db), POLICY_LAUNCH: '2026-11-21', RETURNS_STAFF: '{}' };
  const get = () => JSON.parse(db.prepare("SELECT data FROM configuration WHERE key='policy'").get().data);
  assert.equal(get().pilotEnabled, false);
  await handle(new Request('https://sungrown.com/api/returns/config'), env);
  let p = get();
  assert.equal(p.pilotEnabled, true); assert.equal(p.destructionEnabled, true); assert.equal(p.quickLimit, 20000); assert.equal(p.approvalLimit, 150000);
  assert.equal(p.exposureCapCents, null); assert.equal(p.exposureCapPolicy, 'none'); assert.equal(p.launchVersion, '2026-11-21');
  // With no monthly cap the launch gate opens: a live store can submit once intake and approval are on.
  db.prepare("INSERT INTO stores VALUES('L1:storea','1','Store A',NULL,NULL,NULL,NULL,'90','x')").run();
  const r = await handle(new Request('https://sungrown.com/api/returns/claims', { method: 'POST', headers: { origin: 'https://sungrown.com', 'content-type': 'application/json' },
    body: JSON.stringify({ storeKey: 'L1:storea', email: 'buyer@storea.example', issue: 'Leaking or clogged', lines: [{ tsid: '1234567890', qty: 2, issue: 'Leaking or clogged' }], idempotency: crypto.randomUUID() }) }), { ...env, INTAKE_ENABLED: 'true', POLICY_APPROVED: 'true', RETURNS_DB: adapter(db) });
  assert.equal(r.status, 201, await r.clone().text());
  // A later manual change is not overwritten by the same launch version on a fresh isolate.
  p.destructionEnabled = false; db.prepare("UPDATE configuration SET data=? WHERE key='policy'").run(JSON.stringify(p));
  await handle(new Request('https://sungrown.com/api/returns/config'), { ...env, RETURNS_DB: adapter(db) });
  assert.equal(get().destructionEnabled, false);
});

test('returns owner can authorize onsite destruction for trust-tier returns; larger ones need leadership', async () => {
  const t = setup(); const owner = await t.login('owner'), lead = await t.login('lead');
  // preview policy: turn destruction on (live gets it from the launch policy)
  const p = JSON.parse(t.db.prepare("SELECT data FROM configuration WHERE key='policy'").get().data); p.destructionEnabled = true;
  t.db.prepare("UPDATE configuration SET data=? WHERE key='policy'").run(JSON.stringify(p));
  const go = async (ref, auth, b) => { const c = claim(t, ref); return t.request('admin/claims/' + c.id, { version: c.version, ...b }, auth); };
  const prep = async (ref, cents) => { const c = claim(t, ref);
    await go(ref, owner, { action: 'assign', owner: 'owner@demo.example', nextAction: 'x', nextUpdate: '2026-12-01' });
    await go(ref, owner, { action: 'review', requestedCents: cents, purchaseValueCents: cents, deliveryDate: c.deliveryDate, flags: [], checkProduct: true, checkQuantity: true, checkValue: true, checkTiming: true, checkDuplicates: true });
    const d = await go(ref, owner, { action: 'decision', decision: 'approved', approvedCents: cents, message: 'ok', nextUpdate: '2026-12-01' }); assert.equal(d.status, 200, JSON.stringify(d.body)); };
  const small = (await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 2 }]))).body.ref;
  await prep(small, 2400);
  assert.equal((await go(small, owner, { action: 'destruction', message: 'Destroy onsite', nextUpdate: '2026-12-01' })).status, 200);
  const mid = (await t.request('claims', intake(JUNIPER, [{ tsid: '9000000000000201', qty: 20 }]))).body.ref;
  assert.equal(claim(t, mid).path, 'standard');
  await prep(mid, 23000);
  assert.equal((await go(mid, owner, { action: 'destruction', message: 'Destroy onsite', nextUpdate: '2026-12-01' })).status, 403);
  assert.equal((await go(mid, lead, { action: 'destruction', message: 'Destroy onsite', nextUpdate: '2026-12-01' })).status, 200, 'destruction is still possible above $200 with leadership');
});

test('each item carries its own reason and note; mixed reasons roll up for the return', async () => {
  const t = setup(); await t.login();
  const lines = [{ tsid: '9000000000000101', qty: 1, issue: 'Won’t fire', note: '1 of 2 dead on arrival' }, { tsid: '9000000000000102', qty: 1, issue: 'Leaking or clogged' }];
  let r = await t.request('claims', intake(CEDAR, lines, { issue: undefined }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  let c = claim(t, r.body.ref);
  assert.equal(c.issue, 'Multiple reasons (see items)');
  assert.equal(c.lines[0].issue, 'Won’t fire'); assert.equal(c.lines[0].note, '1 of 2 dead on arrival');
  assert.match(c.product, /Won’t fire \(1 of 2 dead on arrival\)/);
  c = claim(t, (await t.request('claims', intake(CEDAR, [lines[1]], { issue: undefined }))).body.ref);
  assert.equal(c.issue, 'Leaking or clogged', 'one shared reason becomes the return’s reason');
  r = await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 1 }], { issue: undefined }));
  assert.equal(r.status, 400, 'a barcode item still needs a reason');
  r = await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 1, issue: 'Made up' }], { issue: undefined }));
  assert.equal(r.status, 400);
});

test('buyers can find their own deliveries by product name', async () => {
  const t = setup(); await t.login(); await t.request('stores');
  let r = await t.request('product-search', { storeKey: CEDAR, q: 'demo cart sunrise' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.matches.length >= 1);
  assert.match(r.body.matches[0].product, /Sunrise/);
  assert.equal(r.body.matches[0].tsid, '9000000000000101');
  r = await t.request('product-search', { storeKey: CEDAR, q: 'demo cart sunrse' });
  assert.ok(r.body.matches.some(m => /Sunrise/.test(m.product)), 'one misspelled word still finds it');
  r = await t.request('product-search', { storeKey: CEDAR, q: 'zzzz qqqq' });
  assert.equal(r.body.matches.length, 0);
  r = await t.request('product-search', { storeKey: JUNIPER, q: 'sunrise' });
  assert.ok(!r.body.matches.some(m => m.tsid === '9000000000000101'), 'never shows another store’s deliveries');
  assert.equal((await t.request('product-search', { storeKey: CEDAR, q: 'a' })).status, 400);
});

test('payments ledger: open credits age into "check due" after 90 days, pay out by check, and export to CSV', async () => {
  const t = setup(), owner = await t.login('owner'), finance = await t.login('finance');
  const ref = (await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 1 }], { paymentPreference: 'credit' }))).body.ref;
  let c = claim(t, ref);
  const act = async (auth, b) => { const r = await t.request('admin/claims/' + c.id, { version: c.version, ...b }, auth); assert.equal(r.status, 200, JSON.stringify(r.body)); c = claim(t, ref); return r; };
  await act(owner, { action: 'assign', owner: 'owner@demo.example', nextAction: 'Reviewing', nextUpdate: '2026-12-01' });
  await act(owner, { action: 'review', requestedCents: 1200, purchaseValueCents: 1200, deliveryDate: c.deliveryDate, flags: [], checkProduct: true, checkQuantity: true, checkValue: true, checkTiming: true, checkDuplicates: true });
  await act(owner, { action: 'decision', decision: 'approved', approvedCents: 1200, message: 'Approved', nextUpdate: '2026-12-01' });
  await act(owner, { action: 'transfer', jsonLink: 'https://transfers.example/return.json', manifest: { name: 'manifest.pdf', mime: 'application/pdf', body: btoa('fictional manifest') } });
  await act(owner, { action: 'records', receivedDate: '2026-08-01', recordsDate: '2026-08-01', records: 'Fictional records' });
  await act(finance, { action: 'payment', method: 'credit', paymentDate: '2026-08-02', paidCents: 1200 });
  const row = l => l.find(x => x.ref === ref);
  let led = (await t.request('admin/credits', undefined, finance)).body;
  assert.equal(led.checkDays, 90);
  assert.equal(row(led.rows).state, 'due', 'unused for 90+ days'); assert.equal(row(led.rows).color, 'red');
  assert.equal(row(led.rows).checkDueOn, '2026-10-31');
  assert.equal((await t.request('admin/claims/' + c.id, { version: c.version, action: 'credit-to-check', paymentReference: 'CHK-7001', paymentDate: '2026-11-20' }, owner)).status, 403, 'only Finance');
  await act(finance, { action: 'credit-to-check', paymentReference: 'CHK-7001', paymentDate: '2026-11-20' });
  assert.equal(c.creditStatus, 'converted'); assert.equal(c.paymentMethod, 'check'); assert.match(c.nextAction, /paid out as a check \(CHK-7001\)/);
  led = (await t.request('admin/credits', undefined, finance)).body;
  assert.equal(row(led.rows).state, 'sent'); assert.equal(row(led.rows).method, 'check'); assert.equal(row(led.rows).checkNumber, 'CHK-7001');
  assert.ok(t.db.prepare('SELECT payload FROM outbox WHERE claim_id=?').all(c.id).some(m => /Credit paid by check/.test(JSON.parse(m.payload).subject)));
  const r = await handle(new Request('https://preview.example/api/returns/admin/credits?format=csv', { headers: { cookie: finance.cookie } }), t.env);
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/csv/); assert.match(r.headers.get('content-disposition'), /payments-ledger/);
  const csv = await r.text(); assert.match(csv, /^Return,Store,License,Rep,Check or credit,Amount,Status/); assert.match(csv, new RegExp(ref + ',.*,Check,12\\.00,Check sent,Picked up'));
  await act(owner, { action: 'outcome' });
  assert.equal(c.status, 'Closed');
});

test('store credits stay off in production until CREDITS_ENABLED=true', async () => {
  const t = setup();
  t.env.RETURNS_MODE = 'live'; t.env.INTAKE_ENABLED = 'true'; t.env.POLICY_APPROVED = 'true';
  assert.equal((await t.request('config')).body.credits, false);
  t.env.CREDITS_ENABLED = 'true';
  assert.equal((await t.request('config')).body.credits, true);
});

// ---------- Dec 21, 2026: two lanes, transfer details, list upload, team emails ----------

const linkFor = (t, id) => { const m = t.db.prepare("SELECT payload FROM outbox WHERE claim_id=? ORDER BY rowid DESC").get(id); return new URL(JSON.parse(m.payload).link).hash.slice(7); };
const teamMail = (t, id) => t.db.prepare("SELECT recipient, payload FROM outbox WHERE claim_id=? ORDER BY rowid").all('team:' + id).map(m => ({ to: m.recipient, subject: JSON.parse(m.payload).subject }));

test('every return from a listed store needs barcodes; reasons name the actual problem', async () => {
  const t = setup(); await t.login();
  const bad = await t.request('claims', { storeKey: CEDAR, email: 'buyer@cedar.example', issue: 'Leaking or clogged', product: '3 carts', idempotency: crypto.randomUUID() });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /barcode/);
  const ok = await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 1, issue: 'User error' }, { tsid: '9000000000000102', qty: 1, issue: 'Uncertain' }]));
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal((await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 1, issue: 'Customer return' }]))).status, 400, 'generic "customer return" is not a reason');
  const c = claim(t, ok.body.ref);
  assert.deepEqual(teamMail(t, c.id).map(m => m.to), ['owner@demo.example'], 'the returns team hears about every new return');
});

test('a pasted or uploaded list finds barcodes and quantities in the store’s own deliveries', async () => {
  const t = setup(); await t.login();
  let r = await t.request('list-read', { storeKey: CEDAR, text: 'Package, Qty\n9000-0000-0000-0101, 3\n9000000000000102\n9000000000000201 2\nnot a barcode 12' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.lines.map(l => [l.tsid, l.qty, l.qtyGuessed]), [['9000000000000101', 3, false], ['9000000000000102', 1, true]]);
  assert.deepEqual(r.body.missing, ['9000000000000201'], 'another store’s package is never added');
  const pdf = btoa('%PDF-1.4\n1 0 obj<</Length 60>>stream\nBT (9000000000000101   2) Tj ET\nendstream endobj\n%%EOF');
  r = await t.request('list-read', { storeKey: CEDAR, pdf });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.lines[0].tsid, '9000000000000101');
  assert.equal((await t.request('list-read', { storeKey: CEDAR, text: 'nothing here' })).status, 400);
});

test('$200 or less: Alexa authorizes destruction at the store, payment is requested at once, Sales Director copied', async () => {
  const t = setup(), owner = await t.login('owner'), finance = await t.login('finance');
  const pol = JSON.parse(t.db.prepare("SELECT data FROM configuration WHERE key='policy'").get().data); pol.destructionEnabled = true;
  t.db.prepare("UPDATE configuration SET data=? WHERE key='policy'").run(JSON.stringify(pol));
  const ref = (await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 2 }]))).body.ref;
  let c = claim(t, ref);
  const act = async (auth, b) => { const r = await t.request('admin/claims/' + c.id, { version: c.version, ...b }, auth); assert.equal(r.status, 200, JSON.stringify(r.body)); c = claim(t, ref); return r; };
  await act(owner, { action: 'assign', owner: 'owner@demo.example', nextAction: 'Reviewing', nextUpdate: '2026-12-30' });
  await act(owner, { action: 'review', requestedCents: 2400, purchaseValueCents: 2400, deliveryDate: c.deliveryDate, flags: [], checkProduct: true, checkQuantity: true, checkValue: true, checkTiming: true, checkDuplicates: true });
  await act(owner, { action: 'decision', decision: 'approved', approvedCents: 2400, message: 'Approved', nextUpdate: '2026-12-30' });
  await act(owner, { action: 'destruction', message: 'Destroy at your store.', nextUpdate: '2026-12-30' });
  assert.equal(c.status, 'Check or credit requested'); assert.ok(c.paymentClockStart); assert.equal(c.blocker, 'Finance');
  assert.ok(teamMail(t, c.id).some(m => m.to === 'lead@demo.example' && /Destroy at the store/.test(m.subject)), 'Sales Director sees it');
  const s = (await t.request('status', undefined, null, { authorization: 'Bearer ' + linkFor(t, c.id) })).body.claim;
  assert.equal(s.lane, 'destroy'); assert.equal(s.transfer.needed, false, 'no JSON link or manifest for destruction');
  await act(finance, { action: 'payment', method: 'check', paymentDate: c.paymentClockStart, paidCents: 2400, paymentReference: 'CHK-9100', invoiceNumber: 'INV-77' });
  const row = (await t.request('admin/credits', undefined, finance)).body.rows.find(r => r.ref === ref);
  assert.equal(row.state, 'sent'); assert.equal(row.invoice, 'INV-77'); assert.equal(row.lane, 'Destroyed at store'); assert.equal(row.checkNumber, 'CHK-9100');
});

test('over $200 is picked up: the store sends its JSON link and CCRS manifest before pickup', async () => {
  const t = setup(), owner = await t.login('owner'), fulfillment = await t.login('fulfillment');
  const ref = (await t.request('claims', intake(JUNIPER, [{ tsid: '9000000000000201', qty: 20 }]))).body.ref;
  let c = claim(t, ref);
  assert.equal(c.path, 'standard');
  const act = async (auth, b, status = 200) => { const r = await t.request('admin/claims/' + c.id, { version: c.version, ...b }, auth); assert.equal(r.status, status, JSON.stringify(r.body)); c = claim(t, ref); return r; };
  await act(owner, { action: 'assign', owner: 'owner@demo.example', nextAction: 'Reviewing', nextUpdate: '2026-12-30' });
  await act(owner, { action: 'review', requestedCents: 23000, purchaseValueCents: 23000, deliveryDate: c.deliveryDate, flags: [], checkProduct: true, checkQuantity: true, checkValue: true, checkTiming: true, checkDuplicates: true });
  await act(owner, { action: 'decision', decision: 'approved', approvedCents: 23000, message: 'Approved', nextUpdate: '2026-12-30' });
  await act(owner, { action: 'pickup', pickupDate: '2026-12-29', message: 'Our driver comes Tuesday.', nextUpdate: '2026-12-29' });
  assert.match(c.nextAction, /JSON link and CCRS manifest/); assert.equal(c.blocker, 'store transfer details');
  await act(fulfillment, { action: 'picked-up', pickedUpDate: '2026-12-21', nextUpdate: '2026-12-29' }, 400);
  await act(owner, { action: 'records', receivedDate: '2026-12-21', recordsDate: '2026-12-21', records: 'x' }, 400);
  const auth = { authorization: 'Bearer ' + linkFor(t, c.id) };
  let s = (await t.request('status', undefined, null, auth)).body.claim;
  assert.equal(s.lane, 'pickup'); assert.equal(s.transfer.needed, true);
  assert.equal((await t.request('transfer', { jsonLink: 'not a link' }, null, auth)).status, 400);
  let r = await t.request('transfer', { jsonLink: 'https://transfers.example/juniper.json' }, null, auth);
  assert.equal(r.status, 200); assert.match(r.body.message, /also attach your CCRS manifest/);
  r = await t.request('transfer', { manifest: { name: 'ccrs.pdf', mime: 'application/pdf', body: btoa('fictional manifest') } }, null, auth);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.claim.transfer.needed, false);
  c = claim(t, ref);
  assert.equal(c.blocker, 'pickup');
  assert.deepEqual(teamMail(t, c.id).filter(m => /JSON link/.test(m.subject)).map(m => m.to).sort(), ['lead@demo.example', 'owner@demo.example', 'rep@demo.example'], 'returns, rep and Sales Director');
  await act(fulfillment, { action: 'picked-up', pickedUpDate: '2026-12-21', nextUpdate: '2026-12-29' });
  assert.equal(c.status, 'Picked up');
  await act(owner, { action: 'records', receivedDate: '2026-12-21', recordsDate: '2026-12-21', records: 'All 20 received', alreadyReimbursed: true });
  assert.equal(c.status, 'Closed'); assert.equal(c.alreadyReimbursed, true);
  assert.equal((await t.request('admin/credits', undefined, owner)).body.rows.some(r => r.ref === ref), false, 'nothing owed, so not on the payments ledger');
  // A store update reaches the returns team.
  await t.request('followup', { message: 'Thanks!', idempotency: crypto.randomUUID() }, null, auth);
  assert.ok(teamMail(t, c.id).some(m => m.to === 'owner@demo.example' && /Update from the store/.test(m.subject)));
});

test('$200 or less in one step: Returns Department approval authorizes destruction and asks Finance, with one email to the store', async () => {
  const t = setup(), owner = await t.login('owner');
  const pol = JSON.parse(t.db.prepare("SELECT data FROM configuration WHERE key='policy'").get().data); pol.destructionEnabled = true;
  t.db.prepare("UPDATE configuration SET data=? WHERE key='policy'").run(JSON.stringify(pol));
  const ref = (await t.request('claims', intake(CEDAR, [{ tsid: '9000000000000101', qty: 2 }]))).body.ref;
  let c = claim(t, ref);
  const before = t.db.prepare('SELECT COUNT(*) n FROM outbox WHERE claim_id=?').get(c.id).n;
  const r = await t.request('admin/claims/' + c.id, { version: c.version, action: 'approve-destroy', approvedCents: 2400, message: 'Destroy at your store.', nextUpdate: '2026-12-30' }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  c = claim(t, ref);
  assert.equal(c.decision, 'approved'); assert.equal(c.approvedCents, 2400); assert.equal(c.owner, 'owner@demo.example');
  assert.equal(c.status, 'Check or credit requested'); assert.ok(c.destructionAuthorizedAt); assert.ok(c.paymentClockStart);
  assert.equal(t.db.prepare('SELECT COUNT(*) n FROM outbox WHERE claim_id=?').get(c.id).n - before, 1, 'one email to the store');
  assert.ok(teamMail(t, c.id).some(m => m.to === 'lead@demo.example'), 'Sales Director copied');
  const big = claim(t, (await t.request('claims', intake(JUNIPER, [{ tsid: '9000000000000201', qty: 20 }]))).body.ref);
  assert.equal((await t.request('admin/claims/' + big.id, { version: big.version, action: 'approve-destroy', message: 'x', nextUpdate: '2026-12-30' }, owner)).status, 403, 'over $200 is a pickup unless leadership says otherwise');
});
