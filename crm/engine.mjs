// Sungrown lead engine: builds a 4-week block of leads from the store list and order history.
// It is the Google Sheet "Sungrown Lead Engine (4-Week Blocks)" rebuilt as plain functions, so it can be tested.
// No data lives here. The rules are in crm/README.md ("Lead rules").

export const RECOVERY_VALUE = 1500;
export const BLOCK_WEEKS = 4;
// Two-week VMI colours run on fixed calendars that missed orders never shift.
export const VMI_ANCHORS = {weekly: '2026-01-05', blue: '2026-01-12', orange: '2026-01-05'};
const DAY = 86400000;

/* ---------- dates (ISO yyyy-mm-dd, treated as Pacific calendar days) ---------- */
const d12 = iso => new Date(iso + 'T12:00:00Z');
const iso = d => d.toISOString().slice(0, 10);
export const addDays = (s, n) => { const d = d12(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
export const mondayOf = s => { const d = d12(s); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return iso(d); };
export const daysBetween = (later, earlier) => Math.round((d12(later) - d12(earlier)) / DAY);
export function isoWeek(s) {
  const d = d12(s); const day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day + 3);
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4, 12)); return 1 + Math.round(((d - jan4) / DAY - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
}
export const blockMondays = start => Array.from({length: BLOCK_WEEKS}, (_, i) => addDays(mondayOf(start), 7 * i));

/* ---------- names ---------- */
export const norm = s => String(s ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
const yes = v => /^(y|yes|true|1|x)$/i.test(String(v ?? '').trim());

/* ---------- orders ---------- */
// Washington rules: dedupe by order number (first wins), drop cancelled/void, total must exceed minOrder.
export function eligibleOrders(orders, minOrder = 0) {
  const seen = new Set(), out = [];
  for (const o of orders || []) {
    const no = String(o.orderNo ?? '').trim();
    if (no && seen.has(no)) continue; if (no) seen.add(no);
    if (/cancel|void/i.test(o.status || '')) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date || '') || !(Number(o.total) > minOrder)) continue;
    out.push(o);
  }
  return out;
}

// A store's typical order: the average of its positive order weeks (Monday weeks with revenue).
export function averageWeek(orders) {
  const weeks = new Map();
  for (const o of orders) { const w = mondayOf(o.date); weeks.set(w, (weeks.get(w) || 0) + Number(o.total)); }
  const pos = [...weeks.values()].filter(v => v > 0);
  return pos.length ? pos.reduce((a, b) => a + b, 0) / pos.length : 0;
}
export const roundUp = v => Math.ceil(v / 100) * 100;
export const typicalOrder = orders => roundUp(averageWeek(orders));
// A group's value is the sum of its stores' typical orders, then rounded up to the next $100.
const combined = (stores, ordersById) => roundUp(stores.reduce((a, m) => a + averageWeek(ordersById.get(m.id) || []), 0));

export function statusOf(lastOrder, asOf) {
  if (!lastOrder) return 'New';
  const days = daysBetween(asOf, lastOrder);
  return days <= 30 ? 'Active' : days <= 90 ? 'Slipping' : 'Lapsed';
}

/* ---------- scheduling ---------- */
const isVmi = s => /^(yes|auto)$/i.test(String(s ?? '').trim());
// Returns {dues: [mondays], problem}
export function schedule({status, cadence, vmiStatus, vmiWeek, anchor, lastOrder}, start) {
  const mondays = blockMondays(start), first = mondays[0], last = mondays[mondays.length - 1];
  const c = Number(cadence);
  if (!Number.isInteger(c) || c < 1 || c > 52) return {dues: [], problem: 'Cadence must be a whole number of weeks (1–52).'};
  if (isVmi(vmiStatus)) {
    const wk = String(vmiWeek ?? '').trim().toLowerCase();
    let a = anchor || null;
    if (!a && /^\d{4}-\d{2}-\d{2}$/.test(wk)) a = wk;
    if (!a && (wk === 'weekly' || wk === 'both' || c === 1)) a = VMI_ANCHORS.weekly;   // "Both" = Blue and Orange weeks
    if (!a && (wk === 'blue' || wk === 'orange')) { if (c !== 2) return {dues: [], problem: `VMI week ${vmiWeek} needs a 2-week cadence.`}; a = VMI_ANCHORS[wk]; }
    if (!a && /^[1-4]$/.test(wk)) { const due = mondays[Number(wk) - 1]; return {dues: mondays.filter(m => daysBetween(m, due) >= 0 && daysBetween(m, due) % (7 * c) === 0)}; }
    if (!a) return {dues: [], problem: wk ? `VMI week "${vmiWeek}" isn't a known VMI week (Blue, Orange, Weekly / Both, 1–4 or a start date).` : 'VMI store has no VMI week.'};
    const am = mondayOf(a);
    return {dues: mondays.filter(m => daysBetween(m, am) >= 0 ? daysBetween(m, am) % (7 * c) === 0 : false)};
  }
  if (!lastOrder) return {dues: []};
  let due = addDays(mondayOf(lastOrder), 7 * c);
  if (due < first) due = first;
  const dues = []; for (; due <= last; due = addDays(due, 7 * c)) dues.push(due);
  return {dues};
}

