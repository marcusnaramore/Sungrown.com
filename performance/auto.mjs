// Automatic numbers for Performance: Cultivera orders in BigQuery + the store list + the vendor day log.
// Read-only. Runs as the site's Google service account (GOOGLE_SA_KEY), which needs BigQuery Job User on the
// project and BigQuery Data Viewer on the dataset. Nothing here writes to BigQuery or any sheet.
import {serviceToken, readSheetTab} from '../vmi/plan.mjs';
import {columns, isoDate, money} from '../crm/import.mjs';
import {bounds, shiftQuarter, segOf, segEnd, mondayOf, addDays, quarterOf, isDate} from '../public/performance/weeks.js';

const fail = (m, status = 502) => { throw Object.assign(new Error(m), {status}); };
export const norm = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const round = (n, p = 100) => Math.round(n * p) / p;

/* ---------- BigQuery ---------- */
const params = o => Object.entries(o).map(([name, value]) => ({name, parameterType: {type: 'DATE'}, parameterValue: {value}}));
export async function bigQuery(env, sql, args) {
  const key = env.GOOGLE_SA_KEY || env.VMI_PLAN_SERVICE_ACCOUNT; if (!key) fail('No Google service account is set up.', 409);
  let sa; try { sa = JSON.parse(key); } catch { fail('The Google service account key is not valid JSON.', 500); }
  const project = env.BIGQUERY_PROJECT || 'sungrown', token = await serviceToken(sa, 'https://www.googleapis.com/auth/bigquery.readonly');
  const head = {authorization: 'Bearer ' + token, 'content-type': 'application/json'};
  const api = `https://bigquery.googleapis.com/bigquery/v2/projects/${project}/queries`;
  let r = await fetch(api, {method: 'POST', headers: head, body: JSON.stringify({query: sql, useLegacySql: false, parameterMode: 'NAMED', queryParameters: params(args), timeoutMs: 25000, maxResults: 10000, maximumBytesBilled: '2000000000'})});
  if (r.status === 403) fail(`BigQuery isn't open to ${sa.client_email} yet. It needs "BigQuery Job User" on the ${project} project and "BigQuery Data Viewer" on the data.`);
  if (!r.ok) fail(`BigQuery refused the request (${r.status}).`);
  let j = await r.json(); if (!j.jobComplete) fail('BigQuery took too long. Try again in a minute.');
  const rows = [...(j.rows || [])], job = j.jobReference;
  while (j.pageToken) {
    r = await fetch(`${api}/${job.jobId}?location=${encodeURIComponent(job.location || 'US')}&maxResults=10000&pageToken=${encodeURIComponent(j.pageToken)}`, {headers: head});
    if (!r.ok) fail(`BigQuery refused the request (${r.status}).`); j = await r.json(); rows.push(...(j.rows || []));
  }
  return rows.map(x => x.f.map(c => c.v));
}
const T = env => { const p = `${env.BIGQUERY_PROJECT || 'sungrown'}.${env.BIGQUERY_DATASET || 'sungrown_data'}`; if (!/^[\w.-]+$/.test(p)) fail('Bad BigQuery settings.', 500); return p; };
// One row per store. Orders: date|total|count. Lines: first day of the week part|brand|product line|units|total.
export const SQL = {
  orders: t => `SELECT client_name, STRING_AGG(CONCAT(d,'|',a,'|',c),';') FROM (SELECT client_name, FORMAT_DATE('%F',submitted_date) d, CAST(ROUND(SUM(grand_total),2) AS STRING) a, CAST(COUNT(*) AS STRING) c FROM \`${t}.order_summary\` WHERE submitted_date BETWEEN @from AND @to GROUP BY 1,2) GROUP BY 1`,
  lines: t => `SELECT client_name, STRING_AGG(CONCAT(d,'|',b,'|',p,'|',u,'|',a),';') FROM (SELECT client_name, FORMAT_DATE('%F',GREATEST(DATE_TRUNC(submitted_date,ISOWEEK),DATE_TRUNC(submitted_date,QUARTER))) d, REGEXP_REPLACE(IFNULL(product_line,''),r'[|;]',' ') b, REGEXP_REPLACE(IFNULL(sub_product_line,''),r'[|;]',' ') p, CAST(SUM(units) AS STRING) u, CAST(ROUND(SUM(line_total),2) AS STRING) a FROM \`${t}.order_details\` WHERE submitted_date BETWEEN @from AND @to GROUP BY 1,2,3,4) GROUP BY 1`,
  firsts: t => `SELECT client_name, sub_product_line, FORMAT_DATE('%F',MIN(submitted_date)) FROM \`${t}.order_details\` WHERE sub_product_line IS NOT NULL GROUP BY 1,2 HAVING MIN(submitted_date) BETWEEN @from AND @to`,
};

