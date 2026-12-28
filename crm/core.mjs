// Sungrown CRM API (/api/crm/*): organizations, orders, the lead engine, deals, activities.
// The Pipedrive replacement. Sign-in is the shared staff session (cookie sg_staff).
// This repository is public: store names, buyers and sales live only in D1.
import {staffSession, staffDirectory, rolesOf} from '../returns/core.mjs';
import {readSheetTab, matchSpecialist} from '../vmi/plan.mjs';
import {SCHEMA as VMI_SCHEMA} from '../vmi/core.mjs';
import {csvRows, parseStores, parseOrders, parsePeople} from './import.mjs';
import {writeSheetTab} from '../vmi/plan.mjs';
import {parseDealsCsv, parseActivitiesCsv, pullPipedrive, DEAL_DAYS, ACTIVITY_DAYS, plainNote as plainNoteText} from './pipedrive.mjs';
import {buildBlock, mondayOf, addDays, isoWeek, blockMondays, norm} from './engine.mjs';
import {plan, repInsights, repStats, median, learnings, activityCounts} from './insights.mjs';
import {bigQuery} from '../performance/auto.mjs';

const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow'}});
function fail(message, status = 400) { throw Object.assign(new Error(message), {status}); }
const q = (env, sql, ...args) => env.RETURNS_DB.prepare(sql).bind(...args);
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const clean = (s, n = 2000) => String(s ?? '').trim().slice(0, n);
const today = () => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles'}).format(new Date());
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

// Who may do what. Everyone signed in can see the CRM.
export const WORK_ROLES = ['rep', 'manager', 'lead'];     // move deals, log activities, edit their deals
export const ADMIN_ROLES = ['manager', 'lead'];          // import data, run the lead engine, close blocks
// Buyer emails and phones: Sales, Managers, Admins, and VMI specialists (who look buyers up but can't export).
// Everyone else signed in (view only, contractors, other teams) sees names and roles only.
export const CONTACT_ROLES = ['rep', 'manager', 'lead', 'vmi'];
export const EXPORT_ROLES = ['rep', 'manager', 'lead'];   // CSV and Google Sheets exports, each one logged

// The deal boards, copied stage for stage from Pipedrive (ids kept so the mirror can place each deal on the same column there).
// Stage: [key, name, Pipedrive stage id, flags]. flags: won = counts as approved / won; lost = counts as lost; rot = days before a deal in it goes stale.
export const PIPELINES = [
  {key: 'wa-monthly', name: 'WA - Monthly Orders', pipedriveId: 2, market: 'WA', blocks: true, stages: [
    ['pool', '0: Monthly Lead Pool', 91], ['working', '1: Working This Week', 10, {rot: 7}], ['followed', '2: Followed Up Wednesday', 22],
    ['noconvert', '3: Did not Convert This Week', 90], ['approved', '4: Approved - This Week', 14, {won: 1, rot: 7}], ['prior', '5: Approved - Prior Weeks', 15, {won: 1}], ['likely-lost', '6: Likely Lost', 108, {lost: 1}]]},
  {key: 'nj-monthly', name: 'NJ - Monthly Orders', pipedriveId: 13, market: 'NJ', blocks: true, stages: [
    ['nj-pool', '0: Monthly Lead Pool', 94], ['nj-working', '1: Working This Week', 95], ['nj-followed', '2: Followed Up', 96],
    ['nj-pastdue', '3: Past Due - Still Working', 97], ['nj-approved', '4: Approved', 98, {won: 1}], ['nj-prior', '5: Orders from Prior Weeks', 99, {won: 1}]]},
  {key: 'wa-new', name: 'WA - New Business', pipedriveId: 10, market: 'WA', stages: [
    ['wa-lead-in', 'Lead In', 64], ['wa-intro', 'Intro Phone Call Made', 65], ['wa-reached', 'Reached Buyer', 69], ['wa-samples', 'Trade Samples Received', 72],
    ['wa-proposal', 'Proposal Made', 66], ['wa-warm', 'Next to Convert (Warm)', 85], ['wa-order', 'Order Made', 68, {won: 1}],
    ['wa-archive', 'Archive (End of month / quarter only)', 93], ['wa-stale', 'Stale Leads', 104, {lost: 1}]]},
  {key: 'nj-new', name: 'NJ - New Business', pipedriveId: 9, market: 'NJ', stages: [
    ['nj-lead-in', 'Lead In', 55], ['nj-non-gp', 'Non GP Partner', 107], ['nj-intro', 'Intro Phone Call Made', 60], ['nj-reached', 'Reached Buyer', 57],
    ['nj-samples', 'Metrc / Parking Lot Samples Received', 63], ['nj-proposal', 'Proposal Made', 100], ['nj-warm', 'Next to Convert (Warm)', 101],
    ['nj-order', 'Order Made', 102, {won: 1}], ['nj-archive', 'Archive (End of Month/Quarter Only)', 103]]},
  {key: 'new-markets', name: 'New Market Opportunities', pipedriveId: 7, market: 'All', stages: [
    ['nm-identified', 'Opportunity Identified', 44], ['nm-contact', 'Contact Made', 45], ['nm-intermediary', 'Intermediary Contact Meeting', 106],
    ['nm-exploratory', 'Exploratory Meeting', 46], ['nm-onsite', 'Onsite Visit', 47], ['nm-structuring', 'Deal Structuring', 49],
    ['nm-agreement', 'Agreement', 48, {won: 1}], ['nm-stale', 'Stale / Dead End', 105, {lost: 1}]]},
];
export const STAGES = PIPELINES.flatMap(p => p.stages.map(([key, name, pd, fl = {}]) => [key, name, pd, {...fl, pipeline: p.key}]));
const STAGE_KEYS = STAGES.map(s => s[0]);
const stageOf = k => STAGES.find(s => s[0] === k);
const pipeOf = k => PIPELINES.find(p => p.key === k);
const isWon = k => !!stageOf(k)?.[3].won, isLost = k => !!stageOf(k)?.[3].lost;
const DEFAULT_PIPE = 'wa-monthly';
// Pipedrive's activity types, plus Task.
export const ACTIVITY_NAMES = {call: 'Call', meeting: 'Meeting', 'demo-meeting': 'Demo Meeting', visit: 'Store Visit', sample: 'Samples', 'buyer-experience': 'Buyer Experience', email: 'Email', text: 'Text', 'shelf-snapshot': 'Shelf Snapshot', 'vendor-day': 'Vendor Day', task: 'Task'};
export const ACTIVITY_TYPES = Object.keys(ACTIVITY_NAMES);
const ACTIVITY_OUTCOMES = ['Connected', 'Left voicemail', 'No answer', 'Completed', 'Rescheduled', 'No show', 'Cancelled'];
const activityType = v => { const k = String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); return ACTIVITY_TYPES.includes(k) ? k : ({'store-visit': 'visit', samples: 'sample', 'samples-drop': 'sample'})[k] || (Object.entries(ACTIVITY_NAMES).find(([, n]) => n.toLowerCase() === String(v || '').toLowerCase().trim()) || ['task'])[0]; };
// Pipedrive's lost reasons and deal labels, as they are there today.
const LOST_REASONS = ['No Response', 'Deferred to later week', 'Insufficient Sell-Through - All', 'Insufficient Sell-Through - Specific Category', "Buyer Didn't Have Time", 'No Allocated Budget', 'Received Delivery This Week', 'Store closed or sold', 'Other'];
const DEAL_LABELS = ['VMI', 'Organic', 'Growth Account', 'No Order This Week - Confirmed', 'Marcus Leads', 'Bobby Leads', 'Priority A Stores (NJ)', 'Priority B Stores (NJ)', 'Priority C Stores (NJ)'];
const FINALIZED = ['Yes', 'Needs Date', 'Needs Total'];

export const SCHEMA = `CREATE TABLE IF NOT EXISTS crm_orgs(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS crm_orders(order_no TEXT PRIMARY KEY,client TEXT NOT NULL,org_id TEXT,date TEXT NOT NULL,total REAL NOT NULL,status TEXT,market TEXT,rep TEXT);
CREATE INDEX IF NOT EXISTS crm_orders_date ON crm_orders(date);
CREATE INDEX IF NOT EXISTS crm_orders_org ON crm_orders(org_id,date);
CREATE TABLE IF NOT EXISTS crm_deals(id TEXT PRIMARY KEY,key TEXT,block TEXT,due TEXT,owner TEXT,stage TEXT NOT NULL,status TEXT NOT NULL,org_id TEXT,data TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS crm_deals_key ON crm_deals(key);
CREATE INDEX IF NOT EXISTS crm_deals_block ON crm_deals(block,stage);
CREATE INDEX IF NOT EXISTS crm_deals_org ON crm_deals(org_id);
CREATE TABLE IF NOT EXISTS crm_activities(id TEXT PRIMARY KEY,deal_id TEXT,org_id TEXT,due TEXT,done INTEGER NOT NULL DEFAULT 0,owner TEXT,data TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS crm_activities_deal ON crm_activities(deal_id);
CREATE INDEX IF NOT EXISTS crm_activities_owner ON crm_activities(owner,done,due);
CREATE TABLE IF NOT EXISTS crm_events(id TEXT PRIMARY KEY,deal_id TEXT NOT NULL,at TEXT NOT NULL,who TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS crm_events_deal ON crm_events(deal_id,at);
CREATE TABLE IF NOT EXISTS crm_settings(key TEXT PRIMARY KEY,data TEXT NOT NULL,updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS crm_people(id TEXT PRIMARY KEY,key TEXT,name TEXT NOT NULL,org_id TEXT,data TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS crm_people_key ON crm_people(key);
CREATE INDEX IF NOT EXISTS crm_people_org ON crm_people(org_id);
CREATE TABLE IF NOT EXISTS crm_exports(id TEXT PRIMARY KEY,at TEXT NOT NULL,email TEXT NOT NULL,who TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,rows INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS crm_exports_at ON crm_exports(at);
CREATE TABLE IF NOT EXISTS crm_history(id TEXT PRIMARY KEY,kind TEXT NOT NULL,record_id TEXT NOT NULL,at TEXT NOT NULL,who TEXT NOT NULL,field TEXT NOT NULL,before TEXT,after TEXT);
CREATE INDEX IF NOT EXISTS crm_history_record ON crm_history(kind,record_id,at)`;
let ready = false;
async function ensure(env) { if (ready) return; for (const sql of (SCHEMA + ';' + VMI_SCHEMA).split(';').map(s => s.trim()).filter(Boolean)) await q(env, sql).run(); ready = true; }

/* ---------- records ---------- */
const orgRow = r => ({id: r.id, name: r.name, kind: r.kind, ...JSON.parse(r.data)});
const allOrgs = async env => (await q(env, 'SELECT * FROM crm_orgs ORDER BY name').all()).results.map(orgRow);
const dealRow = r => { const d = {id: r.id, key: r.key, block: r.block, due: r.due, owner: r.owner, stage: r.stage, status: r.status, orgId: r.org_id, ...JSON.parse(r.data), created: r.created, _updated: r.updated}; d.pipeline = pipeOf(d.pipeline) ? d.pipeline : d.pipeline === 'new-business' ? 'wa-new' : (stageOf(d.stage)?.[3].pipeline || DEFAULT_PIPE); return d; };
async function loadDeal(env, id) { const r = await q(env, 'SELECT * FROM crm_deals WHERE id=?', id).first(); if (!r) fail('Deal not found.', 404); return dealRow(r); }
async function saveDeal(env, d) {
  const {id, key, block, due, owner, stage, status, orgId, created, _updated, ...data} = d; const at = now();
  const r = await q(env, 'UPDATE crm_deals SET block=?,due=?,owner=?,stage=?,status=?,org_id=?,data=?,updated=? WHERE id=? AND updated=?', block ?? null, due, owner, stage, status, orgId, JSON.stringify(data), at, id, _updated).run();
  if (!r.meta.changes) fail('Someone else just changed this deal. Refresh and try again.', 409);
  d._updated = at; return d;
}
const event = (env, dealId, who, kind, text) => q(env, 'INSERT INTO crm_events VALUES(?,?,?,?,?,?)', uid(), dealId, now(), clean(who, 120), kind, clean(text, 2000)).run();
async function setting(env, k, fallback) { const r = await q(env, 'SELECT data FROM crm_settings WHERE key=?', k).first(); return r ? JSON.parse(r.data) : fallback; }
const setSetting = (env, k, v) => q(env, 'INSERT INTO crm_settings VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data,updated=excluded.updated', k, JSON.stringify(v), now()).run();