/* ---------- buyers (stores, parent groups, split groups) ---------- */
// orgs: store-list rows (see crm/import.mjs). Members roll into their parent and get no leads of their own.
export function buyers(orgs) {
  const byName = new Map(orgs.filter(o => o.kind === 'parent').map(o => [norm(o.name), o]));
  const members = new Map(), problems = [], list = [];
  for (const o of orgs) {
    if (o.kind === 'parent' || !o.rollsUp) continue;
    const p = byName.get(norm(o.parentName));
    if (!p) { problems.push({id: o.id, name: o.name, issue: o.parentName ? `Parent "${o.parentName}" isn't on the store list.` : 'Marked as a parent-company member but has no Group / Parent Company.'}); continue; }
    if (!members.has(p.id)) members.set(p.id, []); members.get(p.id).push(o);
  }
  for (const o of orgs) {
    if (o.closed) continue;
    if (o.kind === 'parent') { const m = (members.get(o.id) || []).filter(x => !x.closed); if (m.length) list.push({org: o, members: m}); continue; }
    if (!o.rollsUp) list.push({org: o, members: [o]});
  }
  return {list, problems};
}

// Parent rules win; a blank parent rule inherits only when all members agree.
function rule(b, field) {
  const own = String(b.org[field] ?? '').trim(); if (own || b.members.length === 1 && b.members[0] === b.org) return own;
  const vals = [...new Set(b.members.map(m => String(m[field] ?? '').trim()))];
  return vals.length === 1 ? vals[0] : '';
}

