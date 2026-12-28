// Rule-based helpers for the Activity Planner, rep insights and the store page. No AI: everything here comes from
// counts, cadence status and keyword topics in activity notes, so it is free, fast and explainable. The topic lists
// are plain words; add to them as reps' note-taking habits become clear.

export const TARGETS = {call: 60, visitField: 17, visitFollowUp: 5, meeting: 5, sample: 5};
const DAY = 864e5;
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const days = (a, b) => Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / DAY);
const usd = n => '$' + Math.round(Number(n || 0)).toLocaleString('en-US');
const when = a => (a.done && a.doneAt ? String(a.doneAt).slice(0, 10) : '') || a.due || String(a.created || '').slice(0, 10);

/* ---------- note topics ---------- */
// kind: good = a win to repeat, bad = a problem to fix, follow = something promised, info = useful context.
export const TOPICS = [
  {key: 'stock', label: 'Stock and reorders', kind: 'bad', re: /\b(low on|running low|out of stock|oos|sold out|restock|empty (?:shelf|slots?)|need(?:s|ed)? (?:more|product))\b/i},
  {key: 'sellthrough', label: 'Products selling well', kind: 'good', re: /\b(selling (?:well|great|fast)|moving (?:well|fast)|flying off|best ?seller|top seller|popular|sold through|customers? (?:love|like))\b/i},
  {key: 'feedback', label: 'Staff and buyer feedback', kind: 'good', re: /\b(likes?|loves?|big fan|fan of|enjoy(?:s|ed)?|great feedback|positive feedback|impressed)\b/i},
  {key: 'price', label: 'Pricing and promos', kind: 'bad', re: /\b(price|pricing|promo(?:tion)?s?|discount(?:s|ing)?|msrp|too expensive|margin)\b/i},
  {key: 'budget', label: 'Budget and allocation', kind: 'bad', re: /\b(budget|allocat\w*|over ?spent|cash flow|tight this (?:week|month))\b/i},
  {key: 'competition', label: 'Competition', kind: 'bad', re: /\b(competitor|other brands?|switched to|went with|cheaper (?:brand|option))\b/i},
  {key: 'reach', label: 'Couldn\'t reach the buyer', kind: 'bad', re: /\b(no answer|voicemail|\bvm\b|left (?:a )?message|not in(?: today)?|out sick|on (?:holiday|vacation|pto)|unavailable|didn'?t pick up)\b/i},
  {key: 'samples', label: 'Samples and trade samples', kind: 'info', re: /\b(samples?|trade samples?|\bts\b)\b/i},
  {key: 'education', label: 'Staff education', kind: 'info', re: /\b(edu|educat\w*|training|budtenders?|\bbts?\b|product knowledge)\b/i},
  {key: 'display', label: 'Shelf, displays and merch', kind: 'info', re: /\b(display|shelf|shelves|merch\w*|placement|facings?|end ?cap)\b/i},
  {key: 'quality', label: 'Product issues', kind: 'bad', re: /\b(defect\w*|broken|leak\w*|clog\w*|return(?:s|ed)?|complain\w*|stale|dry)\b/i},
  {key: 'followup', label: 'Promised follow-ups', kind: 'follow', re: /\b(follow ?up|call back|check back|circle back|next week|on monday|on friday|will (?:call|send|stop|check|email|text)|send (?:over|the)|waiting on)\b/i},
];
const PRODUCTS = /\b(full spec|drops|thrills|equilibrium|elite|cadet|solr bear|duality)\b/gi;

export const sentences = note => String(note || '').replace(/\r/g, '').split(/\n+|(?<=[.!?])\s+/).map(s => s.replace(/^[-•*\s]+/, '').trim()).filter(s => s.length > 8 && !/^what did staff say\??$/i.test(s));
export const topicsOf = note => TOPICS.filter(t => t.re.test(String(note || ''))).map(t => t.key);
const topicByKey = Object.fromEntries(TOPICS.map(t => [t.key, t]));
const clip = (s, n = 180) => s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s;

// The best quote for a topic: the most recent matching sentence from the longest notes.
function topicQuotes(acts, key) {
  const t = topicByKey[key], out = [];
  for (const a of acts) for (const s of sentences(a.note)) if (t.re.test(s)) out.push({text: clip(s), date: when(a), who: a.ownerName || '', org: a.orgName || '', orgId: a.orgId || ''});
  return out.sort((x, y) => (y.date || '').localeCompare(x.date || ''));
}

// Top topics in a set of notes, each with a count and its most recent quote.
export function learnings(acts, n = 5) {
  const withNotes = acts.filter(a => String(a.note || '').trim().length > 8);
  const counts = {};
  for (const a of withNotes) for (const k of topicsOf(a.note)) counts[k] = (counts[k] || 0) + 1;
  const prods = {};
  for (const a of withNotes) for (const m of String(a.note).match(PRODUCTS) || []) { const k = m.toLowerCase(); prods[k] = (prods[k] || 0) + 1; }
  const list = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, c]) => {
    const q = topicQuotes(withNotes, k)[0];
    return {topic: k, label: topicByKey[k].label, kind: topicByKey[k].kind, count: c, quote: q ? q.text : '', date: q ? q.date : '', who: q ? q.who : ''};
  });
  const products = Object.entries(prods).sort((a, b) => b[1] - a[1]).map(([k, c]) => ({product: k.replace(/\b\w/g, x => x.toUpperCase()), count: c}));
  return {notes: withNotes.length, total: acts.length, learnings: list, products};
}

