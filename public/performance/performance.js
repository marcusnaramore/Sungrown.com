// Sungrown Performance (/performance/): scorecards, goals, Level 10s, one-on-ones and quarterlies. Talks to /api/performance/*.
// Sign-in is the shared staff session. The server enforces every permission; the page only hides what you can't use.
import {bounds, weeksOf, shiftQuarter, quarterOf, quarterName, addDays, lastSunday, daysBetween, standing, STANDING, toolsFor} from './weeks.js';
const $ = i => document.getElementById(i), app = $('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt() + ';');
const uid = () => 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ---------- state ---------- */
let D = null, K = {}, V = {}, me = {}, M = {}, N = {}, undo = [], stamp = '', dirty = false, timer = 0;
const U = {tab: 'score', b: '', q: '', rq: '', mt: '', qt: '', x40: false, rw: {}, shut: [], qw: ''};
try { Object.assign(U, JSON.parse(localStorage.getItem('sg-performance') || '{}')); } catch {}
const keepUi = () => { try { localStorage.setItem('sg-performance', JSON.stringify({...U, rw: {}, sq: ''})); } catch {} };
const OPEN = new Set();

async function api(path, body) {
  const init = {credentials: 'same-origin', headers: {}};
  if (body !== undefined) { init.method = 'POST'; init.headers['content-type'] = 'application/json'; init.headers['x-csrf-token'] = me.csrf || ''; init.body = typeof body === 'string' ? body : JSON.stringify(body); }
  let r; try { r = await fetch('/api/performance/' + path, init); } catch { throw Object.assign(new Error('No connection. Your last change was not saved.'), {status: 0}); }
  let d = {}; try { d = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(d.error || 'Request failed.'), {status: r.status});
  return d;
}
function flash(msg, err) { const f = $('flash'); f.textContent = msg; f.classList.toggle('err', !!err); f.hidden = false; clearTimeout(flash.t); flash.t = setTimeout(() => f.hidden = true, err ? 8000 : 3500); }

async function load(quarter = '') {
  D = await api('state' + (quarter ? '?q=' + quarter : '')); me = D.me;
  if (D.empty) return;
  K = D.state; V = D.vers; stamp = D.stamp; U.q = D.quarter; N = D.auto?.numbers || {}; build();
}
const ofKind = p => Object.entries(K).filter(([k]) => k.startsWith(p)).map(([k, v]) => [k.slice(p.length), v]);
// Quarter maths depend on which quarter is open, so they are rebuilt whenever it changes.
let W = [], OWN = [], B0 = null, DAYS = 0, CNT = 0, THR = '', P0 = null, LASTW = 0;
function build() {
  M = {}; for (const id in D.setup.measures) M[id] = {id, ...D.setup.measures[id]};
  for (const [id, m] of ofKind('meas/')) M[id] = {id, ...m, added: 1};
  B0 = bounds(D.quarter); DAYS = B0.days; W = weeksOf(D.quarter); P0 = bounds(shiftQuarter(D.quarter, -1));
  const upTo = D.auto ? [D.today, addDays(D.auto.asOf, 1)].sort()[0] : D.today;
  THR = upTo > B0.to ? B0.to : lastSunday(upTo); CNT = THR < B0.from ? 0 : daysBetween(B0.from, THR) + 1;
  OWN = W.flatMap((w, i) => w.segs.filter(s => s.own).map(s => ({...s, i})));
  LASTW = Math.max(0, OWN.filter(s => s.to <= THR).at(-1)?.i ?? 0);
  if (!boards().some(b => b[0] === U.b)) U.b = me.boards.find(b => D.setup.boards[b]) || boards()[0][0];
}

/* ---------- saving ---------- */
let queue = Promise.resolve();
function put(changes, {quiet = false, keepUndo = true} = {}) {
  changes = changes.filter(([k, v]) => JSON.stringify(K[k] ?? null) !== JSON.stringify(v ?? null)); if (!changes.length) { if (!quiet) draw(); return queue; }
  if (keepUndo) undo.push(changes.map(([k]) => [k, K[k] ?? null]));
  for (const [k, v] of changes) if (v === null || v?.gone) delete K[k]; else K[k] = v;
  build(); if (!quiet) draw(); else $('undo').hidden = !undo.length;
  return queue = queue.then(async () => {
    try { const r = await api('save', {changes: changes.map(([k, v]) => ({k, v, base: V[k] || null}))}); Object.assign(V, r.vers); }
    catch (e) { undo = []; flash(e.message, true); if (e.status === 401) return start(); if (e.status) { await load(U.q); draw(); } }
  });
}
// While a meeting is open, pick up what others type. Only changed rows are read.
async function poll() {
  clearTimeout(timer); timer = setTimeout(poll, 20000);
  if (!D || D.empty || document.hidden || !['meet', 'qtr', 'goals'].includes(U.tab)) return;
  await queue; let r; try { r = await api('changes?since=' + encodeURIComponent(stamp)); } catch (e) { if (e.status === 401) start(); return; }
  stamp = new Date(Date.parse(r.stamp) - 3000).toISOString(); let hit = false;
  for (const c of r.changes) { if (V[c.k] === c.at) continue; V[c.k] = c.at; if (c.v === null) delete K[c.k]; else K[c.k] = c.v; hit = true; }
  if (!hit) return; build(); if ($('dlg').open || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) dirty = true; else draw();
}
document.addEventListener('focusout', () => setTimeout(() => { if (dirty && !$('dlg').open && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) { dirty = false; draw(); } }, 50));
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

/* ---------- people and permissions (display only; the server decides) ---------- */
const S = () => D.setup, regions = () => S().regions, cover = k => K['cover/' + k] || regions()[k].who;
const isLD = id => /^(LD|X)\./.test(id), mgrOf = id => isLD(id) ? me.full : me.mgr, canOn = b => b === 'LD' ? me.lead : me.mgr || me.boards.includes(b);
const boards = () => S().order.filter(k => S().boards[k]).map(k => [k, S().boards[k].name]);
const closed = (q = D.quarter) => !!K['closed/' + q];
const idsOf = b => [...S().boards[b].ids, ...Object.values(M).filter(m => m.added && m.b === b).map(m => m.id)].filter(i => M[i] && !K['gone/' + i]);
const catOf = (b, m) => S().cats[b + m.id] || m.cat, nameOf = m => K['name/' + m.id] || m.n;

/* ---------- maths ---------- */
const nz = v => v === null || v === undefined || v === '';
const ratio = (f, m, ...x) => { const a = f(M[m.r[0]], ...x), b = f(M[m.r[1]], ...x); return b && !nz(a) ? a / b : null; };
const cell = (m, s) => K[`cell/${s}/${m.id}`];
function val(m, s) {   // one week part
  if (m.r) return ratio(val, m, s); const o = cell(m, s); if (o !== undefined) return o; if (!m.a) return null;
  const v = N[m.a]?.[s]; if (v !== undefined) return v; return m.last || !D.auto || s > D.auto.asOf ? null : 0;
}
function wval(m, w) {   // a whole week, both parts together
  if (m.r) return ratio(wval, m, w); const v = w.segs.map(s => val(m, s.from));
  if (m.last) return v.filter(x => !nz(x)).at(-1) ?? null;
  if (w.segs.length > 1 && /^st(:|$)/.test(m.a || '') && w.segs.every(s => cell(m, s.from) === undefined)) { const u = N[m.a]?.['w' + w.from]; if (u !== undefined) return u; }
  return v.every(nz) ? null : v.reduce((a, b) => a + (+b || 0), 0);
}
const over = (m, w) => w.segs.some(s => cell(m, s.from) !== undefined);
const sum = (m, segs) => { const v = segs.map(s => val(m, s.from)).filter(x => !nz(x)); return !v.length ? null : m.last ? v.at(-1) : v.reduce((a, b) => a + +b, 0); };
const tot = m => m.r ? ratio(tot, m) : sum(m, OWN.filter(s => s.to <= THR));
const prev = m => { if (m.r) return ratio(prev, m); const p = S().prev?.[D.quarter]?.[m.id]; if (p !== undefined) return p; const q = shiftQuarter(D.quarter, -1); return sum(m, weeksOf(q).flatMap(w => w.segs.filter(s => s.own))) || null; };
const goalIn = (m, q) => { const g = K[`goal/${q}/${m.id}`]; if (g !== undefined) return g; const p = K[`prop/${q}/${m.id}`]; return p?.s === 'ok' ? p.v : S().goals?.[q]?.[m.id] ?? null; };
const goal = m => goalIn(m, D.quarter), flat = m => !!(m.last || m.r);
const avg = m => flat(m) || !CNT || tot(m) === null ? null : tot(m) / CNT * 7, gavg = m => flat(m) || !goal(m) ? null : goal(m) / DAYS * 7;
const pace = m => { const g = goal(m), t = tot(m); return !g || t === null || !CNT ? null : flat(m) ? t / g : t / g / (CNT / DAYS); };
const vs = m => { const p = prev(m), t = tot(m); return !p || t === null || !CNT ? null : flat(m) ? t / p - 1 : (t / CNT) / (p / P0.days) - 1; };
const doneW = () => OWN.filter(s => s.to <= THR).map(s => s.i);
const stale = m => { if (!m.t || !CNT || !goal(m)) return 0; const d = doneW(); let i = d.length - 1; while (i >= 0 && nz(wval(m, W[d[i]]))) i--; return i < 0 ? 0 : i <= d.length - 3 ? W[d[i]].wk : 0; };
const rw = () => W[U.rw[D.quarter] ?? LASTW] || W[LASTW], wkg = m => flat(m) ? goal(m) : gavg(m), wpc = m => { const v = wval(m, rw()), g = wkg(m); return nz(v) || !g ? null : v / g; };

/* ---------- words ---------- */
const F = (v, f) => nz(v) ? '' : f === '2' ? (+v).toFixed(2) : f === '$2' ? '$' + (+v).toFixed(2) : (v < 0 ? '-' : '') + (f === '$' ? '$' : '') + Math.round(Math.abs(v)).toLocaleString('en-US');
const P = v => v === null ? '' : Math.round(v * 100) + '%', Kk = v => '$' + Math.round(v / 1000) + 'K';
const num = s => { s = String(s).replace(/[$,\s]/g, ''); return s === '' ? null : isFinite(s) ? +s : NaN; };
const dd = (s, long) => new Date(s + 'T12:00:00Z').toLocaleDateString('en-US', {month: long ? 'long' : 'short', day: 'numeric', timeZone: 'UTC'}), span = w => `${dd(w.from)} to ${dd(w.to)}`;
const Q = (q = D.quarter) => q.slice(4), first = p => p.split(' ')[0], NEXT = q => shiftQuarter(q, 1);
const qPick = (id, v, list) => `<select id="${id}" class="qp" aria-label="Quarter">${list.map(q => `<option value="${q}" ${q === v ? 'selected' : ''}>${quarterName(q)}${K['closed/' + q] ? ' (closed)' : ''}</option>`).join('')}</select>`;
const thrSay = () => THR === B0.to ? 'the whole quarter' : 'Sunday, ' + dd(THR, 1);

/* ---------- drawing ---------- */
const TABS = [['score', 'Scorecards'], ['goals', 'Goals'], ['meet', 'Meetings'], ['qtr', 'Quarterlies'], ['set', 'Settings'], ['help', 'Help']];
function draw() {
  if (!D || D.empty) return; keepUi();
  $('nav').innerHTML = TABS.filter(t => t[0] !== 'set' || me.mgr).map(([k, n]) => `<a href="#${k}" ${k === U.tab ? 'aria-current="page"' : ''}>${n}</a>`).join('');
  $('note').hidden = false; $('undo').hidden = !undo.length;
  $('noteText').textContent = (D.auto ? `Automatic numbers through ${dd(D.auto.newest || D.auto.asOf)}.` : 'No automatic numbers yet.') + (D.autoError ? ' ' + D.autoError : '') + (D.auto?.notes?.length ? ' ' + D.auto.notes.join(' ') : '');
  const x = document.querySelector('.grid'), at = x && U.tab === 'score' ? [x.scrollLeft, x.scrollTop] : null, f = document.activeElement?.id;
  ({score, goals, meet, qtr, set, help}[U.tab] || score)();
  if (at && document.querySelector('.grid')) document.querySelector('.grid').scrollTo(...at); if (f && $(f)) $(f).focus({preventScroll: true});
}

function score() {
  const b = U.b, ids = idsOf(b), rev = M[ids.find(i => M[i].a?.startsWith('rev')) || ids.find(i => goal(M[i]) && !flat(M[i])) || ids.find(i => !flat(M[i])) || ids[0]];
  const head = `<div class="pick scroll" role="group" aria-label="Choose a scorecard">${boards().map(([k, n]) => `<button data-b="${k}" aria-pressed="${k === b}">${esc(n)}</button>`).join('')}</div>`;
  const cv = regions()[b] ? 'Covered by ' + cover(b) : S().boards[b].cover;
  let hero = '';
  if (rev) {
    const t = tot(rev), g = goal(rev), p = pace(rev), left = DAYS - CNT, f = rev.f, big = f[0] === '$', need = g ? (g - (t || 0)) / Math.max(1, left) * 7 : null, nm = nameOf(rev);
    const say = !CNT ? `${quarterName(D.quarter)} ${D.today < B0.from ? 'starts ' + dd(B0.from, 1) : 'has no finished week yet'}. Totals and pace start after the first full week closes.` : p === null ? `${nm}: ${F(t, f) || 'nothing yet'} so far, counting through ${thrSay()}.` : flat(rev) ? `${nm} is at ${P(p)} of the goal.` : t >= g ? `${nm} is past the quarter’s goal${left ? `, with ${left} days left after ${dd(THR, 1)}` : ''}.` : `${nm} is at ${P(p)} of ${left ? 'the pace needed' : 'the goal'}, counting through ${thrSay()}.`;
    const st = [[F(t, f) || '–', `so far${g ? ', of ' + F(g, f) : ''}`], [F(avg(rev), f) || '–', 'a week on average'], ...(g && !flat(rev) ? [[F(gavg(rev), f), 'a week is the goal'], need > 0 && left ? [F(need, f), `a week needed from ${dd(addDays(CNT ? THR : addDays(B0.from, -1), 1))}`] : t > g ? [F(t - g, f), 'past the goal'] : [F(g - (t || 0), f), 'short of the goal']] : [])];
    const vals = W.map(w => +wval(rev, w) || 0), ga = gavg(rev) || 0, mx = Math.max(...vals, ga, 1) * 1.12, kf = v => big && v >= 1e4 ? Kk(v) : F(v, f), open = i => W[i].segs.filter(s => s.own).at(-1).to > THR;
    hero = `<section class="hero"><div><h1>${esc(S().boards[b].name)}</h1><p class="meta" style="margin-top:6px">${esc(cv)}</p><p class="say">${esc(say)}</p><div class="stats">${st.map(x => `<div><b>${x[0]}</b><span class="meta">${x[1]}</span></div>`).join('')}</div></div>
    <div><h3 style="font-size:17px">${esc(nm)} by week</h3><p class="meta">${ga ? `Dashed line: goal of ${kf(ga)} a week. ` : ''}Striped bar: a week that isn’t finished.</p><div class="chart">${vals.map((v, i) => `<i class="${open(i) ? 'now' : ''}" style="height:${v / mx * 100}%" title="Week ${W[i].wk}: ${F(v, f)}">${v ? `<b>${kf(v)}</b>` : ''}</i>`).join('')}${ga ? `<div class="goal" style="bottom:${ga / mx * 100}%"></div>` : ''}</div><div class="xs">${W.map(w => `<span>${w.wk}</span>`).join('')}</div></div></section>`;
  }
  // Columns: one per week, low to high. A week that crosses quarters opens into its two parts.
  const C = W.flatMap(w => w.segs.length > 1 && U.x40 ? w.segs.map(s => ({w, s})) : [{w}]), cats = [...new Set(ids.map(i => catOf(b, M[i])))], r = rw();
  const th = c => c.s ? `<th class="wk"><button class="c" data-x40 aria-expanded="true">${c.w.wk} in ${Q(quarterOf(c.s.from))} −<small>${dd(c.s.from)} to ${dd(c.s.to)}</small></button></th>` : c.w.segs.length > 1 ? `<th class="wk"><button class="c" data-x40 aria-expanded="false" aria-label="Split week ${c.w.wk} by quarter">${c.w.wk} +<small>${span(c.w)}</small></button></th>` : `<th class="wk">${c.w.wk}<small>${span(c.w)}</small></th>`;
  const rk = rocksIn(D.quarter).filter(x => x.b === b);
  app.innerHTML = head + hero + `<div class="tools"><h2>${Q()} scorecard</h2><div style="align-items:center">${closed() ? '<span class="locked">Closed. Numbers are locked.</span>' : ''}${qPick('q', D.quarter, D.quarters)}<label for="rw" class="meta">This week is</label><select id="rw" style="width:auto">${W.map((w, i) => `<option value="${i}" ${w === r ? 'selected' : ''}>Week ${w.wk}</option>`).reverse().join('')}</select>${(b === 'LD' ? me.full : me.mgr) ? '<button class="btn pri" id="add">Add a measure</button>' : ''}</div></div>
  <div class="grid" tabindex="0" role="region" aria-label="Scorecard table"><table><thead><tr><th class="name" scope="col">Measure</th><th class="tw">This week<small>${r.wk}, ${span(r)}</small></th><th>Pace</th><th>So far</th><th>Goal</th><th>Weekly<br>average</th><th>Goal<br>average</th><th>vs ${Q(shiftQuarter(D.quarter, -1))}</th>${C.map(th).join('')}</tr></thead>
  ${cats.map(c => { const sh = U.shut.includes(c); return `<tbody><tr class="cat"><td class="name"><button data-cat="${esc(c)}" aria-expanded="${!sh}">${sh ? '+' : '−'} ${esc(c)}</button></td><td colspan="${7 + C.length}"></td></tr>${sh ? '' : ids.filter(i => catOf(b, M[i]) === c).map(i => row(M[i], C)).join('')}</tbody>`; }).join('')}</table></div>
  <div class="key meta"><span>Tap any number to see its source or change it.</span><span>Dotted line: typed in by hand.</span><span style="color:var(--rust)">Colored number: automatic number typed over.</span><span>The percentage under This week compares it with the goal for one week. Pace covers the quarter so far, ${CNT} of ${DAYS} days: 100% or more is on track, 90 to 99% is close, less is off track.</span></div>
  ${rk.length ? `<h2 style="font-size:26px">${Q()} rocks</h2><p class="meta" style="margin-top:6px">Rocks linked to a number score themselves. The mark on each bar is where it should be by now.</p><div class="rocks">${rk.map(rock).join('')}</div>` : ''}`;
}
function row(m, C) {
  const p = pace(m), v = vs(m), r = rw(), w = wval(m, r), g = wpc(m), n = esc(nameOf(m)), st = stale(m);
  return `<tr class="${m.t ? 't' : ''}"><td class="name"><button data-m="${esc(m.id)}">${n}</button></td><td class="tw pc"><button class="c" data-c="${esc(m.id)}|w${r.from}" aria-label="${n}, this week: ${F(w, m.f) || 'empty'}"><b>${F(w, m.f) || '–'}</b>${g === null ? '' : `<small class="${standing(g)}">${P(g)} of goal</small>`}</button></td>
  <td class="pc ${p === null ? '' : st ? 'stl' : standing(p)}">${p === null ? '' : st ? `<small>Last entered<br>week ${st}</small>` : P(p) + `<small>${STANDING[standing(p)]}</small>`}</td><td><b style="font-weight:600">${F(tot(m), m.f)}</b></td><td>${F(goal(m), m.f)}</td><td>${F(avg(m), m.f)}</td><td>${F(gavg(m), m.f)}</td><td>${v === null ? '' : (v >= 0 ? '+' : '') + P(v)}</td>
  ${C.map(c => { const x = c.s ? val(m, c.s.from) : wval(m, c.w), o = !m.t && (c.s ? cell(m, c.s.from) !== undefined : over(m, c.w)); return `<td class="wk ${o ? 'ov' : ''}"><button class="c" data-c="${esc(m.id)}|${c.s ? c.s.from : 'w' + c.w.from}" aria-label="${n}, week ${c.w.wk}: ${F(x, m.f) || 'empty'}">${F(x, m.f) || '–'}</button></td>`; }).join('')}</tr>`;
}

/* ---------- rocks ---------- */
const NOBODY = 'Unassigned';
const rocksIn = q => [...(S().rocks?.[q] || []), ...ofKind(`nrock/${q}/`).filter(([, r]) => r.s === 'ok').map(([id, r]) => ({...r, s: undefined, id}))].map(r => ({...r, q, w: K[`own/${q}/${r.id}`] || r.o || NOBODY, s: K[`rock/${q}/${r.id}`] ?? r.s ?? ''}));
const hit = r => r.m && M[r.m] ? tot(M[r.m]) >= r.t : r.t ? +r.s >= r.t : r.s === 'done';
const blank = r => !(r.m && M[r.m]) && (r.s === '' || r.s === null);
const mineRock = r => canOn(r.b) || !!me.person && r.w === me.person;
function rock(r) {
  let mid, end; const live = !closed(r.q) && mineRock(r), m = r.m && M[r.m];
  if (m || r.t) {
    const v = m ? tot(m) || 0 : +r.s || 0, f = m ? m.f : 'n', el = m && flat(m) ? 1 : CNT / DAYS || 1, q = v / r.t, how = standing(q / el);
    mid = `<div><div class="pr"><i style="width:${Math.min(100, q * 100)}%"></i>${el < 1 ? `<u style="left:${el * 100}%"></u>` : ''}</div><span class="meta">${F(v, f)} of ${F(r.t, f)}</span></div>`;
    end = (!m && live ? `<input class="num" data-rockn="${esc(r.id)}" id="rock${esc(r.id)}" inputmode="numeric" aria-label="Count for ${esc(r.n)}" value="${esc(r.s)}" placeholder="Count">` : '') + `<span class="${!m && blank(r) ? 'meta' : how}">${!m && blank(r) ? 'Not entered' : STANDING[how]}</span>`;
  } else {
    mid = '<span class="meta">Checked off by hand</span>';
    end = live ? `<select data-rock="${esc(r.id)}" id="rock${esc(r.id)}" aria-label="Status of ${esc(r.n)}">${[['', 'Not entered'], ['done', 'Done'], ['no', 'Not done']].map(o => `<option value="${o[0]}" ${o[0] === r.s ? 'selected' : ''}>${o[1]}</option>`).join('')}</select>` : `<span>${r.s === 'done' ? 'Done' : r.s === 'no' ? 'Not done' : 'Not entered'}</span>`;
  }
  return `<div class="rock"><div><b>${esc(r.n)}</b><br>${r.w === NOBODY && mgrOf(r.id) && !closed(r.q) ? `<select data-own="${esc(r.id)}" id="own${esc(r.id)}" aria-label="Assign ${esc(r.n)}" style="max-width:220px;margin-top:4px"><option value="">Unassigned</option>${D.people.map(p => `<option>${esc(p)}</option>`).join('')}</select>` : `<span class="meta">${esc(r.w)}</span>`}</div>${mid}<div>${end}</div></div>`;
}
const group = (p, l, o) => { const n = l.filter(blank).length; return `<details class="who" data-p="${esc(p)}" ${o || OPEN.has(p) ? 'open' : ''}><summary>${esc(p)}<span>${l.filter(hit).length} of ${l.length} done${n ? ', ' + n + ' not entered' : ''}</span></summary><div class="rocks">${l.map(rock).join('')}</div></details>`; };
const byOwner = l => l.reduce((g, r) => ((g[r.w] = g[r.w] || []).push(r), g), {});

/* ---------- goals: review one quarter, set the next ---------- */
const openQuarters = () => D.quarters.filter(q => q <= quarterOf(D.today));
const reviewQ = () => { const l = openQuarters(), d = l.find(q => !closed(q)) || l.at(-1) || D.quarters[0]; return l.includes(U.rq) ? U.rq : d; };
const goalRows = () => [...Object.keys(regions()).filter(k => M[k + '.rev']).map(k => ({m: M[k + '.rev'], n: regions()[k].name, w: cover(k), b: k})), ...Object.entries(S().goalRows || {}).flatMap(([b, l]) => l.filter(([i]) => M[i]).map(([i, w]) => ({m: M[i], n: nameOf(M[i]), w, b})))];
const STATUS = {'': 'Not submitted', sent: 'Waiting for approval', ok: 'Approved', back: 'Sent back'};
function goals() {
  const q = D.quarter, nq = NEXT(q), prop = m => K[`prop/${nq}/${m.id}`] || {v: null, s: ''}, rows = goalRows(), reg = rows.filter(r => regions()[r.b]), sumP = f => reg.reduce((a, r) => a + (f(prop(r.m)) ? +prop(r.m).v : 0), 0), all = sumP(p => p.v && p.s !== 'back'), ok = sumP(p => p.s === 'ok'), T = M['T.rev'], co = T ? goalIn(T, nq) : null, lock = closed(nq);
  const say = !all ? `No region goals entered yet. For reference, the regions’ ${Q(q)} goals add up to ${F(reg.reduce((a, r) => a + (goal(r.m) || 0), 0), '$')}.` : `${F(all, '$')} entered, ${F(ok, '$')} approved. ` + (!co ? 'Set the team goal to compare.' : all >= co ? 'The regions cover the goal.' : F(co - all, '$') + ' still to find.');
  const head = n => `<div class="gr h"><span>${n}</span><span>${Q(q)} goal</span><span>${Q(q)} at this pace</span><span>${Q(shiftQuarter(q, -1))} actual</span><span>${Q(nq)} goal</span><span>Status</span></div>`;
  const line = x => {
    const m = x.m, p = prop(m), mg = mgrOf(m.id), can = !lock && canOn(x.b) && p.s !== 'ok' && !(p.s === 'sent' && !mg), t = tot(m), i = esc(m.id);
    return `<div class="gr"><span><b style="font-size:16px">${esc(x.n)}</b><br><span class="meta">${esc(x.w)}</span></span><span data-l="${Q(q)} goal">${F(goal(m), m.f) || '–'}</span><span data-l="${Q(q)} at this pace">${F(flat(m) ? t : CNT && t !== null ? t / CNT * DAYS : null, m.f) || '–'}</span><span data-l="${Q(shiftQuarter(q, -1))} actual">${F(prev(m), m.f) || '–'}</span><span data-l="${Q(nq)} goal">${can ? `<input id="p${i}" inputmode="numeric" aria-label="${Q(nq)} goal, ${esc(x.n)}" value="${F(p.v, m.f)}" placeholder="Enter">` : F(p.v, m.f) || '–'}</span><div class="act"><span class="${p.s === 'ok' ? 'on' : p.s === 'back' ? 'off' : ''}">${STATUS[p.s]}</span>${lock ? '' : p.s === 'sent' && mg ? `<button class="btn pri" data-do="ok" data-k="${i}">Approve</button><button class="btn q" data-do="back" data-k="${i}">Send back</button>` : p.s === 'ok' && mg ? `<button class="btn q" data-do="back" data-k="${i}">Reopen</button>` : can ? `<button class="btn" data-do="sent" data-k="${i}">Submit</button>` : ''}</div></div>`;
  };
  const sets = [['Region', reg], ...Object.keys(S().goalRows || {}).filter(b => S().boards[b]).map(b => [S().boards[b].name, rows.filter(r => r.b === b)])], nr = ofKind(`nrock/${nq}/`);
  app.innerHTML = `<div class="gh"><div><h1>${quarterName(nq)} goals</h1><p class="meta" style="margin-top:8px">Reps enter their goals, managers approve them. A goal counts on the ${Q(nq)} scorecard once it is approved. Managers can set any other measure’s goal by tapping its name on the scorecard.</p></div><div><label for="rq" class="meta">Based on </label>${qPick('rq', q, openQuarters())}</div></div>
  ${T ? `<div class="co"><div><label for="co">${esc(nameOf(T))} goal for ${Q(nq)}</label><input id="co" inputmode="numeric" placeholder="Not set" value="${F(co, '$')}" ${me.mgr && !lock ? '' : 'disabled'}></div><p>${say}</p></div>` : ''}
  ${sets.map(([n, l]) => head(esc(n)) + l.map(line).join('')).join('<div style="height:34px"></div>')}
  <div class="tools" style="margin-top:44px"><h2>${Q(nq)} rocks</h2>${lock || !(me.mgr || me.lead || me.person) ? '' : '<button class="btn pri" id="addr">Add a rock</button>'}</div><div class="rocks">${nr.length ? nr.map(([id, r]) => `<div class="rock"><div><b>${esc(r.n)}</b><br><span class="meta">${esc(r.o || NOBODY)}, ${esc(S().boards[r.b]?.name || '')}</span></div><span class="meta">${r.m && M[r.m] ? `Scores itself from ${esc(nameOf(M[r.m]))}, target ${F(r.t, M[r.m].f)}` : r.t ? 'Counted by hand, target ' + F(r.t, 'n') : 'Checked off by hand'}</span><div class="act" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">${r.s === 'ok' ? '<span class="on">Approved</span>' : mgrOf(id) ? `<button class="btn pri" data-rok="${esc(id)}">Approve</button>` : '<span>Waiting for approval</span>'}${mgrOf(id) || r.o === me.person && r.s !== 'ok' ? `<button class="btn q" data-rdel="${esc(id)}">Remove</button>` : ''}</div></div>`).join('') : `<p style="padding:18px 0;color:var(--body)">No ${Q(nq)} rocks yet.</p>`}</div>`;
}

/* ---------- meetings ---------- */
const meets = () => { const m = Object.entries(S().meetings).map(([id, x]) => ({id, ...x})), o = x => (x.priv ? 2 : 0) + (x.bs.includes('LD') ? 1 : 0), adds = ofKind('meet/').filter(([i]) => !S().meetings[i]).map(([id, x]) => ({id, ...x})); return [...m, ...adds].sort((a, b) => o(a) - o(b)); };
const stops = () => [...meets(), ...Object.entries(S().quarterlies).map(([id, x]) => ({id, n: x.n, who: x.who}))], ITEMS = (m, t) => ofKind('item/').map(([id, x]) => ({id, ...x})).filter(x => x.t === t && x.m.includes(m) && !x.gone).sort((a, b) => a.ord - b.ord || (a.id < b.id ? -1 : 1));
const opt = (w, sel = '', l = 'Owner') => `<option value="">${l}</option>` + [...new Set(w)].map(p => `<option ${p === sel ? 'selected' : ''}>${esc(p)}</option>`).join('');
const form = (t, w, ph) => `<form class="nw ${t === 'd' ? '' : 's'}" data-new="${t}"><input name="n" id="n${t}" required maxlength="600" placeholder="${ph}" aria-label="${ph}">${t === 'd' ? `<select name="o" id="o${t}" aria-label="Owner">${opt(w)}</select><input type="date" name="due" id="due${t}" aria-label="Due date">` : ''}<button class="btn">Add</button></form>`;
const sec = (n, s, h, b) => `<section class="sec"><h2>${n}<small>${s ? s + ' min' : ''}</small></h2>${h ? `<p class="meta">${h}</p>` : ''}${b}</section>`;
const heads = (m, w) => ITEMS(m, 'h').map(x => `<div class="it"><div><b>${esc(x.n)}</b>${x.o ? `<br><span class="meta">${esc(x.o)}</span>` : ''}</div><div class="act"><button class="btn q" data-edit="${x.id}">Edit</button><button class="btn q" data-toi="${x.id}">Move to IDS</button></div></div>`).join('') + form('h', w, 'Add a headline');
const todos = (m, w) => ITEMS(m, 'd').map(x => { const late = !x.done && x.due && x.due < D.today; return `<div class="it d ${x.done ? 'done' : ''}"><input type="checkbox" id="c${x.id}" data-chk="${x.id}" ${x.done ? 'checked' : ''} aria-label="Done: ${esc(x.n)}"><div><b>${esc(x.n)}</b><br><span class="meta">${esc(x.o || 'No owner')}</span></div><div class="act" style="align-items:center"><span class="${late ? 'off' : 'meta'}">${x.due ? (late ? 'Was due ' : 'Due ') + dd(x.due) : ''}</span><button class="btn q" data-edit="${x.id}">Edit</button></div></div>`; }).join('') + form('d', w, 'Add a to-do');
const issues = (m, w) => ITEMS(m, 'i').map((x, i) => { const also = x.m.filter(k => k !== m).map(k => stops().find(z => z.id === k)?.n).filter(Boolean); return `<div class="it"><div><b>${i + 1}. ${esc(x.n)}</b><br><span class="meta">${[x.o && esc(x.o), also.length && 'Also on: ' + also.map(esc).join(', ')].filter(Boolean).join('. ')}</span></div><div class="act"><button class="btn q" data-edit="${x.id}">Edit</button>${i ? `<button class="btn q" data-top="${x.id}">Move to top</button>` : ''}${stops().length > 1 ? `<button class="btn q" data-share="${x.id}">Share</button>` : ''}<button class="btn" data-solve="${x.id}">Solve</button></div></div>`; }).join('') + form('i', w, 'Add an issue');
const table = (rows, h) => `<table class="kp"><thead><tr><th>Measure</th><th>${h || 'So far'}</th><th>${h ? 'Goal a week' : 'Goal'}</th><th>${h ? 'Quarter pace' : 'Pace'}</th></tr></thead><tbody>${rows}</tbody></table>`;
const tr = (m, week) => { const p = pace(m), g = week ? wpc(m) : null, st = stale(m); return `<tr><td>${esc(nameOf(m))}</td><td class="${g === null ? '' : standing(g)}">${F(week ? wval(m, rw()) : tot(m), m.f) || '–'}</td><td>${F(week ? wkg(m) : goal(m), m.f) || '–'}</td><td class="${p === null ? '' : st ? 'stl' : standing(p)}">${st ? 'Week ' + st : P(p) || '–'}</td></tr>`; };
const persons = (m, w, seg, ph, n) => `<div class="per">${w.map((p, i) => `<div><label for="${seg + i}">${esc(p)}</label><input id="${seg + i}" data-tx="${esc(`txt/${m}|${seg}|${p}`)}" maxlength="1000" ${n ? 'inputmode="numeric"' : ''} placeholder="${ph}" value="${esc(K[`txt/${m}|${seg}|${p}`] || '')}"></div>`).join('')}</div>`;
const rating = (m, w) => { const v = w.map(p => num(K[`txt/${m}|rate|${p}`] || '')).filter(x => x > 0); return v.length ? (v.reduce((a, b) => a + b) / v.length).toFixed(1) : ''; };
function meet() {
  const L = meets(); if (!L.length) { app.innerHTML = '<div class="pad"><h1>Meetings</h1><p class="lede">You aren’t in any meetings yet. Ask an Admin to add you to the Sales or Marketing team on the Users page.</p></div>'; return; }
  if (!L.some(m => m.id === U.mt)) U.mt = L[0].id; const m = L.find(x => x.id === U.mt), w = m.who, s = m.s || ['Segue', 'Scorecard', 'Rocks', 'Headlines', 'To-dos', 'IDS', 'Close'].map(x => [x, 0]), lead = m.bs.includes('LD');
  const un = [...new Set(m.bs.filter(b => S().boards[b]).flatMap(idsOf))].map(i => M[i]).filter(x => !/^(day|prod):/.test(x.a || '')), old = un.filter(stale), off = un.filter(x => !stale(x) && pace(x) !== null && standing(pace(x)) !== 'on').sort((a, b) => pace(a) - pace(b)), on = un.filter(x => !stale(x) && pace(x) !== null && standing(pace(x)) === 'on'), near = off.filter(x => standing(pace(x)) === 'close').length;
  const g = byOwner(rocksIn(D.quarter).filter(r => m.ro ? r.w === m.ro : r.b === 'LD' ? lead : w.includes(r.w) || !lead && r.w === NOBODY)), last = ofKind(`log/${m.id}|`).sort((a, b) => a[0] < b[0] ? 1 : -1)[0], cap = m.priv ? 20 : 14, r = rw();
  app.innerHTML = `<div class="mt"><nav class="ml" aria-label="Meetings">${[...new Set(L.map(x => x.g))].map(c => `<h3>${esc(c)}</h3>` + L.filter(x => x.g === c).map(x => `<button data-mt="${esc(x.id)}" aria-current="${x === m}">${esc(x.n)}</button>`).join('')).join('')}${me.mgr ? '<button id="addm" style="text-decoration:underline">Add a one-on-one</button>' : ''}</nav><div>
  <div class="mh"><div><h1>${esc(m.n)}</h1><p class="meta" style="margin-top:8px">${esc(m.when)}. ${m.priv ? 'Private to ' + w.map(first).map(esc).join(' and ') + (w.includes(S().owner) ? '' : ', plus ' + esc(first(S().owner))) + '.' : w.length + ' people.'}${last ? ` Last closed ${dd(last[0])}${last[1].r ? ', rated ' + esc(last[1].r) : ''}.` : ''}</p></div><div style="display:flex;gap:8px;flex-wrap:wrap">${m.priv ? '<button class="btn q" id="delm">Remove</button>' : ''}<button class="btn pri" id="close">Close meeting</button></div></div>
  ${sec('Segue', s[0][1], 'One personal or professional best each.', persons(m.id, w, 'seg', 'Good news'))}
  ${sec('Scorecard', s[1][1], `This week is week ${r.wk}, ${span(r)}. For the quarter, ${off.length - near} off track, ${near} close, ${on.length} on track${old.length ? ', ' + old.length + ' waiting on numbers: ' + old.map(x => esc(nameOf(x))).join(', ') : ''}. Drop anything that needs a conversation to IDS.`, table(off.slice(0, cap).map(x => tr(x, 1)).join('') || `<tr><td colspan="4">${CNT ? 'Everything with a goal is on track.' : 'No finished week in this quarter yet.'}</td></tr>`, 'This week') + (off.length > cap ? `<p class="meta" style="margin-top:8px">Showing the ${cap} furthest behind.</p>` : '') + (S().boards[m.bs[0]] ? `<p style="margin-top:12px"><button class="btn q" data-open="${m.bs[0]}">Open the full scorecard</button></p>` : ''))}
  ${sec('Rocks', s[2][1], m.priv ? 'The same rocks as the scorecard and the quarterly.' : 'On track, close or off track. Details go to IDS.', Object.keys(g).map(p => group(p, g[p], m.priv)).join('') || '<p style="margin-top:8px">No rocks this quarter.</p>')}
  ${sec('Headlines', s[3][1], 'Customer and team news, one sentence each.', heads(m.id, w))}${sec('To-dos', s[4][1], 'Done or not done. Open items carry to next week.', todos(m.id, w))}${sec('Identify, discuss, solve', s[5][1], 'Work from the top. Solving an issue can create a to-do.', issues(m.id, w))}
  ${sec('Close', s[6][1], 'Rate the meeting from 1 to 10.' + (rating(m.id, w) ? ` Average so far: ${rating(m.id, w)}.` : ''), persons(m.id, w, 'rate', '1 to 10', 1))}</div></div>`;
}

/* ---------- quarterlies ---------- */
function qtr() {
  const L = Object.entries(S().quarterlies); if (!L.length) { app.innerHTML = '<div class="pad"><h1>Quarterlies</h1><p class="lede">The quarterly agenda is open to the sales, marketing and leadership teams.</p></div>'; return; }
  if (!L.some(x => x[0] === U.qt)) U.qt = L[0][0]; const id = U.qt, t = S().quarterlies[id], lead = id === 'LQ', q = D.quarter, nq = NEXT(q), T = M['T.rev'], NJ = M['T.nj'], rk = rocksIn(q).filter(r => lead ? r.b === 'LD' : r.b !== 'LD'), dn = rk.filter(hit).length, ne = rk.filter(blank).length, own = me.person && t.who.includes(me.person) ? me.person : t.who[0], who = t.who.includes(U.qw) ? U.qw : own;
  const list = lead ? [['Leadership', idsOf('LD')]] : [['Sales and marketing', idsOf('T').filter(i => !/^(day|prod):/.test(M[i].a || '') && !i.startsWith('MK.'))], ...(S().boards.MK ? [['Marketing', idsOf('MK')]] : [])], rv = [T, NJ].filter(x => x && goal(x)), rt = rv.reduce((a, m) => a + (tot(m) || 0), 0), rg = rv.reduce((a, m) => a + goal(m), 0), gr = goalRows().map(r => K[`prop/${nq}/${r.m.id}`]), nr = ofKind(`nrock/${nq}/`).filter(([i]) => isLD(i) === lead), over = B0.to < D.today, done = K['closed/' + q];
  app.innerHTML = `${L.length > 1 ? `<div class="pick scroll" role="group" aria-label="Choose a quarterly">${L.map(([k, x]) => `<button data-qt="${k}" aria-pressed="${k === id}">${esc(x.n)}</button>`).join('')}</div>` : ''}<div style="padding-block:20px 60px"><div class="mh"><div><h1>${esc(t.n)}</h1><p class="meta" style="margin-top:8px">${t.q === q ? esc(t.when) + '. ' : ''}Reviews ${quarterName(q)} and sets ${quarterName(nq)}.</p></div>${qPick('rq', q, openQuarters())}</div>
  <ol class="ag">${t.ag.map(a => `<li><b>${esc(a[0])}</b><span>${esc(a[1])}</span></li>`).join('')}</ol>
  ${sec('Check-in', 0, 'Pick your name and fill in your five answers before the meeting.', `<div class="per" style="grid-template-columns:minmax(0,1fr)"><div style="max-width:280px"><label for="qw">Name</label><select id="qw">${t.who.map(p => `<option ${p === who ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></div></div><div class="per" style="grid-template-columns:repeat(auto-fill,minmax(280px,1fr))">${[['Personal best', 'pb'], ['Professional best', 'pr'], ['What’s working', 'wk'], ['What’s not working', 'nw'], ['Expectations for this meeting', 'ex']].map(([l, k]) => { const x = `txt/${id}|${q}-${k}|${who}`; return `<div><label for="q${k}">${l}</label><input id="q${k}" maxlength="1000" data-tx="${esc(x)}" value="${esc(K[x] || '')}"></div>`; }).join('')}</div>`)}
  ${sec('Review ' + Q(q), 0, `Grades itself. Numbers count through ${thrSay()}, and rocks still marked “Not entered” count as not done.`, `<div class="big">${rg ? `<div><b>${P(rt / rg)}</b><span class="meta">of the revenue goal, ${F(rt, '$')} of ${F(rg, '$')}</span></div>` : ''}${rk.length ? `<div><b>${P(dn / rk.length)}</b><span class="meta">of rocks done, ${dn} of ${rk.length}${ne ? `, with ${ne} not entered` : ''}</span></div>` : ''}${(t.q === q ? t.prev : []).map(p => `<div><b style="color:var(--meta)">${esc(p[0])}</b><span class="meta">${esc(p[1])}</span></div>`).join('')}</div>` + table(list.map(([n, l]) => `<tr class="h"><td colspan="4">${n}</td></tr>` + [...new Set(l)].map(i => M[i]).filter(goal).map(m => tr(m)).join('')).join('')))}
  ${sec(Q(q) + ' rocks', 0, 'Mark each one before the meeting.', Object.entries(byOwner(rk)).map(([p, l]) => group(p, l)).join('') || '<p style="margin-top:8px">No rocks this quarter.</p>')}
  ${sec(`Set ${Q(nq)} goals and rocks`, 0, '', `<p style="margin-top:8px;color:var(--body)">${lead ? '' : `${gr.filter(p => p?.s === 'ok').length} of ${gr.length} goals approved, ${gr.filter(p => p?.s === 'sent').length} waiting. `}${nr.filter(r => r[1].s === 'ok').length} ${Q(nq)} rocks approved, ${nr.filter(r => r[1].s !== 'ok').length} waiting.</p><p style="margin-top:12px"><a class="btn pri" href="#goals">Set goals and rocks</a></p>`)}
  ${sec('Identify, discuss, solve', 0, 'Issues can be shared here from any Level 10 or one-on-one.', issues(id, t.who))}${sec('To-dos', 0, '', todos(id, t.who))}
  ${me.mgr ? sec('Close ' + quarterName(q), 0, done ? `Closed by ${esc(done.by)}. Its numbers, goals and rocks are locked.` : over ? 'Closing locks this quarter’s numbers, goals and rocks for every scorecard, leadership included.' : `This opens after ${dd(B0.to, 1)}.`, done ? '<p style="margin-top:12px"><button class="btn q" id="reopenq">Reopen</button></p>' : over ? '<p style="margin-top:12px"><button class="btn" id="closeq">Close the quarter</button></p>' : '') : ''}</div>`;
}

/* ---------- settings and help ---------- */
function set() {
  const un = D.auto?.unmatched || [], dir = D.directory, ret = ofKind('gone/').filter(([i]) => M[i]);
  app.innerHTML = `<div style="padding-block:26px 60px"><h1>Settings</h1>
  ${sec('Regions', 0, 'Scorecards belong to the region. Change who covers one here and its numbers, goals and history stay put.', Object.entries(regions()).map(([k, r]) => `<div class="set"><b>${esc(r.name)}</b><select data-cover="${k}" id="cov${k}" aria-label="Who covers ${esc(r.name)}">${D.people.map(p => `<option ${p === cover(k) ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select><span></span></div>`).join(''))}
  ${me.admin ? sec('People', 0, 'Match each person to the Google account they sign in with. That decides which goals, rocks and one-on-ones are theirs. Level 10 access opens the leadership scorecard, Level 10 and quarterly without the cash, labor and profit rows. Leadership shows those too. Admins always see everything.', D.people.map((p, i) => { const e = K['person/' + p] || dir.find(d => d.name.toLowerCase() === p.toLowerCase())?.email || ''; return `<div class="set"><b>${esc(p)}</b><input id="per${i}" data-person="${esc(p)}" type="email" list="dir" aria-label="Sign-in email for ${esc(p)}" placeholder="Not matched yet" value="${esc(e)}"><select id="ld${i}" data-lead="${esc(p)}" aria-label="Leadership access for ${esc(p)}" style="width:auto">${[['', 'No leadership access'], [1, 'Level 10 access'], [2, 'Leadership']].map(o => `<option value="${o[0]}" ${String(K['lead/' + p] || '') === String(o[0]) ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></div>`; }).join('') + `<datalist id="dir">${dir.map(d => `<option value="${esc(d.email)}">${esc(d.name)}</option>`).join('')}</datalist><p style="margin-top:14px"><button class="btn" id="addp">Add a person</button></p>`) : ''}
  ${sec('Automatic numbers', 0, 'Cultivera orders and the vendor day log. They refresh when someone opens this page, up to four times a day.', `<p style="margin-top:8px">${D.auto ? `Orders through ${dd(D.auto.newest || D.auto.asOf)}.${D.auto.pulled ? ' Last refreshed ' + new Date(D.auto.pulled).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) + '.' : ' Loaded from the setup file.'}` : 'None loaded yet.'}</p>${D.autoError ? `<p class="warn">${esc(D.autoError)}</p>` : ''}<p style="margin-top:12px"><button class="btn" id="refresh">Refresh now</button></p>${un.length ? `<p style="margin-top:18px;font-weight:600">Accounts with orders but no match in the store list</p><p class="meta">Their revenue counts for the team but not for a region.</p>${un.map(u => `<div class="set"><span>${esc(u.name)}</span><span>${F(u.total, '$')}</span></div>`).join('')}` : ''}`)}
  ${ret.length ? sec('Retired measures', 0, 'Off the scorecards, with their history kept.', ret.map(([i]) => `<div class="set"><b>${esc(nameOf(M[i]))}</b><span class="meta">${esc(S().boards[i.split('.')[0]]?.name || '')}</span>${mgrOf(i) ? `<button class="btn q" data-back="${esc(i)}">Bring back</button>` : ''}</div>`).join('')) : ''}
  ${me.admin ? sec('Setup file', 0, 'Measures, scorecards and meetings. Loading a new one keeps everything people have typed.', '<p style="margin-top:12px"><input type="file" id="setup" accept=".json,application/json" aria-label="Setup file" style="max-width:420px"></p>') : ''}</div>`;
}
function help() {
  app.innerHTML = `<div class="help"><h1>How Performance works</h1>
  <h2>Each week</h2><ul><li>Orders and vendor days fill in by themselves. Numbers with a dotted line are typed in: tap one, enter the value, save.</li><li>You can type on your own scorecard. Managers can type anywhere, and can type over an automatic number. The original is kept.</li><li>“This week” is the last finished week. Use the menu above the table to report a different one.</li></ul>
  <h2>How pace is worked out</h2><p>Pace compares where a number is with where it should be by now, counting days instead of weeks. 50 days into a 90-day quarter, a goal of 90 should be at 50. Only finished weeks count, so a slow Tuesday never looks like a bad week.</p><p>100% or more is on track, 90 to 99% is close, and anything lower is off track.</p><p>A week that crosses two quarters counts in both, each with its own days. Tap the + on that week to see the two parts.</p>
  <h2>Running a Level 10</h2><ul><li>Open Meetings and pick the meeting. Everyone can have it open at once, and changes show up within about 20 seconds.</li><li>Work down the page: segue, scorecard, rocks, headlines, to-dos, then issues from the top.</li><li>Solving an issue can create a to-do. An issue can sit on more than one agenda and closes everywhere once it’s solved.</li><li>Close the meeting at the end. Finished to-dos and headlines clear, and everything else carries to next week.</li></ul>
  <h2>One-on-ones</h2><p>Only the two people in it can open one, plus ${esc(first(S().owner))}. The only exception is an issue you choose to share with another meeting.</p>
  <h2>Each quarter</h2><ul><li>Reps enter goals and rocks under Goals. Managers approve them.</li><li>Rocks linked to a number score themselves. The rest are marked Done or Not done.</li><li>After the quarterly, a manager closes the quarter and its numbers lock.</li></ul></div>`;
}

/* ---------- dialogs ---------- */
let done = null; const ask = (h, f) => { $('frm').innerHTML = h; done = f; $('dlg').showModal(); };
const foot = (s, x = '') => `<div class="r"><button class="btn pri" value="ok">${s}</button>${x}<button class="btn q" value="no" formnovalidate>Cancel</button></div>`, shut = '<div class="r"><button class="btn" value="no">Close</button></div>';
const bad = (i, t = 'Enter a number') => { const e = $(i); e.setCustomValidity(t); e.reportValidity(); e.oninput = () => e.setCustomValidity(''); return false; };
$('frm').onsubmit = e => { const v = e.submitter?.value || 'ok'; if (v === 'no') return; if (done && done(v) === false) e.preventDefault(); };
async function history(k, m) { try { const h = (await api('history?k=' + encodeURIComponent(k))).history; if (h.length && $('hist')) $('hist').innerHTML = h.slice(0, 4).map(x => `${esc(x.who)} set ${F(x.v, m.f) || (m.a ? 'automatic' : 'empty')}, ${new Date(x.at).toLocaleDateString('en-US', {month: 'short', day: 'numeric'})}`).join('<br>'); } catch {} }
function cellBox(key) {
  const j = key.lastIndexOf('|'), m = M[key.slice(0, j)], x = key.slice(j + 1), w = W.find(w => x === 'w' + w.from || w.segs.some(s => s.from === x)), sl = x[0] === 'w' ? w.segs : w.segs.filter(s => s.from === x), live = sl.filter(s => !closed(quarterOf(s.from)));
  const ed = !m.r && live.length && (m.t ? isLD(m.id) ? me.lead : me.mgr || me.boards.includes(m.id.split('.')[0]) : mgrOf(m.id)), ov = live.some(s => cell(m, s.from) !== undefined);
  ask(`<h2>${esc(nameOf(m))}</h2><p>Week ${w.wk}, ${sl.length > 1 ? span(w) : dd(sl[0].from) + ' to ' + dd(sl[0].to)}</p><p class="meta">${esc(m.src)}</p>` + (ed ? live.map((s, i) => `<label for="v${i}">${w.segs.length > 1 ? Q(quarterOf(s.from)) + ` part, ${dd(s.from)} to ${dd(s.to)}` : 'Value'}</label><input id="v${i}" inputmode="decimal" value="${val(m, s.from) ?? ''}">`).join('') + (m.t ? '' : '<p class="meta">Typing here replaces the automatic number. The original is kept.</p>') : `<p style="font:700 32px 'Space Grotesk';color:var(--ink)">${F(sl.length > 1 ? wval(m, w) : val(m, sl[0].from), m.f) || 'Empty'}</p><p class="meta">${m.r ? 'Calculated from other rows, so it can’t be typed over.' : !live.length ? 'This quarter is closed, so its numbers are locked.' : m.t ? 'Only this scorecard’s owner and managers can enter it.' : 'Only managers can type over automatic numbers.'}</p>`) + '<p class="meta" id="hist"></p>' + (ed ? foot('Save', ov && !m.t ? '<button class="btn" value="auto">Use automatic</button>' : '') : shut),
    v => { if (v === 'auto') return put(live.map(s => [`cell/${s.from}/${m.id}`, null])); const a = live.map((s, i) => num($('v' + i).value)), q = a.findIndex(Number.isNaN); if (q >= 0) return bad('v' + q); put(live.map((s, i) => [`cell/${s.from}/${m.id}`, a[i]]).filter(([, v], i) => v !== (val(m, live[i].from) ?? null))); });
  if (!m.r) history(`cell/${live[0]?.from || sl[0].from}/${m.id}`, m);
}
function measureBox(id) {
  const m = M[id], q = D.quarter, nq = NEXT(q), qs = [q, nq].filter(x => !closed(x)), g = goal(m), t = tot(m), left = DAYS - CNT, need = flat(m) || !g || !left ? null : Math.max(0, (g - (t || 0)) / left * 7);
  ask(`<h2>${esc(nameOf(m))}</h2><p class="meta">${esc(m.src)}</p><dl><dt>So far this quarter</dt><dd>${F(t, m.f) || '–'}</dd>${avg(m) === null ? '' : `<dt>Average a week</dt><dd>${F(avg(m), m.f)}</dd>`}${need === null ? '' : `<dt>Needed a week from here</dt><dd>${F(need, m.f)}</dd>`}${prev(m) ? `<dt>${quarterName(shiftQuarter(q, -1))}</dt><dd>${F(prev(m), m.f)}</dd>` : ''}</dl>` + (mgrOf(id) ? `<label for="mn">Name</label><input id="mn" maxlength="120" value="${esc(nameOf(m))}" required>${qs.map(x => `<label for="g${x}">${quarterName(x)} goal</label><input id="g${x}" inputmode="decimal" value="${goalIn(m, x) ?? ''}" placeholder="No goal">`).join('')}` + foot('Save', '<button class="btn" value="gone">Retire</button>') : shut),
    v => { if (v === 'gone') return put([['gone/' + id, 1]]); const n = $('mn').value.trim(), ch = []; for (const x of qs) { const y = num($('g' + x).value); if (Number.isNaN(y)) return bad('g' + x); if (y !== goalIn(m, x)) ch.push([`goal/${x}/${id}`, y]); } if (n && n !== nameOf(m)) ch.push(['name/' + id, n]); put(ch); });
}
function newMeasure() {
  const b = U.b, ids = idsOf(b), cats = [...new Set(ids.map(i => catOf(b, M[i])))], sums = ids.map(i => M[i]).filter(m => !flat(m)), opts = l => l.map(m => `<option value="${esc(m.id)}">${esc(nameOf(m))}</option>`).join(''), reg = regions()[b] ? ':' + b : '';
  const word = {brand: 'revenue', sales: 'revenue', prod: 'units', ub: 'units', first: 'new doors'}, au = [...['rev:Revenue', 'st:Stores that ordered', 'ord:Orders', 'units:Units sold', 'a90:Active 90-day stores', 'a30:Active 30-day stores', 'seg:pp:Preferred Partner revenue'].map(x => { const i = x.lastIndexOf(':'); return [x.slice(0, i), x.slice(i + 1)]; }), ...(D.auto?.names || []).map(k => { const i = k.indexOf(':'); return [k, k.slice(i + 1) + ', ' + word[k.slice(0, i)]]; }).sort((a, z) => a[1] < z[1] ? -1 : 1)];
  const fmt = '<label for="af">Shown as</label><select id="af"><option value="n">Number</option><option value="$">Dollars</option></select>';
  ask(`<h2>Add a measure</h2><label for="an">Name</label><input id="an" required maxlength="120" placeholder="Displays installed"><label for="ac">Category (pick one or type a new one)</label><input id="ac" list="acs" required maxlength="80"><datalist id="acs">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist><label for="as">Where the number comes from</label><select id="as"><option value="t">Typed in each week</option><option value="a">Automatic, from Cultivera orders</option><option value="r">Calculated from two rows</option></select><div id="ax"></div><label for="ag">${Q()} goal (optional)</label><input id="ag" inputmode="decimal">` + foot('Add'), () => {
    const g = num($('ag').value); if (Number.isNaN(g)) return bad('ag'); const s = $('as').value, id = b + '.' + uid(), x = {b, n: $('an').value.trim(), cat: $('ac').value.trim()};
    if (s === 't') Object.assign(x, {src: 'Typed in each week', t: 1, f: $('af').value, ...($('ar').value === 'l' ? {last: 1} : {})});
    else if (s === 'a') { const k = $('aa').value, o = au.find(a => a[0] === k); Object.assign(x, {src: `Cultivera orders: ${o[1]}${reg ? ', ' + regions()[b].name : ''}`, f: /^(rev|brand|sales|seg)/.test(k) ? '$' : 'n', a: k + reg, ...(/^a\d/.test(k) ? {last: 1} : {})}); }
    else Object.assign(x, {src: `${nameOf(M[$('a1').value])} ÷ ${nameOf(M[$('a2').value])}`, f: $('af').value === '$' ? '$2' : '2', r: [$('a1').value, $('a2').value]});
    U.shut = U.shut.filter(c => c !== x.cat); put([['meas/' + id, x], ...(g === null ? [] : [[`goal/${D.quarter}/${id}`, g]])]).then(async () => { if (x.a) { await load(U.q); draw(); } }); document.querySelector(`[data-m="${id}"]`)?.scrollIntoView({block: 'center'});
  });
  const sw = () => { const s = $('as').value; $('ax').innerHTML = s === 't' ? fmt + '<label for="ar">Over the quarter</label><select id="ar"><option value="s">Add the weeks up</option><option value="l">Use the latest week</option></select>' : s === 'a' ? `<label for="aa">Number</label><select id="aa">${au.map(a => `<option value="${esc(a[0])}">${esc(a[1])}</option>`).join('')}</select>` : `<label for="a1">Divide</label><select id="a1">${opts(sums)}</select><label for="a2">By</label><select id="a2">${opts(sums)}</select>` + fmt; }; $('as').onchange = sw; sw();
}
function newRock() {
  const nq = NEXT(D.quarter), bs = boards().filter(([k]) => k === 'LD' ? me.lead : me.mgr || me.boards.includes(k) || !me.boards.length && k === 'T'), who = me.mgr || me.full ? D.people : [me.person], home = b => regions()[b] ? cover(b) : '';
  ask(`<h2>Add a ${Q(nq)} rock</h2><label for="rn">Rock</label><input id="rn" required maxlength="300" placeholder="Grow Full Spec 15%"><label for="rb">Scorecard</label><select id="rb">${bs.map(([k, n]) => `<option value="${k}" ${k === U.b ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select><label for="ro">Owner</label><select id="ro"></select><label for="rm">How it’s scored</label><select id="rm"></select><div id="rx" hidden><label for="rt">Target</label><input id="rt" inputmode="decimal"></div>` + foot('Submit'), () => {
    const m = $('rm').value, t = $('rx').hidden ? null : num($('rt').value); if (!$('rx').hidden && !(t > 0)) return bad('rt', 'Enter a target'); const b = $('rb').value; put([[`nrock/${nq}/${b}.${uid()}`, {b, o: $('ro').value, n: $('rn').value.trim(), ...(m && m !== '#' ? {m} : {}), ...(t ? {t} : {}), s: 'sent'}]]);
  });
  const sw = () => { const b = $('rb').value; $('ro').innerHTML = who.map(p => `<option ${p === (home(b) || me.person) ? 'selected' : ''}>${esc(p)}</option>`).join(''); $('rm').innerHTML = `<option value="">Done or not done</option><option value="#">A count, entered by hand</option>` + idsOf(b).map(i => `<option value="${esc(i)}">${esc(nameOf(M[i]))}</option>`).join(''); $('rx').hidden = true; };
  $('rb').onchange = sw; $('rm').onchange = () => $('rx').hidden = !$('rm').value; sw();
}
const IT = i => K['item/' + i], here = () => U.tab === 'qtr' ? U.qt : U.mt, team = () => U.tab === 'qtr' ? S().quarterlies[U.qt].who : meets().find(m => m.id === U.mt).who, ch = (i, o) => ['item/' + i, {...IT(i), ...o}];
function solve(i) { const x = IT(i), m = here(); ask(`<h2>Solve: ${esc(x.n)}</h2><label for="so">What was decided</label><input id="so" maxlength="1000"><label for="sd">To-do (optional)</label><input id="sd" maxlength="600" placeholder="Who does what next"><label for="sw">Owner</label><select id="sw">${opt(team())}</select><label for="su">Due</label><input id="su" type="date">` + foot('Mark solved'), () => { const d = $('sd').value.trim(); put([ch(i, {gone: 1, out: $('so').value.trim()}), ...(d ? [['item/' + uid(), {t: 'd', n: d, o: $('sw').value, due: $('su').value, m: [m], ord: Date.now() / 1000}]] : [])]); }); }
function editItem(i) { const x = IT(i); ask(`<h2>Edit</h2><label for="en">Text</label><input id="en" required maxlength="600" value="${esc(x.n)}"><label for="eo">Owner</label><select id="eo">${opt([...team(), ...(x.o ? [x.o] : [])], x.o, 'No owner')}</select>${x.t === 'd' ? `<label for="eu">Due</label><input id="eu" type="date" value="${x.due || ''}">` : ''}` + foot('Save', '<button class="btn" value="del" formnovalidate>Delete</button>'), v => { if (v === 'del') return put([ch(i, {gone: 1})]); put([ch(i, {n: $('en').value.trim(), o: $('eo').value, ...(x.t === 'd' ? {due: $('eu').value} : {})})]); }); }
function share(i) { const x = IT(i), m = here(), l = stops().filter(z => z.id !== m); ask(`<h2>Share this issue</h2><p>${esc(x.n)}</p><p class="meta">Everyone in the meetings you pick will see it. It closes everywhere once it’s solved.</p>${l.map((z, j) => `<label class="ck"><input type="checkbox" id="z${j}" ${x.m.includes(z.id) ? 'checked' : ''}>${esc(z.n)}</label>`).join('')}` + foot('Share'), () => put([ch(i, {m: [m, ...l.filter((z, j) => $('z' + j).checked).map(z => z.id)]})])); }
function closeMeeting() {
  const m = meets().find(x => x.id === U.mt), d = ITEMS(m.id, 'd'), n = d.filter(x => x.done), h = ITEMS(m.id, 'h'), q = rating(m.id, m.who);
  ask(`<h2>Close this meeting?</h2><p>${n.length} finished to-dos and ${h.length} headlines go to the archive. ${d.length - n.length} open to-dos and ${ITEMS(m.id, 'i').length} issues carry to next week.${q ? ` Meeting rating: ${q}.` : ''}</p>` + foot('Close meeting'), () => put([...[...n, ...h].map(x => ch(x.id, {gone: 1})), ...ofKind(`txt/${m.id}|`).map(([k]) => [`txt/${m.id}|${k}`, null]), [`log/${m.id}|${D.today}`, {r: q}]]));
}
function newMeeting() {
  ask(`<h2>Add a one-on-one</h2><label for="ma">Whose numbers and rocks</label><select id="ma">${opt(D.people, '', 'Pick a person')}</select><label for="mb">With</label><select id="mb">${opt(D.people, me.person, 'Pick a person')}</select><label for="mc">Scorecard</label><select id="mc">${boards().filter(b => b[0] !== 'LD').map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('')}</select><label for="mw">When</label><input id="mw" maxlength="80" value="Weekly one-on-one"><p class="meta">Only these two people, plus ${esc(first(S().owner))}, will be able to open it.</p>` + foot('Add'), () => {
    const a = $('ma').value, b = $('mb').value; if (!a) return bad('ma', 'Pick a person'); if (!b || a === b) return bad('mb', 'Pick someone else'); const id = uid(); put([['meet/' + id, {who: [a, b], when: $('mw').value.trim(), bs: [$('mc').value]}]], {keepUndo: false, quiet: true}).then(async () => { U.mt = id; await load(U.q); draw(); });
  });
}

/* ---------- events ---------- */
const go = f => { f(); draw(); };
document.addEventListener('click', async e => {
  const tm = document.querySelector('.tools-menu[open]'); if (tm && !tm.contains(e.target)) tm.open = false;
  const t = e.target.closest('button'); if (!t || $('dlg').contains(t)) return; const d = t.dataset;
  if (d.b) go(() => U.b = d.b); else if (d.mt) { go(() => U.mt = d.mt); scrollTo(0, 0); } else if (d.qt) go(() => U.qt = d.qt); else if (d.open) { U.b = d.open; location.hash = 'score'; }
  else if (d.cat !== undefined) go(() => U.shut = U.shut.includes(d.cat) ? U.shut.filter(c => c !== d.cat) : [...U.shut, d.cat]); else if (d.x40 !== undefined) go(() => U.x40 = !U.x40);
  else if (d.c) cellBox(d.c); else if (d.m) measureBox(d.m); else if (t.id === 'add') newMeasure(); else if (t.id === 'addr') newRock(); else if (t.id === 'addm') newMeeting(); else if (t.id === 'close') closeMeeting();
  else if (d.toi) put([ch(d.toi, {t: 'i', ord: Date.now() / 1000})]); else if (d.top) put([ch(d.top, {ord: Math.min(0, ...ITEMS(here(), 'i').map(x => x.ord)) - 1})]); else if (d.solve) solve(d.solve); else if (d.share) share(d.share); else if (d.edit) editItem(d.edit);
  else if (d.do) { const k = `prop/${NEXT(D.quarter)}/${d.k}`, i = $('p' + d.k), v = i ? num(i.value) : K[k]?.v; if (!(v > 0)) return bad('p' + d.k, 'Enter a goal'); put([[k, {...K[k], v, s: d.do}]]); }
  else if (d.rok) { const k = `nrock/${NEXT(D.quarter)}/${d.rok}`; put([[k, {...K[k], s: 'ok'}]]); } else if (d.rdel) put([[`nrock/${NEXT(D.quarter)}/${d.rdel}`, null]]); else if (d.back) put([['gone/' + d.back, null]]);
  else if (t.id === 'undo') { const u = undo.pop(); put(u, {keepUndo: false}); }
  else if (t.id === 'delm') ask('<h2>Remove this one-on-one?</h2><p>It comes off both people’s lists. Its open items stay in the history.</p>' + foot('Remove'), () => { const id = U.mt; delete S().meetings[id]; put([['meet/' + id, null]], {keepUndo: false, quiet: true}).then(async () => { await load(U.q); draw(); }); });
  else if (t.id === 'closeq') ask(`<h2>Close ${quarterName(D.quarter)}?</h2><p>Its numbers, goals and rocks lock for everyone. A manager can reopen it.</p>` + foot('Close the quarter'), () => put([['closed/' + D.quarter, 1]], {keepUndo: false}).then(async () => { await load(U.q); draw(); }));
  else if (t.id === 'reopenq') put([['closed/' + D.quarter, null]], {keepUndo: false});
  else if (t.id === 'refresh') { t.disabled = true; t.textContent = 'Refreshing…'; await freshen(true); }
  else if (t.id === 'addp') ask('<h2>Add a person</h2><label for="pn">Name</label><input id="pn" required maxlength="80"><label for="pe">Google sign-in email</label><input id="pe" type="email" required>' + foot('Add'), () => { put([['person/' + $('pn').value.trim(), $('pe').value.trim()]], {keepUndo: false, quiet: true}).then(async () => { await load(U.q); draw(); }); });
  else if (t.id === 'out') { await fetch('/api/returns/logout', {method: 'POST', credentials: 'same-origin', headers: {'x-csrf-token': me.csrf}}); start(); }
  else if (d.demo) { const r = await fetch('/api/returns/demo-login', {method: 'POST', credentials: 'same-origin', headers: {'content-type': 'application/json'}, body: JSON.stringify({email: d.demo})}); if (r.ok) start(); else flash('Sign-in failed.', true); }
  else if (t.id === 'demoSetup') { try { await api('setup?demo=1', {}); start(); } catch (x) { flash(x.message, true); } }
});
document.addEventListener('change', async e => {
  const t = e.target, d = t.dataset, q = D?.quarter;
  if ($('dlg').contains(t)) return;
  if (d.tx) return put([[d.tx, t.value.trim() || null]], {quiet: true, keepUndo: false}); if (d.chk) return put([ch(d.chk, {done: t.checked ? 1 : 0})]);
  if (d.rock) return put([[`rock/${q}/${d.rock}`, t.value]]); if (d.rockn) { const v = num(t.value); return Number.isNaN(v) ? bad(t.id) : put([[`rock/${q}/${d.rockn}`, v]]); } if (d.own) return put([[`own/${q}/${d.own}`, t.value]]);
  if (d.cover) return put([['cover/' + d.cover, t.value]]); if (d.person) { if (!t.reportValidity()) return; return put([['person/' + d.person, t.value.trim()]], {quiet: true}); } if (d.lead) return put([['lead/' + d.lead, +t.value || null]]);
  if (t.id === 'rw') return go(() => U.rw[q] = +t.value); if (t.id === 'qw') return go(() => U.qw = t.value);
  if (t.id === 'q' || t.id === 'rq') { if (t.id === 'rq') U.rq = t.value; else U.sq = t.value; return move(t.value); }
  if (t.id === 'co') { const v = num(t.value); return Number.isNaN(v) ? bad('co') : put([[`goal/${NEXT(q)}/T.rev`, v]]); }
  if (t.id === 'setup' && t.files[0]) { try { const r = await api('setup', await t.files[0].text()); flash(`Loaded ${r.measures} measures.`); undo = []; await start(); } catch (x) { flash(x.message, true); t.value = ''; } }
});
document.addEventListener('submit', e => { const f = e.target, t = f.dataset.new; if (!t) return; e.preventDefault(); const n = f.elements.n.value.trim(); if (!n) return; f.elements.n.value = ''; put([['item/' + uid(), {t, n, o: f.elements.o?.value || (t === 'd' ? '' : me.person), due: f.elements.due?.value || '', m: [here()], ord: Date.now() / 1000}]]); $('n' + t)?.focus(); });
document.addEventListener('toggle', e => { const p = e.target.dataset?.p; if (p) e.target.open ? OPEN.add(p) : OPEN.delete(p); }, true);

// Scorecards and meetings follow the quarter in play. Goals and quarterlies follow the one being reviewed, until it's closed.
async function move(q) { if (q === D.quarter) return draw(); await queue; try { await load(q); undo = []; draw(); freshen(); if (U.tab === 'meet') poll(); } catch (e) { flash(e.message, true); } }
const wants = () => ['goals', 'qtr'].includes(U.tab) ? reviewQ() : U.tab !== 'meet' && D.quarters.includes(U.sq) ? U.sq : quarterOf(lastSunday(D.today));
async function route() { const t = location.hash.slice(1); U.tab = TABS.some(x => x[0] === t) ? t : 'score'; if (U.tab === 'set' && D && !me.mgr) U.tab = 'score'; if (!D || D.empty) return; const w = wants(); await move(D.quarters.includes(w) ? w : D.quarters[0]); }
addEventListener('hashchange', () => { route(); scrollTo(0, 0); });
async function freshen(force) {
  try { const r = await api('refresh', {q: D.quarter, force: !!force}); if (r.ok || r.error || force) { if (!$('dlg').open && (force || !/INPUT|SELECT/.test(document.activeElement?.tagName))) { await queue; await load(D.quarter); draw(); } } if (force) flash(r.error || (r.skipped ? 'Already checked a moment ago.' : 'Refreshed.'), !!r.error); } catch (e) { if (force) { flash(e.message, true); draw(); } }
}

async function start() {
  let cfg = {}; try { cfg = await api('config'); } catch {}
  try { await load(); } catch (e) { D = null; return signin(cfg, e.status === 401 ? '' : e.message); }
  $('who').innerHTML = `<span>${esc(me.name)}</span><details class="tools-menu"><summary>Tools</summary><div>${toolsFor(me).map(([u, n]) => `<a href="${u}">${n}</a>`).join('')}</div></details><button id="out">Sign out</button>`;
  if (D.empty) { $('nav').innerHTML = ''; $('note').hidden = true; app.innerHTML = `<div class="pad"><h1>Performance isn’t set up yet</h1><p class="lede">${me.admin ? 'Load the setup file to bring in the scorecards, goals, rocks and meetings.' : 'An Admin needs to load the setup file first.'}</p>${me.admin ? '<p style="margin-top:20px;max-width:420px"><label for="setup" class="meta">Setup file</label><input type="file" id="setup" accept=".json,application/json"></p>' : ''}${me.admin && cfg.mode === 'preview' ? '<p style="margin-top:14px"><button class="btn" id="demoSetup">Use sample data</button></p>' : ''}</div>`; return; }
  await route(); freshen(); poll();
}
function signin(cfg, msg) {
  $('nav').innerHTML = ''; $('who').innerHTML = ''; $('note').hidden = true;
  app.innerHTML = `<div class="pad"><h1 style="font-size:40px">Performance</h1><p class="lede">Scorecards, goals and meetings for the Sungrown team. Sign in with your Sungrown Google account.</p>${msg ? `<p class="warn">${esc(msg)}</p>` : ''}${cfg.google ? '<p style="margin-top:22px"><a class="btn pri" href="/api/returns/auth/google?next=%2Fperformance%2F">Sign in with Google</a></p>' : ''}${cfg.mode === 'preview' ? `<p class="meta" style="margin-top:26px">Preview: fictional data only. Sign in as</p><p style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">${[['lead', 'Admin'], ['rep', 'Sales rep'], ['marketing', 'Marketing'], ['vmi', 'View only']].map(([r, l]) => `<button class="btn" data-demo="${r}@demo.example">${l}</button>`).join('')}</p>` : ''}</div>`;
}
start();