/* ---------- the block ---------- */
// input: {orgs, orders, start (any day in week 1), asOf, recoveryValue, minOrder, anchors: {orgId: 'yyyy-mm-dd'}, lookbackDays}
export function buildBlock({orgs, orders, start, asOf, recoveryValue = RECOVERY_VALUE, minOrder = 0, anchors = {}, lookbackDays = 365}) {
  const blockStart = mondayOf(start), weeks = blockMondays(blockStart);
  const ok = eligibleOrders(orders, minOrder).filter(o => o.date <= asOf && daysBetween(asOf, o.date) <= lookbackDays);
  // Orders to stores: by store id when the import matched them, else by name or alias.
  const storeById = new Map(orgs.filter(o => o.kind !== 'parent').map(o => [o.id, o]));
  const byAlias = new Map();
  for (const s of storeById.values()) for (const n of [s.name, ...(s.aliases || [])]) if (norm(n) && !byAlias.has(norm(n))) byAlias.set(norm(n), s.id);
  const storeOrders = new Map(), unmatched = new Map();
  for (const o of ok) {
    const id = (o.orgId && storeById.has(o.orgId)) ? o.orgId : byAlias.get(norm(o.client));
    if (!id) { unmatched.set(o.client, (unmatched.get(o.client) || 0) + 1); continue; }
    if (!storeOrders.has(id)) storeOrders.set(id, []); storeOrders.get(id).push(o);
  }
  const ordersOf = stores => stores.flatMap(s => storeOrders.get(s.id) || []);
  const lastOf = list => list.reduce((m, o) => (o.date > m ? o.date : m), '') || null;

  const {list, problems} = buyers(orgs);
  const leads = [], plan = [];
  for (const b of list) {
    const o = b.org, isGroup = b.org.kind === 'parent';
    const r = {cadence: rule(b, 'cadence'), vmiStatus: rule(b, 'vmiStatus'), vmiWeek: rule(b, 'vmiWeek')};
    const all = ordersOf(b.members), last = lastOf(all), status = statusOf(last, asOf);
    const vmi = isVmi(r.vmiStatus), growth = [o, ...b.members].some(x => x.growth);
    // One unit per rep; a group spread over several reps becomes one lead per rep.
    const reps = new Map();
    for (const m of b.members) { const rep = (m.rep || o.rep || '').trim(); if (!reps.has(rep)) reps.set(rep, []); reps.get(rep).push(m); }
    const split = isGroup && reps.size > 1;
    const row = {id: o.id, name: o.name, market: o.market, status, lastOrder: last, cadence: r.cadence, vmiStatus: r.vmiStatus, vmiWeek: r.vmiWeek, mode: split ? 'Split' : isGroup ? 'Group' : 'Store', stores: b.members.length, value: combined(b.members, storeOrders), leads: 0, issue: ''};
    plan.push(row);
    if (!o.id) { row.issue = 'Missing Sungrown ID.'; continue; }
    if ([...reps.keys()].some(k => !k)) { row.issue = 'A store has no rep.'; continue; }
    if (status === 'New' || status === 'Lapsed') continue;
    // Which stores are due which Monday. Normally the group's rule covers every store; a group whose stores
    // keep different schedules (blank parent rule, stores disagree) is scheduled store by store instead.
    let type, dueStores = new Map();
    const mixed = isGroup && ['cadence', 'vmiStatus', 'vmiWeek'].some(k => !String(o[k] ?? '').trim() && new Set(b.members.map(m => String(m[k] ?? '').trim())).size > 1);
    if (status === 'Slipping') { type = 'Recovery'; dueStores.set(weeks[0], b.members); }
    else if (mixed) {
      type = 'Scheduled'; const bad = [];
      for (const m of b.members) {
        const ml = lastOf(storeOrders.get(m.id) || []);
        const s = schedule({cadence: m.cadence || o.cadence, vmiStatus: m.vmiStatus || o.vmiStatus, vmiWeek: m.vmiWeek || o.vmiWeek, anchor: anchors[m.id] || anchors[o.id], lastOrder: ml || last}, blockStart);
        if (s.problem) { bad.push(`${m.name}: ${s.problem}`); continue; }
        for (const d of s.dues) { if (!dueStores.has(d)) dueStores.set(d, []); dueStores.get(d).push(m); }
      }
      row.mode += ' (mixed schedules)';
      if (bad.length && !dueStores.size) { row.issue = bad.join(' '); continue; }
      if (bad.length) problems.push({id: o.id, name: o.name, issue: 'Some stores were skipped: ' + bad.join(' ')});
    } else {
      const s = schedule({status, cadence: r.cadence, vmiStatus: r.vmiStatus, vmiWeek: r.vmiWeek, anchor: anchors[o.id], lastOrder: last}, blockStart);
      if (s.problem) { row.issue = s.problem; continue; }
      type = 'Scheduled'; for (const d of s.dues) dueStores.set(d, b.members);
    }
    const anyVmi = vmi || (mixed && b.members.some(m => isVmi(m.vmiStatus)));
    for (const [rep, repStores] of reps) {
      const role = split ? (repStores.some(m => /^support$/i.test(String(m.sharedRole || '').trim())) ? 'Support' : 'Point') : '';
      for (const [due, dueList] of [...dueStores].sort()) {
        const stores = repStores.filter(m => dueList.includes(m));
        if (!stores.length) continue;
        const value = type === 'Recovery' ? recoveryValue : (combined(stores, storeOrders) || row.value || recoveryValue);
        const vmiStores = anyVmi ? stores.filter(m => m === o || isVmi(m.vmiStatus) || (!mixed && !String(m.vmiStatus ?? '').trim())) : [];
        const tags = [type === 'Recovery' && 'Recover', anyVmi && 'VMI', growth && 'Growth'].filter(Boolean);
        leads.push({
          key: `B${blockStart}|${o.id}|${rep}|${type === 'Recovery' ? 'Recover' : due}`,
          title: `W${isoWeek(due)} | ${tags.map(t => t + ' | ').join('')}${o.name}${role ? ` [${role}]` : ''}`,
          block: blockStart, due, week: isoWeek(due), orgId: o.id, orgName: o.name, pipedriveOrgId: o.pipedriveId || '', market: o.market || '',
          rep, role, mode: row.mode, type, value, labels: [anyVmi && 'VMI', growth && 'Growth'].filter(Boolean),
          contact: (isGroup && o.groupContact) || o.contact || '', address: o.address || '',
          stores: stores.map(m => ({id: m.id, name: m.name, value: typicalOrder(storeOrders.get(m.id) || []), specialist: m.vmiSpecialist || o.vmiSpecialist || '', vmi: vmiStores.includes(m)})),
        });
        row.leads++;
      }
    }
  }
  for (const row of plan) if (row.issue) problems.push({id: row.id, name: row.name, issue: row.issue});
  const totals = {leads: leads.length, value: leads.reduce((a, l) => a + l.value, 0), byType: {}, byRep: {}, byWeek: {}};
  leads.sort((a, b) => a.due.localeCompare(b.due) || a.orgName.localeCompare(b.orgName));
  for (const l of leads) {
    for (const [k, v] of [['byType', l.type], ['byRep', l.rep], ['byWeek', 'W' + l.week]]) { totals[k][v] ??= {count: 0, value: 0}; totals[k][v].count++; totals[k][v].value += l.value; }
  }
  return {block: blockStart, weeks, asOf, leads, plan, problems, unmatched: [...unmatched].map(([client, count]) => ({client, count})).sort((a, b) => b.count - a.count), totals};
}
