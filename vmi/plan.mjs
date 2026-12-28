// Reads the VMI Plan tab of the lead engine sheet and turns it into board entries.
// Columns are found by header name (row 1), so the sheet can add or move columns freely.
// Access, in order of preference:
//   VMI_PLAN_SERVICE_ACCOUNT  JSON key of a Google service account the sheet is shared with (read-only);
//                             falls back to GOOGLE_SA_KEY, the service account the brand asset portal already uses
//   VMI_PLAN_CSV_URL          "Publish to web" CSV link for just the VMI Plan tab
// A CSV the specialist uploads works too, as a fallback.

export const PLAN_SHEET = '1FJw3CcTf2qe8EMoB37JlEH_nxY3VANyZ9tulnG5uTvg';
export const PLAN_TAB = 'VMI Plan';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function csvRows(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => String(x).trim()));
}

const iso = d => d.toISOString().slice(0, 10);
const mondayOf = d => { const x = new Date(d); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x; };
// Monday of ISO week n in the ISO year y.
function isoWeekMonday(y, n) { const jan4 = new Date(Date.UTC(y, 0, 4, 12)); const m = mondayOf(jan4); m.setUTCDate(m.getUTCDate() + (n - 1) * 7); return m; }

// "Mon Dec 7" has no year: pick the year that puts it closest to today (and on the right week if W50 is given).
export function parseMonday(text, weekLabel, today = new Date()) {
  const s = String(text ?? '').trim();
  let d = null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
  if (!d && (m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/))) d = new Date(Date.UTC(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[1] - 1, +m[2], 12));
  if (!d && /^\d{5}(\.\d+)?$/.test(s)) d = new Date(Date.UTC(1899, 11, 30 + Math.floor(+s), 12)); // Sheets serial date
  if (!d && (m = s.match(/([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?/i)) && MONTHS.includes(m[1].toLowerCase())) {
    const mon = MONTHS.indexOf(m[1].toLowerCase()), day = +m[2];
    if (m[3]) d = new Date(Date.UTC(+m[3], mon, day, 12));
    else {
      const wk = Number(String(weekLabel || '').replace(/\D/g, '')) || null, y0 = today.getUTCFullYear();
      const options = [y0 - 1, y0, y0 + 1].map(y => new Date(Date.UTC(y, mon, day, 12))).filter(x => x.getUTCDate() === day);
      const byWeek = wk ? options.filter(x => [x.getUTCFullYear() - 1, x.getUTCFullYear(), x.getUTCFullYear() + 1].some(y => iso(isoWeekMonday(y, wk)) === iso(mondayOf(x)))) : [];
      d = (byWeek.length ? byWeek : options).sort((a, b) => Math.abs(a - today) - Math.abs(b - today))[0] || null;
    }
  }
  if (!d && weekLabel) { const wk = Number(String(weekLabel).replace(/\D/g, '')); if (wk >= 1 && wk <= 53) { const y = today.getUTCFullYear(); d = [y - 1, y, y + 1].map(yy => isoWeekMonday(yy, wk)).sort((a, b) => Math.abs(a - today) - Math.abs(b - today))[0]; } }
  if (!d || isNaN(d)) return null;
  return iso(mondayOf(d));
}

const money = v => { const n = Number(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : null; };
const norm = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

// rows: array of arrays, first row headers. Returns {rows, problems}.
export function parsePlan(table, today = new Date()) {
  if (!table.length) return {rows: [], problems: ['The VMI Plan tab is empty.']};
  const head = table[0].map(norm);
  const col = name => head.indexOf(norm(name));
  const need = ['Week', 'Proposal Monday', 'Store', 'VMI specialist'];
  const missing = need.filter(n => col(n) < 0);
  if (missing.length) return {rows: [], problems: [`Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Row 1 must hold the headers.`]};
  const get = (r, n) => { const i = col(n); return i < 0 ? '' : String(r[i] ?? '').trim(); };
  const rows = [], problems = [];
  table.slice(1).forEach((r, k) => {
    const store = get(r, 'Store'); if (!store) return;
    const weekLabel = get(r, 'Week'), week = parseMonday(get(r, 'Proposal Monday'), weekLabel, today);
    if (!week) { problems.push(`Row ${k + 2} (${store}): can't read Proposal Monday "${get(r, 'Proposal Monday')}".`); return; }
    rows.push({week, weekLabel, store, sungrownId: get(r, 'Sungrown ID'), specialist: get(r, 'VMI specialist'), leadValue: money(get(r, 'Lead value')), rep: get(r, 'Store rep'), leadType: get(r, 'Lead type')});
  });
  return {rows, problems};
}

/* ---------- reading the sheet ---------- */
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = o => b64url(new TextEncoder().encode(typeof o === 'string' ? o : JSON.stringify(o)));
export async function serviceToken(sa, scope = 'https://www.googleapis.com/auth/spreadsheets.readonly') {
  const pem = String(sa.private_key || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)), {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, ['sign']);
  const t = Math.floor(Date.now() / 1000);
  const unsigned = enc({alg: 'RS256', typ: 'JWT'}) + '.' + enc({iss: sa.client_email, scope, aud: 'https://oauth2.googleapis.com/token', iat: t, exp: t + 600});
  const jwt = unsigned + '.' + b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const r = await fetch('https://oauth2.googleapis.com/token', {method: 'POST', body: new URLSearchParams({grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt})});
  if (!r.ok) throw Object.assign(new Error('Google refused the service account. Check the VMI_PLAN_SERVICE_ACCOUNT key.'), {status: 502});
  return (await r.json()).access_token;
}

// Write rows into a new tab of a sheet that's shared with the site's service account as Editor (CRM exports).
// Returns the tab's link. The service account can't make new files in someone's Drive, so exports go to one shared sheet.
export async function writeSheetTab(env, sheetId, title, rows) {
  const key = env.GOOGLE_SA_KEY || env.VMI_PLAN_SERVICE_ACCOUNT;   // the site account (brand-portal-sync@…) first
  if (!key) throw Object.assign(new Error('No Google service account is set up, so Google Sheets export is off. Use CSV for now.'), {status: 409});
  const sa = JSON.parse(key), token = await serviceToken(sa, 'https://www.googleapis.com/auth/spreadsheets');
  const api = (path, body, method = 'POST') => fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}${path}`, {method, headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'}, body: JSON.stringify(body)});
  const add = await api(':batchUpdate', {requests: [{addSheet: {properties: {title: title.slice(0, 90), index: 0, gridProperties: {rowCount: Math.max(rows.length + 10, 100), columnCount: Math.max(rows[0]?.length || 1, 10), frozenRowCount: 1}}}}]});
  if (add.status === 403 || add.status === 404) throw Object.assign(new Error(`The export sheet isn't shared with ${sa.client_email} as Editor.`), {status: 502});
  if (!add.ok) throw Object.assign(new Error('Google Sheets refused the new tab.'), {status: 502});
  const gid = (await add.json()).replies[0].addSheet.properties.sheetId;
  const put = await api(`/values/${encodeURIComponent(`'${title.slice(0, 90)}'!A1`)}?valueInputOption=RAW`, {values: rows}, 'PUT');
  if (!put.ok) throw Object.assign(new Error('Google Sheets refused the rows.'), {status: 502});
  return `https://docs.google.com/spreadsheets/d/${sheetId}/edit#gid=${gid}`;
}