/* ---------- store page counts ---------- */
const KIND = {call: 'call', visit: 'visit', meeting: 'meeting', 'demo-meeting': 'meeting', sample: 'sample'};
export function activityCounts(acts, asOf) {
  const d30 = addDays(asOf, -30), d90 = addDays(asOf, -90), out = {call: [0, 0], visit: [0, 0], meeting: [0, 0], sample: [0, 0]};
  for (const a of acts) {
    const k = KIND[a.type], d = when(a); if (!k || !a.done || !d || d > asOf) continue;
    if (d > d90) out[k][1]++; if (d > d30) out[k][0]++;
  }
  return out;
}

/* ---------- Activity Planner ---------- */
// stores: the rep's open stores with cadence fields (status, trend, r90, rp90, last, route, cadence, storeClass, tier, vmi).
// weekActs: the rep's activities this week; touched: Map orgId -> last activity date (anyone).
const CLASS_RANK = {'1 - AAA': 6, '2 - AA': 5, '3 - A': 4, '4 - BBB': 3, '5 - BB': 2, '6 - B': 1};
const weight = s => (CLASS_RANK[s.storeClass] || 1) * 1000 + (s.tier === 'preferred' ? 2500 : s.tier === 'partner' ? 800 : 0) + (s.vmi ? 500 : 0);

