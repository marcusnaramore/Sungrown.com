// Sungrown QBRs (/qbr/): the quarter's list, one short page per account, and a clean view to show the partner.
import {STATUS, VMI, RESULT, MAX_STEPS, STORY_MINUTES, FEEDBACK_MINUTES, productMinutes, strainCounts, dialogue, PARTS, review, suggestGoal, shelfPoints, standards, recap, quarterName, quartersFor, bounds, num, usd, pct, day} from './model.js';
const $ = s => document.querySelector(s), app = $('#app'), nav = $('#nav'), whoEl = $('#who'), notice = $('#notice');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const TOOLS = [['/crm/', 'CRM'], ['/performance/', 'Performance'], ['/vmi/team/', 'VMI'], ['/support/team/', 'Customer service'], ['/academy/', 'Academy']];
let shared = '';
let D = null, rep = 'all', quarter = '', cur = null, doc = null, timer = 0, saving = null, dirty = false, extra = false;
try { rep = sessionStorage.getItem('qbr-rep') || 'all'; } catch {}

async function api(path, body) {
  const init = {credentials: 'same-origin', headers: {}}; if (body !== undefined) Object.assign(init, {method: 'POST', headers: {'content-type': 'application/json', 'x-csrf-token': D?.me.csrf || ''}, body: JSON.stringify(body)});
  let r; try { r = await (window.QBR_FETCH || fetch)('/api/qbr/' + path, init); } catch { throw new Error('No connection. Your last change isn’t saved yet.'); }
  let d = {}; try { d = await r.json(); } catch {} if (!r.ok) throw Object.assign(new Error(d.error || 'Request failed.'), {status: r.status}); return d;
}
function flash(m, err) { notice.textContent = m; notice.classList.toggle('err', !!err); notice.classList.remove('hidden'); clearTimeout(flash.t); flash.t = setTimeout(() => notice.classList.add('hidden'), err ? 7000 : 3000); }
const delta = x => x == null ? '<span>no earlier orders</span>' : `<span class="${x < 0 ? 'down' : 'up'}">${pct(x)}</span>`;
const options = (o, v) => Object.entries(o).map(([k, n]) => `<option value="${esc(k)}" ${k === v ? 'selected' : ''}>${esc(n)}</option>`).join('');
// A finished QBR keeps the focus and numbers it was run with.
const focusOf = d => d?.kept?.focus || D.focus, numbersOf = (a, d) => d?.kept?.numbers || a.numbers;

