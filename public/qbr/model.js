// The QBR in numbers and rules. Pure functions shared by the page and the server. No real names or targets here:
// this repository is public, so each quarter's focus is a setting stored in the database.
import {bounds, shiftQuarter, quarterOf, quarterName, addDays, isQuarter} from '../performance/weeks.js';
export {bounds, shiftQuarter, quarterOf, quarterName, addDays, isQuarter};

export const STATUS = {todo: 'Not started', invited: 'Invited', booked: 'Booked', done: 'Done'};
export const VMI = {on: 'On VMI', trial: 'Will trial VMI', later: 'Not now', exception: 'Exception agreed'};
export const RESULT = {'': 'Not marked', yes: 'Done', part: 'Partly', no: 'Not done'};
export const MAX_STEPS = 5, GROWTH = 0.15, ORDERS_MIN = 5, SKUS_MIN = 50, PRODUCT_MINUTES = 15, STORY_MINUTES = 5, FEEDBACK_MINUTES = 5;
// With an opening deck the product talk gets 10 minutes instead of 15, so the meeting still fits in 30.
export const productMinutes = focus => focus.story?.slides?.length ? 10 : PRODUCT_MINUTES;

// A generic starting point. Managers replace it each quarter under "Quarter focus".
export const DEFAULT_FOCUS = {
  grow: {title: 'Grow a strength', lines: ['Elite Cartridge', 'Cadet Cartridge'], share: 60, shelf: 0, say: '', asks: ['Add shelf space', 'Book a vendor day', 'Budtender training']},
  fix: {title: 'Fix sell-through', lines: ['Equilibrium Edibles', 'Drops'], share: 20, say: '', asks: ['Staff samples', 'Review pricing', 'Move slow flavors']},
  next: {title: 'Introduce something new', lines: [], share: 20, say: '', asks: ['Add to the first-look list']},
  vmi: {say: ''}, note: '', story: null,
};
export const PARTS = ['grow', 'fix', 'next'];

// QBRs plan the quarter we're in, or the next one once this one has two weeks left.
export const planQuarter = today => { const q = quarterOf(today); return addDays(today, 14) > bounds(q).to ? shiftQuarter(q, 1) : q; };
export const quartersFor = q => ({last: shiftQuarter(q, -1), prior: shiftQuarter(q, -2), year: shiftQuarter(q, -5)});

// One account's quarter: {rev, orders, stores, skus, lines: {name: [units, dollars, strains per store]}}.
export const sumLines = (n, lines) => (lines || []).reduce((a, l) => { const x = n?.lines?.[l]; return x ? [a[0] + x[0], a[1] + x[1]] : a; }, [0, 0]);
export const change = (now, was) => was > 0 ? (now - was) / was : null;
export function review(numbers, q, focus) {
  const k = quartersFor(q), at = x => numbers?.[x] || null, last = at(k.last), prior = at(k.prior), year = at(k.year);
  const row = f => { const [a, b, c] = [last, prior, year].map(f); return {now: a, prior: b, year: c, vsPrior: change(a, b), vsYear: change(a, c)}; };
  return {k, any: !!(last || prior || year), last, prior, year, rev: row(n => n?.rev || 0), grow: row(n => sumLines(n, focus.grow.lines)[0]), fix: row(n => sumLines(n, focus.fix.lines)[0])};
}
const nice = n => n >= 1000 ? Math.round(n / 50) * 50 : n >= 100 ? Math.round(n / 10) * 10 : Math.round(n);
export const suggestGoal = r => r.grow.now ? nice(r.grow.now * (1 + GROWTH)) : null;