/* ---------- app edits win over imports (panel review item 1) ---------- */
// Once someone edits a store, contact, deal or activity here, it carries appEdited {at, by, fields}. From then on an import
// only fills fields that are blank here and nobody changed, and lists every field where the file says something else (the
// app value stays). A field a person cleared or unticked counts as their choice (R5).
// The first import of each kind after this update can't tell older edits apart, so it treats every record that way and
// lists every difference, blanks included, for a Manager or Admin to approve (R1). Ticked conflicts ("accept", as
// "<id>|<field>") take the file's value; the rest keep the app value and the record is protected from then on.
const blank = v => v == null || v === '' || v === false || (Array.isArray(v) && !v.length);
const show = v => Array.isArray(v) ? v.join(', ') : v == null ? '' : v === false ? 'no' : v === true ? 'yes' : String(v);
const META = new Set(['id', 'key', 'name', 'kind', 'orgId', 'created', '_updated', 'appEdited', 'notes', 'closed']);
function fillBlanks(old, incoming, ref, conflicts, {strict = false, accept = {has: () => false}} = {}) {
  const out = {...old}, touched = new Set(old.appEdited?.fields || []);
  for (const [k, f] of Object.entries(incoming)) {
    if (META.has(k) || blank(f) || show(old[k]) === show(f)) continue;
    if (accept.has(ref.id + '|' + k)) out[k] = f;
    else if (blank(old[k]) && !strict && !touched.has(k)) out[k] = f;
    else conflicts.push({...ref, field: k, app: show(old[k]), file: show(f)});
  }
  return out;
}
const changedKeys = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(k => !['_updated', 'appEdited', 'created'].includes(k) && show(before[k]) !== show(after[k]));
const editMark = (rec, who, fields) => ({at: now(), by: who, fields: [...new Set([...(rec.appEdited?.fields || []), ...fields])]});
// Which imports have had their first reviewed run since this update (R1).
const reviewed = async env => await setting(env, 'import-reviewed', {});
async function markReviewed(env, kind) { const r = await reviewed(env); if (!r[kind]) await setSetting(env, 'import-reviewed', {...r, [kind]: now()}); }
const acceptSet = b => { const set = new Set((Array.isArray(b.accept) ? b.accept : []).slice(0, 5000).map(x => clean(x, 120))); return {has: k => b.acceptAll === true || set.has(k)}; };
// One history row per field that changed (stores and contacts). Imports log too, so a bad import can be traced and undone.
function historyRows(env, kind, id, who, before, after) {
  const at = now();
  return changedKeys(before, after).map(k => q(env, 'INSERT INTO crm_history VALUES(?,?,?,?,?,?,?,?)', uid(), kind, id, at, clean(who, 120), k, show(before[k]).slice(0, 2000), show(after[k]).slice(0, 2000)));
}
async function runBatches(env, stmts) { for (let i = 0; i < stmts.length; i += 100) await env.RETURNS_DB.batch(stmts.slice(i, i + 100)); }
// Imports can be switched off one by one at cutover (Organizations → Import).
const IMPORT_KINDS = {stores: 'Store list', people: 'People', pipedrive: 'Pipedrive'};
async function importAllowed(env, kind) { const off = await setting(env, 'imports-off', {}); if (off[kind]) fail(`${IMPORT_KINDS[kind]} imports are turned off: the CRM is the source now. A Manager or Admin can turn them back on under Organizations → Import.`, 409); }
const ENGINE_DEFAULTS = {recoveryValue: 1500, minOrder: 0, anchors: {}};
const blockLabel = b => { const w = isoWeek(b); return `W${w}–W${isoWeek(addDays(b, 21))}`; };

/* ---------- source sheets (read once with the site's service account, or upload a CSV) ---------- */
const SOURCE_SHEET = env => env.CRM_SOURCE_SHEET_ID || '1MrvjxtpXVBlO2FyJNrGSqfbaj-qUpLvboSNb9P_hYcs';
async function table(env, b, tab, label) {
  if (typeof b.csv === 'string' && b.csv.trim()) return {table: csvRows(b.csv.slice(0, 6000000)), source: 'upload'};
  const t = await readSheetTab(env, SOURCE_SHEET(env), tab, label);
  if (!t) fail(`Upload the ${label} as a CSV (no Google service account is connected).`, 409);
  return {table: t, source: 'sheet'};
}

// Store list: replaces rows by Sungrown ID. A store edited here keeps its values: the file only fills blanks, and every
// difference is listed as a conflict. Notes and closed always stay as they are here.
async function importStores(env, me, b, commit) {
  await importAllowed(env, 'stores');
  const {table: t, source} = await table(env, b, env.CRM_STORES_TAB || '5rd', 'store list (5rd tab)');
  const {orgs, problems} = parseStores(t);
  const existing = new Map((await allOrgs(env)).map(o => [o.id, o]));
  const strict = !(await reviewed(env)).stores, accept = acceptSet(b);
  let added = 0, changed = 0; const conflicts = [], stmts = [], who = 'Store import · ' + me.name;
  for (const o of orgs) {
    const old = existing.get(o.id);
    let next;
    if (!old) next = o;
    else if (old.appEdited || strict) {
      const before = conflicts.length;
      next = {...fillBlanks(old, o, {id: o.id, name: old.name}, conflicts, {strict, accept}), name: o.name, kind: o.kind};
      const kept = conflicts.slice(before).map(c => c.field);
      if (kept.length) next.appEdited = editMark(old, 'Kept at import review · ' + me.name, kept);
    } else next = {...old, ...o, notes: old.notes, closed: old.closed};
    if (!old) added++; else if (JSON.stringify(old) !== JSON.stringify(next)) changed++;
    const {id, name, kind, ...data} = next;
    stmts.push(q(env, 'INSERT INTO crm_orgs VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,data=excluded.data,updated=excluded.updated', id, name, kind, JSON.stringify(data), now()));
    if (old) stmts.push(...historyRows(env, 'org', id, who, old, next));
  }
  if (commit) {
    await runBatches(env, stmts);
    await setSetting(env, 'stores-import', {at: now(), by: me.name, source, count: orgs.length, conflicts: conflicts.length, conflictList: conflicts.slice(0, 300)});
    await markReviewed(env, 'stores');
    await matchOrders(env);
  }
  return {source, firstReview: strict, count: orgs.length, stores: orgs.filter(o => o.kind === 'store').length, parents: orgs.filter(o => o.kind === 'parent').length, added, changed, conflicts: conflicts.slice(0, 300), conflictCount: conflicts.length, problems: problems.slice(0, 30)};
}

// Cancelled and void orders never count anywhere: they aren't stored, and one cancelled after it came in is deleted.
const CANCELLED = /cancel|void/i;
const LIVE = "COALESCE(status,'') NOT LIKE '%cancel%' AND COALESCE(status,'') NOT LIKE '%void%'";
const orderRow = (env, o) => q(env, 'INSERT INTO crm_orders(order_no,client,date,total,status,market,rep) VALUES(?,?,?,?,?,?,?) ON CONFLICT(order_no) DO UPDATE SET client=excluded.client,date=excluded.date,total=excluded.total,status=excluded.status,market=excluded.market,rep=excluded.rep', clean(o.orderNo, 40), clean(o.client, 200), o.date, o.total, clean(o.status, 60), o.market, clean(o.rep, 120));

// Orders from a file (NJ, or WA when BigQuery can't be reached): upsert by order number, then match each client to a store.
async function importOrders(env, me, b) {
  const {table: t, source} = await table(env, b, env.CRM_ORDERS_TAB || 'Data - 2026 Cultivera Summary', 'Cultivera order summary');
  const {orders, problems} = parseOrders(t, b.market === 'NJ' ? 'NJ' : 'WA');
  const live = orders.filter(o => !CANCELLED.test(o.status || '')), gone = orders.filter(o => CANCELLED.test(o.status || ''));
  await runBatches(env, [...live.map(o => orderRow(env, o)), ...gone.map(o => q(env, 'DELETE FROM crm_orders WHERE order_no=?', clean(o.orderNo, 40))), q(env, `DELETE FROM crm_orders WHERE NOT (${LIVE})`)]);
  const m = await matchOrders(env);
  await setSetting(env, 'orders-import', {at: now(), by: me.name, source, count: live.length});
  return {source, count: live.length, cancelled: gone.length, latest: live.reduce((a, o) => o.date > a ? o.date : a, ''), ...m, problems: problems.slice(0, 20)};
}