export function plan({stores, weekStart, weekType = 'field', weekActs = [], touched = new Map(), asOf}) {
  const end = addDays(weekStart, 6), visitTarget = weekType === 'followup' ? TARGETS.visitFollowUp : TARGETS.visitField;
  const targets = {call: TARGETS.call, visit: visitTarget, meeting: TARGETS.meeting, sample: TARGETS.sample};
  const done = {call: 0, visit: 0, meeting: 0, sample: 0}, doneBy = new Map();
  for (const a of weekActs) { const k = KIND[a.type]; if (!k) continue; if (a.done) done[k]++; if (a.orgId) { if (!doneBy.has(a.orgId)) doneBy.set(a.orgId, new Set()); doneBy.get(a.orgId).add(k); } }
  const recent = id => { const t = touched.get(id); return t ? days(t, asOf) : null; };
  const item = (s, bucket, why) => ({orgId: s.id, name: s.name, route: s.route || '', city: s.city || '', bucket, why, storeClass: s.storeClass || '', r90: s.r90, last: s.last, touchedDaysAgo: recent(s.id)});
  const since = s => s.last ? days(s.last, asOf) : null;
  const pct = s => s.rp90 > 0 ? Math.round((s.r90 - s.rp90) / s.rp90 * 100) : null;

  const open = stores.filter(s => s.kind === 'store' && s.tier !== 'closed');
  const recover = open.filter(s => s.status === 'recover').map(s => ({s, score: s.rp90 + s.r90 + weight(s)})),
    resus = open.filter(s => s.status === 'resuscitate').map(s => ({s, score: weight(s) + Math.max(0, 400 - (since(s) || 400))})),
    growing = open.filter(s => s.status === 'current' && s.trend === 'increasing').map(s => ({s, score: s.r90 + weight(s)})),
    declining = open.filter(s => s.trend === 'declining' && s.status !== 'resuscitate').map(s => ({s, score: (s.rp90 - s.r90) + weight(s)}));
  const desc = l => l.sort((a, b) => b.score - a.score);
  [recover, resus, growing, declining].forEach(desc);
  const why = {
    recover: s => `No order in ${since(s)} days (last ${s.last}). Get the reorder: ask for it with a date and a quantity.`,
    resuscitate: s => s.last ? `No order since ${s.last} (${since(s)} days). Find out what changed and give them a reason to come back: a new product, a promo or samples.` : 'Never ordered. Open the door: find the buyer and offer samples.',
    growing: s => `Up ${pct(s)}% (last 90 days ${usd(s.r90)}). Learn what's working and pitch the next placement.`,
    declining: s => `Down ${Math.abs(pct(s))}% vs the 90 days before (${usd(s.rp90)} to ${usd(s.r90)}). Check the shelf, sell-through and how the buyer feels.`,
    cadence: s => `On a ${s.cadence}-week cadence; next order due about ${addDays(s.last, s.cadence * 7)}. Check in before it slips.`,
    checkin: s => `Ordering steadily (${usd(s.r90)} in 90 days) but no contact in ${recent(s.id) === null ? 'a while' : recent(s.id) + ' days'}. Check in and look for the next placement.`,
  };
  const used = new Set();
  const take = (list, bucket, n, filter = () => true) => { const out = []; for (const {s} of list) { if (out.length >= n) break; if (used.has(s.id) || !filter(s)) continue; used.add(s.id); out.push(item(s, bucket, why[bucket](s))); } return out; };

  // Meetings: the biggest declines first (assess), then the strongest growers (expand).
  const meetings = [...take(declining, 'declining', 3), ...take(growing, 'growing', 2)];
  if (meetings.length < targets.meeting) meetings.push(...take(declining, 'declining', targets.meeting - meetings.length), ...take(growing, 'growing', targets.meeting - meetings.length));
  meetings.splice(targets.meeting);

  // Visits: a pool of the best candidates, then in a Field Week cluster them on the two or three routes with the most value.
  const pool = [...declining.map(x => ({...x, b: 'declining'})), ...recover.map(x => ({...x, b: 'recover'})), ...growing.map(x => ({...x, b: 'growing'})), ...resus.filter(x => (CLASS_RANK[x.s.storeClass] || 0) >= 3 || x.s.tier !== 'prospect').map(x => ({...x, b: 'resuscitate'}))]
    .filter(x => !used.has(x.s.id)).sort((a, b) => b.score - a.score).slice(0, 60);
  let routes = [];
  if (visitTarget > 6) {
    const byRoute = {}; for (const x of pool) { const r = x.s.route || 'No route'; byRoute[r] = (byRoute[r] || 0) + x.score; }
    routes = Object.entries(byRoute).filter(([r]) => r !== 'No route').sort((a, b) => b[1] - a[1]).map(([r]) => r);
  }
  const visits = [];
  const seenV = new Set();
  const addV = x => { if (visits.length >= visitTarget || used.has(x.s.id) || seenV.has(x.s.id)) return; seenV.add(x.s.id); used.add(x.s.id); visits.push(item(x.s, x.b, why[x.b](x.s))); };
  for (const r of routes.slice(0, 3)) for (const x of pool) if ((x.s.route || '') === r) addV(x);
  for (const x of pool) addV(x);

  // Calls: every recover first, then win-backs, declines, growers, then stores due on cadence.
  const calls = [...take(recover, 'recover', 60), ...take(resus, 'resuscitate', 60), ...take(declining, 'declining', 60), ...take(growing, 'growing', 60)];
  const due = open.filter(s => s.status === 'current' && Number(s.cadence) > 0 && s.last && addDays(s.last, Number(s.cadence) * 7) <= addDays(end, 7))
    .map(s => ({s: {...s, cadence: Number(s.cadence)}, score: weight(s) + s.r90})).sort((a, b) => b.score - a.score);
  calls.push(...take(due, 'cadence', 60));
  // Still short of 60: current stores nobody has talked to in 3 weeks, biggest first.
  const quiet = open.filter(s => s.status === 'current' && !(recent(s.id) !== null && recent(s.id) < 21)).map(s => ({s, score: s.r90 + weight(s)})).sort((a, b) => b.score - a.score);
  if (calls.length < targets.call) calls.push(...take(quiet, 'checkin', targets.call - calls.length));
  calls.splice(targets.call);

  const mark = list => list.map(x => ({...x, doneThisWeek: (doneBy.get(x.orgId) || new Set()).size > 0}));
  return {weekStart, weekEnd: end, weekType, targets, done,
    buckets: {recover: recover.length, resuscitate: resus.length, growing: growing.length, declining: declining.length, cadenceDue: due.length},
    routes: routes.slice(0, 3), meetings: mark(meetings), visits: mark(visits), calls: mark(calls)};
}