// What the order history says about shelf space. Worded so a buyer can read it over the rep's shoulder.
export function shelfPoints(r, focus) {
  if (!focus.grow.shelf) return [];
  return focus.grow.lines.map(l => { const s = r.last?.lines?.[l]?.[2] || 0, name = l.replace(/ Cartridge$/, ''), per = r.last?.stores > 1 ? ' per store' : ''; return !s ? `No ${name} ordered last quarter.` : s >= focus.grow.shelf ? `${name}: ${s} strains ordered${per} last quarter. Keeping ${focus.grow.shelf} on the shelf makes that variety permanent.` : `${name}: ${s} strains ordered${per} last quarter. Moving to ${focus.grow.shelf} adds more choice.`; });
}
// The strain counts for the deck's "you already order this many" slide. Null when there were no orders.
export function strainCounts(r, focus) {
  const l = focus.grow.lines.map(x => ({name: x.replace(/ Cartridge$/, ''), n: r.last?.lines?.[x]?.[2] || 0})).filter(x => x.n);
  // enough: they already order about three quarters of the shelf target, so "you already manage this" is true.
  return l.length ? {lines: l, per: r.last.stores > 1, enough: l.reduce((a, x) => a + x.n, 0) >= (focus.grow.shelf || 0) * focus.grow.lines.length * 0.75} : null;
}
// The deck's questions with the buyer's answers, for the prep page.
export const dialogue = (story, answers = {}) => (story?.slides || []).filter(s => s.id).flatMap(s => [
  ...(s.kind === 'poll' ? [{q: s.title, a: (answers[s.id] || []).join(', '), note: s.note}] : (s.items || []).map((i, n) => ({q: i.t, a: answers[`${s.id}-${n}`] || '', note: i.d}))),
  ...(s.kind === 'poll' && s.ask ? [{q: s.ask, a: answers[`${s.id}-ask`] || ''}] : [])]);
// The five Preferred Partner standards on the partner page, plus the shelf commitment for the quarter's focus lines.
export function standards(r, doc, onVmi, focus) {
  const n = r.last, per = n ? n.orders / Math.max(1, n.stores) : 0, many = n?.stores > 1 ? ' per store' : '', vmi = doc.vmi || (onVmi ? 'on' : '');
  const want = focus?.grow.shelf || 0, have = want ? focus.grow.lines.map(l => ({l: l.replace(/ Cartridge$/, ''), n: n?.lines?.[l]?.[2] || 0})) : [];
  return [
    ...(want ? [{name: have.map(x => `${want} ${x.l}`).join(' and ') + ' strains', ok: have.every(x => x.n >= want), text: n ? `${have.map(x => `${x.n} ${x.l}`).join(', ')} ordered${many}` : 'No orders'}] : []),
    {name: 'QBR this quarter', ok: doc.status === 'done', text: STATUS[doc.status || 'todo']},
    {name: `${ORDERS_MIN}+ orders a quarter`, ok: per >= ORDERS_MIN, text: n ? `${Math.round(per * 10) / 10}${many}` : 'No orders'},
    {name: `${SKUS_MIN}+ SKUs`, ok: (n?.skus || 0) >= SKUS_MIN, text: n ? `${n.skus} ordered${many}` : 'No orders'},
    {name: 'On VMI', ok: vmi === 'on' || vmi === 'exception', text: VMI[vmi] || 'Not yet'},
    {name: 'Growing year over year', ok: r.rev.vsYear > 0, text: r.rev.vsYear == null ? 'No orders a year ago' : pct(r.rev.vsYear)},
  ];
}
export const pct = x => x == null ? '' : (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(Math.round(x * 100)) + '%';
export const num = n => Math.round(n || 0).toLocaleString('en-US');
export const usd = n => '$' + num(n);
export const day = iso => iso ? new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'}) : '';

// The follow-up a rep sends after the call. Partner-safe: no internal notes.
export function recap(a, doc, q, r, focus) {
  const l = quarterName(r.k.last), out = [`${a.name}: ${quarterName(q)} plan`, ''];
  if (r.last) out.push(`${l}: ${usd(r.rev.now)} in Sungrown purchases${r.rev.vsPrior == null ? '' : ` (${pct(r.rev.vsPrior)} vs ${quarterName(r.k.prior)})`}, ${num(r.grow.now)} Full Spec carts${r.grow.vsPrior == null ? '' : ` (${pct(r.grow.vsPrior)})`}.`);
  if (doc.goal) out.push(`${quarterName(q)} goal: ${num(doc.goal)} Full Spec carts.`);
  if (doc.steps?.length) out.push('', 'Next steps:', ...doc.steps.map(s => `- ${s.t}${s.who ? ` (${s.who}${s.due ? ', by ' + day(s.due) : ''})` : s.due ? ` (by ${day(s.due)})` : ''}`));
  if (doc.vmi === 'trial') out.push('', "We'll set up your VMI trial. You approve every order before it ships.");
  return out.join('\n');
}
