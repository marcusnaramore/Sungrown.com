// Reading the spreadsheets the CRM replaces: the 5rd store list and Cultivera's Order Summary.
// Columns are found by header name (row 1), so either sheet can add or move columns.
import {csvRows} from '../vmi/plan.mjs';
export {csvRows};

export const key = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
export function columns(head) {
  const at = new Map(); head.forEach((h, i) => { const k = key(h); if (k && !at.has(k)) at.set(k, i); });
  return (r, ...names) => { for (const n of names) { const i = at.get(key(n)); if (i !== undefined && String(r[i] ?? '').trim()) return String(r[i]).trim(); } return ''; };
}
const yes = v => /^(y|yes|true|1|x)$/i.test(String(v ?? '').trim());
export const money = v => { const n = Number(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : 0; };

// m/d/yyyy, yyyy-mm-dd or a Sheets serial number -> yyyy-mm-dd
export function isoDate(v) {
  const s = String(v ?? '').trim(); let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/))) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return `${y}-${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`; }
  if (/^\d{5}(\.\d+)?$/.test(s)) { const d = new Date(Date.UTC(1899, 11, 30 + Math.floor(+s), 12)); return d.toISOString().slice(0, 10); }
  return '';
}

/* ---------- 5rd: the store list ---------- */
export const STORE_HEADERS = ['Sungrown ID', 'Name', 'Rep Name'];
export function parseStores(table) {
  if (!table.length) return {orgs: [], problems: ['The file is empty.']};
  const head = table[0].map(key), get = columns(table[0]);
  const missing = STORE_HEADERS.filter(h => !head.includes(key(h)));
  if (missing.length) return {orgs: [], problems: [`Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Export the 5rd tab with its header row.`]};
  const orgs = [], problems = [], seen = new Set();
  table.slice(1).forEach((r, i) => {
    const id = get(r, 'Sungrown ID'), name = get(r, 'Name');
    if (!id && !name) return;
    if (!id) { problems.push(`Row ${i + 2} (${name}): no Sungrown ID, skipped.`); return; }
    if (seen.has(id)) { problems.push(`Row ${i + 2}: Sungrown ID ${id} appears twice; the first row was kept.`); return; }
    seen.add(id);
    const state = get(r, 'State');
    const kind = /group/i.test(state) || /^PC\b/i.test(id) ? 'parent' : 'store';
    orgs.push({
      id, name, kind, market: (state.match(/^[A-Z]{2}/) || [''])[0] || id.slice(0, 2),
      pipedriveId: get(r, 'Pipedrive ID'), segment: get(r, 'Segment'), partner: get(r, 'Preferred Partner'),
      growth: yes(get(r, 'Growth Account')), parentName: get(r, 'Group / Parent Company'),
      rollsUp: kind === 'store' && /parent/i.test(get(r, 'Buyer Type')), buyerType: get(r, 'Buyer Type'),
      rep: get(r, 'Rep Name'), sharedRole: get(r, 'Shared Role'),
      address: get(r, 'Address'), city: get(r, 'City'), county: get(r, 'County'), territory: get(r, 'Territory'), route: get(r, 'Route'),
      license: get(r, 'License'), phone: get(r, 'Store Phone #'),
      contact: get(r, 'Contact', 'Single Store Buyer'), contactEmail: get(r, 'Contact Email'),
      groupContact: get(r, 'Multiple Store Buyer'), groupEmail: get(r, 'Multiple Store Email'),
      cadence: get(r, 'Desired Cadence (Weeks)'), vmiStatus: get(r, 'VMI Status'), vmiWeek: get(r, 'VMI Week'), vmiSpecialist: get(r, 'VMI Specialist'), vmiConfidence: get(r, 'Confidence'),
      storeClass: get(r, 'Class', 'Store Class'), lcbMonthly: money(get(r, 'LCB Revenue - Most Recent Month')) || null,
      ubi: get(r, 'UBI'), tribal: get(r, 'Tribal'), monthAdded: get(r, 'Month Added'), returnsException: get(r, 'Returns Policy Exceptions'),
      aliases: [...new Set([get(r, 'Cultivera Name'), get(r, 'Store Name'), get(r, 'Alternative Name'), get(r, 'Name on Headset Bridge'), get(r, 'Retail Partner')].filter(a => a && a !== name))],
    });
  });
  return {orgs, problems};
}