/* ---------- stores ---------- */
// name -> {territory, segment, vmi, growth, group}. A store's own name wins over another store's alternative name.
export function storeMap(list) {
  const m = new Map(); for (const s of list) if (norm(s.name)) m.set(norm(s.name), s);
  for (const s of list) for (const a of s.aliases || []) if (norm(a) && !m.has(norm(a))) m.set(norm(a), s);
  return m;
}
export function storesFromSheet(table) {
  if (!table.length) return []; const get = columns(table[0]);
  return table.slice(1).map(r => ({name: get(r, 'Name'), territory: get(r, 'Territory'), segment: get(r, 'Segment'), vmi: get(r, 'VMI Status', 'VMI Partner'), growth: /^(y|yes|true|1|x)$/i.test(get(r, 'Growth Account')), group: get(r, 'Group / Parent Company'), aliases: [get(r, 'Store Name'), get(r, 'Alternative Name')].filter(Boolean)})).filter(s => s.name);
}
async function loadStores(env) {
  // The CRM's store list once it's loaded; until then, the same 5rd tab the CRM imports from.
  let rows = []; try { rows = (await env.RETURNS_DB.prepare("SELECT name,data FROM crm_orgs WHERE kind='store'").all()).results; } catch {}
  const crm = rows.map(r => { const d = JSON.parse(r.data); return {name: r.name, territory: d.territory, segment: d.segment, vmi: d.vmiStatus, growth: !!d.growth, group: d.parentName, aliases: d.aliases}; });
  if (crm.filter(s => s.territory).length > 100) return crm;
  const t = await readSheetTab(env, env.CRM_SOURCE_SHEET_ID || '1MrvjxtpXVBlO2FyJNrGSqfbaj-qUpLvboSNb9P_hYcs', env.CRM_STORES_TAB || '5rd', 'store list (5rd tab)');
  return storesFromSheet(t || []);
}