/* ---------- rep insights ---------- */
// acts: the rep's activities over the last 4 weeks (done and open); orders: [{orgId, date, total}] for the rep's stores;
// won: deals the rep moved to a won stage this week; team: {reach, convCall, convVisit, insight} medians across reps.
const REACHED = /\b(spoke|talked|connected|said|confirmed|agreed|placed|ordered|asked (?:me|that|for))\b/i;
export function repStats(acts, orders, asOf) {
  const done = acts.filter(a => a.done);
  const calls = done.filter(a => a.type === 'call'), visits = done.filter(a => a.type === 'visit');
  let reached = 0, tried = 0;
  for (const c of calls) {
    const o = c.outcome, n = String(c.note || '');
    if (o === 'Connected') { reached++; tried++; } else if (o === 'No answer' || o === 'Left voicemail') tried++;
    else if (topicByKey.reach.re.test(n)) tried++; else if (REACHED.test(n)) { reached++; tried++; }
  }
  const byOrg = new Map(); for (const o of orders) { if (!byOrg.has(o.orgId)) byOrg.set(o.orgId, []); byOrg.get(o.orgId).push(o.date); }
  // Share of touched stores that ordered within 14 days, counting only touches at least 14 days old.
  const converted = list => { let n = 0, base = 0;
    for (const a of list) { const d = when(a); if (!a.orgId || !d || addDays(d, 14) > asOf) continue; base++; if ((byOrg.get(a.orgId) || []).some(x => x >= d && x <= addDays(d, 14))) n++; }
    return base >= 5 ? n / base : null; };
  const insight = visits.length ? visits.reduce((t, a) => t + topicsOf(a.note).length, 0) / visits.length : null;
  const noted = done.length ? done.filter(a => String(a.note || '').trim().length > 20).length / done.length : null;
  return {reach: tried >= 5 ? reached / tried : null, tried, convCall: converted(calls), convVisit: converted(visits), insight, noted, calls: calls.length, visits: visits.length};
}
export const median = xs => { const v = xs.filter(x => x !== null && Number.isFinite(x)).sort((a, b) => a - b); if (!v.length) return null; const m = Math.floor(v.length / 2); return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };

export function repInsights({acts, orders, won = [], weekStart, weekType = 'field', team = {}, asOf, stores = []}) {
  const end = addDays(weekStart, 6);
  const inWeek = a => { const d = when(a); return d >= weekStart && d <= end; };
  const week = acts.filter(inWeek), weekDone = week.filter(a => a.done);
  const counts = {call: 0, visit: 0, meeting: 0, sample: 0}; for (const a of weekDone) { const k = KIND[a.type]; if (k) counts[k]++; }
  const targets = {call: TARGETS.call, visit: weekType === 'followup' ? TARGETS.visitFollowUp : TARGETS.visitField, meeting: TARGETS.meeting, sample: TARGETS.sample};
  const topics = learnings(weekDone, 6);
  const weekOrders = orders.filter(o => o.date >= weekStart && o.date <= end);
  const orderTotal = weekOrders.reduce((t, o) => t + o.total, 0);
  const byStore = {}; for (const o of weekOrders) byStore[o.orgName || o.orgId] = (byStore[o.orgName || o.orgId] || 0) + o.total;

  const wins = [];
  if (weekOrders.length) wins.push({text: `${weekOrders.length} orders from your stores, ${usd(orderTotal)}`, detail: Object.entries(byStore).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, v]) => `${n} ${usd(v)}`).join(' · ')});
  if (won.length) wins.push({text: `${won.length} deal${won.length > 1 ? 's' : ''} approved, ${usd(won.reduce((t, d) => t + (d.value || 0), 0))}`, detail: won.slice(0, 3).map(d => d.orgName || d.title).join(' · ')});
  for (const k of ['sellthrough', 'feedback']) for (const q of topicQuotes(weekDone, k).slice(0, 2)) wins.push({text: topicByKey[k].label, detail: `${q.org ? q.org + ': ' : ''}"${q.text}"`, orgId: q.orgId, quote: true});
  for (const k of Object.keys(counts)) if (counts[k] >= targets[k]) wins.push({text: `Hit the ${k === 'visit' ? 'store visit' : k} target (${counts[k]} of ${targets[k]})`});

  const followUps = [];
  const overdue = acts.filter(a => !a.done && a.due && a.due < asOf).sort((a, b) => a.due.localeCompare(b.due));
  if (overdue.length) followUps.push({text: `${overdue.length} overdue activit${overdue.length > 1 ? 'ies' : 'y'}`, detail: overdue.slice(0, 4).map(a => `${a.subject} (${a.due})`).join(' · ')});
  for (const q of topicQuotes(weekDone, 'followup').slice(0, 4)) followUps.push({text: q.org || 'Follow-up promised', detail: `"${q.text}"`, orgId: q.orgId, quote: true});
  const sampleDrops = acts.filter(a => a.done && a.type === 'sample' && a.orgId && when(a) <= addDays(asOf, -5) && when(a) >= addDays(asOf, -28));
  const touchedAfter = (orgId, d) => acts.some(a => a.orgId === orgId && a.type !== 'sample' && when(a) > d);
  const coldSamples = sampleDrops.filter(a => !touchedAfter(a.orgId, when(a)));
  if (coldSamples.length) followUps.push({text: `${coldSamples.length} sample drop${coldSamples.length > 1 ? 's' : ''} with no follow-up yet`, detail: [...new Set(coldSamples.map(a => a.orgName || a.subject))].slice(0, 4).join(' · ')});

  const problems = [];
  for (const k of ['stock', 'quality', 'price', 'budget', 'competition']) for (const q of topicQuotes(weekDone, k).slice(0, k === 'stock' ? 2 : 1)) problems.push({text: topicByKey[k].label, detail: `${q.org ? q.org + ': ' : ''}"${q.text}"`, orgId: q.orgId, quote: true});
  const dec = stores.filter(s => s.trend === 'declining' && s.rp90 > 0).sort((a, b) => (b.rp90 - b.r90) - (a.rp90 - a.r90)).slice(0, 3);
  if (dec.length) problems.push({text: 'Biggest declines in your book', detail: dec.map(s => `${s.name} ${usd(s.rp90)} to ${usd(s.r90)}`).join(' · ')});
  const lastTouch = new Map(); for (const a of acts) if (a.orgId && a.done) { const d = when(a); if (!lastTouch.has(a.orgId) || d > lastTouch.get(a.orgId)) lastTouch.set(a.orgId, d); }
  const untouched = stores.filter(s => s.status === 'recover' && !(lastTouch.get(s.id) >= addDays(asOf, -14)));
  if (untouched.length) problems.push({text: `${untouched.length} recover store${untouched.length > 1 ? 's' : ''} not contacted in 2 weeks`, detail: untouched.slice(0, 4).map(s => s.name).join(' · ')});

  const st = repStats(acts, orders, asOf), pctf = x => Math.round(x * 100) + '%';
  const coaching = [];
  if (st.convCall !== null && team.convCall && st.calls >= 30 && st.convCall < team.convCall * 0.6) coaching.push(`You're great at making calls (${st.calls} in 4 weeks) but they aren't turning into orders: ${pctf(st.convCall)} of called stores ordered within 2 weeks vs ${pctf(team.convCall)} for the team. End every call with a specific ask: a date and a quantity.`);
  if (st.reach !== null && st.reach < 0.35) coaching.push(`You're not reaching enough buyers on the phone (about ${pctf(st.reach)} of logged calls connect). Make a strategy: text before you call, ask each store for the buyer's direct line and best time, and batch calls into the windows that work.`);
  if (st.insight !== null && team.insight && st.visits >= 4 && st.insight >= Math.max(1.5, team.insight * 1.25)) coaching.push(`Your store visits produce lots of insights (${st.insight.toFixed(1)} topics per visit vs ${team.insight.toFixed(1)} for the team). Turn each one into a next step on a deal before you leave the parking lot.`);
  if (st.convVisit !== null && team.convVisit && st.visits >= 6 && st.convVisit >= team.convVisit * 1.3) coaching.push(`Your visits convert well: ${pctf(st.convVisit)} of visited stores order within 2 weeks. More visits will mean more orders, so protect your Field Week.`);
  if (counts.call < targets.call * 0.6 && addDays(weekStart, 3) <= asOf) coaching.push(`Calls are at ${counts.call} of ${targets.call}. Block two 90-minute call sessions and work the planner's call list top to bottom.`);
  if (counts.meeting === 0 && addDays(weekStart, 2) <= asOf) coaching.push('No meetings yet this week. Book one with a declining store to assess and one with a grower to expand.');
  if (st.noted !== null && st.noted < 0.5 && acts.filter(a => a.done).length >= 10) coaching.push(`Only ${pctf(st.noted)} of your activities have real notes. A line on what the buyer said is what makes the next call land.`);
  if (coldSamples.length >= 2) coaching.push('Samples without a follow-up are wasted product. Call within 5 days of every drop to ask for feedback and the order.');
  if (!coaching.length) coaching.push('Steady week. Keep working the planner: recovers first, then declines.');
  return {weekStart, weekEnd: end, counts, targets, topics: topics.learnings, products: topics.products, wins: wins.slice(0, 6), followUps: followUps.slice(0, 6), problems: problems.slice(0, 6), coaching: coaching.slice(0, 4), stats: st};
}