export function planSource(env) {
  if (env.VMI_PLAN_SERVICE_ACCOUNT || env.GOOGLE_SA_KEY) return 'service-account';
  if (env.VMI_PLAN_CSV_URL) return 'csv-link';
  return null;
}

// One tab of a Google Sheet as rows, read with the site's service account. null if no key is set.
export async function readSheetTab(env, sheetId, tab, label) {
  const key = env.VMI_PLAN_SERVICE_ACCOUNT || env.GOOGLE_SA_KEY; if (!key) return null;
  let sa; try { sa = JSON.parse(key); } catch { throw Object.assign(new Error('The Google service account key is not valid JSON.'), {status: 500}); }
  const token = await serviceToken(sa);
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(`'${tab}'`)}?valueRenderOption=FORMATTED_VALUE`, {headers: {authorization: 'Bearer ' + token}});
  if (r.status === 403 || r.status === 404) throw Object.assign(new Error(`The ${label} isn't shared with ${sa.client_email}. Share it (Viewer) and try again.`), {status: 502});
  if (!r.ok) throw Object.assign(new Error(`Could not read the ${label}.`), {status: 502});
  return (await r.json()).values || [];
}

export async function readPlan(env) {
  const source = planSource(env);
  if (source === 'service-account') return {source, table: await readSheetTab(env, env.VMI_PLAN_SHEET_ID || PLAN_SHEET, env.VMI_PLAN_TAB || PLAN_TAB, 'lead engine sheet')};
  if (source === 'csv-link') {
    const r = await fetch(env.VMI_PLAN_CSV_URL, {redirect: 'follow'});
    const text = r.ok ? await r.text() : '';
    if (!r.ok || /^\s*</.test(text)) throw Object.assign(new Error('Could not read the published VMI Plan CSV. Check that the tab is still published as CSV.'), {status: 502});
    return {source, table: csvRows(text)};
  }
  return {source: null, table: null};
}

// Match "Carlos" or "Carlos R." to a staff member by name, else keep the name as written.
export function matchSpecialist(name, people) {
  const n = norm(name); if (!n) return null;
  const first = n.split(' ')[0];
  const full = people.find(p => norm(p.name) === n) || people.find(p => norm(p.name).split(/[\s·]+/)[0] === first) || people.find(p => p.email.toLowerCase().split(/[@._-]/)[0] === first);
  return full ? {email: full.email, name: full.name} : {email: '', name: String(name).trim()};
}