/* ---------- start ---------- */
async function load(q) { D = await api('state' + (q ? '?q=' + q : '')); quarter = D.quarter; }
// The buyer's copy of the deck: no sign-in, no notes, no questions.
async function view(t) {
  try {
    const d = await api('shared?k=' + t); shared = t; quarter = d.quarter; doc = {answers: {}}; cur = {id: '', name: d.name};
    D = {me: {can: {}}, focus: {story: {slides: d.slides, questions: []}, grow: d.grow}, last: d.last}; document.title = 'Full Spec · Sungrown'; deck(cur);
  } catch (e) { whoEl.innerHTML = nav.innerHTML = ''; app.innerHTML = `<h1>Presentation unavailable</h1><p>${esc(e.message)}</p>`; }
}
const viewing = () => location.hash.match(/^#view-([0-9a-f]{48})$/)?.[1];
async function start() {
  if (viewing()) return view(viewing());
  const cfg = await api('config').catch(() => ({mode: 'live', google: true}));
  try { await load(quarter); } catch (e) { D = null; return signin(cfg, e.status === 401 ? '' : e.message); }
  whoEl.innerHTML = `<details class="tools"><summary>Tools</summary><div>${TOOLS.map(([h, l]) => `<a href="${h}">${l}</a>`).join('')}</div></details><button id="out">Sign out</button>`;
  $('#out').onclick = async () => { await fetch('/api/returns/logout', {method: 'POST', credentials: 'same-origin', headers: {'x-csrf-token': D.me.csrf}}); location.reload(); };
  nav.innerHTML = `<a href="#list">All QBRs</a>${D.me.can.admin ? '<a href="#focus">Quarter focus</a>' : ''}<a href="#help">Help</a>`;
  route();
  if (D.me.can.edit) api('refresh', {q: quarter}).then(async r => { if (r.ok) { await load(quarter); if (!dirty) route(); } }).catch(e => { if (!D.asOf) flash(e.message, true); });
}
function signin(cfg, msg) {
  whoEl.innerHTML = nav.innerHTML = '';
  app.innerHTML = `<h1>Sign in to QBRs</h1>${msg ? `<p class="warnbox">${esc(msg)}</p>` : ''}${cfg.mode === 'preview' ? `<p class="actions">${['rep', 'lead', 'vmi'].map(r => `<button class="btn" data-demo="${r}@demo.example">Demo: ${r}</button>`).join('')}</p>` : '<p class="actions"><a class="btn pri" href="/api/returns/auth/google?next=%2Fqbr%2F">Sign in with Google</a></p>'}`;
  app.querySelectorAll('[data-demo]').forEach(b => b.onclick = async () => { const o = {method: 'POST', credentials: 'same-origin', headers: {'content-type': 'application/json'}}; const r = await fetch('/api/returns/demo-login', {...o, body: JSON.stringify({email: b.dataset.demo})}), d = await r.json(); await fetch('/api/crm/demo-seed', {...o, headers: {...o.headers, 'x-csrf-token': d.staff.csrf}, body: '{}'}); start(); });
}
async function route() {
  if (shared) return location.reload(); if (viewing()) { await flushSave(); return view(viewing()); }
  if (!D) return; await flushSave(); document.body.classList.remove('decking');
  const [v, id] = decodeURIComponent(location.hash.slice(1)).split('-'), a = id && D.accounts.find(x => x.id.replace(/\W/g, '') === id);
  nav.querySelectorAll('a').forEach(x => x.classList.toggle('on', x.getAttribute('href') === '#' + (v || 'list')));
  if (v === 'q' && a) open(a); else if (v === 'show' && a) show(a); else if (v === 'deck' && a && D.focus.story) deck(a); else if (v === 'focus' && D.me.can.admin) focusView(); else if (v === 'help') help(); else list();
  scrollTo(0, 0);
}
addEventListener('hashchange', route);
addEventListener('beforeunload', e => { if (dirty) e.preventDefault(); });
const link = (v, a) => `#${v}-${a.id.replace(/\W/g, '')}`;

/* ---------- the list ---------- */
function list() {
  cur = null; const reps = [...new Set(D.accounts.map(a => a.rep).filter(Boolean))].sort(); if (rep !== 'all' && !reps.includes(rep)) rep = 'all';
  const st = a => D.docs[a.id]?.status || 'todo', order = {booked: 0, invited: 1, todo: 2, done: 3}, last = a => review(numbersOf(a, D.docs[a.id]), quarter, focusOf(D.docs[a.id]));
  const rows = D.accounts.filter(a => rep === 'all' || a.rep === rep).map(a => ({a, s: st(a), r: last(a)})).sort((x, y) => order[x.s] - order[y.s] || y.r.rev.now - x.r.rev.now), n = s => rows.filter(x => x.s === s).length;
  app.innerHTML = `<div class="head"><h1>${quarterName(quarter)} QBRs</h1><div class="weekpick"><label class="hidden" for="qq">Quarter</label><select id="qq" aria-label="Quarter">${D.quarters.map(q => `<option value="${q}" ${q === quarter ? 'selected' : ''}>${quarterName(q)}</option>`).join('')}</select><select id="rp" aria-label="Rep"><option value="all">All reps</option>${reps.map(r => `<option ${r === rep ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></div></div>
  <div class="prog" role="img" aria-label="${n('done')} done, ${n('booked')} booked, ${n('invited')} invited, ${n('todo')} not started">${['done', 'booked', 'invited'].map(s => `<i class="s-${s}" style="width:${rows.length ? n(s) / rows.length * 100 : 0}%"></i>`).join('')}</div>
  <p class="meta"><b>${n('done')} of ${rows.length} done</b> · ${n('booked')} booked · ${n('invited')} invited · ${n('todo')} not started${D.asOf ? ` · Orders through ${day(D.asOf)}` : ''}</p>
  ${!D.focusSet && D.me.can.admin ? '<p class="warnbox">This quarter’s focus isn’t set yet, so reps see a generic one. <a href="#focus">Set it</a>.</p>' : ''}
  <div>${rows.map(({a, s, r}) => `<button class="acct" data-go="${link('q', a)}"><span class="nm"><b>${esc(a.name)}</b><small>${esc([a.rep, a.stores > 1 && a.stores + ' stores', D.docs[a.id]?.date && s !== 'done' && day(D.docs[a.id].date)].filter(Boolean).join(' · '))}</small></span><span class="n">${usd(r.rev.now)} ${r.rev.vsPrior == null ? '' : delta(r.rev.vsPrior)}<small>${quarterName(r.k.last)} purchases</small></span><span class="n">${num(r.grow.now)} ${r.grow.vsPrior == null ? '' : delta(r.grow.vsPrior)}<small>carts</small></span><span class="st ${s}">${STATUS[s]}</span></button>`).join('') || '<p>No accounts yet. Preferred Partners on the CRM store list show up here.</p>'}</div>
  ${D.me.can.edit ? '<div class="sec"><label class="f" for="find">Add another account</label><input type="text" id="find" placeholder="Store or group name" autocomplete="off"><div id="found"></div></div>' : ''}`;
  $('#qq').onchange = async e => { quarter = e.target.value; try { await load(quarter); route(); } catch (x) { flash(x.message, true); } };
  $('#rp').onchange = e => { rep = e.target.value; try { sessionStorage.setItem('qbr-rep', rep); } catch {} list(); };
  const go = () => app.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { location.hash = b.dataset.go; }); go();
  if ($('#find')) $('#find').oninput = e => { clearTimeout(timer); timer = setTimeout(async () => { try { const {found} = await api('find?s=' + encodeURIComponent(e.target.value)); $('#found').innerHTML = found.map((x, i) => `<button class="acct" data-add="${i}"><span><b>${esc(x.name)}</b><small>${esc(x.rep)}</small></span></button>`).join('');
    app.querySelectorAll('[data-add]').forEach(b => b.onclick = async () => { const x = found[b.dataset.add]; try { if (!D.docs[x.id]) await api('save', {q: quarter, id: x.id, doc: {status: 'todo'}, base: null}); await load(quarter); location.hash = link('q', x); } catch (err) { flash(err.message, true); } }); } catch (err) { flash(err.message, true); } }, 250); };
}

/* ---------- one QBR ---------- */
function fresh(a) {
  const saved = D.docs[a.id], prev = D.prev[a.id], r = review(numbersOf(a, saved), quarter, focusOf(saved));
  return {status: 'todo', date: '', buyer: a.buyer || '', vmi: a.vmi ? 'on' : '', shelf: {}, steps: [], answers: {}, feedback: '', notes: '', ...structuredClone(saved || {}), last: structuredClone(saved?.last?.length ? saved.last : (prev?.steps || []).map(s => ({t: s.t, r: ''}))), goal: saved?.goal ?? suggestGoal(r)};
}
const mins = f => Object.fromEntries(PARTS.map(p => [p, Math.max(1, Math.round(productMinutes(D.focus) * f[p].share / 100))]));
function open(a) {
  if (cur?.id !== a.id) { cur = a; doc = fresh(a); extra = false; }
  const f = focusOf(doc), r = review(numbersOf(a, doc), quarter, f), q = quarterName(quarter), L = quarterName(r.k.last), P = quarterName(r.k.prior), Y = quarterName(r.k.year), ro = D.me.can.edit ? '' : 'disabled', m = mins(f), prevGoal = D.prev[a.id]?.goal, asOf = doc.kept?.asOf || D.asOf;
  const max = Math.max(r.grow.year, r.grow.prior, r.grow.now, doc.goal || 0, 1), bar = (n, v, c = '') => `<span>${n}</span><div class="${c}"><i style="width:${v / max * 74}%"></i><b>${num(v)}</b></div>`;
  const asks = p => `<div class="asks">${f[p].asks.map((t, i) => { const on = doc.steps.some(s => s.t === t); return `<button data-ask="${p}|${i}" class="${on ? 'on' : ''}" aria-pressed="${on}" ${ro}>${on ? '✓ ' : '+ '}${esc(t)}</button>`; }).join('')}</div>`;
  const stat = (n, x, fmt) => `<div><b>${fmt(x.now)}</b><span>${n}</span><span>${delta(x.vsPrior)} vs ${P}</span><span>${delta(x.vsYear)} vs ${Y}</span></div>`;
  app.innerHTML = `<div class="qh"><button class="link" data-back>‹ All QBRs</button><h1>${esc(a.name)}</h1><p class="meta">${esc([q + ' QBR', a.rep, a.stores > 1 && a.stores + ' stores'].filter(Boolean).join(' · '))}</p>
  <div class="keys"><div><label class="f" for="d-status">Status</label><select id="d-status" ${ro}>${options(STATUS, doc.status)}</select></div><div><label class="f" for="d-date">Meeting date</label><input type="date" id="d-date" value="${esc(doc.date)}" ${ro}></div>${D.me.can.contacts ? `<div><label class="f" for="d-buyer">Buyer</label><input type="text" id="d-buyer" value="${esc(doc.buyer)}" ${ro}></div>` : ''}</div></div>

  ${D.focus.story ? opener() : ''}
  <section class="sec"><h2>How we did <span>5 min</span></h2>${!r.last ? '<p>No orders found for last quarter.</p>' : `<div class="three">${stat('Total purchases', r.rev, usd)}${stat('Full Spec carts', r.grow, num)}${stat('Edibles, units', r.fix, num)}</div><p class="meta">${L}${asOf && asOf < bounds(r.k.last).to ? ` so far, through ${day(asOf)}. The quarter isn’t over, so these will move` : ''}.${prevGoal ? ` Goal was ${num(prevGoal)} carts: ${pct((r.grow.now - prevGoal) / prevGoal) || 'met exactly'}.` : ''}</p>`}
  <h3 style="margin-top:20px;font-size:18px">What we planned last quarter</h3><div id="last">${doc.last.map((s, i) => `<div class="lastr"><input type="text" id="l-t${i}" aria-label="Planned step" value="${esc(s.t)}" ${ro}><select id="l-r${i}" aria-label="Result" ${ro}>${options(RESULT, s.r)}</select><button class="x" data-dl="${i}" aria-label="Remove" ${ro}>×</button></div>`).join('') || '<p class="meta">Nothing carried over. Next quarter this fills in from the steps you set below.</p>'}</div>${ro || doc.last.length >= MAX_STEPS ? '' : '<button class="link" data-al>+ Add what you agreed last time</button>'}</section>

  <section class="sec"><h2>${esc(f.grow.title)}: Full Spec carts <span>${m.grow} min</span></h2>${f.grow.say ? `<p>${esc(f.grow.say)}</p>` : ''}
  <div class="bars">${bar(Y, r.grow.year)}${bar(P, r.grow.prior)}${bar(L, r.grow.now, 'now')}${bar(q + ' goal', doc.goal || 0, 'goal')}</div>
  ${shelfPoints(r, f).length ? `<ul class="pts">${shelfPoints(r, f).map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
  <div class="shelf"><div><label class="f" for="d-goal">${q} cart goal</label><input type="number" id="d-goal" min="0" inputmode="numeric" value="${doc.goal ?? ''}" ${ro}></div>${f.grow.shelf ? f.grow.lines.map((l, i) => `<div><label class="f" for="d-shelf${i}">${esc(l.replace(/ Cartridge$/, ''))} on shelf now${a.stores > 1 ? ', per store' : ''} (target ${f.grow.shelf})</label><input type="number" id="d-shelf${i}" data-shelf="${esc(l)}" min="0" inputmode="numeric" value="${doc.shelf[l] ?? ''}" ${ro}></div>`).join('') : ''}</div>${asks('grow')}</section>

  <section class="sec"><h2>${esc(f.fix.title)}: edibles <span>${m.fix} min</span></h2>${f.fix.say ? `<p>${esc(f.fix.say)}</p>` : ''}<ul class="pts">${f.fix.lines.map(l => { const [x, y] = [r.last, r.prior].map(n => n?.lines?.[l]?.[0] || 0); return `<li>${esc(l)}: ${num(x)} units in ${L}, ${num(y)} in ${P}</li>`; }).join('')}</ul>${asks('fix')}</section>
  <section class="sec"><h2>${esc(f.next.title)} <span>${m.next} min</span></h2>${f.next.say ? `<p>${esc(f.next.say)}</p>` : ''}${asks('next')}</section>
  ${f.note ? `<p class="int"><b>Internal:</b> ${esc(f.note)}</p>` : ''}

  <section class="sec"><h2>Next steps <span>5 min, up to ${MAX_STEPS}</span></h2>${doc.steps.map((s, i) => `<div class="stepr"><div><label class="f" for="s-t${i}">Step</label><input type="text" id="s-t${i}" value="${esc(s.t)}" ${ro}></div><div><label class="f" for="s-w${i}">Who</label><input type="text" id="s-w${i}" value="${esc(s.who)}" ${ro}></div><div><label class="f" for="s-d${i}">By</label><input type="date" id="s-d${i}" value="${esc(s.due)}" ${ro}></div><button class="x" data-ds="${i}" aria-label="Remove step" ${ro}>×</button></div>`).join('') || '<p class="meta">Tap a suggestion above, or write your own.</p>'}
  ${doc.steps.length && !doc.steps.some(s => s.k === 'grow') ? '<p class="meta">None of these grow Full Spec carts yet.</p>' : ''}${ro || doc.steps.length >= MAX_STEPS ? '' : '<button class="link" data-as>+ Write your own</button>'}</section>

  <section class="sec"><h2>Preferred Partner standards</h2><p>Every partner is measured on the same list, every quarter.</p><ul class="std">${standards(r, doc, a.vmi, f).map(s => `<li><span class="${s.ok ? 'y' : 'z'}" aria-label="${s.ok ? 'Met' : 'Not met'}">${s.ok ? '✓' : '–'}</span><span>${s.name}</span><em>${esc(s.text)}</em></li>`).join('')}</ul>
  <label class="f" for="d-vmi">VMI</label>${f.vmi.say ? `<p>${esc(f.vmi.say)}</p>` : ''}<select id="d-vmi" ${ro}><option value="">Not discussed</option>${options(VMI, doc.vmi)}</select></section>
  ${D.focus.story && !ro ? `<section class="sec"><h2>Send the presentation</h2><p>A view-only copy of the slides for the buyer to review and share with their team. It leaves out your notes, their answers and all dollar figures.</p><p class="actions"><button class="btn" data-link>Copy link</button>${D.shares?.[a.id] ? `<a class="btn" href="#view-${D.shares[a.id].t}">See their copy</a><button class="link" data-unlink>Turn off link</button>` : ''}</p><p class="meta">${D.shares?.[a.id] ? `Works until ${day(D.shares[a.id].until)}. ` : ''}Anyone with the link can open it.</p></section>` : ''}

  <details class="more" ${extra ? 'open' : ''}><summary>Notes <span>only our team sees these</span></summary>
  ${D.focus.story ? '' : `<h3><label for="d-feedback">What the buyer said</label></h3><textarea id="d-feedback" ${ro}>${esc(doc.feedback)}</textarea>`}${D.me.can.contacts ? `<h3><label for="d-notes">Internal notes</label></h3><textarea id="d-notes" ${ro}>${esc(doc.notes)}</textarea>` : '<p class="meta">Internal notes are only for Sales, Managers, Admins and VMI specialists.</p>'}</details>
  <div class="foot">${D.focus.story ? '<button class="btn pri" data-deck>Present</button><button class="btn" data-show>Numbers only</button>' : '<button class="btn pri" data-show>Show partner</button>'}<button class="btn" data-copy>Copy recap</button><span class="meta" id="saved"></span></div>`;
  bind(a);
}
function bind(a) {
  const on = (s, fn) => app.querySelectorAll(s).forEach(b => b.onclick = () => fn(b)), redraw = () => { touch(); const y = scrollY; open(a); scrollTo(0, y); };
  on('[data-back]', () => { location.hash = 'list'; }); on('[data-show]', () => { location.hash = link('show', a); }); on('[data-deck]', () => { location.hash = link('deck', a); });
  on('[data-copy]', async () => { try { await navigator.clipboard.writeText(recap(a, doc, quarter, review(numbersOf(a, doc), quarter, focusOf(doc)), focusOf(doc))); flash('Recap copied. Paste it into your follow-up email.'); } catch { flash('Copying isn’t allowed here.', true); } });
  const share = async off => { try { const r = await api('share', {q: quarter, id: a.id, off}); D.shares ||= {}; if (r.share) D.shares[a.id] = r.share; else delete D.shares[a.id]; const y = scrollY; open(a); scrollTo(0, y); return r.share; } catch (e) { flash(e.message, true); } };
  on('[data-link]', async () => { const s = await share(); if (!s) return; const u = `${location.origin}/qbr/#view-${s.t}`; try { await navigator.clipboard.writeText(u); flash('Link copied. Paste it into your follow-up email.'); } catch { prompt('Copy this link:', u); } }); on('[data-unlink]', async () => { await share(true); flash('Link turned off.'); });
  on('[data-ask]', b => { const [k, i] = b.dataset.ask.split('|'), t = focusOf(doc)[k].asks[i], at = doc.steps.findIndex(s => s.t === t); if (at >= 0) doc.steps.splice(at, 1); else { if (doc.steps.length >= MAX_STEPS) return flash(`Keep it to ${MAX_STEPS}. Remove a step first.`, true); doc.steps.push({k, t, who: a.rep || D.me.name, due: ''}); } redraw(); });
  on('[data-ds]', b => { doc.steps.splice(+b.dataset.ds, 1); redraw(); }); on('[data-dl]', b => { doc.last.splice(+b.dataset.dl, 1); redraw(); });
  on('[data-as]', () => { doc.steps.push({k: '', t: '', who: a.rep || D.me.name, due: ''}); redraw(); $('#s-t' + (doc.steps.length - 1)).focus(); }); on('[data-al]', () => { doc.last.push({t: '', r: ''}); redraw(); $('#l-t' + (doc.last.length - 1)).focus(); });
  $('details.more > summary').onclick = () => { extra = !$('details.more').open; };
  app.querySelectorAll('input,select,textarea').forEach(e => { e.oninput = () => { read(e); touch(); }; e.onchange = () => { read(e); if (/^d-(status|vmi|goal)$/.test(e.id)) redraw(); else touch(); }; });
}
function read(e) {
  const v = e.type === 'number' ? (e.value === '' ? null : Number(e.value)) : e.value, m = e.id.match(/^([sl])-([twdr])(\d+)$/);
  if (m) { const s = (m[1] === 's' ? doc.steps : doc.last)[m[3]]; if (s) s[{t: 't', w: 'who', d: 'due', r: 'r'}[m[2]]] = v; }
  else if (e.id.startsWith('a-')) doc.answers[e.id.slice(2)] = v;
  else if (e.dataset.shelf) doc.shelf[e.dataset.shelf] = v; else if (e.id.startsWith('d-')) doc[e.id.slice(2)] = v;
}
const said = t => { const s = $('#saved'); if (s) s.textContent = t; };
function touch() { if (!D.me.can.edit) return; dirty = true; said('Saving…'); clearTimeout(timer); timer = setTimeout(save, 700); }
async function flushSave() { if (dirty) { clearTimeout(timer); await save(); } else if (saving) await saving; }
async function save() {
  if (saving) await saving; if (!dirty || !cur) return; dirty = false; const a = cur, {kept, ...body} = doc;
  saving = (async () => { try { const r = await api('save', {q: quarter, id: a.id, doc: body, base: D.vers[a.id] || null}); D.vers[a.id] = r.ver; D.docs[a.id] = r.doc; if (cur === a) { if (r.doc.kept) doc.kept = r.doc.kept; else delete doc.kept; } said('Saved'); } catch (e) { said('Not saved'); dirty = !e.status; flash(e.message, true); } })();
  await saving; saving = null;
}

/* ---------- the opening deck ---------- */
// On the prep page: rep-only talking points per slide, the questions, and the buyer's answers.
function opener() {
  const s = D.focus.story, ro = D.me.can.edit ? '' : 'disabled', talk = dialogue(s, doc.answers);
  return `<section class="sec"><h2>Open with ${esc(s.name || 'the story')} <span>${STORY_MINUTES + FEEDBACK_MINUTES} min, half of it the buyer talking</span></h2><p>Press Present to share the deck. Your talking points stay here, so read them before the call.</p>
  <details class="pts2"><summary>Talking points</summary><ol>${s.slides.map(x => `<li><b>${esc(x.title)}</b>${x.note ? `<p>${esc(x.note).replace(/\n/g, '<br>')}</p>` : ''}</li>`).join('')}</ol></details>
  ${talk.length ? `<h3>What you’ll ask, and what they said</h3><ul class="pts">${talk.map(x => `<li><b>${esc(x.q)}</b>${x.a ? `<br><span class="said">${esc(x.a)}</span>` : x.note && x.note.length < 260 ? `<br>${esc(x.note)}` : ''}</li>`).join('')}</ul>` : ''}
  ${s.questions.length ? `<h3>Ask, then let them talk</h3><ul class="pts">${s.questions.map(x => `<li><b>${esc(x.t)}</b>${x.note ? `<br>${esc(x.note)}` : ''}</li>`).join('')}</ul>` : ''}<label class="f" for="d-feedback">What the buyer said</label><textarea id="d-feedback" ${ro}>${esc(doc.feedback)}</textarea></section>`;
}
const hex = 'M50 3 91 26.5V73.5L50 97 9 73.5V26.5Z';
// One line's shelf: spots that stay all year are filled, spots that change each quarter are holographic foil.
const shelfRow = (name, n) => `<div class="hx"><b>${esc(name)}</b><div role="img" aria-label="${esc(name)}: 8 strains that stay all year and ${n - 8} that change every quarter">${Array.from({length: n}, (_, i) => i < 8 ? `<svg viewBox="0 0 100 100" class="in" style="--i:${i}"><path d="${hex}"/></svg>` : `<span class="foil" style="--i:${i - 8}"><i></i></span>`).join('')}</div></div>`;
// The strain icon: two that stay all year and one that changes each quarter.
const gems = `<span class="gems hx" aria-hidden="true">${[0, 7].map(i => `<svg viewBox="0 0 100 100" class="in" style="--i:${i}"><path d="${hex}"/></svg>`).join('')}<span class="foil" style="--i:1"><i></i></span></span>`;
// A moving picture can name a still one for people who ask their device for less motion.
const still = x => x.still ? `<picture><source media="(prefers-reduced-motion:reduce)" srcset="${esc(pic(x.still))}">` : '';
const pic = n => window.QBR_PIC?.(n) || `/api/qbr/${shared ? 'shared-pic?k=' + shared : 'pic?q=' + quarter}&n=${encodeURIComponent(n)}`;
const TINT = {Sativa: ['#F0463C', '#F0463C'], 'Hybrid-Sativa': ['#F4CF35', '#F0463C'], Hybrid: ['#F4CF35', '#F4CF35'], 'Hybrid-Indica': ['#8A46E8', '#F4CF35'], Indica: ['#8A46E8', '#8A46E8']};
const strain = ([n, k]) => `<li><svg viewBox="0 0 100 100" aria-hidden="true"><path d="M50 3 9 26.5V73.5L50 97Z" fill="${(TINT[k] || TINT.Hybrid)[0]}"/><path d="M50 3 91 26.5V73.5L50 97Z" fill="${(TINT[k] || TINT.Hybrid)[1]}"/><path d="M50 22 74 36V64L50 78 26 64V36Z" fill="#000" fill-opacity=".72"/></svg><b>${esc(n)}</b><em>${esc(k)}</em></li>`;
// A fallback choice stays out of sight until the answer it follows is picked.
const tucked = (i, picked = []) => !!i.after && !picked.includes(i.after) && !picked.includes(i.t);
function slide(s0, a, r) {
  // An item can be meant only for stores that already order enough strains, or only for those that don't.
  const f = focusOf(doc), have = strainCounts(r, f)?.enough ? 'enough' : 'short', s = {...s0, items: (s0.items || []).filter(i => !i.when || i.when === have)}, tag = t => t ? `<span class="tag2">${esc(t)}</span>` : '', head = `${tag(s.tag)}<h2>${esc(s.title)}</h2>${s.body ? `<p>${esc(s.body)}</p>` : ''}`, items = s.items?.length ? `<dl>${s.items.map(i => `<div><dt>${esc(i.t)}</dt>${i.d ? `<dd>${esc(i.d)}</dd>` : ''}</div>`).join('')}</dl>` : '', fine = s.fine ? `<small>${esc(s.fine)}</small>` : '', img = s.img ? `<figure>${still(s)}<img src="${esc(pic(s.img))}" alt="${esc(s.alt)}">${s.still ? '</picture>' : ''}</figure>` : '';
  if (s.kind === 'cover') return `<div class="cv">${img}${tag(s.tag)}<h1>${esc(s.title)}</h1>${s.body ? `<p>${esc(s.body)}</p>` : ''}<span>${esc([a.name, quarterName(quarter)].filter(Boolean).join(' · '))}</span></div>`;
  if (s.kind === 'lineup') return `<div class="lu">${head}<div class="halves">${(s.groups || []).map(g => `<div><h3>${esc(g.name)}<span>${esc(g.when)}</span></h3>${g.img ? `<div class="vs"><img src="${esc(pic(g.img))}" alt="${esc(g.alt)}"><ul>${g.core.map(x => `<li>${esc(x[0])}</li>`).join('')}</ul></div>` : `<h4>Icons, here all year</h4><ul>${g.core.map(strain).join('')}</ul><div class="rtp"><h4>First quarterly strains</h4><ul>${g.rot.map(strain).join('')}</ul></div>`}</div>`).join('')}</div></div>`;
  if (s.kind === 'roadmap' || s.kind === 'duo') return `<div class="${s.kind === 'duo' ? 'du' : 'rm'}">${head}<ol>${s.items.map(i => `<li>${i.gems ? `<figure>${gems}</figure>` : i.img ? `<figure>${still(i)}<img src="${esc(pic(i.img))}" alt="${esc(i.alt)}">${i.still ? '</picture>' : ''}</figure>` : ''}<div>${tag(i.tag)}<h3>${esc(i.t)}</h3><p>${esc(i.d)}</p></div></li>`).join('')}</ol>${fine}</div>`;
  const ro = D.me.can.edit ? '' : 'disabled', box = (k, label) => `<div class="say"><label for="a-${k}">${esc(label)}</label><textarea id="a-${k}" ${ro}>${esc(doc.answers[k] || '')}</textarea></div>`;
  if (s.kind === 'poll') return `<div class="po">${head}<div class="opts ${s.items.some(i => i.img) ? 'pics' : ''}" role="group" aria-label="${esc(s.title)}">${s.items.map((i, n) => { const on = (doc.answers[s.id] || []).includes(i.t); return `<button data-opt="${esc(s.id)}|${n}" class="${i.after ? 'after' : ''} ${tucked(i, doc.answers[s.id]) ? 'hidden' : ''}" aria-pressed="${on}" ${ro}>${i.gems ? gems : i.img ? `${still(i)}<img src="${esc(pic(i.img))}" alt="">${i.still ? '</picture>' : ''}` : ''}<b>${esc(i.t)}</b>${i.d ? `<span>${esc(i.d)}</span>` : ''}</button>`; }).join('')}</div>${s.ask ? box(s.id + '-ask', s.ask) : ''}</div>`;
  if (s.kind === 'open') return `<div class="po">${head}<div class="opens">${s.items.map((i, n) => box(`${s.id}-${n}`, i.t)).join('')}</div></div>`;
  // Strains worth naming: the 12 + 12 hexagons with a name on each, or art in a hexagon, with a foil edge on the ones that change each quarter (tagged "New").
  if (s.kind === 'heroes') return `<div class="he">${head}<ul>${s.items.map((i, n) => {
    const fresh = /^new/i.test(i.tag); if (i.img) return `<li class="${fresh ? 'new' : ''}" style="--i:${n}"><figure><img src="${esc(pic(i.img))}" alt="${esc(i.alt)}"></figure>${tag(i.tag)}<h3>${esc(i.t)}</h3><p>${esc(i.d)}</p></li>`;
    return `<li class="gem hx">${fresh ? `<span class="foil" style="--i:${n}"><i></i></span>` : `<svg viewBox="0 0 100 100" class="in" style="--i:${n * 3.2}" aria-hidden="true"><path d="${hex}"/></svg>`}<h3>${esc(i.t)}</h3>${tag(i.tag)}<p>${esc(i.d)}</p></li>`;
  }).join('')}</ul></div>`;
  // Two sides of a promise: items are grouped by their label.
  if (s.kind === 'pair') return `<div class="pa">${head}<div class="sides">${[...new Set(s.items.map(i => i.tag))].map(g => `<div><h3>${esc(g)}</h3><ul>${s.items.filter(i => i.tag === g).map(i => `<li><b>${esc(i.t)}</b>${i.d ? `<span>${esc(i.d)}</span>` : ''}</li>`).join('')}</ul></div>`).join('')}</div>${fine}</div>`;
  if (s.kind === 'tease') return `<div class="tz">${img}<div>${head}</div></div>`;
  if (s.kind === 'web') return `<div class="wb"><div>${head}${items}</div>${img}</div>`;
  if (s.kind === 'gap') return `<div class="gp"><div class="hx" aria-hidden="true"><div>${[0, 1, 2, 3, 4, 5].map(i => `<svg viewBox="0 0 100 100" class="${i === 3 ? 'gone' : 'in'}" style="--i:${i * 1.4}"><path d="${hex}"/></svg>`).join('')}</div></div>${head}</div>`;
  if (s.kind === 'shelf') return `<div class="sh"><div>${head}</div><div class="rows">${f.grow.lines.map(l => shelfRow(l.replace(/ Cartridge$/, ''), f.grow.shelf || 12)).join('')}</div>${items}</div>`;
  if (s.kind === 'numbers') { const c = strainCounts(r, f); if (!c) return `<div class="tx"><div>${head}${items}${fine}</div></div>`; return `<div class="nm2"><div>${head}</div><div class="big">${c.lines.map(l => `<div><b>${l.n}</b><span>${esc(l.name)} strains${c.per ? ' per store' : ''}<br>ordered in ${quarterName(r.k.last)}</span></div>`).join('')}</div>${items}${fine}</div>`; }
  return `<div class="tx ${s.kind} ${img ? 'im' : ''}"><div>${head}${items}${fine}</div>${img}</div>`;
}
function deck(a) {
  if (cur?.id !== a.id) { cur = a; doc = fresh(a); extra = false; }
  const s = D.focus.story, r = shared ? {k: quartersFor(quarter), last: D.last} : review(numbersOf(a, doc), quarter, focusOf(doc)), ro = D.me.can.edit ? '' : 'disabled';
  document.body.classList.add('decking');
  app.innerHTML = `<style>@page{size:13.333in 7.5in;margin:0}</style><div class="deck"><div class="track" id="track" tabindex="0" aria-label="Presentation">${s.slides.map(x => `<section class="k-${x.kind}">${slide(x, a, r)}</section>`).join('')}
  ${s.questions.length ? `<section class="k-ask"><div class="ak"><h2>We’d love your take</h2><ol>${s.questions.map(x => `<li>${esc(x.t)}</li>`).join('')}</ol><label for="d-feedback">Notes from today</label><textarea id="d-feedback" ${ro}>${esc(doc.feedback)}</textarea></div></section>` : ''}</div>
  <nav aria-label="Slides">${shared ? '' : '<button data-x aria-label="Close the presentation">Close</button>'}<button data-pdf>${shared ? 'Save as PDF' : 'PDF'}</button><div class="dots" aria-hidden="true"></div><button data-p aria-label="Previous slide">Back</button><button data-n class="go">Next</button></nav></div>`;
  const track = $('#track'), all = [...track.children], dots = $('.dots'), nx = $('[data-n]'), pv = $('[data-p]'); let at = 0;
  dots.innerHTML = all.map(() => '<i></i>').join('');
  const mark = () => { [...dots.children].forEach((d, i) => d.classList.toggle('on', i <= at)); pv.disabled = !at; nx.textContent = !shared && at === all.length - 1 ? 'Your numbers' : 'Next'; nx.disabled = !!shared && at === all.length - 1; };
  const go = i => { if (i >= all.length) { if (shared) return; location.hash = link('show', a); return; } at = Math.max(0, i); track.scrollTo({left: at * track.clientWidth, behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth'}); mark(); };
  let idle = 0; track.onscroll = () => { clearTimeout(idle); idle = setTimeout(() => { at = Math.round(track.scrollLeft / track.clientWidth); mark(); }, 90); };
  nx.onclick = () => go(at + 1); pv.onclick = () => go(at - 1); $('[data-pdf]').onclick = () => print(); if (!shared) $('[data-x]').onclick = () => { location.hash = link('q', a); };
  app.querySelectorAll('.deck textarea').forEach(e => { e.oninput = () => { read(e); touch(); }; });
  app.querySelectorAll('[data-opt]').forEach(b => b.onclick = () => {
    const [id, n] = b.dataset.opt.split('|'), q = s.slides.find(x => x.id === id), it = q.items[n], had = doc.answers[id] || [], on = !had.includes(it.t);
    doc.answers[id] = q.one ? (on ? [it.t] : []) : on ? [...had, it.t] : had.filter(x => x !== it.t);
    // A choice can carry a next step: picking it adds the step, changing your mind takes it back out.
    for (const i of q.items) if (i.step) { const at = doc.steps.findIndex(x => x.t === i.step), want = doc.answers[id].includes(i.t); if (want && at < 0) { if (doc.steps.length < MAX_STEPS) doc.steps.unshift({k: 'grow', t: i.step, who: a.rep || D.me.name, due: ''}); else flash(`There are already ${MAX_STEPS} next steps, so this one wasn’t added.`, true); } else if (!want && at >= 0) doc.steps.splice(at, 1); }
    app.querySelectorAll(`[data-opt^="${id}|"]`).forEach((x, i) => { x.setAttribute('aria-pressed', doc.answers[id].includes(q.items[i].t)); x.classList.toggle('hidden', tucked(q.items[i], doc.answers[id])); }); touch();
  });
  deck.keys = e => { if (!document.body.classList.contains('decking') || e.target.tagName === 'TEXTAREA') return; const k = {ArrowRight: 1, PageDown: 1, ' ': 1, ArrowLeft: -1, PageUp: -1}[e.key]; if (e.key === 'Escape' && !shared) location.hash = link('q', a); else if (k && !(e.key === ' ' && e.target.tagName === 'BUTTON')) { e.preventDefault(); go(at + k); } };
  mark(); track.focus({preventScroll: true});
}
addEventListener('keydown', e => deck.keys?.(e));

/* ---------- what the partner sees ---------- */
function show(a) {
  if (cur?.id !== a.id) { cur = a; doc = fresh(a); }
  const f = focusOf(doc), r = review(numbersOf(a, doc), quarter, f), q = quarterName(quarter), L = quarterName(r.k.last), P = quarterName(r.k.prior), last = doc.last.filter(s => s.t), steps = doc.steps.filter(s => s.t), asOf = doc.kept?.asOf || D.asOf;
  const stat = (n, x, fmt) => `<div><b>${fmt(x.now)}</b><span>${n}</span>${x.vsPrior == null ? '' : `<span>${delta(x.vsPrior)} vs ${P}</span>`}</div>`, max = Math.max(r.grow.now, doc.goal || 0, 1), shelf = f.grow.lines.filter(l => doc.shelf[l] != null);
  app.innerHTML = `<div class="pv"><button class="link" data-back>‹ Back to prep</button><h1>${esc(a.name)}</h1><p class="lede">Quarterly business review (QBR) · ${q}</p>
  ${r.last ? `<section class="sec"><h2>${L}${asOf && asOf < bounds(r.k.last).to ? ` <span>through ${day(asOf)}</span>` : ''}</h2><div class="three">${stat('Total purchases', r.rev, usd)}${stat('Full Spec carts', r.grow, num)}${stat('Edibles, units', r.fix, num)}</div>${last.length ? `<h3 style="margin:22px 0 4px;font-size:18px">What we planned</h3><ul class="std">${last.map(s => `<li><span class="${s.r === 'yes' ? 'y' : 'z'}">${s.r === 'yes' ? '✓' : '–'}</span><span>${esc(s.t)}</span><em>${s.r ? RESULT[s.r] : ''}</em></li>`).join('')}</ul>` : ''}</section>` : ''}
  ${doc.goal ? `<section class="sec"><h2>${q}: more Full Spec</h2>${f.grow.say ? `<p>${esc(f.grow.say)}</p>` : ''}<div class="bars"><span>${L}</span><div class="now"><i style="width:${r.grow.now / max * 74}%"></i><b>${num(r.grow.now)}</b></div><span>${q} goal</span><div class="goal"><i style="width:${doc.goal / max * 74}%"></i><b>${num(doc.goal)}</b></div></div>${f.grow.shelf && shelf.length ? `<p>${shelf.map(l => `${esc(l.replace(/ Cartridge$/, ''))}: ${doc.shelf[l]} on the shelf today, ${f.grow.shelf} in the plan`).join('<br>')}</p>` : ''}${shelfPoints(r, f).length ? `<ul class="pts">${shelfPoints(r, f).map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</section>` : ''}
  ${steps.length ? `<section class="sec"><h2>Next steps</h2><ol>${steps.map(s => `<li>${esc(s.t)}<small>${esc([s.who, s.due && 'by ' + day(s.due)].filter(Boolean).join(', '))}</small></li>`).join('')}</ol></section>` : ''}</div>`;
  $('[data-back]').onclick = () => { location.hash = link('q', a); };
}

/* ---------- quarter focus (Managers and Admins) ---------- */
function focusView() {
  cur = null; const f = D.focus, names = {grow: 'Most of the meeting', fix: 'Second', next: 'Third'};
  app.innerHTML = `<h1>${quarterName(quarter)} focus</h1><p class="lede">What every QBR this quarter talks about. Set it once; reps see it on every account.</p><p class="actions"><label class="btn">Load from a file<input type="file" id="ff" accept=".json,application/json" class="hidden"></label></p>
  <form id="fm">${PARTS.map(p => `<section class="sec"><h2>${names[p]}</h2><div class="form2"><div class="two"><div><label class="f" for="${p}-title">Title</label><input type="text" id="${p}-title" value="${esc(f[p].title)}"></div><div><label class="f" for="${p}-share">Share, %</label><input type="number" id="${p}-share" value="${f[p].share}"></div></div>
  <div><label class="f" for="${p}-say">What to say${p === 'grow' ? ' (partners see this too)' : ''}</label><textarea id="${p}-say">${esc(f[p].say)}</textarea></div>${p === 'next' ? '' : `<div><label class="f" for="${p}-lines">Product lines, one per line, named as in Cultivera</label><textarea id="${p}-lines">${esc(f[p].lines.join('\n'))}</textarea></div>`}${p === 'grow' ? `<div><label class="f" for="grow-shelf">Shelf target per line (0 to hide)</label><input type="number" id="grow-shelf" value="${f.grow.shelf || 0}"></div>` : ''}<div><label class="f" for="${p}-asks">Suggested next steps, one per line, up to 5</label><textarea id="${p}-asks">${esc(f[p].asks.join('\n'))}</textarea></div></div></section>`).join('')}
  <section class="sec"><h2>VMI and notes</h2><div class="form2"><div><label class="f" for="vmi-say">What to say about VMI</label><textarea id="vmi-say">${esc(f.vmi.say)}</textarea></div><div><label class="f" for="f-note">Internal reminder (never shown to partners)</label><textarea id="f-note">${esc(f.note)}</textarea></div></div></section><p class="meta">Opening deck: ${f.story ? `${f.story.slides.length} slides and ${f.story.questions.length} questions. Change it by loading a new file.` : 'none yet. It comes with the focus file.'}</p><p class="actions"><button class="btn pri">Save focus</button></p></form>`;
  const val = id => $('#' + id)?.value ?? '', lines = id => val(id).split('\n').map(s => s.trim()).filter(Boolean);
  const send = async focus => { try { await api('focus', {q: quarter, focus}); await load(quarter); flash('Focus saved.'); focusView(); } catch (e) { flash(e.message, true); } };
  $('#fm').onsubmit = e => { e.preventDefault(); send({...Object.fromEntries(PARTS.map(p => [p, {title: val(p + '-title'), share: Number(val(p + '-share')), say: val(p + '-say'), lines: lines(p + '-lines'), asks: lines(p + '-asks'), ...(p === 'grow' ? {shelf: Number(val('grow-shelf'))} : {})}])), vmi: {say: val('vmi-say')}, note: val('f-note'), story: f.story || null}); };
  $('#ff').onchange = async e => { try { await send(JSON.parse(await e.target.files[0].text())); } catch { flash('That file can’t be read.', true); } };
}
function help() {
  cur = null; app.innerHTML = `<h1>How to run a QBR</h1><section class="sec"><h2>Before <span>5 min</span></h2><p>Open the account. Sales numbers are already filled in. Check the cart goal, type in how many Elite and Cadet strains are on the shelf now, and tap up to five next steps.</p></section><section class="sec"><h2>During <span>25 to 30 min</span></h2><p>Press Present. The opening deck takes about 10 minutes, with questions built in: tap the buyer’s answers as they talk. The last button goes to their numbers. None of these screens show internal notes. If the buyer is short on time, stop there and agree the next steps.</p></section><section class="sec"><h2>After <span>2 min</span></h2><p>Press Copy recap, paste it into your follow-up email, and set the status to Done. The numbers lock, and your next steps come back next quarter as “What we planned.”</p></section>`;
}
start();