/* ---------- Cultivera Order Summary ---------- */
export function parseOrders(table, market = 'WA') {
  if (!table.length) return {orders: [], problems: ['The file is empty.']};
  const head = table[0].map(key), get = columns(table[0]);
  const need = ['Order #', 'Client'].filter(h => !head.includes(key(h)));
  if (!head.includes('submitted date') && !head.includes('order date')) need.push('Submitted Date');
  if (need.length) return {orders: [], problems: [`Missing column${need.length > 1 ? 's' : ''}: ${need.join(', ')}. Export Cultivera's Order Summary with its header row.`]};
  const orders = [], problems = [];
  table.slice(1).forEach((r, i) => {
    const orderNo = get(r, 'Order #'), client = get(r, 'Client');
    if (!orderNo || !client) return;
    const date = isoDate(get(r, 'Submitted Date', 'Order Date'));
    if (!date) { problems.push(`Row ${i + 2} (order ${orderNo}): can't read the date.`); return; }
    orders.push({orderNo, client, date, status: get(r, 'Status'), total: money(get(r, 'Grand Total', 'Order Total')), rep: get(r, 'Submitted By (Rep assignment)', 'Submitted By', '5RD Rep Assignment'), market});
  });
  return {orders, problems};
}

/* ---------- People: Master Contacts sheet or a Pipedrive People export ---------- */
// Either file works; columns are found by header. Rows marked archived ("y", "merge", "yes") in Master Contacts are skipped.
// US numbers come out as (xxx) xxx-xxxx; anything else (extensions, short numbers) is kept as typed, minus hidden characters.
export const formatPhone = v => { const raw = String(v ?? '').replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim(); let d = raw.replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : raw; };
const splitList = v => String(v ?? '').split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
export function parsePeople(table) {
  if (!table.length) return {people: [], problems: ['The file is empty.']};
  const head = table[0].map(key), get = columns(table[0]);
  if (!head.includes('name') && !head.includes('person - name')) return {people: [], problems: ['Missing column: Name. Export Master Contacts or Pipedrive People with the header row.']};
  const people = [], problems = [];
  let skipped = 0;
  table.slice(1).forEach((r, i) => {
    const name = get(r, 'Name', 'Person - Name');
    if (!name) return;
    if (/^(y|yes|merge)$/i.test(get(r, 'Archive'))) { skipped++; return; }
    const emails = [...new Set([...splitList(get(r, 'Email', 'Person - Email', 'Email - Work', 'Person - Email - Work')), ...splitList(get(r, 'Person - Email - Home')), ...splitList(get(r, 'Person - Email - Other')), ...splitList(get(r, 'Other emails'))].flatMap(e => e.split(/\s+/)).map(e => e.replace(/^<|>$/g, '').toLowerCase()).filter(e => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e)))];
    const phones = [...new Set([...splitList(get(r, 'Phone', 'Person - Phone', 'Phone - Work', 'Person - Phone - Work')), ...splitList(get(r, 'Person - Phone - Mobile')), ...splitList(get(r, 'Person - Phone - Home')), ...splitList(get(r, 'Person - Phone - Other')), ...splitList(get(r, 'Other phones'))].map(formatPhone).filter(Boolean))];
    const labels = splitList(get(r, 'Pipedrive labels', 'Labels', 'Person - Labels'));
    const buyerRole = get(r, 'Person - Buyer List Contact');
    const pd = (get(r, 'Pipedrive person ID(s)', 'Person - ID', 'ID').match(/\d+/) || [''])[0];
    people.push({
      key: get(r, 'Contact ID') || (pd && 'pd' + pd) || emails[0] || '',
      contactId: get(r, 'Contact ID'), pipedriveId: pd, name,
      org: get(r, 'Company / Store', 'Organization', 'Person - Organization'), pipedriveOrgId: (get(r, 'Organization ID', 'Person - Organization ID', 'Organization - ID').match(/\d+/) || [''])[0],
      role: get(r, 'Role / Title', 'Job title', 'Person - Job title') || buyerRole, emails, phones, labels,
      leadBuyer: labels.some(l => /lead buyer/i.test(l)), type: get(r, 'Contact type'), notes: get(r, 'Notes').slice(0, 4000),
    });
    if (!people[people.length - 1].key) problems.push(`Row ${i + 2} (${name}): no Contact ID, Pipedrive ID or email, so re-importing would add it again.`);
  });
  return {people, skipped, problems};
}