/* ---------- the sums ---------- */
// Returns {key: {first day of week part: value}}. Keys: rev, st, ord, a90, a30, cad, units, brand:X, ub:X, prod:X, first:X,
// each also ":<region code>", plus seg:*, grp:*, day:0-5, none. "st" also has "w<Monday>": stores for a whole split week.
export function salesNumbers({orders, lines, firsts, stores, regions, groups, from, asOf}) {
  const out = {}, add = (k, s, v) => { const o = out[k] || (out[k] = {}); o[s] = (o[s] || 0) + v; };
  const code = Object.fromEntries(Object.entries(regions).map(([c, r]) => [norm(r.territory), c]));
  const info = new Map(), of = n => { let i = info.get(n); if (!i) { const s = stores.get(norm(n)) || {}; const sg = norm(s.segment), g = norm(s.group); i = {r: code[norm(s.territory)] || '', known: !!s.name, seg: [/preferred/.test(sg) && 'pp', /partner/.test(sg) && !/preferred/.test(sg) && 'pa', /prospect/.test(sg) && 'pr', norm(s.vmi) === 'auto' && 'vmiA', norm(s.vmi) === 'yes' && 'vmiY', s.growth && 'gr'].filter(Boolean), grp: groups.filter(x => g && g.includes(norm(x)))}; info.set(n, i); } return i; };
  const both = (k, r, s, v) => { add(k, s, v); if (r) add(`${k}:${r}`, s, v); };
  const O = [], sets = {}, see = (k, s, n) => { const o = sets[k] || (sets[k] = {}); (o[s] || (o[s] = new Set())).add(n); };
  const missing = {};
  for (const [n, str] of orders) {
    const i = of(n);
    for (const e of String(str).split(';')) {
      const [d, a0, c0] = e.split('|'), a = +a0, c = +c0, s = segOf(d), dow = (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7;
      O.push([n, d, c, i.r]); both('rev', i.r, s, a); both('ord', i.r, s, c); if (!i.r) add('none', s, a);
      if (!i.known && a) missing[n] = (missing[n] || 0) + a;
      for (const x of i.seg) { add('seg:' + x, s, a); if (x === 'pp' && i.r) add('seg:pp:' + i.r, s, a); }
      for (const g of i.grp) add('grp:' + g, s, a);
      add('day:' + Math.min(dow, 5), s, a);
      for (const k of i.r ? ['st', 'st:' + i.r] : ['st']) { see(k, s, n); see(k, 'w' + mondayOf(d), n); }
    }
  }
  for (const k in sets) { out[k] = {}; for (const s in sets[k]) out[k][s] = sets[k][s].size; }
  for (const [n, str] of lines) {
    const i = of(n);
    for (const e of String(str).split(';')) { const [s, b, p, u0, a0] = e.split('|'), u = +u0, a = +a0; both('units', i.r, s, u); both('brand:' + b, i.r, s, a); both('ub:' + b, i.r, s, u); both('prod:' + p, i.r, s, u); both('sales:' + p, i.r, s, a); }
  }
  for (const [n, p, d] of firsts || []) both('first:' + p, of(n).r, segOf(d), 1);
  // Active stores and order frequency, looking back from the end of each week part (or the latest data).
  for (let s = segOf(addDays(from, 92)); s <= asOf; s = addDays(segEnd(s), 1)) {
    const e = segEnd(s) > asOf ? asOf : segEnd(s), a = addDays(e, -89), b = addDays(e, -29), t = {};
    for (const [n, d, c, r] of O) if (d >= a && d <= e) for (const k of r ? ['', ':' + r] : ['']) { const x = t[k] || (t[k] = {q: new Set(), m: new Set(), c: 0}); x.q.add(n); x.c += c; if (d >= b) x.m.add(n); }
    for (const k in t) { (out['a90' + k] ||= {})[s] = t[k].q.size; (out['a30' + k] ||= {})[s] = t[k].m.size; (out['cad' + k] ||= {})[s] = round(t[k].c / t[k].q.size / (90 / 7)); }
  }
  for (const k in out) for (const s in out[k]) out[k][s] = round(out[k][s]);
  return {numbers: out, unmatched: Object.entries(missing).map(([name, total]) => ({name, total: Math.round(total)})).sort((a, b) => b.total - a.total).slice(0, 25)};
}

// The vendor day log. Bookings still under review, and days nobody took, don't count.
const SKIP = /^(did not take|booking needs|schedule needs|location needs|event date needs)/i;
export function vendorNumbers(table, asOf) {
  const out = {}; if (!table?.length) return out; const get = columns(table[0]);
  const add = (k, who, s, v) => { for (const x of [k, k + ':' + who]) { const o = out[x] || (out[x] = {}); o[s] = round((o[s] || 0) + v); } };
  for (const r of table.slice(1)) {
    const d = isoDate(get(r, 'Event date')); if (!isDate(d) || d > asOf || !get(r, 'Store') || SKIP.test(get(r, 'Data status'))) continue;
    const s = segOf(d), who = norm(get(r, 'TMA credit')); add('vd', who, s, 1);
    if (/^(1|yes|y|true|x)$/i.test(get(r, 'Revenue report'))) { add('vrep', who, s, 1); add('vrev', who, s, money(get(r, 'Revenue'))); add('vun', who, s, money(get(r, 'Units'))); }
  }
  return out;
}

export async function pull(env, setup, quarter, today) {
  const b = bounds(quarter), from = addDays(bounds(shiftQuarter(quarter, -1)).from, -92), to = [addDays(b.to, 6), addDays(today, -1)].sort()[0], t = T(env), args = {from, to};
  const [orders, lines, firsts, list] = [await bigQuery(env, SQL.orders(t), args), await bigQuery(env, SQL.lines(t), args), await bigQuery(env, SQL.firsts(t), args), await loadStores(env)];
  if (!orders.length) fail('BigQuery returned no orders, so the last numbers were kept.');
  if (!list.length) fail('The store list came back empty, so the last numbers were kept.');
  // Data can run a day or two behind over a weekend without a problem; further behind than that and the page says so.
  const newest = orders.reduce((m, [, s]) => String(s).split(';').reduce((x, e) => e.slice(0, 10) > x ? e.slice(0, 10) : x, m), ''), asOf = [addDays(newest, 2), to].sort()[0];
  const r = salesNumbers({orders, lines, firsts, stores: storeMap(list), regions: setup.regions || {}, groups: setup.groups || [], from, asOf});
  const notes = [];
  if (setup.vendorLog?.sheet) {
    for (const q of [shiftQuarter(quarter, -1), quarter]) try {
      const v = vendorNumbers(await readSheetTab(env, setup.vendorLog.sheet, setup.vendorLog.tab.replace('{q}', q.slice(4)), 'vendor day log'), asOf);
      for (const k in v) for (const s in v[k]) if (quarterOf(s) === q) (r.numbers[k] ||= {})[s] = v[k][s];
    } catch (e) { if (q === quarter) notes.push(e.message); }
  }
  return {...r, asOf, newest, notes};
}
