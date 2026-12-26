import {test} from 'node:test'; import assert from 'node:assert/strict'; import {DatabaseSync} from 'node:sqlite'; import {readFile} from 'node:fs/promises';
import {handle as returns} from '../returns/core.mjs'; import {handle as crm} from '../crm/core.mjs'; import {handle as vmi} from '../vmi/core.mjs'; import {adapter} from '../returns/dev.mjs';
import {buildBlock, schedule, typicalOrder, statusOf, isoWeek, eligibleOrders, addDays} from '../crm/engine.mjs';
import {parseStores, parseOrders, csvRows, isoDate} from '../crm/import.mjs';
// Fictional stores and orders only. Real store data lives in the private database.

const START = '2026-12-07', AS_OF = '2026-12-05'; // block W50–W53
const store = (id, name, o = {}) => ({id, name, kind: 'store', market: 'WA', rep: 'Rep A', cadence: '4', ...o});
const order = (client, date, total, no = Math.random().toString(36).slice(2)) => ({orderNo: no, client, date, total, status: 'Invoiced'});

test('dates: ISO weeks, Monday blocks', () => {
  assert.equal(isoWeek('2026-12-07'), 50); assert.equal(isoWeek('2026-12-28'), 53); assert.equal(isoWeek('2027-01-04'), 1); assert.equal(isoWeek('2026-01-05'), 2);
  assert.equal(isoDate('12/6/2026'), '2026-12-06'); assert.equal(isoDate('2026-12-06'), '2026-12-06');
});

test('orders: dedupe by number, drop cancelled and zero', () => {
  const ok = eligibleOrders([order('A', '2026-12-01', 100, '1'), order('A', '2026-12-01', 900, '1'), {...order('A', '2026-12-01', 50, '2'), status: 'Cancelled'}, order('A', '2026-12-01', 0, '3')]);
  assert.equal(ok.length, 1); assert.equal(ok[0].total, 100);
});

test('value is the average positive order week, rounded up to $100; status by days since last order', () => {
  assert.equal(typicalOrder([order('A', '2026-11-02', 1000), order('A', '2026-11-03', 230), order('A', '2026-11-16', 1500)]), 1400); // weeks: 1230, 1500 -> 1365 -> 1400
  assert.equal(statusOf('2026-11-20', AS_OF), 'Active'); assert.equal(statusOf('2026-10-01', AS_OF), 'Slipping'); assert.equal(statusOf('2026-08-01', AS_OF), 'Lapsed'); assert.equal(statusOf(null, AS_OF), 'New');
});