// WA orders from the BigQuery copy of Cultivera's Order Summary (refreshed by the bot each morning). Every sync replaces the
// whole true-up window: orders changed in Cultivera are updated, orders no longer there are removed, cancelled ones skipped.
// Orders older than the window and NJ orders are left alone. Runs once a day when someone first opens the CRM, or on demand.
const SYNC_DAYS = env => Math.min(800, Math.max(14, Number(env.CRM_ORDERS_WINDOW_DAYS) || 120));
const ORDERS_SQL = t => `SELECT CAST(order_id AS STRING), client_name, FORMAT_DATE('%F', submitted_date), CAST(grand_total AS STRING), status, submitted_by FROM \`${t}.order_summary\` WHERE submitted_date BETWEEN @from AND @to AND order_id IS NOT NULL`;
// The BigQuery bot and its accuracy check finish about 7 AM Pacific, so the automatic sync waits until 7:15 (R4).
// A sync that would remove more than 5% of the window (and at least 10 orders) is stopped and changes nothing; a Manager
// or Admin can override it with "Sync anyway" (R3). A failed or stopped sync doesn't count as today's, so it's retried.
const SYNC_AFTER = '07:15';
const clock = env => env.RETURNS_MODE === 'preview' && env.CRM_TEST_NOW ? new Date(env.CRM_TEST_NOW) : new Date();
const pacific = (d, o) => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles', ...o}).format(d);
const maxRemoved = n => Math.max(10, Math.ceil(n * 0.05));
async function syncOrders(env, me, b) {
  const last = await setting(env, 'orders-sync', null), t0 = clock(env), day = pacific(t0, {}), hhmm = pacific(t0, {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
  if (b.auto && hhmm < SYNC_AFTER) return {...(last || {}), skipped: 'early', after: SYNC_AFTER};
  if (b.auto && last && ((last.day === day && last.auto) || (last.started && t0 - Date.parse(last.started) < 10 * 60000))) return {...last, skipped: last.day === day && last.auto ? 'fresh' : 'running'};
  const days = b.days ? Math.min(800, Math.max(14, Math.round(Number(b.days)) || 0)) : SYNC_DAYS(env), from = addDays(day, -days);
  const t = `${env.BIGQUERY_PROJECT || 'sungrown'}.${env.BIGQUERY_DATASET || 'sungrown_data'}`; if (!/^[\w.-]+$/.test(t)) fail('Bad BigQuery settings.', 500);
  await setSetting(env, 'orders-sync', {...(last || {}), started: now()});
  let rows;
  try { rows = await bigQuery(env, ORDERS_SQL(t), {from, to: day}); }
  catch (e) { await setSetting(env, 'orders-sync', {...(last || {}), started: null, ok: false, error: e.message, failedAt: now(), by: me.name}); throw e; }
  const orders = rows.map(([orderNo, client, date, total, status, rep]) => ({orderNo, client: client || '', date, total: Math.round(Number(total) * 100) / 100 || 0, status: status || '', rep: rep || '', market: 'WA'})).filter(o => o.orderNo && isDate(o.date));
  const live = orders.filter(o => !CANCELLED.test(o.status)), keep = new Set(live.map(o => clean(o.orderNo, 40)));
  if (!live.length) { await setSetting(env, 'orders-sync', {...(last || {}), started: null, ok: false, error: 'BigQuery returned no orders for the window, so nothing was changed.', failedAt: now(), by: me.name}); fail('BigQuery returned no orders for the window, so nothing was changed.', 502); }
  const here = (await q(env, "SELECT order_no FROM crm_orders WHERE COALESCE(market,'WA')='WA' AND date>=? AND date<=?", from, day).all()).results.map(r => r.order_no);
  const removed = here.filter(n => !keep.has(n));
  if (removed.length > maxRemoved(here.length) && !b.force) {
    const msg = `Stopped: this sync would remove ${removed.length} of ${here.length} orders already here for ${from} to ${day}, more than the ${maxRemoved(here.length)} allowed. BigQuery may be part-way through a refresh, so nothing was changed. Try again later, or a Manager or Admin can choose Sync anyway.`;
    await setSetting(env, 'orders-sync', {...(last || {}), started: null, ok: false, error: msg, failedAt: now(), by: me.name, wouldRemove: removed.length});
    fail(msg, 409);
  }
  await runBatches(env, [...live.map(o => orderRow(env, o)), ...removed.map(n => q(env, 'DELETE FROM crm_orders WHERE order_no=?', n)), q(env, `DELETE FROM crm_orders WHERE NOT (${LIVE})`)]);
  const m = await matchOrders(env);
  const res = {ok: true, day, auto: !!b.auto || hhmm >= SYNC_AFTER, at: now(), by: b.auto ? 'Daily sync' : me.name, from, to: day, count: live.length, removed: removed.length, forced: !!b.force, skipped: orders.length - live.length, latest: live.reduce((a, o) => o.date > a ? o.date : a, ''), started: null};
  await setSetting(env, 'orders-sync', res);
  return {...res, unmatched: m.unmatched};
}
async function matchOrders(env) {
  const alias = new Map();
  for (const o of await allOrgs(env)) if (o.kind !== 'parent') for (const n of [o.name, ...(o.aliases || [])]) if (norm(n) && !alias.has(norm(n))) alias.set(norm(n), o.id);
  const names = (await q(env, 'SELECT client,org_id,COUNT(*) n FROM crm_orders GROUP BY client,org_id').all()).results;
  const unmatched = []; const stmts = [];
  for (const r of names) { const id = alias.get(norm(r.client)) || null; if (id !== r.org_id) stmts.push(q(env, 'UPDATE crm_orders SET org_id=? WHERE client=?', id, r.client)); if (!id) unmatched.push({client: r.client, count: r.n}); }
  for (let i = 0; i < stmts.length; i += 100) await env.RETURNS_DB.batch(stmts.slice(i, i + 100));
  return {unmatched: unmatched.sort((a, b) => b.count - a.count).slice(0, 50)};
}

/* ---------- lead engine ---------- */
async function runEngine(env, b) {
  const start = mondayOf(isDate(b.start) ? b.start : today());
  const asOf = isDate(b.asOf) ? b.asOf : today();
  const settings = {...ENGINE_DEFAULTS, ...(await setting(env, 'engine', {}))};
  const market = ['WA', 'NJ'].includes(b.market) ? b.market : null;
  const all = await allOrgs(env);
  if (!all.length) fail('Import the store list first (Organizations → Import).', 409);
  const orgs = market ? all.filter(o => o.market === market) : all;
  const orders = (await q(env, `SELECT order_no orderNo,client,org_id orgId,date,total,status FROM crm_orders WHERE date>=? AND date<=? AND ${LIVE}`, addDays(asOf, -400), asOf).all()).results;
  const res = buildBlock({orgs, orders, start, asOf, ...settings});
  const keys = new Set((await q(env, 'SELECT key FROM crm_deals WHERE block=?', start).all()).results.map(r => r.key));
  res.leads.forEach(l => { l.exists = keys.has(l.key); });
  res.label = blockLabel(start); res.market = market || 'All';
  return res;
}

// Generate: one deal per lead in 0 Lead Pool (existing keys are skipped, so running twice is safe),
// then put the VMI stores on the VMI board for their due Monday.
async function generate(env, me, b) {
  const res = await runEngine(env, b);
  const people = Object.entries(await staffDirectory(env)).map(([email, m]) => ({email, name: m.name || email, roles: rolesOf(m)}));
  const repEmail = name => (people.find(p => norm(p.name) === norm(name)) || {}).email || '';
  let created = 0, vmiAdded = 0; const at = now(), stmts = [];
  // Built as batches, not a query per lead: a full block is hundreds of leads, and one Cloudflare request may make only
  // so many database calls. Each "created" event is only written if its deal insert went in (same batch, runs in order).
  for (const l of res.leads) {
    if (l.exists) continue;
    const id = uid();
    const pipe = String(l.market || '').toUpperCase().startsWith('NJ') ? 'nj-monthly' : 'wa-monthly';
    const data = {pipeline: pipe, stageAt: at, title: l.title, value: l.value, type: l.type, labels: l.labels, role: l.role, mode: l.mode, week: l.week, orgName: l.orgName, pipedriveOrgId: l.pipedriveOrgId, market: l.market, contact: l.contact, address: l.address, stores: l.stores, ownerName: l.rep, planned: l.value, source: 'lead engine'};
    stmts.push(q(env, 'INSERT OR IGNORE INTO crm_deals VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, l.key, l.block, l.due, repEmail(l.rep) || l.rep, pipeOf(pipe).stages[0][0], 'open', l.orgId, JSON.stringify(data), at, at),
      q(env, 'INSERT INTO crm_events SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM crm_deals WHERE id=?)', uid(), id, at, clean(me.name, 120), 'created', `Created by the lead engine (${res.label}).`, id));
  }
  for (let i = 0; i < stmts.length; i += 100) (await env.RETURNS_DB.batch(stmts.slice(i, i + 100))).forEach((r, j) => { if ((i + j) % 2 === 0 && r.meta.changes) created++; });
  if (b.feedVmi !== false) vmiAdded = await feedVmi(env, me, res.leads.filter(l => l.labels.includes('VMI')), people);
  await setSetting(env, 'last-run', {block: res.block, label: res.label, at, by: me.name, created, vmiAdded});
  return {block: res.block, label: res.label, created, skipped: res.leads.length - created, vmiAdded, problems: res.problems.length};
}

// VMI board entries: one per store and due Monday. Stores already on the board that week are left alone.
async function feedVmi(env, me, leads, people) {
  const pool = [...people.filter(p => p.roles.some(r => ['vmi', 'lead'].includes(r))), ...people];
  let added = 0; const stmts = [];
  if (!leads.length) return 0;
  // Everything on the board for these weeks, and every VMI account, read once up front.
  const weeks = [...new Set(leads.map(l => l.due))].sort(), onBoard = new Map(weeks.map(w => [w, new Set()]));
  for (const r of (await q(env, 'SELECT week,store FROM vmi_orders WHERE week>=? AND week<=?', weeks[0], weeks[weeks.length - 1]).all()).results) onBoard.get(r.week)?.add(r.store.toLowerCase());
  const accts = new Map((await q(env, 'SELECT store,data FROM vmi_accounts').all()).results.map(r => [r.store, JSON.parse(r.data)]));
  for (const l of leads) {
    const board = onBoard.get(l.due);
    for (const s of l.stores.filter(x => x.vmi)) {
      if (board.has(s.name.toLowerCase())) continue;
      const acct = accts.get(s.name) || {};
      if (acct.pauseUntil && acct.pauseUntil > l.due) continue;
      const spec = matchSpecialist(s.specialist, pool) || {email: '', name: 'Unassigned'};
      const o = {specialist: {email: spec.email, name: spec.name}, rep: l.rep, buyerName: acct.buyerName || '', buyers: acct.buyers || [], cc: acct.cc || [], rules: acct.rules || '', auto: !!acct.auto, decisions: {},
        lead: {value: s.value || null, type: l.type === 'Recovery' ? 'Recovery' : 'VMI', sungrownId: s.id, weekLabel: 'W' + l.week, source: 'CRM lead engine', dealKey: l.key, at: now(), by: me.name}};
      stmts.push(q(env, 'INSERT INTO vmi_orders VALUES(?,?,?,?,?,?,?,?)', uid(), l.due, s.name, 'assigned', null, JSON.stringify(o), now(), now()));
      board.add(s.name.toLowerCase()); added++;
    }
  }
  for (let i = 0; i < stmts.length; i += 100) await env.RETURNS_DB.batch(stmts.slice(i, i + 100));
  return added;
}

/* ---------- deals ---------- */
function dealView(d) { return {...d, stageName: stageOf(d.stage)?.[1] || d.stage, pipelineName: pipeOf(d.pipeline)?.name || ''}; }
async function closeBlock(env, me, b) {
  const block = mondayOf(b.block || ''); if (!isDate(block)) fail('Choose a block.');
  const {results} = await q(env, "SELECT * FROM crm_deals WHERE block=? AND status='open'", block).all();
  let won = 0, lost = 0; const stmts = [], at = now();
  for (const r of results) {
    const d = dealRow(r);
    if (isWon(d.stage)) { d.status = 'won'; won++; }
    else { d.status = 'lost'; d.lostReason = d.lostReason || (isLost(d.stage) ? 'Likely lost' : 'No Response'); lost++; }
    d.closedAt = at; d.closedBy = me.name;
    const {id, key, block: bl, due, owner, stage, status, orgId, created, _updated, ...data} = d;
    // Same guard as saveDeal: a deal someone changed since the read is left as they left it (and its event is skipped).
    stmts.push(q(env, 'UPDATE crm_deals SET status=?,data=?,updated=? WHERE id=? AND updated=?', status, JSON.stringify(data), at, id, _updated),
      q(env, 'INSERT INTO crm_events SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM crm_deals WHERE id=? AND updated=?)', uid(), id, at, clean(me.name, 120), 'closed', status === 'won' ? 'Won at block close.' : `Lost at block close: ${d.lostReason}.`, id, at));
  }
  for (let i = 0; i < stmts.length; i += 100) await env.RETURNS_DB.batch(stmts.slice(i, i + 100));
  return {block, won, lost};
}

/* ---------- views ---------- */
/* ---------- Cadence dashboard ---------- */
// One row per buying account (every store, plus a group that orders as a group), with 30 / 90-day activity and the
// trend against the 90 days before. "As of" is the latest order imported, so a late import doesn't make everyone look lapsed.
// Status: Current 30 = ordered in the last 30 days; Recover = last order 31-90 days ago; Resuscitate = nothing in 90+ days.
// Trend: last 90 days' revenue against the 90 before, increasing/declining past 15% either way.
export const TREND = 0.15;
const tierOf = o => { const s = String(o.segment || '').toLowerCase(); return /closed/.test(s) ? 'closed' : (/preferred|key account/.test(s) || /^y/i.test(o.partner || '')) ? 'preferred' : /prospect/.test(s) ? 'prospect' : /partner/.test(s) ? 'partner' : 'prospect'; };
// Store class from monthly LCB revenue (WA); falls back to the class typed on 5rd.
export const CLASS_BANDS = [[750000, '1 - AAA'], [500000, '2 - AA'], [250000, '3 - A'], [175000, '4 - BBB'], [100000, '5 - BB'], [0, '6 - B']];
export const classOf = o => { const n = Number(o.lcbMonthly); if (Number.isFinite(n) && n > 0) return CLASS_BANDS.find(([min]) => n >= min)[1]; return o.storeClass || ''; };
const isVmiOrg = o => /^(yes|auto)$/i.test(String(o.vmiStatus || '').trim());
async function cadenceData(env) {
  const orgs = (await allOrgs(env)).filter(o => !o.closed && tierOf(o) !== 'closed');
  const asOf = (await q(env, `SELECT MAX(date) d FROM crm_orders WHERE ${LIVE}`).first())?.d || today();
  const d30 = addDays(asOf, -30), d90 = addDays(asOf, -90), d180 = addDays(asOf, -180);
  const months = []; { let m = asOf.slice(0, 7); for (let i = 0; i < 6; i++) { months.unshift(m); const [y, mo] = m.split('-').map(Number); m = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`; } }
  const lastEver = new Map((await q(env, `SELECT org_id, MAX(date) d FROM crm_orders WHERE org_id IS NOT NULL AND total>0 AND ${LIVE} GROUP BY org_id`).all()).results.map(r => [r.org_id, r.d]));
  const by = new Map();
  for (const r of (await q(env, `SELECT org_id,date,total FROM crm_orders WHERE org_id IS NOT NULL AND total>0 AND date>? AND date<=? AND ${LIVE}`, addDays(months[0] + '-01', -1), asOf).all()).results) { if (!by.has(r.org_id)) by.set(r.org_id, []); by.get(r.org_id).push(r); }
  const sum = l => Math.round(l.reduce((a, x) => a + x.total, 0));
  const rows = orgs.filter(o => o.kind === 'store' || lastEver.has(o.id)).map(o => {
    const os = by.get(o.id) || [], last = lastEver.get(o.id) || '';
    const o30 = os.filter(x => x.date > d30), o90 = os.filter(x => x.date > d90), p90 = os.filter(x => x.date > d180 && x.date <= d90);
    const r90 = sum(o90), rp = sum(p90);
    const trend = rp > 0 ? (r90 >= rp * (1 + TREND) ? 'increasing' : r90 <= rp * (1 - TREND) ? 'declining' : 'steady') : r90 > 0 ? 'new' : '';
    const m = {}; for (const x of os) { const k = x.date.slice(0, 7); m[k] ??= [0, 0]; m[k][0]++; m[k][1] += x.total; }
    return {id: o.id, name: o.name, kind: o.kind, market: o.market, rep: o.rep || '', parent: o.parentName || '', territory: o.territory || '', tier: tierOf(o), growth: !!o.growth, vmi: isVmiOrg(o),
      last, o30: o30.length, r30: sum(o30), o90: o90.length, r90, rp90: rp, trend, trendPct: rp > 0 ? Math.round((r90 - rp) / rp * 100) : null,
      status: last > d30 ? 'current' : last > d90 ? 'recover' : last ? 'resuscitate' : 'never', months: Object.fromEntries(Object.entries(m).map(([k, [n, v]]) => [k, [n, Math.round(v)]]))};
  });
  return {asOf, months, trendPct: TREND * 100, rows};
}

/* ---------- Pipedrive import: deals (open + last 180 days) and activities (open + last 180 days) ---------- */
// Imported deals use the key "pd:<Pipedrive deal id>" and activities the id "pd-<Pipedrive activity id>", so running it again
// updates them instead of adding copies. Until the cutover Pipedrive is the source: a re-import overwrites stage, status,
// value and owner with what Pipedrive has. A lead-engine deal for the same store and due week takes the Pipedrive id
// instead of being doubled.
const isoWeekMonday = (year, week) => { const j4 = `${year}-01-04`; return addDays(mondayOf(j4), (week - 1) * 7); };
function dueFromTitle(title, ref) {
  const w = +(String(title).match(/^\s*W(\d{1,2})\b/i) || [])[1]; if (!w || !ref) return '';
  const y = +ref.slice(0, 4), days = d => Math.abs((new Date(d) - new Date(ref)) / 864e5);
  return [y - 1, y, y + 1].map(yy => isoWeekMonday(yy, w)).sort((a, b) => days(a) - days(b))[0];
}
async function blockGrid(env) {
  const anchor = (await setting(env, 'block-anchor', null)) || (await q(env, 'SELECT MIN(block) b FROM crm_deals WHERE block IS NOT NULL').first())?.b || '2026-12-07';
  return due => { const n = Math.floor((new Date(due) - new Date(anchor)) / (28 * 864e5)); return addDays(anchor, n * 28); };
}
async function ownerMatcher(env) {
  const staff = Object.entries(await staffDirectory(env)).map(([email, m]) => ({email, name: m.name || email}));
  const first = n => norm(String(n).split(/[\s·]+/)[0]);
  return name => {
    if (!name) return null;
    const full = staff.find(p => norm(p.name) === norm(name) || norm(p.name.split('·')[0]) === norm(name)); if (full) return full;
    const f = staff.filter(p => first(p.name) === first(name)); if (f.length === 1) return f[0];
    // A Users-page entry with no name (or just an email) still matches by the email's first part: tyler@ is Tyler.
    const local = p => norm(p.email.split('@')[0]), e = staff.filter(p => local(p) && (local(p) === first(name) || local(p) === norm(name)));
    return f.length === 0 && e.length === 1 ? e[0] : null;
  };
}
// A rep's book: the stores whose "Rep Name" in the store list matches that person (full name, a first name only they
// have, or their email's first part), so "Tyler" on the Users page still finds "Tyler Clevett"'s stores.
async function bookMatcher(env) { const m = await ownerMatcher(env); const cache = new Map(); return (storeRep, email) => { const k = norm(storeRep); if (!cache.has(k)) cache.set(k, m(storeRep)?.email || null); return !!email && cache.get(k) === email; }; }
const stageFor = r => {
  if (r.stageId) { const s = STAGES.find(x => String(x[2]) === String(r.stageId)); if (s) return s; }
  const p = PIPELINES.find(x => norm(x.name) === norm(r.pipelineName));
  const st = p && p.stages.find(x => norm(x[1]) === norm(r.stageName)); return st ? STAGES.find(x => x[0] === st[0]) : null;
};
async function importPdDeals(env, me, rows, commit, {strict = false, accept = {has: () => false}} = {}) {
  const since = addDays(today(), -DEAL_DAYS), match = await ownerMatcher(env), grid = await blockGrid(env);
  const orgs = await allOrgs(env), byPd = new Map(), byName = new Map();
  for (const o of orgs) { if (o.pipedriveId) byPd.set(String(Math.round(Number(o.pipedriveId))), o); for (const n of [o.name, ...(o.aliases || [])]) if (norm(n) && !byName.has(norm(n))) byName.set(norm(n), o); }
  const people = new Map((await q(env, "SELECT id,json_extract(data,'$.pipedriveId') pd FROM crm_people WHERE json_extract(data,'$.pipedriveId') IS NOT NULL").all()).results.map(r => [String(r.pd), r.id]));
  const existing = new Map((await q(env, "SELECT * FROM crm_deals WHERE key LIKE 'pd:%' OR json_extract(data,'$.pipedriveId') IS NOT NULL").all()).results.map(dealRow).map(d => [String(d.pipedriveId || d.key.slice(3)), d]));
  const out = {count: 0, added: 0, updated: 0, merged: 0, older: 0, unknownStages: {}, owners: {}, unlinked: 0, unlinkedNames: [], conflicts: []};
  // Before this update a deal had no edit marker, but every change a person made here wrote a "change" history entry.
  // On the first import since the update, those deals are protected (R1); untouched lead-engine deals still merge.
  const touchedHere = strict ? new Set((await q(env, "SELECT DISTINCT deal_id FROM crm_events WHERE kind='change'").all()).results.map(r => r.deal_id)) : new Set();
  const claimed = new Set();
  // Every lead-engine deal not yet tied to Pipedrive, loaded once and indexed by store + due week (one query, not one per row:
  // a few thousand per-row lookups is past what one Cloudflare request may make).
  const engine = new Map();
  for (const c of (await q(env, "SELECT * FROM crm_deals WHERE org_id IS NOT NULL AND key NOT LIKE 'pd:%' AND json_extract(data,'$.pipedriveId') IS NULL").all()).results.map(dealRow)) {
    const k = c.orgId + '|' + c.due; if (!engine.has(k)) engine.set(k, []); engine.get(k).push(c);
  }
  const stmts = [], at = now();
  for (const r of rows) {
    const status = ['won', 'lost', 'open'].includes(r.status) ? r.status : 'open';
    if (status !== 'open' && ![r.updated, r.closed, r.dateApproved, !r.updated && !r.closed ? r.created : ''].some(d => d && d >= since)) { out.older++; continue; }
    const st = stageFor(r); if (!st) { const k = `${r.pipelineName || 'pipeline ' + r.pipelineId} / ${r.stageName || 'stage ' + r.stageId}`; out.unknownStages[k] = (out.unknownStages[k] || 0) + 1; continue; }
    out.count++;
    const pipe = pipeOf(st[3].pipeline), org = byPd.get(String(r.orgPdId)) || byName.get(norm(r.orgName)) || null; if (!org) { out.unlinked++; if (out.unlinkedNames.length < 30 && r.orgName && !out.unlinkedNames.includes(r.orgName)) out.unlinkedNames.push(r.orgName); }
    const who = match(r.ownerName); if (!who && r.ownerName) out.owners[r.ownerName] = (out.owners[r.ownerName] || 0) + 1;
    const ref = r.expectedClose || r.created || r.updated || today();
    const due = mondayOf(dueFromTitle(r.title, ref) || ref);
    const fields = {stage: st[0], status, value: r.value, owner: who ? who.email : `pipedrive:${r.ownerName || r.ownerId || 'unknown'}`, ownerName: who ? who.name : (r.ownerName || 'Pipedrive user'),
      pipelineKey: pipe.key, lostReason: r.lostReason || '', pdLabels: r.labels || [], approvedAt: r.dateApproved || null, finalized: r.finalized || '', personId: people.get(String(r.personPdId)) || null, pdUpdated: r.updated || ''};
    let d = existing.get(String(r.pdId));
    // Same store, same due week, same rep: that's the lead-engine deal this Pipedrive deal came from. A split group
    // (Floyd's, Kush21) has one engine deal per rep, so the rep has to match too, and each engine deal is claimed once.
    if (!d && pipe.blocks && org) {
      const first = n => norm(String(n || '').split(/[\s·]+/)[0]);
      const cands = (engine.get(org.id + '|' + due) || []).filter(c => !claimed.has(c.id) && c.pipeline === pipe.key);
      // Rep matches first. Failing that, a store with a single (not split) engine deal that week is the same deal under
      // another owner, e.g. a Growth account Mattie works while 5rd still lists the store rep; Pipedrive's owner wins.
      const pick = cands.find(c => c.owner === fields.owner || first(c.ownerName) === first(r.ownerName)) || (cands.length === 1 && !cands[0].role ? cands[0] : null);
      if (pick) { d = pick; claimed.add(d.id); out.merged++; if (first(d.ownerName) !== first(r.ownerName)) out.reassigned = (out.reassigned || 0) + 1; }
    }
    else if (d) out.updated++;
    const labels = [...new Set([...((d && d.labels) || []).filter(l => !DEAL_LABELS.includes(l)), ...fields.pdLabels.filter(l => DEAL_LABELS.includes(l))])];
    if (d && (d.appEdited || touchedHere.has(d.id))) {
      // Edited here (or the first import since this update): keep stage, status, value and owner unless a conflict was
      // approved; fill only what's blank; list what Pipedrive says differently.
      const ref = {id: d.id, name: d.title}, kept = [];
      const diff = (field, a, f, differs, take) => { if (!differs) return; if (accept.has(d.id + '|' + field)) take(); else { kept.push(field); out.conflicts.push({...ref, field, app: show(a), file: show(f)}); } };
      diff('stage', stageOf(d.stage)?.[1] || d.stage, st[1], d.stage !== fields.stage, () => { d.stage = fields.stage; d.pipeline = pipe.key; d.stageAt = at; });
      diff('status', d.status, status, d.status !== status, () => { d.status = status; });
      diff('value', d.value, fields.value, !blank(fields.value) && Number(fields.value) !== 0 && Number(d.value) !== Number(fields.value), () => { d.value = fields.value; });
      diff('owner', d.ownerName, fields.ownerName, d.owner !== fields.owner, () => { d.owner = fields.owner; d.ownerName = fields.ownerName; });
      if (kept.length) d.appEdited = editMark(d, 'Kept at import review · ' + me.name, kept);
      Object.assign(d, {pipedriveId: String(r.pdId), pdUpdated: fields.pdUpdated, labels: (d.labels || []).some(l => DEAL_LABELS.includes(l)) ? d.labels : labels, lostReason: d.lostReason || fields.lostReason, approvedAt: d.approvedAt || fields.approvedAt, finalized: d.finalized || fields.finalized, personId: d.personId || fields.personId || null});
      const {id, key, block, due: dd, owner, stage, status: stt, orgId, created, _updated, ...data} = d;
      if (org && !orgId) { data.orgName = org.name; delete data.company; out.relinked = (out.relinked || 0) + 1; }
      stmts.push(q(env, 'UPDATE crm_deals SET owner=?,stage=?,status=?,org_id=COALESCE(org_id,?),data=?,updated=? WHERE id=?', owner, stage, stt, org ? org.id : null, JSON.stringify(data), at, id));
    } else if (d) {
      Object.assign(d, {stage: fields.stage, status: fields.status, value: fields.value, owner: fields.owner, ownerName: fields.ownerName, pipeline: pipe.key, pipedriveId: String(r.pdId), labels, lostReason: fields.lostReason || d.lostReason, approvedAt: fields.approvedAt || d.approvedAt, finalized: fields.finalized || d.finalized, pdUpdated: fields.pdUpdated, ...(fields.personId ? {personId: fields.personId} : {})});
      const {id, key, block, due: dd, owner, stage, status: stt, orgId, created, _updated, ...data} = d;
      if (org && !orgId) { data.orgName = org.name; delete data.company; out.relinked = (out.relinked || 0) + 1; }
      stmts.push(q(env, 'UPDATE crm_deals SET owner=?,stage=?,status=?,org_id=COALESCE(org_id,?),data=?,updated=? WHERE id=?', owner, stage, stt, org ? org.id : null, JSON.stringify(data), at, id));
    } else {
      out.added++;
      const data = {pipeline: pipe.key, pipedriveId: String(r.pdId), stageAt: at, title: r.title || (org ? org.name : r.orgName) || 'Pipedrive deal', value: r.value, planned: r.value, type: 'Pipedrive', labels, week: isoWeek(due),
        orgName: org ? org.name : r.orgName, ownerName: fields.ownerName, source: 'Pipedrive import', lostReason: fields.lostReason, approvedAt: fields.approvedAt, finalized: fields.finalized, personId: fields.personId, pdUpdated: fields.pdUpdated,
        ...(status !== 'open' ? {closedAt: r.closed || r.updated, closedBy: 'Pipedrive'} : {}), ...(org ? {} : {company: r.orgName})};
      stmts.push(q(env, 'INSERT INTO crm_deals VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(key) DO NOTHING', uid(), 'pd:' + r.pdId, pipe.blocks ? grid(due) : null, due, fields.owner, st[0], status, org ? org.id : null, JSON.stringify(data), r.created ? r.created + 'T12:00:00.000Z' : at, at));
    }
  }
  if (commit) { for (let i = 0; i < stmts.length; i += 100) await env.RETURNS_DB.batch(stmts.slice(i, i + 100)); }
  return out;
}
async function importPdActivities(env, me, rows, commit, {strict = false} = {}) {
  const since = addDays(today(), -ACTIVITY_DAYS), match = await ownerMatcher(env);
  const deals = new Map((await q(env, "SELECT id,org_id,COALESCE(json_extract(data,'$.pipedriveId'),substr(key,4)) pd FROM crm_deals WHERE key LIKE 'pd:%' OR json_extract(data,'$.pipedriveId') IS NOT NULL").all()).results.map(r => [String(r.pd), r]));
  const allO = await allOrgs(env), orgs = new Map(allO.filter(o => o.pipedriveId).map(o => [String(Math.round(Number(o.pipedriveId))), o.id])), orgNames = new Map();
  for (const o of allO) for (const n of [o.name, ...(o.aliases || [])]) if (norm(n) && !orgNames.has(norm(n))) orgNames.set(norm(n), o.id);
  const people = new Map((await q(env, "SELECT id,org_id,json_extract(data,'$.pipedriveId') pd FROM crm_people WHERE json_extract(data,'$.pipedriveId') IS NOT NULL").all()).results.map(r => [String(r.pd), r]));
  const out = {count: 0, added: 0, older: 0, linkedDeals: 0, noDeal: 0, linkedOrgs: 0, owners: {}, unlinkedNames: []};
  const have = new Set((await q(env, "SELECT id FROM crm_activities WHERE id LIKE 'pd-%'").all()).results.map(r => r.id));
  const stmts = [], at = now();
  for (const r of rows) {
    const when = r.due || r.doneAt || r.created;
    if (r.done && !([r.due, r.doneAt].some(d => d && d >= since))) { out.older++; continue; }
    out.count++;
    const deal = deals.get(String(r.dealPdId)), person = people.get(String(r.personPdId));
    if (deal) out.linkedDeals++; else out.noDeal++;
    const who = match(r.ownerName); if (!who && r.ownerName) out.owners[r.ownerName] = (out.owners[r.ownerName] || 0) + 1;
    const id = 'pd-' + r.pdId; if (!have.has(id)) out.added++;
    const type = activityType(r.type);
    const orgId = deal ? deal.org_id : (orgs.get(String(r.orgPdId)) || orgNames.get(norm(r.orgName)) || (person && person.org_id) || null); if (orgId) out.linkedOrgs++; else if (out.unlinkedNames.length < 30 && r.orgName && !out.unlinkedNames.includes(r.orgName)) out.unlinkedNames.push(r.orgName);
    const data = {type, subject: r.subject || ACTIVITY_NAMES[type] + (r.orgName ? ' · ' + r.orgName : ''), note: String(r.note || '').slice(0, 4000), ownerName: who ? who.name : (r.ownerName || 'Pipedrive user'), personId: person ? person.id : null, pipedriveId: String(r.pdId),
      outcome: ACTIVITY_OUTCOMES.includes(r.outcome) ? r.outcome : '', source: 'Pipedrive import', ...(r.done ? {doneAt: r.doneAt || when, doneBy: who ? who.name : r.ownerName} : {})};
    stmts.push(q(env, `INSERT INTO crm_activities VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET deal_id=excluded.deal_id,org_id=excluded.org_id,due=excluded.due,done=excluded.done,owner=excluded.owner,data=excluded.data,updated=excluded.updated WHERE json_extract(crm_activities.data,'$.appEdited') IS NULL AND ?=0`,
      id, deal ? deal.id : null, orgId, when || today(), r.done ? 1 : 0, who ? who.email : `pipedrive:${r.ownerName || 'unknown'}`, JSON.stringify(data), (r.created || when || today()) + 'T12:00:00.000Z', at, strict ? 1 : 0));
    if (strict && have.has(id)) out.keptAsIs = (out.keptAsIs || 0) + 1;
  }
  if (commit) { for (let i = 0; i < stmts.length; i += 100) await env.RETURNS_DB.batch(stmts.slice(i, i + 100)); }
  return out;
}
/* ---------- Pipedrive live updates (webhook) ---------- */
// Pipedrive calls POST /api/crm/pipedrive/webhook each time an activity is added, changed or deleted (set up under
// Pipedrive → Settings → Tools and apps → Webhooks, with the HTTP username and password in PIPEDRIVE_WEBHOOK_USER and
// PIPEDRIVE_WEBHOOK_PASSWORD). Each call updates that one activity with the same rules as the import: an activity edited
// here is never overwritten or deleted, done activities older than the import window are skipped, and nothing happens
// while Pipedrive imports are switched off. Handles both webhook versions (v1 "current", v2 "data").
const sameText = (a, b) => { const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b)); let d = x.length ^ y.length; for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0); return d === 0; };
async function pdUserName(env, id) {
  if (!id) return '';
  const cache = await setting(env, 'pipedrive-users', null);
  if (cache && cache.names[id] !== undefined && Date.now() - Date.parse(cache.at) < 864e5) return cache.names[id];
  if (!env.PIPEDRIVE_API_TOKEN) return cache?.names?.[id] || '';
  try {
    const r = await (env.PIPEDRIVE_FETCH || fetch)(`https://${env.PIPEDRIVE_DOMAIN || 'sungrown'}.pipedrive.com/api/v1/users`, {headers: {'x-api-token': env.PIPEDRIVE_API_TOKEN, accept: 'application/json'}});
    const names = Object.fromEntries(((await r.json()).data || []).map(u => [String(u.id), u.name || '']));
    await setSetting(env, 'pipedrive-users', {at: now(), names}); return names[id] || '';
  } catch { return cache?.names?.[id] || ''; }
}
async function pipedriveWebhook(req, env) {
  if (!env.PIPEDRIVE_WEBHOOK_USER || !env.PIPEDRIVE_WEBHOOK_PASSWORD) fail('Pipedrive live updates are not set up.', 404);
  const [user, ...pw] = atob(String(req.headers.get('authorization') || '').replace(/^Basic\s+/i, '') || '').split(':');
  if (!sameText(user, env.PIPEDRIVE_WEBHOOK_USER) || !sameText(pw.join(':'), env.PIPEDRIVE_WEBHOOK_PASSWORD)) fail('Not allowed.', 401);
  const raw = await req.text(); if (raw.length > 200000) fail('Too large.', 413);
  let b; try { b = JSON.parse(raw); } catch { fail('Invalid request.'); }
  const m = b.meta || {}, entity = m.entity || m.object, action = String(m.action || '').replace(/^added$/, 'create').replace(/^updated$/, 'change').replace(/^deleted$/, 'delete');
  if (entity !== 'activity') return {ignored: 'not an activity'};
  if ((await setting(env, 'imports-off', {})).pipedrive) return {ignored: 'Pipedrive imports are turned off'};
  const a = b.data || b.current || b.previous || {}, pdId = String(a.id || m.entity_id || m.id || '');
  if (!/^\d+$/.test(pdId)) fail('No activity id.');
  const id = 'pd-' + pdId, live = await setting(env, 'pipedrive-live', {count: 0}), mark = r => setSetting(env, 'pipedrive-live', {at: now(), count: (live.count || 0) + 1, last: `${action} activity ${pdId}`, ...r});
  if (action === 'delete') {
    await q(env, "DELETE FROM crm_activities WHERE id=? AND json_extract(data,'$.appEdited') IS NULL", id).run();
    await mark({}); return {ok: true, deleted: id};
  }
  const ownerName = a.owner_name || await pdUserName(env, String(a.owner_id || a.user_id || ''));
  const row = {pdId, subject: a.subject || '', type: a.type || '', done: a.done === true || a.done === 1 || a.done === '1', due: String(a.due_date || '').slice(0, 10), doneAt: String(a.marked_as_done_time || '').slice(0, 10),
    note: plainNoteText(a.note), ownerName, dealPdId: String(a.deal_id || ''), orgPdId: String(a.org_id || ''), personPdId: String(a.person_id || ''), orgName: a.org_name || '', outcome: '', created: String(a.add_time || '').slice(0, 10)};
  const res = await importPdActivities(env, {name: 'Pipedrive live'}, [row], true, {strict: false});
  await mark({}); return {ok: true, id, skipped: res.older ? 'older than the import window' : undefined};
}
const IMPORT_PART = 1000;
async function pipedriveImport(env, me, b, commit) {
  await importAllowed(env, 'pipedrive');
  const kind = b.kind === 'activities' ? 'activities' : 'deals';
  const src = b.source === 'api' ? await pullPipedrive(env, kind) : (typeof b.csv === 'string' && b.csv.trim() ? (kind === 'deals' ? parseDealsCsv : parseActivitiesCsv)(b.csv.slice(0, 6000000)) : fail('Upload a Pipedrive export as a CSV, or pull from Pipedrive.'));
  if (src.problems.length && !src.rows.length) fail(src.problems[0]);
  // The page commits a big file in parts of IMPORT_PART rows (one request each), so no single request makes too many
  // database calls or runs too long on Cloudflare. Without "part" the whole file goes in one request (API pulls, tests).
  const total = src.rows.length, part = Number.isInteger(b.part) && b.part >= 0 ? b.part : null;
  const rows = commit && part !== null ? src.rows.slice(part * IMPORT_PART, (part + 1) * IMPORT_PART) : src.rows;
  const last = part === null || (part + 1) * IMPORT_PART >= total;
  const strict = !(await reviewed(env)).pipedrive;
  const res = kind === 'deals' ? await importPdDeals(env, me, rows, commit, {strict, accept: acceptSet(b)}) : await importPdActivities(env, me, rows, commit, {strict});
  res.firstReview = strict;
  if (part !== null) Object.assign(res, {part, parts: Math.ceil(total / IMPORT_PART), last});
  if (res.conflicts) { res.conflictCount = res.conflicts.length; res.conflicts = res.conflicts.slice(0, 300); }
  if (commit && last && kind === 'deals') await markReviewed(env, 'pipedrive');
  if (commit && last) { const prev = await setting(env, 'pipedrive-import', {}); await setSetting(env, 'pipedrive-import', {...prev, [kind]: {at: now(), by: me.name, count: res.count, source: b.source === 'api' ? 'Pipedrive API' : 'CSV', ...(res.conflicts ? {conflicts: res.conflictCount} : {})}}); }
  return {kind, rows: src.rows.length, days: kind === 'deals' ? DEAL_DAYS : ACTIVITY_DAYS, ...res, problems: src.problems};
}

/* ---------- people ---------- */
const personRow = r => ({id: r.id, key: r.key, name: r.name, orgId: r.org_id, ...JSON.parse(r.data), created: r.created, _updated: r.updated});
const PERSON_FIELDS = ['role', 'notes', 'type'];
// Links each person to a store or group: Pipedrive org ID first, then the company name or an alias.
async function linker(env) {
  const orgs = await allOrgs(env), byPd = new Map(), byName = new Map();
  for (const o of orgs) {
    if (o.pipedriveId) byPd.set(String(Math.round(Number(o.pipedriveId))), o.id);
    for (const n of [o.name, ...(o.aliases || [])]) if (norm(n) && !byName.has(norm(n))) byName.set(norm(n), o.id);
  }
  return p => (p.pipedriveOrgId && byPd.get(p.pipedriveOrgId)) || byName.get(norm(String(p.org || '').replace(/^\(closed\)\s*/i, ''))) || null;
}
async function importPeople(env, me, b, commit) {
  await importAllowed(env, 'people');
  if (typeof b.csv !== 'string' || !b.csv.trim()) fail('Upload Master Contacts or a Pipedrive People export as a CSV.');
  const {people, skipped, problems} = parsePeople(csvRows(b.csv.slice(0, 6000000)));
  const link = await linker(env);
  const existing = new Map((await q(env, 'SELECT * FROM crm_people').all()).results.map(r => [r.key, personRow(r)]));
  const strict = !(await reviewed(env)).people, accept = acceptSet(b);
  let added = 0, changed = 0, linked = 0; const stmts = [], at = now(), conflicts = [], who = 'People import · ' + me.name;
  for (const p of people) {
    const orgId = link(p); if (orgId) linked++;
    const old = p.key && existing.get(p.key);
    if (old && (old.appEdited || strict)) {
      // Edited here (or the first import since this update): the file fills untouched blanks only, every difference is listed.
      const before = conflicts.length, ref = {id: old.id, name: old.name};
      const next = fillBlanks(old, {emails: p.emails, phones: p.phones, role: p.role, labels: p.labels, pipedriveId: p.pipedriveId, contactId: p.contactId, company: p.org}, ref, conflicts, {strict, accept});
      if (p.name && old.name !== p.name) { if (accept.has(old.id + '|name')) next.name = p.name; else conflicts.push({...ref, field: 'name', app: old.name, file: p.name}); }
      const kept = conflicts.slice(before).map(c => c.field);
      if (kept.length) next.appEdited = editMark(old, 'Kept at import review · ' + me.name, kept);
      const {id, key, name, orgId: oid, created, _updated, ...data} = next;
      changed++; stmts.push(q(env, 'UPDATE crm_people SET name=?,org_id=COALESCE(org_id,?),data=?,updated=? WHERE id=?', name, orgId, JSON.stringify(data), at, old.id), ...historyRows(env, 'person', old.id, who, old, next));
      continue;
    }
    // Fields edited in the app (lead buyer, notes, archived) win over the file once the person exists.
    const data = old ? {...old, emails: p.emails.length ? p.emails : old.emails, phones: p.phones.length ? p.phones : old.phones, role: p.role || old.role, labels: p.labels, pipedriveId: p.pipedriveId || old.pipedriveId, contactId: p.contactId || old.contactId, company: p.org || old.company}
      : {emails: p.emails, phones: p.phones, role: p.role, labels: p.labels, leadBuyer: p.leadBuyer, pipedriveId: p.pipedriveId, contactId: p.contactId, company: p.org, type: p.type, notes: p.notes, archived: false};
    for (const k of ['id', 'key', 'name', 'orgId', 'created', '_updated']) delete data[k];
    if (old) { changed++; stmts.push(q(env, 'UPDATE crm_people SET name=?,org_id=COALESCE(org_id,?),data=?,updated=? WHERE id=?', p.name, orgId, JSON.stringify(data), at, old.id), ...historyRows(env, 'person', old.id, who, old, {...old, ...data, name: p.name})); }
    else { added++; stmts.push(q(env, 'INSERT INTO crm_people VALUES(?,?,?,?,?,?,?)', uid(), p.key || null, p.name, orgId, JSON.stringify(data), at, at)); }
  }
  if (commit) {
    for (let i = 0; i < stmts.length; i += 100) await env.RETURNS_DB.batch(stmts.slice(i, i + 100));
    await setSetting(env, 'people-import', {at: now(), by: me.name, count: people.length, conflicts: conflicts.length, conflictList: conflicts.slice(0, 300)});
    await markReviewed(env, 'people');
  }
  return {firstReview: strict, count: people.length, added, changed, linked, unlinked: people.length - linked, skipped, conflicts: conflicts.slice(0, 300), conflictCount: conflicts.length, problems: problems.slice(0, 20)};
}
async function personDetail(env, id) {
  const r = await q(env, 'SELECT * FROM crm_people WHERE id=?', id).first(); if (!r) fail('Person not found.', 404);
  const p = personRow(r);
  const org = p.orgId ? await q(env, 'SELECT id,name,kind FROM crm_orgs WHERE id=?', p.orgId).first() : null;
  const activities = (await q(env, "SELECT * FROM crm_activities WHERE json_extract(data,'$.personId')=? ORDER BY COALESCE(due,created) DESC LIMIT 40", p.id).all()).results.map(activityRow);
  const deals = p.orgId ? (await q(env, "SELECT * FROM crm_deals WHERE org_id=? AND status='open' ORDER BY due LIMIT 20", p.orgId).all()).results.map(dealRow).map(dealView) : [];
  return {person: p, org, activities, deals};
}

// Each store with its cadence status plus the evergreen fields the planner needs.
async function storeBook(env) {
  const {asOf, rows} = await cadenceData(env), extra = new Map((await allOrgs(env)).map(o => [o.id, o]));
  return {asOf, stores: rows.map(r => { const o = extra.get(r.id) || {}; return {...r, route: o.route || '', city: o.city || '', cadence: Number(o.cadence) || 0, storeClass: classOf(o)}; })};
}
const repNameFor = async (env, email) => ((await staffDirectory(env))[email] || {}).name || String(email).replace(/^pipedrive:/, '');
async function orgDetail(env, id) {
  const r = await q(env, 'SELECT * FROM crm_orgs WHERE id=?', id).first(); if (!r) fail('Organization not found.', 404);
  const org = orgRow(r);
  const members = org.kind === 'parent' ? (await allOrgs(env)).filter(o => o.rollsUp && norm(o.parentName) === norm(org.name)) : [];
  const ids = [org.id, ...members.map(m => m.id)];
  const marks = ids.map(() => '?').join(',');
  const orders = (await q(env, `SELECT order_no orderNo,client,org_id orgId,date,total,status FROM crm_orders WHERE org_id IN (${marks}) AND ${LIVE} ORDER BY date DESC LIMIT 60`, ...ids).all()).results;
  const deals = (await q(env, `SELECT * FROM crm_deals WHERE org_id IN (${marks}) ORDER BY due DESC LIMIT 40`, ...ids).all()).results.map(dealRow).map(dealView);
  const activities = (await q(env, `SELECT * FROM crm_activities WHERE org_id IN (${marks}) ORDER BY COALESCE(due,created) DESC LIMIT 40`, ...ids).all()).results.map(activityRow);
  const people = (await q(env, `SELECT * FROM crm_people WHERE org_id IN (${marks}) ORDER BY name`, ...ids).all()).results.map(personRow).filter(p => !p.archived);
  // The store page: calls, visits, meetings and samples over 30 / 90 days, and what the last 30 days of notes say.
  const asOf = today(), d30 = addDays(asOf, -30);
  const recent = (await q(env, `SELECT * FROM crm_activities WHERE org_id IN (${marks}) AND done=1 AND COALESCE(due,substr(created,1,10))>?`, ...ids, addDays(asOf, -90)).all()).results.map(activityRow);
  const notes = learnings(recent.filter(a => (a.due || '') > d30), 5);
  return {org: {...org, classNow: classOf(org)}, members, orders, deals, activities, people, counts: activityCounts(recent, asOf), notes};
}
const activityRow = r => ({id: r.id, dealId: r.deal_id, orgId: r.org_id, due: r.due, done: !!r.done, owner: r.owner, ...JSON.parse(r.data), created: r.created});

// Older deals saved 'monthly' / 'new-business' (WA) before there were five boards.
const PIPE_SQL = `(CASE COALESCE(json_extract(data,'$.pipeline'),'monthly') WHEN 'monthly' THEN 'wa-monthly' WHEN 'new-business' THEN 'wa-new' ELSE json_extract(data,'$.pipeline') END)`;
async function analytics(env, block, pipeline = DEFAULT_PIPE) {
  const p = pipeOf(pipeline) || pipeOf(DEFAULT_PIPE);
  // Monthly boards report one 4-week block; the other boards report every open deal plus those closed in the last 90 days.
  const deals = (p.blocks ? await q(env, `SELECT * FROM crm_deals WHERE block=? AND ${PIPE_SQL}=? ORDER BY due`, block, p.key).all()
    : await q(env, `SELECT * FROM crm_deals WHERE ${PIPE_SQL}=? AND (status='open' OR updated>=?) ORDER BY due`, p.key, addDays(today(), -90)).all()).results.map(dealRow);
  const byRep = {}, byStage = {}, byWeek = {};
  for (const d of deals) {
    const rep = d.ownerName || d.owner;
    byRep[rep] ??= {deals: 0, planned: 0, approved: 0, lost: 0, open: 0};
    const x = byRep[rep]; x.deals++; x.planned += d.planned || 0;
    if (isWon(d.stage) || d.status === 'won') x.approved += d.value || 0;
    if (isLost(d.stage) || d.status === 'lost') x.lost++; else if (d.status === 'open') x.open++;
    byStage[d.stage] ??= {count: 0, value: 0}; byStage[d.stage].count++; byStage[d.stage].value += d.value || 0;
    byWeek['W' + d.week] ??= {count: 0, planned: 0}; byWeek['W' + d.week].count++; byWeek['W' + d.week].planned += d.planned || 0;
  }
  const acts = (await q(env, 'SELECT owner,data FROM crm_activities WHERE done=1 AND due>=? AND due<=?', block, addDays(block, 27)).all()).results;
  const activity = {};
  for (const a of acts) { const t = JSON.parse(a.data).type || 'task'; activity[a.owner] ??= {}; activity[a.owner][t] = (activity[a.owner][t] || 0) + 1; }
  return {block, label: blockLabel(block), pipeline: p.key, blocks: !!p.blocks, byRep, byStage, byWeek, activity, deals: deals.length};
}

/* ---------- demo data (preview only, fictional) ---------- */
const DEMO_CSV = `State,Sungrown ID,Pipedrive ID,Name,Growth Account,Group / Parent Company,Address,Buyer Type,Rep Name,Shared Role,Contact,Multiple Store Buyer,Desired Cadence (Weeks),VMI Status,VMI Week,VMI Specialist
WA,WA - 901,,Evergreen Leaf - Fictional,,,1 Pretend Way,,Sam · Sales rep,,Jamie Fictional,,2,,,
WA,WA - 902,,Harbor Buds - Fictional,yes,,2 Pretend Way,,Sam · Sales rep,,Robin Fictional,,4,,,
WA - Group,PC - 901,,Cascade Group - All (Fictional),,,Parent Org,,Taylor · Leadership,,,,2,yes,Blue,Jordan · VMI specialist
WA,WA - 903,,Cascade North - Fictional,,Cascade Group - All (Fictional),3 Pretend Way,Parent Company,Taylor · Leadership,,Casey Fictional,,,,,
WA,WA - 904,,Cascade South - Fictional,,Cascade Group - All (Fictional),4 Pretend Way,Parent Company,Sam · Sales rep,Support,Casey Fictional,,,,,
WA,WA - 905,,Ridge Cannabis - Fictional,,,5 Pretend Way,,Sam · Sales rep,,Drew Fictional,,4,,,`;
async function demoSeed(env, me) {
  if ((await q(env, 'SELECT COUNT(*) n FROM crm_orgs').first()).n) return seedPeople(env, me);
  await importStores(env, me, {csv: DEMO_CSV}, true);
  const t = today(), rows = [['Evergreen Leaf - Fictional', 6, 1800], ['Evergreen Leaf - Fictional', 20, 2100], ['Harbor Buds - Fictional', 12, 2600], ['Cascade North - Fictional', 4, 1500], ['Cascade South - Fictional', 4, 1200], ['Cascade North - Fictional', 18, 1700], ['Ridge Cannabis - Fictional', 50, 900]];
  const csv = 'Order #,Submitted Date,Client,Status,Grand Total\n' + rows.map(([c, ago, v], i) => `${90000 + i},${addDays(t, -ago)},${c},Invoiced,${v}`).join('\n');
  await importOrders(env, me, {csv});
  await seedPeople(env, me);
}
async function seedPeople(env, me) {
  if ((await q(env, 'SELECT COUNT(*) n FROM crm_people').first()).n) return;
  await importPeople(env, me, {csv: `Contact ID,Name,Company / Store,Role / Title,Email,Phone,Pipedrive labels
D-1,Avery Fictional,Evergreen Leaf - Fictional,Buyer,avery@demo.example,555-0101,Lead Buyer
D-2,Blake Fictional,Harbor Buds - Fictional,Inventory manager,blake@demo.example,555-0102,Lead Buyer
D-3,Casey Fictional,Cascade Group - All (Fictional),Owner,casey@demo.example,555-0103,Lead Buyer
D-4,Drew Fictional,Ridge Cannabis - Fictional,Buyer,drew@demo.example,,
D-5,Emery Fictional,Some Other Shop,Buyer,emery@demo.example,,`}, true);
}

export async function handle(req, env) {
  try {
    const url = new URL(req.url), path = url.pathname.replace(/^\/api\/crm\/?/, '').replace(/\/$/, '');
    if (!env.RETURNS_DB) fail('CRM storage is not configured.', 503);
    if (!['GET', 'HEAD'].includes(req.method)) { if (path !== 'pipedrive/webhook' && req.headers.get('origin') !== url.origin) fail('Request origin is not allowed.', 403); if (Number(req.headers.get('content-length') || 0) > 6500000) fail('Upload too large.', 413); }
    const body = async () => { const raw = await req.text(); if (raw.length > 6500000) fail('Upload too large.', 413); try { return JSON.parse(raw || '{}'); } catch { fail('Invalid request.'); } };
    await ensure(env);
    if (path === 'config') return json({mode: env.RETURNS_MODE === 'preview' ? 'preview' : 'live', google: !!env.GOOGLE_CLIENT_ID});
    if (path === 'pipedrive/webhook' && req.method === 'POST') return json(await pipedriveWebhook(req, env));

    const s = await staffSession(req, env);
    const roles = rolesOf(s);
    const can = {work: roles.some(r => WORK_ROLES.includes(r)), admin: roles.some(r => ADMIN_ROLES.includes(r)), contacts: roles.some(r => CONTACT_ROLES.includes(r)), export: roles.some(r => EXPORT_ROLES.includes(r))};
    const me = {email: s.email, name: s.name || s.email, roles, csrf: s.csrf, can};
    const need = k => { if (!can[k]) fail(k === 'admin' ? 'Only Managers and Admins can do this.' : k === 'export' ? 'Exports are for Sales, Managers and Admins.' : 'View only: ask an Admin to add you to the Sales Team on the Users page.', 403); };
    // Strip buyer emails and phones for anyone outside CONTACT_ROLES (server-side, not just hidden on the page).
    // Notes go too (Marcus, Dec 27): reps type phone numbers and emails into them. Activities still show, without notes.
    const shown = p => can.contacts || !p ? p : {...p, ...('emails' in p ? {emails: []} : {}), ...('phones' in p ? {phones: []} : {}), ...('email' in p ? {email: ''} : {}), ...('phone' in p ? {phone: ''} : {}), ...('notes' in p ? {notes: ''} : {})};
    const shownOrg = o => can.contacts || !o ? o : {...o, contactEmail: '', notes: '', groupContact: /@|\d{3}\D?\d{4}/.test(o.groupContact || '') ? '' : o.groupContact};
    const actOut = a => can.contacts || !a ? a : {...a, note: ''};
    const histOut = list => can.contacts ? list : list.filter(h => h.kind !== 'note').map(h => h.kind === 'activity' ? {...h, text: String(h.text).split(' — ')[0]} : h);
    const learnOut = n => can.contacts || !n ? n : {...n, learnings: (n.learnings || []).map(l => ({...l, quote: '', who: '', date: ''}))};
    const insOut = r => { if (can.contacts) return r; const strip = list => (list || []).map(x => x.quote ? {...x, detail: ''} : x); return {...r, wins: strip(r.wins), followUps: strip(r.followUps), problems: strip(r.problems), topics: (r.topics || []).map(l => ({...l, quote: '', who: '', date: ''}))}; };
    const ORG_CONTACT_FIELDS = ['contactEmail', 'phone', 'groupContact', 'notes'];
    const noList = v => v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'conflictList').map(([k, x]) => [k, x && typeof x === 'object' && !Array.isArray(x) ? noList(x) : x])) : v;
    const logExport = (kind, title, n) => q(env, 'INSERT INTO crm_exports VALUES(?,?,?,?,?,?,?)', uid(), now(), me.email, clean(me.name, 120), kind, clean(title, 120), n).run();
    const G = req.method === 'GET', P = req.method === 'POST';

    if (path === 'me') return json({staff: me, pipelines: PIPELINES.map(p => ({key: p.key, name: p.name, market: p.market, blocks: !!p.blocks, stages: p.stages.map(([key, name, , fl = {}]) => ({key, name, won: !!fl.won, lost: !!fl.lost, rot: fl.rot || 0}))})), stages: STAGES.map(([key, name, , fl]) => ({key, name, pipeline: fl.pipeline})), labels: DEAL_LABELS, finalized: FINALIZED, activityTypes: ACTIVITY_TYPES, activityNames: ACTIVITY_NAMES, outcomes: ACTIVITY_OUTCOMES, pipedriveApi: !!env.PIPEDRIVE_API_TOKEN, sheetExport: !!(env.CRM_EXPORT_SHEET_ID && (env.VMI_PLAN_SERVICE_ACCOUNT || env.GOOGLE_SA_KEY)), pipedriveImport: noList(await setting(env, 'pipedrive-import', null)), pipedriveLive: await setting(env, 'pipedrive-live', null), pipedriveLiveReady: !!(env.PIPEDRIVE_WEBHOOK_USER && env.PIPEDRIVE_WEBHOOK_PASSWORD), lostReasons: LOST_REASONS, today: today(), mode: env.RETURNS_MODE === 'preview' ? 'preview' : 'live',
      lastRun: await setting(env, 'last-run', null), storesImport: noList(await setting(env, 'stores-import', null)), ordersImport: await setting(env, 'orders-import', null), ordersSync: await setting(env, 'orders-sync', null), bigQuery: !!(env.GOOGLE_SA_KEY || env.VMI_PLAN_SERVICE_ACCOUNT), peopleImport: noList(await setting(env, 'people-import', null))});
    if (path === 'demo-seed' && P) { if (env.RETURNS_MODE !== 'preview') fail('Not found.', 404); await demoSeed(env, me); return json({ok: true}); }
    if (path === 'people' && G) {
      const people = Object.entries(await staffDirectory(env)).map(([email, m]) => ({email, name: m.name || email, roles: rolesOf(m)}));
      return json({reps: people.filter(p => p.roles.some(r => WORK_ROLES.includes(r))), people});
    }

    /* organizations */
    if (path === 'orgs' && G) {
      const orgs = await allOrgs(env);
      const last = new Map((await q(env, `SELECT org_id,MAX(date) d,COUNT(*) n FROM crm_orders WHERE org_id IS NOT NULL AND ${LIVE} GROUP BY org_id`).all()).results.map(r => [r.org_id, r]));
      return json({orgs: orgs.map(o => ({id: o.id, name: o.name, kind: o.kind, market: o.market, rep: o.rep, segment: o.segment, parentName: o.rollsUp ? o.parentName : '', cadence: o.cadence, vmiStatus: o.vmiStatus, vmiWeek: o.vmiWeek, growth: o.growth, city: o.city, county: o.county, territory: o.territory, route: o.route, storeClass: classOf(o), tier: tierOf(o), vmi: isVmiOrg(o), closed: !!o.closed, lastOrder: last.get(o.id)?.d || null, orders: last.get(o.id)?.n || 0}))});
    }
    if (path === 'org' && G) { const o = await orgDetail(env, clean(url.searchParams.get('id'), 40)); return json({...o, org: shownOrg(o.org), people: o.people.map(shown), activities: o.activities.map(actOut), notes: learnOut(o.notes)}); }
    if (path === 'org' && P) {
      need('admin'); const b = await body();
      const r = await q(env, 'SELECT * FROM crm_orgs WHERE id=?', clean(b.id, 40)).first(); if (!r) fail('Organization not found.', 404);
      const o = orgRow(r), before = {...o};
      for (const k of ['rep', 'cadence', 'vmiStatus', 'vmiWeek', 'vmiSpecialist', 'vmiConfidence', 'sharedRole', 'contact', 'contactEmail', 'groupContact', 'phone', 'notes', 'segment', 'address', 'city', 'county', 'territory', 'route', 'license', 'ubi', 'tribal', 'monthAdded', 'returnsException', 'storeClass']) if (k in b) o[k] = clean(b[k], k === 'notes' ? 4000 : 200);
      if ('growth' in b) o.growth = !!b.growth; if ('closed' in b) o.closed = !!b.closed;
      if ('aliases' in b) o.aliases = (Array.isArray(b.aliases) ? b.aliases : String(b.aliases).split(',')).map(a => clean(a, 200)).filter(Boolean).slice(0, 10);
      const hist = historyRows(env, 'org', o.id, me.name, before, o), ch = changedKeys(before, o);
      if (ch.length) o.appEdited = editMark(before, me.name, ch);
      const {id, name, kind, ...data} = o;
      await env.RETURNS_DB.batch([q(env, 'UPDATE crm_orgs SET data=?,updated=? WHERE id=?', JSON.stringify(data), now(), id), ...hist]);
      if ('aliases' in b) await matchOrders(env);
      const od = await orgDetail(env, id); return json({...od, org: shownOrg(od.org), people: od.people.map(shown)});
    }
    if (path === 'history' && G) {
      const kind = url.searchParams.get('kind') === 'person' ? 'person' : 'org';
      if (kind === 'person' && !can.contacts) fail('Contact history is for Sales, Managers, Admins and VMI specialists.', 403);
      const rows = (await q(env, 'SELECT at,who,field,before,after FROM crm_history WHERE kind=? AND record_id=? ORDER BY at DESC LIMIT 300', kind, clean(url.searchParams.get('id'), 40)).all()).results;
      return json({history: can.contacts ? rows : rows.map(h => ORG_CONTACT_FIELDS.includes(h.field) ? {...h, before: '', after: ''} : h)});
    }
    if (path === 'settings/imports' && G) {
      const off = await setting(env, 'imports-off', {}), pd = await setting(env, 'pipedrive-import', {});
      const last = {stores: await setting(env, 'stores-import', null), people: await setting(env, 'people-import', null), pipedrive: pd.deals || null};
      const rv = await reviewed(env);
      return json({imports: Object.fromEntries(Object.keys(IMPORT_KINDS).map(k => [k, {name: IMPORT_KINDS[k], off: !!off[k], firstReview: !rv[k], at: last[k]?.at || null, by: last[k]?.by || null, conflicts: last[k]?.conflicts || 0, conflictList: can.admin ? (last[k]?.conflictList || []) : []}]))});
    }
    if (path === 'settings/imports' && P) {
      need('admin'); const b = await body(); if (!IMPORT_KINDS[b.kind]) fail('Unknown import.');
      const off = await setting(env, 'imports-off', {}); off[b.kind] = !!b.off; await setSetting(env, 'imports-off', off);
      return json({ok: true, off});
    }
    if ((path === 'orgs/preview' || path === 'orgs/import') && P) { need('admin'); return json(await importStores(env, me, await body(), path === 'orgs/import')); }
    if (path === 'orders/import' && P) { need('admin'); return json(await importOrders(env, me, await body())); }
    if (path === 'orders/sync' && P) { const b = await body(); if (!b.auto || b.force) need('admin'); return json(await syncOrders(env, me, {auto: !!b.auto && !b.force, force: !!b.force, days: b.auto ? null : b.days})); }
    if (path === 'orders/unmatched' && G) return json(await matchOrders(env));

    /* lead engine */
    if (path === 'engine/settings' && G) return json({...ENGINE_DEFAULTS, ...(await setting(env, 'engine', {}))});
    if (path === 'engine/settings' && P) {
      need('admin'); const b = await body();
      const v = {recoveryValue: Math.max(0, Math.round(Number(b.recoveryValue) || 1500)), minOrder: Math.max(0, Number(b.minOrder) || 0), anchors: {}};
      for (const [k, d] of Object.entries(b.anchors || {})) if (isDate(d)) v.anchors[clean(k, 40)] = d;
      await setSetting(env, 'engine', v); return json(v);
    }
    if (path === 'engine/preview' && P) { const res = await runEngine(env, await body()); return json({...res, plan: undefined, planIssues: res.plan.filter(p => p.issue).length}); }
    if (path === 'engine/generate' && P) { need('admin'); return json(await generate(env, me, await body())); }

    /* deals */
    if (path === 'blocks' && G) {
      const pl = pipeOf(url.searchParams.get('pipeline')) ? url.searchParams.get('pipeline') : null;
      const rows = (await q(env, `SELECT block,COUNT(*) n,SUM(status='open') open FROM crm_deals WHERE block IS NOT NULL ${pl ? `AND ${PIPE_SQL}=?` : ''} GROUP BY block ORDER BY block DESC LIMIT 26`, ...(pl ? [pl] : [])).all()).results;
      return json({blocks: rows.map(r => ({block: r.block, label: blockLabel(r.block), deals: r.n, open: r.open}))});
    }
    if (path === 'deals' && G) {
      const block = url.searchParams.get('block'), p = pipeOf(url.searchParams.get('pipeline')) || pipeOf(DEFAULT_PIPE);
      const args = [p.key]; let where = `${PIPE_SQL}=?`;
      if (p.blocks && block && isDate(block)) { where += ' AND block=?'; args.push(block); }
      else if (url.searchParams.get('closed') === '1') { where += ' AND updated>=?'; args.push(addDays(today(), -90)); }
      else where += " AND status='open'";
      const rows = (await q(env, `SELECT * FROM crm_deals WHERE ${where} ORDER BY due,org_id LIMIT 2000`, ...args).all()).results.map(dealRow).map(dealView);
      const ids = rows.map(d => d.id); const next = {};
      if (ids.length) for (const r of (await q(env, `SELECT deal_id,MIN(due) due FROM crm_activities WHERE done=0 AND deal_id IN (SELECT id FROM crm_deals WHERE ${where}) GROUP BY deal_id`, ...args).all()).results) next[r.deal_id] = r.due;
      // Company each deal belongs to, so the board can stack a group's store deals (Floyd's) in one card.
      const orgs = new Map((await q(env, "SELECT id,name,kind,json_extract(data,'$.parentName') parent FROM crm_orgs").all()).results.map(r => [r.id, r]));
      const groupOf = d => { const o = orgs.get(d.orgId); return !o ? '' : o.kind === 'parent' ? o.name : (o.parent || ''); };
      return json({deals: rows.map(d => ({...d, stores: undefined, storeCount: (d.stores || []).length, group: groupOf(d), nextActivity: next[d.id] || null}))});
    }
    if (path === 'deal' && G) {
      const d = await loadDeal(env, clean(url.searchParams.get('id'), 40));
      const acts = (await q(env, 'SELECT * FROM crm_activities WHERE deal_id=? ORDER BY done,COALESCE(due,created)', d.id).all()).results.map(activityRow);
      const hist = (await q(env, 'SELECT at,who,kind,text FROM crm_events WHERE deal_id=? ORDER BY at DESC LIMIT 100', d.id).all()).results;
      const orders = d.orgId ? (await q(env, `SELECT order_no orderNo,client,date,total FROM crm_orders WHERE (org_id=? OR org_id IN (SELECT id FROM crm_orgs WHERE json_extract(data,'$.rollsUp')=1 AND json_extract(data,'$.parentName')=(SELECT name FROM crm_orgs WHERE id=?))) AND date>=? AND ${LIVE} ORDER BY date DESC LIMIT 20`, d.orgId, d.orgId, addDays(d.block || d.due || today(), -56)).all()).results : [];
      const people = d.orgId ? (await q(env, "SELECT * FROM crm_people WHERE org_id=? OR org_id IN (SELECT id FROM crm_orgs WHERE name=(SELECT json_extract(data,'$.parentName') FROM crm_orgs WHERE id=?)) ORDER BY name", d.orgId, d.orgId).all()).results.map(personRow).filter(p => !p.archived).map(p => ({id: p.id, name: p.name, role: p.role, email: (p.emails || [])[0] || '', phone: (p.phones || [])[0] || '', leadBuyer: !!p.leadBuyer})) : [];
      const og = d.orgId ? await q(env, "SELECT name,kind,json_extract(data,'$.parentName') parent FROM crm_orgs WHERE id=?", d.orgId).first() : null;
      const group = !og ? '' : og.kind === 'parent' ? og.name : (og.parent || '');
      return json({deal: {...dealView(d), group}, activities: acts.map(actOut), history: histOut(hist), orders, people: people.map(shown)});
    }
    if (path === 'deal' && P) {
      need('work'); const b = await body();
      if (!b.id) {
        // A deal added by hand (New Business board, or a store outside the block).
        const org = b.orgId ? await q(env, 'SELECT * FROM crm_orgs WHERE id=?', clean(b.orgId, 40)).first() : null;
        const due = mondayOf(isDate(b.due) ? b.due : today()), at = now(), id = uid();
        const p = pipeOf(b.pipeline) || pipeOf(DEFAULT_PIPE);
        const stage = p.stages.some(x => x[0] === b.stage) ? b.stage : p.stages[0][0];
        const name = org ? org.name : clean(b.orgName, 200);
        const data = {pipeline: p.key, stageAt: at, title: clean(b.title, 200) || (p.blocks ? `W${isoWeek(due)} | ${name || 'New deal'}` : name || 'New deal'), value: Math.max(0, Number(b.value) || 0), planned: Math.max(0, Number(b.value) || 0), type: 'Manual',
          labels: (Array.isArray(b.labels) ? b.labels : []).filter(l => DEAL_LABELS.includes(l)), week: isoWeek(due), orgName: name, ownerName: clean(b.ownerName, 120) || me.name, source: 'added by hand', ...(org ? {} : {company: name})};
        await q(env, 'INSERT INTO crm_deals VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, null, p.blocks && isDate(b.block) ? mondayOf(b.block) : null, due, clean(b.owner, 254) || me.email, stage, 'open', org ? org.id : null, JSON.stringify(data), at, at).run();
        await event(env, id, me.name, 'created', 'Added by hand.');
        return json({deal: dealView(await loadDeal(env, id))});
      }
      const d = await loadDeal(env, clean(b.id, 40)); if (b._updated) d._updated = b._updated;
      const notes = [];
      if ('pipeline' in b && b.pipeline !== d.pipeline) {
        const p = pipeOf(b.pipeline); if (!p) fail('Unknown board.');
        notes.push(`Moved from ${pipeOf(d.pipeline)?.name} to ${p.name}.`); d.pipeline = p.key; d.stage = p.stages[0][0]; d.stageAt = now();
        if (!p.blocks) d.block = null;
        // Onto a monthly board: file it under the block that covers its due week, if there is one.
        else if (!d.block) d.block = (await q(env, 'SELECT MAX(block) b FROM crm_deals WHERE block IS NOT NULL AND block<=?', d.due).first())?.b || null;
      }
      if ('stage' in b && b.stage !== d.stage) {
        if (stageOf(b.stage)?.[3].pipeline !== d.pipeline) fail('That stage is on a different board.');
        notes.push(`Moved from ${dealView(d).stageName} to ${stageOf(b.stage)[1]}.`); d.stage = b.stage; d.stageAt = now();
        if (isWon(b.stage) && !d.approvedAt) d.approvedAt = now();   // Pipedrive's "Date Approved"
      }
      if ('labels' in b && Array.isArray(b.labels)) { const keepEngine = (d.labels || []).filter(l => !DEAL_LABELS.includes(l)); d.labels = [...keepEngine, ...b.labels.filter(l => DEAL_LABELS.includes(l))]; }
      if ('finalized' in b) d.finalized = FINALIZED.includes(b.finalized) ? b.finalized : '';
      if ('approvedAt' in b) d.approvedAt = isDate(b.approvedAt) ? b.approvedAt : null;
      if ('value' in b) { const v = Math.max(0, Math.round(Number(b.value) * 100) / 100); if (!Number.isFinite(v)) fail('Enter a value.'); if (v !== d.value) { notes.push(`Value ${d.value ?? 0} → ${v}.`); d.value = v; } }
      if ('title' in b && clean(b.title, 200) && clean(b.title, 200) !== d.title) { notes.push('Renamed.'); d.title = clean(b.title, 200); }
      if ('due' in b && isDate(b.due) && mondayOf(b.due) !== d.due) { d.due = mondayOf(b.due); d.week = isoWeek(d.due); notes.push(`Moved to W${d.week}.`); }
      if ('owner' in b && b.owner && b.owner !== d.owner) { d.owner = clean(b.owner, 254); d.ownerName = clean(b.ownerName, 120) || d.owner; notes.push(`Owner → ${d.ownerName}.`); }
      if ('lostReason' in b) d.lostReason = clean(b.lostReason, 200);
      if ('status' in b && ['open', 'won', 'lost'].includes(b.status) && b.status !== d.status) {
        if (b.status === 'lost' && !d.lostReason) fail('Choose a lost reason.');
        d.status = b.status; d.closedAt = b.status === 'open' ? null : now(); d.closedBy = me.name; notes.push(b.status === 'open' ? 'Reopened.' : b.status === 'won' ? 'Marked won.' : `Marked lost: ${d.lostReason}.`);
      }
      d.appEdited = editMark(d, me.name, ['stage', 'status', 'value', 'owner'].filter(k => k in b));
      await saveDeal(env, d);
      for (const n of notes) await event(env, d.id, me.name, 'change', n);
      if (clean(b.note)) await event(env, d.id, me.name, 'note', clean(b.note, 2000));
      return json({deal: dealView(d)});
    }
    if (path === 'blocks/close' && P) { need('admin'); return json(await closeBlock(env, me, await body())); }

    if (path === 'cadence' && G) return json(await cadenceData(env));
    if (path === 'export/csv' && P) {
      need('export'); const b = await body();
      const rows = Array.isArray(b.rows) ? b.rows.slice(0, 20001).map(r => (Array.isArray(r) ? r : []).slice(0, 60).map(v => String(v ?? '').slice(0, 4000))) : [];
      if (rows.length < 2) fail('Nothing to export.');
      const cell = v => /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : /^[=+\-@]/.test(v) ? "'" + v : v;
      await logExport('csv', b.title || 'CRM export', rows.length - 1);
      return json({csv: rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n'});
    }
    if (path === 'exports' && G) { need('admin'); return json({exports: (await q(env, 'SELECT at,email,who,kind,title,rows FROM crm_exports ORDER BY at DESC LIMIT 500').all()).results}); }
    if (path === 'export/sheet' && P) {
      need('export'); const b = await body();
      if (!env.CRM_EXPORT_SHEET_ID) fail('Google Sheets export isn\'t set up yet (CRM_EXPORT_SHEET_ID). Use CSV for now.', 409);
      const rows = Array.isArray(b.rows) ? b.rows.slice(0, 10001).map(r => (Array.isArray(r) ? r : []).slice(0, 40).map(v => String(v ?? '').slice(0, 2000))) : [];
      if (rows.length < 2) fail('Nothing to export.');
      const title = `${clean(b.title, 60) || 'CRM export'} · ${new Date().toLocaleString('en-US', {timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})} · ${me.name}`.replace(/[\[\]*?:\/\\']/g, ' ');
      const link = await writeSheetTab(env, env.CRM_EXPORT_SHEET_ID, title, rows);
      await logExport('sheet', b.title || 'CRM export', rows.length - 1);
      return json({url: link});
    }

    /* people */
    if (path === 'people/list' && G) {
      const orgRows = (await q(env, "SELECT id,name,json_extract(data,'$.market') market FROM crm_orgs").all()).results, orgs = new Map(orgRows.map(r => [r.id, r.name])), mkts = new Map(orgRows.map(r => [r.id, r.market]));
      const rows = (await q(env, 'SELECT * FROM crm_people ORDER BY name').all()).results.map(personRow);
      return json({people: rows.map(p => ({id: p.id, name: p.name, orgId: p.orgId, orgName: orgs.get(p.orgId) || '', market: mkts.get(p.orgId) || '', company: p.company || '', role: p.role || '', email: (p.emails || [])[0] || '', phone: (p.phones || [])[0] || '', leadBuyer: !!p.leadBuyer, archived: !!p.archived, pipedriveId: p.pipedriveId || ''})).map(shown)});
    }
    if (path === 'person' && G) { const pd = await personDetail(env, clean(url.searchParams.get('id'), 40)); return json({...pd, person: shown(pd.person), activities: pd.activities.map(actOut)}); }
    if (path === 'person' && P) {
      need('work'); const b = await body(), at = now();
      let p;
      if (b.id) { const r = await q(env, 'SELECT * FROM crm_people WHERE id=?', clean(b.id, 40)).first(); if (!r) fail('Person not found.', 404); p = personRow(r); }
      else p = {id: uid(), key: 'app-' + uid(), name: '', orgId: null, emails: [], phones: [], labels: [], created: at};
      const before = {...p};
      if ('name' in b) { const n = clean(b.name, 200); if (!n) fail('Enter a name.'); p.name = n; }
      if (!p.name) fail('Enter a name.');
      if ('orgId' in b) { const oid = clean(b.orgId, 40); if (oid && !(await q(env, 'SELECT id FROM crm_orgs WHERE id=?', oid).first())) fail('Pick an organization from the list.'); p.orgId = oid || null; }
      for (const k of PERSON_FIELDS) if (k in b) p[k] = clean(b[k], k === 'notes' ? 4000 : 200);
      if ('emails' in b) p.emails = (Array.isArray(b.emails) ? b.emails : String(b.emails).split(/[,;\s]+/)).map(e => clean(e, 254).toLowerCase()).filter(e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)).slice(0, 8);
      if ('phones' in b) p.phones = (Array.isArray(b.phones) ? b.phones : String(b.phones).split(/[,;]+/)).map(x => clean(x, 40)).filter(Boolean).slice(0, 6);
      if ('leadBuyer' in b) p.leadBuyer = !!b.leadBuyer;
      if ('archived' in b) p.archived = !!b.archived;
      const hist = b.id ? historyRows(env, 'person', p.id, me.name, before, p) : [], ch = b.id ? changedKeys(before, p) : [];
      if (ch.length) p.appEdited = editMark(before, me.name, ch);
      const {id, key, name, orgId, created, _updated, ...data} = p;
      if (b.id) await env.RETURNS_DB.batch([q(env, 'UPDATE crm_people SET name=?,org_id=?,data=?,updated=? WHERE id=?', name, orgId, JSON.stringify(data), at, id), ...hist]);
      else await q(env, 'INSERT INTO crm_people VALUES(?,?,?,?,?,?,?)', id, key, name, orgId, JSON.stringify(data), at, at).run();
      return json(await personDetail(env, id));
    }
    if ((path === 'people/preview' || path === 'people/import') && P) { need('admin'); return json(await importPeople(env, me, await body(), path === 'people/import')); }

    if ((path === 'pipedrive/preview' || path === 'pipedrive/import') && P) { need('admin'); return json(await pipedriveImport(env, me, await body(), path === 'pipedrive/import')); }

    /* Activity Planner and rep insights (rule-based; see crm/insights.mjs) */
    if (path === 'planner' && G) {
      // ?rep=<email> plans for a person; ?book=<name> plans for a "Rep Name" straight from the store list.
      const wk = url.searchParams.get('week'), bookName = clean(url.searchParams.get('book'), 120);
      const week = mondayOf(isDate(wk) ? wk : today()), types = await setting(env, 'planner-weeks', {});
      const {stores} = await storeBook(env), match = await ownerMatcher(env), inBook = await bookMatcher(env);
      const books = [...stores.reduce((m, s) => s.rep ? m.set(s.rep, (m.get(s.rep) || 0) + 1) : m, new Map())].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({name, count, email: match(name)?.email || null}));
      let rep, name, mine;
      if (bookName) { rep = match(bookName)?.email || null; name = bookName; mine = stores.filter(s => norm(s.rep) === norm(bookName)); }
      else { rep = clean(url.searchParams.get('rep'), 254) || me.email; name = await repNameFor(env, rep); mine = stores.filter(s => norm(s.rep) === norm(name) || inBook(s.rep, rep)); }
      const weekActs = rep ? (await q(env, 'SELECT * FROM crm_activities WHERE owner=? AND due>=? AND due<=?', rep, week, addDays(week, 6)).all()).results.map(activityRow) : [];
      const touched = new Map((await q(env, 'SELECT org_id, MAX(due) d FROM crm_activities WHERE done=1 AND org_id IS NOT NULL AND due>=? GROUP BY org_id', addDays(today(), -60)).all()).results.map(r => [r.org_id, r.d]));
      return json({rep, book: bookName || null, repName: name, storeCount: mine.length, books, ...plan({stores: mine, weekStart: week, weekType: types[(rep || 'book:' + bookName) + '|' + week] || 'field', weekActs, touched, asOf: today()})});
    }
    if (path === 'planner/week' && P) {
      need('work'); const b = await body(), rep = b.book ? 'book:' + clean(b.book, 120) : clean(b.rep, 254) || me.email; if (rep !== me.email) need('admin');
      const week = mondayOf(isDate(b.week) ? b.week : today()), t = await setting(env, 'planner-weeks', {});
      t[rep + '|' + week] = b.type === 'followup' ? 'followup' : 'field';
      for (const k of Object.keys(t)) if (k.split('|')[1] < addDays(today(), -120)) delete t[k];
      await setSetting(env, 'planner-weeks', t); return json({ok: true});
    }
    if (path === 'insights' && G) {
      const wk = url.searchParams.get('week'), week = mondayOf(isDate(wk) ? wk : today()), asOf = today();
      const from = [addDays(asOf, -42), week].sort()[0];
      const {stores} = await storeBook(env), nameOf = new Map((await allOrgs(env)).map(o => [o.id, o.name]));
      const dir = await staffDirectory(env);
      const reps = Object.entries(dir).filter(([, m]) => rolesOf(m).some(r => WORK_ROLES.includes(r))).map(([email, m]) => ({email, name: m.name || email}));
      const acts = (await q(env, 'SELECT * FROM crm_activities WHERE (due>=? OR done=0)', from).all()).results.map(activityRow).map(a => ({...a, orgName: nameOf.get(a.orgId) || ''}));
      const orders = (await q(env, `SELECT org_id orgId,date,total FROM crm_orders WHERE org_id IS NOT NULL AND total>0 AND date>=? AND ${LIVE}`, addDays(from, -1)).all()).results.map(o => ({...o, orgName: nameOf.get(o.orgId) || ''}));
      const won = (await q(env, 'SELECT * FROM crm_deals WHERE updated>=?', week).all()).results.map(dealRow).filter(d => isWon(d.stage) && String(d.approvedAt || d.closedAt || d.pdUpdated || d.stageAt || '').slice(0, 10) >= week && String(d.approvedAt || d.closedAt || d.pdUpdated || d.stageAt || '').slice(0, 10) <= addDays(week, 6));
      const inBook = await bookMatcher(env), emailOf = new Map(reps.map(r => [r.name, r.email]));
      const book = name => stores.filter(s => norm(s.rep) === norm(name) || inBook(s.rep, emailOf.get(name)));
      const ordersOf = list => { const ids = new Set(list.map(s => s.id)); return orders.filter(o => ids.has(o.orgId)); };
      const actsOf = email => acts.filter(a => a.owner === email);
      const stats = reps.map(r => repStats(actsOf(r.email).filter(a => a.done), ordersOf(book(r.name)), asOf));
      const team = {reach: median(stats.map(s => s.reach)), convCall: median(stats.map(s => s.convCall)), convVisit: median(stats.map(s => s.convVisit)), insight: median(stats.map(s => s.insight))};
      const types = await setting(env, 'planner-weeks', {});
      const one = r => repInsights({acts: actsOf(r.email), orders: ordersOf(book(r.name)), won: won.filter(d => d.owner === r.email), weekStart: week, weekType: types[r.email + '|' + week] || 'field', team, asOf, stores: book(r.name)});
      const who = url.searchParams.get('rep') || me.email;
      if (who === 'all') return json({week, team, reps: reps.map(r => ({...r, ...insOut(one(r))})).filter(r => r.counts.call + r.counts.visit + r.counts.meeting + r.counts.sample > 0 || book(r.name).length)});
      const r = reps.find(x => x.email === who) || {email: who, name: await repNameFor(env, who)};
      return json({week, team, rep: r.email, repName: r.name, ...insOut(one(r))});
    }

    /* activities */
    if (path === 'activities' && G) {
      const owner = url.searchParams.get('owner') || me.email, mode = url.searchParams.get('show') || 'open';
      const rows = (await q(env, mode === 'done' ? 'SELECT * FROM crm_activities WHERE (owner=? OR ?=\'all\') AND done=1 ORDER BY due DESC LIMIT 300' : 'SELECT * FROM crm_activities WHERE (owner=? OR ?=\'all\') AND done=0 ORDER BY due LIMIT 500', owner, owner).all()).results.map(activityRow);
      const dealIds = [...new Set(rows.map(a => a.dealId).filter(Boolean))];
      const titles = {}; for (let i = 0; i < dealIds.length; i += 90) { const part = dealIds.slice(i, i + 90); for (const r of (await q(env, `SELECT id,data FROM crm_deals WHERE id IN (${part.map(() => '?').join(',')})`, ...part).all()).results) titles[r.id] = JSON.parse(r.data).title; }
      return json({activities: rows.map(a => actOut({...a, dealTitle: titles[a.dealId] || ''}))});
    }
    if (path === 'activity' && P) {
      need('work'); const b = await body();
      if (b.id) {
        const r = await q(env, 'SELECT * FROM crm_activities WHERE id=?', clean(b.id, 40)).first(); if (!r) fail('Activity not found.', 404);
        const a = activityRow(r);
        if ('done' in b) a.done = !!b.done; if ('note' in b) a.note = clean(b.note, 4000); if ('subject' in b && clean(b.subject, 200)) a.subject = clean(b.subject, 200); if ('due' in b && isDate(b.due)) a.due = b.due;
        if (a.done && !a.doneAt) { a.doneAt = now(); a.doneBy = me.name; }
        a.appEdited = {at: now(), by: me.name};
        const {id, dealId, orgId, due, done, owner, created, ...data} = a;
        await q(env, 'UPDATE crm_activities SET due=?,done=?,data=?,updated=? WHERE id=?', due, done ? 1 : 0, JSON.stringify(data), now(), id).run();
        if (dealId && 'done' in b && done) await event(env, dealId, me.name, 'activity', `${data.type}: ${data.subject}${data.note ? ' — ' + data.note : ''}`);
        return json({activity: a});
      }
      const type = activityType(b.type);
      const deal = b.dealId ? await loadDeal(env, clean(b.dealId, 40)) : null;
      const subject = clean(b.subject, 200) || ACTIVITY_NAMES[type] + (deal ? ' · ' + deal.orgName : '');
      const due = isDate(b.due) ? b.due : today(), done = !!b.done, id = uid(), at = now();
      const personOrg = !deal && b.personId ? (await q(env, 'SELECT org_id FROM crm_people WHERE id=?', clean(b.personId, 40)).first())?.org_id : null;
      const data = {type, subject, note: clean(b.note, 4000), ownerName: me.name, personId: clean(b.personId, 40) || null, outcome: ACTIVITY_OUTCOMES.includes(b.outcome) ? b.outcome : '', ...(done ? {doneAt: at, doneBy: me.name} : {})};
      await q(env, 'INSERT INTO crm_activities VALUES(?,?,?,?,?,?,?,?,?)', id, deal ? deal.id : null, deal ? deal.orgId : clean(b.orgId, 40) || personOrg || null, due, done ? 1 : 0, clean(b.owner, 254) || me.email, JSON.stringify(data), at, at).run();
      if (deal) await event(env, deal.id, me.name, 'activity', `${done ? '' : 'Planned '}${type}: ${subject}${data.note ? ' — ' + data.note : ''}`);
      return json({activity: {id, dealId: deal?.id || null, due, done, ...data}});
    }

    /* analytics */
    if (path === 'analytics' && G) { const b = url.searchParams.get('block'); return json(await analytics(env, isDate(b) ? mondayOf(b) : mondayOf(today()), url.searchParams.get('pipeline') || DEFAULT_PIPE)); }

    fail('Not found.', 404);
  } catch (e) {
    if (!e.status) console.error('crm', e);
    return json({error: e.status ? e.message : 'Something went wrong. Please try again.'}, e.status || 500);
  }
}
