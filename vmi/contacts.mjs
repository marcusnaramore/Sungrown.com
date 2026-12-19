// Buyer emails for VMI proposals, from the Master Store & Product Data Sheet, tab "VMI Contact Database".
// Columns (by header, any order): Store Name, Included Stores (exact store names, separated by ";"),
// Email Notes (who to greet), Response Fields (buyer emails), cc fields.
// The sheet's store names are not always the board's ("Apex Cannabis - All" covers every Apex store,
// "Better Hashtag" covers "Better Hashtag - Fremont", and there are typos), so matching is forgiving
// and always shows which contact row it used. An address entered under Accounts wins over the sheet.
import {csvRows} from './plan.mjs';

export const CONTACTS_SHEET = '1ov_seKYrc-Lrx4TRq15sOakC_Jp77rjFFxLqj4ZFkIQ';
export const CONTACTS_TAB = 'VMI Contact Database';
const EMAIL = /[^\s@<>,;"'()]+@[^\s@<>,;"'()]+\.[a-z]{2,}/gi;
const emails = s => [...new Set((String(s || '').match(EMAIL) || []).map(e => e.toLowerCase()))];
const norm = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const STOP = new Set(['cannabis', 'co', 'company', 'llc', 'inc', 'the', 'shop', 'store', 'dispensary', 'marijuana', 'all']);
const core = s => norm(s).split(' ').filter(w => w && !STOP.has(w)).join(' ');

export function parseContacts(table) {
  if (!table?.length) return {contacts: [], problems: ['The VMI Contact Database tab is empty.']};
  const head = table[0].map(h => norm(h));
  const col = n => head.indexOf(norm(n));
  const [cs, cn, cr, cc, ci] = ['Store Name', 'Email Notes', 'Response Fields', 'cc fields', 'Included Stores'].map(col);
  if (cs < 0 || cr < 0) return {contacts: [], problems: ['Row 1 needs "Store Name" and "Response Fields" headers.']};
  const contacts = [], problems = [];
  for (const [i, r] of table.slice(1).entries()) {
    const name = String(r[cs] || '').trim(); if (!name) continue;
    const buyers = emails(r[cr]);
    if (!buyers.length) { problems.push(`Row ${i + 2} (${name}): no buyer email.`); continue; }
    const includes = ci >= 0 ? String(r[ci] || '').split(/[;\n]+/).map(s => s.trim()).filter(Boolean) : [];
    contacts.push({name, greet: String(r[cn] ?? '').trim(), buyers, cc: emails(cc >= 0 ? r[cc] : '').filter(e => !buyers.includes(e)), includes});
  }
  return {contacts, problems};
}
export const parseContactsCsv = text => parseContacts(csvRows(text));

const bigrams = s => { const out = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); out.set(g, (out.get(g) || 0) + 1); } return out; };
function dice(a, b) {
  if (!a || !b) return 0; if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b); let hit = 0;
  for (const [g, n] of A) hit += Math.min(n, B.get(g) || 0);
  return 2 * hit / (Math.max(a.length - 1, 0) + Math.max(b.length - 1, 0) || 1);
}

/** The contact row for a store, with how it matched: exact, chain ("- All"), prefix or close. */
export function matchContact(store, contacts) {
  const s = norm(store), sc = core(store);
  if (!s) return null;
  // The sheet's "Included Stores" column lists exact store names: that wins over any name guessing.
  const listed = contacts.find(c => (c.includes || []).some(n => norm(n) === s)); if (listed) return {...listed, how: 'listed'};
  const exact = contacts.find(c => norm(c.name) === s); if (exact) return {...exact, how: 'exact'};
  // "Apex Cannabis - All" -> every store whose name starts with "Apex Cannabis"
  const chain = contacts.filter(c => /\ball\W*$/i.test(c.name)).map(c => ({c, base: norm(c.name.replace(/[-–—\s]*all\W*$/i, ''))}))
    .filter(x => x.base && (s === x.base || s.startsWith(x.base + ' '))).sort((a, b) => b.base.length - a.base.length)[0];
  if (chain) return {...chain.c, how: 'chain'};
  const prefix = contacts.map(c => ({c, n: norm(c.name)})).filter(x => x.n.length >= 4 && (s.startsWith(x.n + ' ') || x.n.startsWith(s + ' '))).sort((a, b) => b.n.length - a.n.length)[0];
  if (prefix) return {...prefix.c, how: 'prefix'};
  if (sc && contacts.some(c => core(c.name) === sc)) return {...contacts.find(c => core(c.name) === sc), how: 'exact'};
  const scored = contacts.map(c => ({c, d: dice(core(c.name), sc)})).sort((a, b) => b.d - a.d);
  if (scored[0] && scored[0].d >= 0.72 && (!scored[1] || scored[0].d - scored[1].d >= 0.08)) return {...scored[0].c, how: 'close'};
  return null;
}