test('scheduling: cadence from last order, VMI colours on fixed calendars', () => {
  assert.deepEqual(schedule({cadence: 2, lastOrder: '2026-11-30'}, START).dues, ['2026-12-14', '2026-12-28']);
  assert.deepEqual(schedule({cadence: 4, lastOrder: '2026-10-20'}, START).dues, ['2026-12-07']); // overdue -> week 1
  assert.deepEqual(schedule({cadence: 2, vmiStatus: 'yes', vmiWeek: 'Blue'}, START).dues, ['2026-12-14', '2026-12-28']); // odd ISO weeks 51, 53
  assert.deepEqual(schedule({cadence: 2, vmiStatus: 'auto', vmiWeek: 'Orange'}, START).dues, ['2026-12-07', '2026-12-21']);
  assert.equal(schedule({cadence: 1, vmiStatus: 'yes', vmiWeek: 'Weekly'}, START).dues.length, 4);
  assert.deepEqual(schedule({cadence: 4, vmiStatus: 'yes', vmiWeek: '3'}, START).dues, ['2026-12-21']);
  assert.match(schedule({cadence: 2, vmiStatus: 'yes', vmiWeek: 'Brown'}, START).problem, /isn't a known VMI week/);
  assert.match(schedule({cadence: 3, vmiStatus: 'yes', vmiWeek: 'Blue'}, START).problem, /2-week cadence/);
  assert.match(schedule({cadence: 'x'}, START).problem, /whole number/);
  // paused VMI is scheduled like a normal store
  assert.deepEqual(schedule({cadence: 4, vmiStatus: 'pause', vmiWeek: 'Blue', lastOrder: '2026-11-23'}, START).dues, ['2026-12-21']);
});

test('the block: scheduled, recovery, split groups as Point / Support, VMI and Growth in titles', () => {
  const orgs = [
    store('WA - 1', 'Alpha Leaf', {cadence: '2', growth: true}),
    store('WA - 2', 'Bravo Buds'),
    {id: 'PC - 1', name: 'Charlie Group - All', kind: 'parent', market: 'WA', rep: 'Rep A', cadence: '2', vmiStatus: 'yes', vmiWeek: 'Orange', vmiSpecialist: 'Spec One'},
    store('WA - 3', 'Charlie North', {rollsUp: true, parentName: 'Charlie Group - All', cadence: ''}),
    store('WA - 4', 'Charlie South', {rollsUp: true, parentName: 'Charlie Group - All', cadence: '', rep: 'Rep B', sharedRole: 'Support'}),
    store('WA - 5', 'Delta Dormant'),
    store('WA - 6', 'Echo Orphan', {rollsUp: true, parentName: 'Nobody - All'}),
  ];
  const orders = [order('Alpha Leaf', '2026-11-30', 1800), order('alpha  leaf', '2026-11-16', 2100), order('Bravo Buds', '2026-10-10', 900), order('Charlie North', '2026-11-30', 1500), order('Charlie South', '2026-11-30', 1200), order('Delta Dormant', '2026-06-01', 700), order('Unknown Shop', '2026-11-30', 500)];
  const r = buildBlock({orgs, orders, start: START, asOf: AS_OF});
  const titles = r.leads.map(l => l.title).sort();
  assert.deepEqual(titles, [
    'W50 | Recover | Bravo Buds',
    'W50 | VMI | Charlie Group - All [Point]', 'W50 | VMI | Charlie Group - All [Support]',
    'W51 | Growth | Alpha Leaf',
    'W52 | VMI | Charlie Group - All [Point]', 'W52 | VMI | Charlie Group - All [Support]',
    'W53 | Growth | Alpha Leaf',
  ]);
  const recover = r.leads.find(l => l.type === 'Recovery'); assert.equal(recover.value, 1500); assert.equal(recover.key, 'B2026-12-07|WA - 2|Rep A|Recover');
  const point = r.leads.find(l => l.title === 'W50 | VMI | Charlie Group - All [Point]');
  assert.equal(point.rep, 'Rep A'); assert.equal(point.value, 1500); assert.deepEqual(point.stores.map(s => [s.name, s.vmi, s.specialist]), [['Charlie North', true, 'Spec One']]);
  assert.equal(r.leads.find(l => l.title.startsWith('W51')).value, 2000); // (1800 + 2100) / 2 = 1950 -> 2000
  assert.ok(r.problems.some(p => p.name === 'Echo Orphan'));
  assert.deepEqual(r.unmatched, [{client: 'Unknown Shop', count: 1}]);
  assert.equal(r.totals.leads, 7);
});

test('5rd and Cultivera CSVs are read by header', () => {
  const s = parseStores(csvRows('State,Sungrown ID,Name,Rep Name,Buyer Type,Group / Parent Company,Growth Account,VMI Status,VMI Week,Desired Cadence (Weeks),Store Name\nWA,WA - 1,Alpha,Rep A,,,yes,,,2,Alpha Leaf Co\nWA - Group,PC - 1,Charlie - All,Rep A,,,,yes,Blue,2,\nWA,WA - 3,Charlie N,Rep A,Parent Company,Charlie - All,,,,,\nWA,WA - 1,Dupe,Rep A,,,,,,,'));
  assert.equal(s.orgs.length, 3); assert.equal(s.problems.length, 1);
  assert.deepEqual([s.orgs[0].growth, s.orgs[0].aliases, s.orgs[1].kind, s.orgs[2].rollsUp], [true, ['Alpha Leaf Co'], 'parent', true]);
  assert.match(parseStores(csvRows('Name\nx')).problems[0], /Missing columns/);
  const o = parseOrders(csvRows('Order #,Submitted Date,Client,Status,Order Total,Grand Total\n1,12/6/2026,Alpha,Sublotted,100,"$1,245.0"'));
  assert.deepEqual(o.orders[0], {orderNo: '1', client: 'Alpha', date: '2026-12-06', status: 'Sublotted', total: 1245, rep: '', market: 'WA'});
});

/* ---------- the API ---------- */
const migrationNames = ['0001_returns.sql', '0002_delivery_receipts.sql', '0003_launch_policy_proposal.sql', '0004_confirm_monthly_cap_and_manual_exceptions.sql', '0005_catalog_trust_credits.sql', '0008_vmi.sql', '0010_vmi_contacts.sql', '0011_vmi_groups.sql', '0012_crm.sql'];
const migrations = await Promise.all(migrationNames.map(n => readFile(new URL('../migrations/' + n, import.meta.url), 'utf8')));
function setup() {
  const db = new DatabaseSync(':memory:'); for (const m of migrations) db.exec(m);
  const env = {RETURNS_MODE: 'preview', RETURNS_DB: adapter(db)};
  const call = (fn, base) => async (path, body, auth) => { const r = await fn(new Request(`https://preview.example/api/${base}/` + path, {method: body === undefined ? 'GET' : 'POST', headers: {origin: 'https://preview.example', ...(body !== undefined ? {'content-type': 'application/json'} : {}), ...(auth ? {cookie: auth.cookie, 'x-csrf-token': auth.csrf} : {})}, body: body === undefined ? undefined : JSON.stringify(body)}), env); return {status: r.status, body: await r.json()}; };
  const t = {db, env, returns: call(returns, 'returns'), crm: call(crm, 'crm'), vmi: call(vmi, 'vmi')};
  t.login = async role => { const r = await fns(t, role); return r; };
  return t;
}
async function fns(t, role) { const r = await returns(new Request('https://preview.example/api/returns/demo-login', {method: 'POST', headers: {origin: 'https://preview.example', 'content-type': 'application/json'}, body: JSON.stringify({email: role + '@demo.example'})}), t.env); const b = await r.json(); return {cookie: r.headers.get('set-cookie').split(';')[0], csrf: b.staff.csrf}; }

const STORES = `State,Sungrown ID,Name,Rep Name,Buyer Type,Group / Parent Company,Shared Role,Desired Cadence (Weeks),VMI Status,VMI Week,VMI Specialist
WA,WA - 1,Alpha Leaf - Fictional,Sam · Sales rep,,,,2,,,
WA - Group,PC - 1,Charlie Group - All (Fictional),Sam · Sales rep,,,,2,yes,Orange,Jordan · VMI specialist
WA,WA - 3,Charlie North - Fictional,Sam · Sales rep,Parent Company,Charlie Group - All (Fictional),,,,,
WA,WA - 4,Charlie South - Fictional,Sam · Sales rep,Parent Company,Charlie Group - All (Fictional),,,,,`;
const ORDERS = `Order #,Submitted Date,Client,Status,Grand Total
1,${addDays(AS_OF, -5)},Alpha Leaf - Fictional,Invoiced,1800
2,${addDays(AS_OF, -5)},Charlie North - Fictional,Invoiced,1500
3,${addDays(AS_OF, -5)},Charlie South - Fictional,Invoiced,1200`;

test('API: import, preview, generate deals and VMI board entries, move a deal, log activity, close the block', async () => {
  const t = setup(), lead = await t.login('lead'), rep = await t.login('rep'), spec = await t.login('vmi');
  assert.equal((await t.crm('me')).status, 401);
  assert.equal((await t.crm('orgs/import', {csv: STORES}, rep)).status, 403);
  const pv = await t.crm('orgs/preview', {csv: STORES}, lead); assert.equal(pv.body.count, 4); assert.equal(pv.body.added, 4);
  assert.equal((await t.crm('orgs/import', {csv: STORES}, lead)).status, 200);
  const oi = await t.crm('orders/import', {csv: ORDERS}, lead); assert.equal(oi.body.count, 3); assert.deepEqual(oi.body.unmatched, []);
  const p = await t.crm('engine/preview', {start: START, asOf: AS_OF}, lead);
  assert.equal(p.status, 200); assert.equal(p.body.label, 'W50–W53');
  assert.deepEqual(p.body.leads.map(l => l.title).sort(), ['W50 | VMI | Charlie Group - All (Fictional)', 'W51 | Alpha Leaf - Fictional', 'W52 | VMI | Charlie Group - All (Fictional)', 'W53 | Alpha Leaf - Fictional']);
  assert.equal((await t.crm('engine/generate', {start: START, asOf: AS_OF}, rep)).status, 403);
  const g = await t.crm('engine/generate', {start: START, asOf: AS_OF}, lead);
  assert.equal(g.body.created, 4); assert.equal(g.body.vmiAdded, 4); // 2 stores x 2 weeks
  assert.equal((await t.crm('engine/generate', {start: START, asOf: AS_OF}, lead)).body.created, 0); // safe to re-run
  const board = await t.vmi('week?w=2026-12-07', undefined, spec);
  assert.deepEqual(board.body.orders.map(o => o.store).sort(), ['Charlie North - Fictional', 'Charlie South - Fictional']);
  assert.equal(board.body.orders[0].lead.source, 'CRM lead engine');
  const deals = (await t.crm('deals?block=' + START, undefined, rep)).body.deals;
  assert.equal(deals.length, 4); assert.ok(deals.every(d => d.stage === 'pool' && d.owner === 'rep@demo.example'));
  const d = deals.find(x => x.title.startsWith('W51'));
  assert.equal((await t.crm('deal', {id: d.id, stage: 'working'}, spec)).status, 403); // VMI specialists view the CRM
  const moved = await t.crm('deal', {id: d.id, stage: 'approved', value: 2100, _updated: d._updated}, rep);
  assert.equal(moved.body.deal.stageName, '4: Approved - This Week');
  assert.equal((await t.crm('deal', {id: d.id, stage: 'working', _updated: d._updated}, rep)).status, 409); // stale
  assert.equal((await t.crm('activity', {dealId: d.id, type: 'call', done: true, note: 'Buyer approved'}, rep)).status, 200);
  const full = await t.crm('deal?id=' + d.id, undefined, rep);
  assert.equal(full.body.activities.length, 1); assert.ok(full.body.history.some(h => /Approved - This Week/.test(h.text)));
  const an = await t.crm('analytics?block=' + START, undefined, lead);
  assert.equal(an.body.byRep['Sam · Sales rep'].approved, 2100); assert.equal(an.body.byRep['Sam · Sales rep'].planned > 0, true);
  const c = await t.crm('blocks/close', {block: START}, lead); assert.deepEqual([c.body.won, c.body.lost], [1, 3]);
  const org = await t.crm('org?id=PC - 1', undefined, rep); assert.equal(org.body.members.length, 2); assert.equal(org.body.orders.length, 2);
});

test('a group whose stores keep different schedules gets one lead per Monday for the stores due', () => {
  const orgs = [
    {id: 'PC - 9', name: 'Bay Group - All', kind: 'parent', market: 'WA', rep: 'Rep A'},
    store('WA - 91', 'Bay Black', {rollsUp: true, parentName: 'Bay Group - All', cadence: '1', vmiStatus: 'Auto', vmiWeek: 'Both'}),
    store('WA - 92', 'Bay Yellow', {rollsUp: true, parentName: 'Bay Group - All', cadence: '1', vmiStatus: 'Auto', vmiWeek: 'Weekly'}),
    store('WA - 93', 'Bay Green', {rollsUp: true, parentName: 'Bay Group - All', cadence: '2', vmiStatus: 'Yes', vmiWeek: 'Blue'}),
  ];
  const orders = ['Bay Black', 'Bay Yellow', 'Bay Green'].map(n => order(n, '2026-11-30', 2000));
  const r = buildBlock({orgs, orders, start: START, asOf: AS_OF});
  const byWeek = Object.fromEntries(r.leads.map(l => [l.week, l.stores.map(s => s.name)]));
  assert.deepEqual(byWeek[50], ['Bay Black', 'Bay Yellow']);                 // weekly ("Both" = every week)
  assert.deepEqual(byWeek[51], ['Bay Black', 'Bay Yellow', 'Bay Green']);    // Blue = odd weeks
  assert.equal(r.leads.length, 4);
  assert.ok(r.leads.every(l => l.title.includes('VMI | Bay Group - All')));
  assert.equal(r.leads.find(l => l.week === 51).value, 6000);
  assert.equal(r.leads.find(l => l.week === 52).value, 4000);
});

test('people import reads Master Contacts and Pipedrive exports, skips archived rows', async () => {
  const {parsePeople} = await import('../crm/import.mjs');
  const mc = parsePeople([['Contact ID', 'Name', 'Company / Store', 'Email', 'Other emails', 'Pipedrive labels', 'Archive'],
    ['C-1', 'Pat Example', 'Store A', 'Pat@Example.com', 'pat2@example.com', 'Lead Buyer', ''],
    ['C-2', 'Old Contact', 'Store A', 'old@example.com', '', '', 'merge']]);
  assert.equal(mc.people.length, 1); assert.equal(mc.skipped, 1);
  assert.deepEqual(mc.people[0].emails, ['pat@example.com', 'pat2@example.com']);
  assert.ok(mc.people[0].leadBuyer);
  const pd = parsePeople([['Person - ID', 'Person - Name', 'Person - Organization', 'Person - Email', 'Person - Organization ID'], ['2101', 'Alex Example', 'Store B', 'alex@example.com', '1568']]);
  assert.equal(pd.people[0].key, 'pd2101'); assert.equal(pd.people[0].pipedriveOrgId, '1568');
});

test('five Pipedrive boards: hand-added deals land in the right board, stages stay on their board, group deals carry their company', async () => {
  const t = setup(), lead = await t.login('lead'), rep = await t.login('rep');
  await t.crm('orgs/import', {csv: STORES}, lead); await t.crm('orders/import', {csv: ORDERS}, lead);
  const me = (await t.crm('me', undefined, rep)).body;
  assert.deepEqual(me.pipelines.map(p => p.name), ['WA - Monthly Orders', 'NJ - Monthly Orders', 'WA - New Business', 'NJ - New Business', 'New Market Opportunities']);
  assert.equal(me.pipelines.find(p => p.key === 'nj-new').stages.length, 9);
  const nd = (await t.crm('deal', {orgName: 'Puffin Partners (Fictional)', value: 5000, pipeline: 'new-markets'}, rep)).body.deal;
  assert.equal(nd.stage, 'nm-identified'); assert.equal(nd.block, null); assert.equal(nd.title, 'Puffin Partners (Fictional)');
  assert.equal((await t.crm('deal', {id: nd.id, stage: 'working', _updated: nd._updated}, rep)).status, 400);
  const nb = (await t.crm('deal', {orgId: 'WA - 3', value: 1200, pipeline: 'wa-new'}, rep)).body.deal;
  assert.equal(nb.stage, 'wa-lead-in');
  const won = (await t.crm('deal', {id: nb.id, stage: 'wa-order', labels: ['Organic', 'Not a label'], finalized: 'Needs Date', _updated: nb._updated}, rep)).body.deal;
  assert.ok(won.approvedAt); assert.deepEqual(won.labels, ['Organic']); assert.equal(won.finalized, 'Needs Date');
  const moved = (await t.crm('deal', {id: won.id, pipeline: 'nj-new', _updated: won._updated}, rep)).body.deal;
  assert.equal(moved.stage, 'nj-lead-in');
  const list = (await t.crm('deals?pipeline=nj-new', undefined, rep)).body.deals;
  assert.equal(list.length, 1); assert.equal(list[0].group, 'Charlie Group - All (Fictional)');
  assert.equal((await t.crm('deals?pipeline=wa-new', undefined, rep)).body.deals.length, 0);
});
