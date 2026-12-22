// Sungrown customer service board (/support/team/). Talks to /api/support/*; sign-in is the shared staff session.
import {readSheetFile} from '/returns/sheet-reader.js';
import {renderReturn} from '/support/team/return-panel.js';
import {api as rapi, setStaff} from '/returns/shared.js';
const RETURN_ROLES = ['owner', 'rep', 'finance', 'lead', 'fulfillment', 'manager'];
const $ = s => document.querySelector(s);
const app = $('#app'), tabs = $('#tabs'), who = $('#who'), notice = $('#notice');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const STAGES = [['new', 'New tickets'], ['progress', 'In progress'], ['resolved', 'Resolved']];
const FAMILIES = ['Returns', 'Delivery', 'Product', 'Accounting', 'Order', 'Sales', 'Marketing', 'Other'];
const PRIORITIES = ['Super-High', 'High', 'Medium', 'Low'];
const COLORS = ['#F9AAEF', '#9EE7E3', '#F1BD6C', '#B3DF97', '#C7B8F5', '#F8DF72', '#9BC4F2', '#F6A89E'];
const today = () => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles'}).format(new Date());
const shortDay = iso => iso ? new Date(iso.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: iso.slice(0, 4) === today().slice(0, 4) ? undefined : 'numeric', timeZone: 'UTC'}) : '';
const when = iso => iso ? new Date(iso).toLocaleString('en-US', {timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) : '';
const initials = n => String(n || '?').replace(/·.*/, '').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
const color = e => COLORS[[...String(e || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const avatar = p => p ? `<span class="av" style="background:${color(p.email)}" title="${esc(p.name)}">${esc(initials(p.name))}</span>` : '<span class="av none" title="No owner yet">+</span>';
let me = null, cfg = {}, data = null, fam = 'All', term = '', sel = null, tab = 'board', detail = null;

async function api(path, body) {
  const init = {credentials: 'same-origin', headers: {}};
  if (body !== undefined) { init.method = 'POST'; init.headers['content-type'] = 'application/json'; init.headers['x-csrf-token'] = me?.csrf || ''; init.body = JSON.stringify(body); }
  const r = await fetch('/api/support/' + path, init); let d = {}; try { d = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(d.error || 'Request failed.'), {status: r.status});
  return d;
}
function flash(msg, err = false) { notice.textContent = msg; notice.classList.toggle('err', err); notice.classList.remove('hidden'); clearTimeout(flash.t); flash.t = setTimeout(() => notice.classList.add('hidden'), err ? 7000 : 3000); }
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { flash(e.message, true); if (e.status === 401) start(); } };

/* ---------- sign-in ---------- */
async function start() {
  try { cfg = await api('config'); } catch { cfg = {}; }
  $('#mode').textContent = cfg.mode === 'preview' ? 'Preview · fictional data' : 'Live';
  try { me = (await api('me')).staff; } catch (e) { me = null; return signin(e.status === 403 ? e.message : ''); }
  who.innerHTML = `<span>${esc(me.name)}${me.viewOnly ? ' · view only' : ''}</span><button id="out">Sign out</button>`;
  $('#out').onclick = guard(async () => { await fetch('/api/returns/logout', {method: 'POST', headers: {'x-csrf-token': me.csrf}, credentials: 'same-origin'}); me = null; start(); });
  $('#import-link').classList.toggle('hidden', !me.lead);
  $('#settings-link').classList.toggle('hidden', !me.lead);
  $('#credits-link').classList.toggle('hidden', !me.roles.some(r => RETURN_ROLES.includes(r)));
  $('#assisted-link').classList.toggle('hidden', !me.roles.some(r => ['rep', 'owner', 'lead'].includes(r)));
  setStaff({...me, role: me.roles[0]});
  await hashRoute();
}
function signin(msg) {
  tabs.innerHTML = ''; who.innerHTML = '';
  app.innerHTML = `<div class="signin"><h2>Customer Service</h2><p class="meta" style="font-size:15px">Every store issue in one place: returns, deliveries, labels, billing and anything else. Sign in with your Sungrown Google account.</p>
   ${msg ? `<p class="warnbox">${esc(msg)}</p>` : ''}
   ${cfg.google ? `<p style="margin-top:20px"><a class="btn or" href="/api/returns/auth/google?next=%2Fsupport%2Fteam%2F">Sign in with Google</a></p>` : ''}
   ${cfg.mode === 'preview' ? `<p class="meta" style="margin-top:24px">Preview: fictional data only. Sign in as</p><div class="filters">${[['lead', 'Admin'], ['fulfillment', 'Fulfillment'], ['finance', 'Finance'], ['owner', 'Returns owner'], ['rep', 'Sales rep'], ['marketing', 'Marketing (view only)']].map(([r, l]) => `<button class="btn" data-demo="${r}@demo.example">${l}</button>`).join('')}</div>` : ''}</div>`;
  app.querySelectorAll('[data-demo]').forEach(b => b.onclick = guard(async () => {
    const r = await fetch('/api/returns/demo-login', {method: 'POST', credentials: 'same-origin', headers: {'content-type': 'application/json'}, body: JSON.stringify({email: b.dataset.demo})});
    const d = await r.json(); if (!r.ok) throw Error(d.error || 'Sign-in failed.'); me = d.staff; await api('demo-seed', {}); start();
  }));
}

/* ---------- routing ---------- */
const TABS = [['board', 'Board'], ['mine', 'My tickets'], ['credits', 'Payments ledger'], ['archive', 'Archive'], ['dashboard', 'Dashboard']];
window.addEventListener('hashchange', () => { if (me) hashRoute(); });
// #return/<claim id> comes from old workspace links and return emails: open that return's ticket.
async function hashRoute() {
  const [t, arg] = location.hash.slice(1).split('/');
  if (t === 'return' && arg) { try { sel = (await api('by-source/return/' + encodeURIComponent(arg))).id; } catch (e) { flash(e.message, true); } history.replaceState(null, '', '#board'); tab = 'board'; return route(); }
  tab = t || 'board'; route();
}
async function route() {
  const list = [...TABS.filter(([k]) => k !== 'credits' || me.roles.some(r => RETURN_ROLES.includes(r))), ...me.lead ? [['import', 'Import from Asana']] : []];
  if (!list.some(([k]) => k === tab)) tab = 'board';
  tabs.innerHTML = list.map(([k, l]) => `<a href="#${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('');
  document.querySelectorAll('.side-link[data-tab]').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
  if (tab === 'board' || tab === 'mine') return board();
  if (tab === 'archive') return archive();
  if (tab === 'credits') return credits();
  if (tab === 'dashboard') return dashboard();
  if (tab === 'import') return importer();
}

/* ---------- board ---------- */
const mayMove = c => !me.viewOnly && (me.manager || !c.owner || c.owner.email === me.email);
function cardHtml(c) {
  const due = c.due && c.stage !== 'resolved' ? (c.due <= today() ? 'due-today' : c.due <= new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10) ? 'due-soon' : '') : '';
  const dueTxt = c.stage === 'resolved' ? (c.closed ? 'Done ' + shortDay(c.closed) : 'Done') : c.due ? (c.due === today() ? 'Today' : shortDay(c.due)) : '';
  return `<button class="card${c.id === sel ? ' sel' : ''}" data-id="${c.id}" draggable="${mayMove(c)}">
    <span class="t"><span class="chk${c.stage === 'resolved' ? ' done' : ''}" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M5 12l5 5 9-10"/></svg></span><span>${esc(c.title)}</span></span>
    <span class="tags">${c.priority && c.priority !== 'Medium' ? `<span class="tag p-${esc(c.priority)}">${esc(c.priority)}</span>` : ''}<span class="tag f-${esc(c.family)}">${esc(c.family)}</span>${c.source === 'asana' ? '<span class="tag t-asana">Asana</span>' : ''}${c.source === 'request' ? '<span class="tag">From support page</span>' : c.source === 'return' ? `<span class="tag">${esc(c.returnStatus || 'Return')}</span>` : ''}</span>
    <span class="foot">${avatar(c.owner)}<span class="${due}">${esc(dueTxt)}</span><span class="cnt">${c.suggestions ? `<span title="Suggested next steps">↳ ${c.suggestions}</span>` : ''}<span title="Comments"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg> ${c.comments}</span></span></span>
  </button>`;
}
async function loadBoard() { data = await api('board'); const mine = data.cards.filter(c => c.owner?.email === me.email && c.stage !== 'resolved').length; $('#mine-n').textContent = mine || ''; }
async function board(reload = true) {
  if (reload || !data) { app.innerHTML = '<p class="meta pad">Loading…</p>'; await loadBoard(); }
  const t = term.toLowerCase();
  const shown = data.cards.filter(c => (fam === 'All' || c.family === fam) && (tab !== 'mine' || c.owner?.email === me.email) && (!t || (c.title + ' ' + c.store + ' ' + c.ref + ' ' + c.order).toLowerCase().includes(t)));
  app.innerHTML = `<div class="toolbar">
      <div class="filters">${me.viewOnly ? '' : '<button class="btn pri" id="add">+ Add ticket</button>'}<input class="search" id="q" placeholder="Search store, order, CS-1234" value="${esc(term)}" aria-label="Search tickets"></div>
      <div class="filters"><span class="meta">Filter</span>${['All', ...FAMILIES].map(f => `<button class="pill${f === fam ? ' on' : ''}" data-fam="${f}">${f}</button>`).join('')}</div>
    </div>
    <div class="work"><div class="board"><div class="cols">${STAGES.map(([k, l]) => { const cs = shown.filter(c => c.stage === k); return `<section class="col" data-stage="${k}"><div class="col-head"><h2>${l}</h2><span class="n">${cs.length}</span></div><div class="cards">${cs.map(cardHtml).join('')}${k === 'new' && !me.viewOnly ? '<button class="add-row" id="add2">+ Add ticket</button>' : ''}${k === 'resolved' && data.archived ? `<a class="add-row" href="#archive" style="text-decoration:none">${data.archived.toLocaleString()} older resolved tickets in the Archive</a>` : ''}</div></section>`; }).join('')}</div></div>
    <aside class="pane" id="pane" aria-label="Ticket details">${sel ? '<p class="meta pad">Loading…</p>' : '<p class="meta pad">Pick a ticket to see its details, comments and history.</p>'}</aside></div>`;
  app.querySelectorAll('[data-fam]').forEach(b => b.onclick = () => { fam = b.dataset.fam; board(false); });
  const q = $('#q'); q.oninput = () => { term = q.value; clearTimeout(q.t); q.t = setTimeout(() => { board(false); const n = $('#q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
  ['#add', '#add2'].forEach(id => { const b = $(id); if (b) b.onclick = newTicket; });
  app.querySelectorAll('.card').forEach(el => {
    el.onclick = () => { sel = el.dataset.id; app.querySelectorAll('.card').forEach(x => x.classList.toggle('sel', x === el)); openPane(sel); };
    el.ondragstart = e => { e.dataTransfer.setData('text/plain', el.dataset.id); };
  });
  app.querySelectorAll('.col').forEach(col => {
    col.ondragover = e => { e.preventDefault(); col.classList.add('drop'); };
    col.ondragleave = () => col.classList.remove('drop');
    col.ondrop = guard(async e => { e.preventDefault(); col.classList.remove('drop'); const id = e.dataTransfer.getData('text/plain'); const c = data.cards.find(x => x.id === id); if (!c || c.stage === col.dataset.stage) return; await api(`tickets/${id}/move`, {stage: col.dataset.stage}); flash(`Moved to ${STAGES.find(s => s[0] === col.dataset.stage)[1]}`); sel = id; await board(); });
  });
  if (sel) openPane(sel);
}

/* ---------- ticket pane ---------- */
async function openPane(id, host = '#pane') {
  const pane = $(host); if (!pane) return;
  try { detail = await api('tickets/' + id); } catch (e) { pane.innerHTML = `<p class="meta pad">${esc(e.message)}</p>`; return; }
  const {ticket: t, events, history, storeTotal, canMove} = detail;
  const next = t.stage === 'new' ? 'progress' : t.stage === 'progress' ? 'resolved' : 'progress';
  const people = data?.people || [];
  const isReturn = t.source === 'return';
  const ed = canMove && !me.viewOnly, edMove = ed && !isReturn, edOwner = ed && !isReturn;
  const sugs = events.filter(e => e.kind === 'suggestion');
  const talk = events.filter(e => e.kind === 'comment');
  const sys = events.filter(e => !['comment', 'suggestion'].includes(e.kind));
  pane.innerHTML = `<div class="pane-bar">
      ${isReturn ? '<span class="meta">Moves on its own as the return is worked below</span>' : edMove ? `<button class="btn" id="mv"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>${t.stage === 'resolved' ? 'Reopen' : 'Move to ' + STAGES.find(s => s[0] === next)[1]}</button>` : `<span class="meta">${t.owner ? 'Only ' + esc(t.owner.name) + ' or a manager can move this ticket' : 'View only'}</span>`}
      <span class="ref">${t.source === 'asana' ? '<span class="tag t-asana">Asana</span> ' : ''}${esc(t.ref)}</span></div>
    <div class="pane-body"><h2>${esc(t.title)}</h2>
      <div class="fields">
        <span>Owner</span><span>${edOwner ? `<select id="own"><option value="">No owner yet</option>${people.map(p => `<option value="${esc(p.email)}"${t.owner?.email === p.email ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}${t.owner && !people.some(p => p.email === t.owner.email) ? `<option value="${esc(t.owner.email)}" selected>${esc(t.owner.name)}</option>` : ''}</select>` : `<span style="display:inline-flex;gap:8px;align-items:center">${avatar(t.owner)}${esc(t.owner?.name || 'No owner yet')}</span>`}</span>
        <span>Due date</span><span>${ed ? `<input type="date" id="due" value="${esc(t.due || '')}">` : esc(shortDay(t.due) || '—')}</span>
        <span>Stage</span><span>Customer Service · ${esc(STAGES.find(s => s[0] === t.stage)[1])}${t.closed ? ' · ' + esc(shortDay(t.closed)) : ''}</span>
        <span>Priority</span><span>${ed ? `<select id="pri">${PRIORITIES.map(p => `<option${p === t.priority ? ' selected' : ''}>${p}</option>`).join('')}</select>` : `<span class="tag p-${esc(t.priority)}">${esc(t.priority)}</span>`}</span>
        <span>Issue type</span><span>${ed ? `<select id="fam">${FAMILIES.map(f => `<option${f === t.family ? ' selected' : ''}>${f}</option>`).join('')}</select>` : `<span class="tag f-${esc(t.family)}">${esc(t.family)}</span>`} ${t.type && t.type !== t.family ? `<span class="meta">${esc(t.type)}</span>` : ''}</span>
        <span>Store</span><span>${esc(t.store || t.storeText || '—')}${t.rep ? ` <span class="meta">· rep ${esc(t.rep)}</span>` : ''}${!t.store && ed && data?.stores?.length ? `<br><input list="st-list" id="st" placeholder="Match to a store"><datalist id="st-list">${data.stores.map(s => `<option value="${esc(s.name)}">`).join('')}</datalist>` : ''}</span>
        <span>Order</span><span>${esc(t.order || '—')}</span>
      </div>
      ${t.contact?.email ? `<div class="email-box"><b>From the support page</b><br>${esc(t.contact.name)} · <a href="mailto:${esc(t.contact.email)}">${esc(t.contact.email)}</a></div>` : ''}
      ${isReturn ? '<div class="sec"><h3>Return</h3><div id="rp-host" class="rp-host"><p class="meta">Loading the return…</p></div></div>' : ''}
      ${me.lead && t.source === 'request' && /talk with their rep|180-day/.test(t.type || '') ? '<div class="email-box"><b>Asking for a longer return window?</b><br>Approving sets this store to 180 days on the returns page. <button class="btn sm" id="win180">Approve 180-day window</button></div>' : ''}
      <div class="sec"><h3>${isReturn ? 'Notes' : 'Description'}</h3><div class="desc">${ed && !isReturn ? `<label class="meta" for="iss">Issue</label><textarea id="iss">${esc(t.issue || '')}</textarea><label class="meta" for="res">Resolution</label><textarea id="res">${esc(t.resolution || '')}</textarea><button class="btn sm" id="save-desc">Save</button>` : `<b>Issue:</b> ${esc(t.issue || '—')}\n\n<b>Resolution:</b> ${esc(t.resolution || '—')}`}${t.notes && t.notes !== t.issue ? `<details style="margin-top:8px"><summary class="meta">Original Asana notes</summary>${esc(t.notes)}</details>` : ''}</div></div>
      <div class="sec"><h3>Suggested next steps</h3>${sugs.map(s => `<div class="sug${s.data?.state !== 'open' ? ' done' : ''}"><span class="chk${s.data?.state === 'accepted' ? ' done' : ''}" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M5 12l5 5 9-10"/></svg></span><div style="flex:1">${esc(s.text)}<div class="who">${esc(s.who)} · ${esc(when(s.at))}${s.data?.state !== 'open' ? ' · ' + esc(s.data.state) : ''}</div></div>${ed && s.data?.state === 'open' ? `<span class="filters"><button class="btn sm pri" data-acc="${s.id}">Accept</button><button class="btn sm" data-dis="${s.id}">Dismiss</button></span>` : ''}</div>`).join('') || '<p class="meta">None yet.</p>'}
        <input class="inline-in" id="sug" placeholder="+ Suggest a next step and press Enter" aria-label="Suggest a next step"></div>
      ${history.length ? `<div class="sec hist"><h3>This store's history <span class="meta">(${storeTotal} tickets)</span></h3>${history.map(h => `<a href="#" data-open="${h.id}"><span class="tag f-${esc(h.family)}">${esc(h.family)}</span> ${esc(h.title)} <span class="meta">· ${esc(shortDay(h.created))}</span></a>`).join('')}</div>` : ''}
      <div class="sec"><h3>Comments</h3>${talk.map(e => `<div class="ev"><span class="av" style="background:${color(e.who)}">${esc(initials(e.who))}</span><div><b>${esc(e.who)}</b> <span class="meta">${esc(when(e.at))}</span><br>${esc(e.text)}</div></div>`).join('')}
        ${sys.map(e => `<div class="ev sys">${esc(e.text)} · ${esc(when(e.at))}</div>`).join('')}
        <textarea class="comment-box" id="cm" placeholder="Add a comment" aria-label="Add a comment"></textarea><div style="margin-top:8px"><button class="btn sm pri" id="send-cm">Comment</button></div></div>
      ${me.lead ? `<div class="sec danger"><h3>Delete ticket</h3><p class="meta">For test or mistaken tickets. ${isReturn ? 'This also deletes the return, so it leaves the payments ledger and reports. Returns with a recorded payment or credit can’t be deleted.' : t.source === 'request' ? 'This also deletes the support-page request.' : 'It won’t come back on the next Asana import.'} Admins only.</p><button class="btn sm" id="del">Delete ${esc(t.ref)}</button></div>` : ''}
    </div>`;
  const reload = async msg => { if (msg) flash(msg); if (tab === 'board' || tab === 'mine') { await loadBoard(); await board(false); } else openPane(id, host); };
  const edit = async (patch, msg) => { await api(`tickets/${t.id}/edit`, {...patch, version: t.updated}); await reload(msg); };
  if (isReturn) renderReturn($('#rp-host'), t.sourceId, me, async msg => { await reload(msg); });
  if ($('#win180')) $('#win180').onclick = guard(async () => { const list = (await rapi('admin/rep-requests')).requests; const r = list.find(x => x.id === t.sourceId); if (!r) throw Error('Request not found.'); await rapi('admin/rep-requests/' + r.id, {action: 'approve', version: r.version}); await api(`tickets/${t.id}/comment`, {text: '180-day return window approved.'}); await reload('180-day window approved for this store'); });
  if ($('#mv')) $('#mv').onclick = guard(async () => { await api(`tickets/${t.id}/move`, {stage: t.stage === 'resolved' ? 'progress' : next, version: t.updated}); await reload('Moved'); });
  if ($('#own')) $('#own').onchange = guard(async e => { if (!e.target.value) return; await api(`tickets/${t.id}/owner`, {email: e.target.value, version: t.updated}); await reload('Owner updated'); });
  if ($('#due')) $('#due').onchange = guard(e => edit({due: e.target.value}, 'Due date saved'));
  if ($('#pri')) $('#pri').onchange = guard(e => edit({priority: e.target.value}, 'Priority saved'));
  if ($('#fam')) $('#fam').onchange = guard(e => edit({family: e.target.value}, 'Issue type saved'));
  if ($('#st')) $('#st').onchange = guard(e => { const s = data.stores.find(x => x.name === e.target.value); if (s) return edit({storeKey: s.key}, 'Store matched'); });
  if ($('#save-desc')) $('#save-desc').onclick = guard(() => edit({issue: $('#iss').value, resolution: $('#res').value}, 'Saved'));
  pane.querySelectorAll('[data-acc],[data-dis]').forEach(b => b.onclick = guard(async () => { await api(`tickets/${t.id}/decide`, {eventId: b.dataset.acc || b.dataset.dis, accept: !!b.dataset.acc, version: t.updated}); await reload(b.dataset.acc ? 'Added to the resolution' : 'Dismissed'); }));
  pane.querySelectorAll('[data-open]').forEach(a => a.onclick = e => { e.preventDefault(); sel = a.dataset.open; openPane(sel, host); });
  $('#sug').onkeydown = guard(async e => { if (e.key !== 'Enter' || !e.target.value.trim()) return; await api(`tickets/${t.id}/suggest`, {text: e.target.value}); await reload('Suggestion added. The owner will see it.'); });
  if ($('#del')) $('#del').onclick = guard(async () => { const b = $('#del'); if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Click again to delete ' + t.ref + ' permanently'; b.classList.add('pri'); return; } await api(`tickets/${t.id}/delete`, {confirm: t.ref}); sel = null; pane.innerHTML = '<p class="meta pad">Ticket deleted.</p>'; flash(t.ref + ' deleted'); if (tab === 'board' || tab === 'mine') { await loadBoard(); await board(false); } });
  $('#send-cm').onclick = guard(async () => { const v = $('#cm').value.trim(); if (!v) return; await api(`tickets/${t.id}/comment`, {text: v}); await reload('Comment added'); });
}

/* ---------- new ticket ---------- */
function newTicket() {
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<form><h2 style="font-size:20px">New ticket</h2>
    <label for="n-title">Title</label><input id="n-title" required placeholder="Store · order 55870 · 2 cases short">
    <div class="two"><div><label for="n-store">Store</label><input id="n-store" list="n-stores" placeholder="Start typing"><datalist id="n-stores">${(data.stores || []).map(s => `<option value="${esc(s.name)}">`).join('')}</datalist></div><div><label for="n-order">Order number</label><input id="n-order"></div></div>
    <div class="two"><div><label for="n-fam">Issue type</label><select id="n-fam">${FAMILIES.map(f => `<option>${f}</option>`).join('')}</select></div><div><label for="n-pri">Priority</label><select id="n-pri">${PRIORITIES.map(p => `<option${p === 'Medium' ? ' selected' : ''}>${p}</option>`).join('')}</select></div></div>
    <div class="two"><div><label for="n-own">Owner</label><select id="n-own">${(data.people || []).map(p => `<option value="${esc(p.email)}"${p.email === me.email ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}${(data.people || []).some(p => p.email === me.email) ? '' : `<option value="${esc(me.email)}" selected>${esc(me.name)}</option>`}</select></div><div><label for="n-due">Due date</label><input id="n-due" type="date"></div></div>
    <label for="n-issue">What's going on?</label><textarea id="n-issue" rows="4"></textarea>
    <div class="filters" style="justify-content:flex-end"><button type="button" class="btn" id="n-x">Cancel</button><button class="btn pri">Create ticket</button></div></form>`;
  document.body.appendChild(m); $('#n-title').focus();
  const close = () => m.remove(); $('#n-x').onclick = close; m.onclick = e => { if (e.target === m) close(); };
  m.querySelector('form').onsubmit = guard(async e => {
    e.preventDefault(); const st = (data.stores || []).find(s => s.name === $('#n-store').value); const own = $('#n-own');
    const r = await api('tickets', {title: $('#n-title').value, store: $('#n-store').value, storeKey: st?.key || '', order: $('#n-order').value, family: $('#n-fam').value, priority: $('#n-pri').value, ownerEmail: own.value, ownerName: own.selectedOptions[0]?.textContent || '', due: $('#n-due').value, issue: $('#n-issue').value});
    close(); sel = r.id; flash('Ticket created'); await board();
  });
}

/* ---------- archive ---------- */
async function archive() {
  if (!data) await loadBoard();
  app.innerHTML = `<div class="work"><div class="page" style="flex:999 1 560px"><h2>Archive</h2><p class="meta">Every resolved ticket, including the old Asana log. Search by store, order number, product or words in the notes.</p>
    <div class="filters" style="margin-top:12px"><input class="search" id="aq" placeholder="Search the archive" style="width:280px"><select id="af" class="pill"><option value="">All issue types</option>${FAMILIES.map(f => `<option>${f}</option>`).join('')}</select></div><div id="ares"><p class="meta">Loading…</p></div></div>
    <aside class="pane" id="apane"><p class="meta pad">Pick a ticket to see it.</p></aside></div>`;
  const run = guard(async () => { const r = await api(`archive?q=${encodeURIComponent($('#aq').value)}&family=${encodeURIComponent($('#af').value)}`);
    $('#ares').innerHTML = r.cards.length ? `<table class="table"><thead><tr><th>Ticket</th><th>Store</th><th>Type</th><th>Closed</th><th>Owner</th></tr></thead><tbody>${r.cards.map(c => `<tr class="click" data-id="${c.id}"><td>${c.source === 'asana' ? '<span class="tag t-asana">Asana</span> ' : ''}${esc(c.title)} <span class="meta">${esc(c.ref)}</span></td><td>${esc(c.store)}</td><td><span class="tag f-${esc(c.family)}">${esc(c.family)}</span></td><td>${esc(shortDay(c.closed || c.created))}</td><td>${esc(c.owner?.name || '')}</td></tr>`).join('')}</tbody></table>${r.cards.length === 200 ? '<p class="meta">Showing the newest 200. Search to narrow it down.</p>' : ''}` : '<p class="meta" style="margin-top:12px">Nothing matches.</p>';
    app.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => openPane(tr.dataset.id, '#apane')); });
  $('#aq').oninput = () => { clearTimeout(run.t); run.t = setTimeout(run, 300); }; $('#af').onchange = run; run();
}

/* ---------- credits ledger (Finance, Sales, Returns, leadership) ---------- */
let ledgerFilter = 'pending', ledgerMethod = 'all';
async function credits() {
  app.innerHTML = `<div class="work"><div class="page" style="flex:999 1 560px"><h2>Payments ledger</h2><p class="meta">Every approved return from the moment a check or credit is requested until it's sent or used. <span class="dot d-red"></span> past its target or an unused credit due as a check · <span class="dot d-yellow"></span> pending · <span class="dot d-green"></span> sent or applied. Sales reps can see this too, so they know which stores have credits coming.</p><div id="cres"><p class="meta">Loading…</p></div></div><aside class="pane" id="cpane"><p class="meta pad">Pick a row to open its return.</p></aside></div>`;
  const [{rows: all, checkDays}, rcfg] = await Promise.all([rapi('admin/credits'), rapi('config')]);
  const fmt = n => '$' + (Number(n || 0) / 100).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const sum = l => l.reduce((n, c) => n + (c.cents || 0), 0);
  const byMethod = l => ledgerMethod === 'all' ? l : l.filter(r => r.method === ledgerMethod);
  const draw = () => {
    const rows = byMethod(all), pending = rows.filter(r => r.color !== 'green'), late = rows.filter(r => r.color === 'red');
    const groups = {pending: ['Pending', pending], late: ['Past target or due', late], done: ['Sent or applied', rows.filter(r => r.color === 'green')], all: ['All', rows]};
    const list = groups[ledgerFilter][1];
    $('#cres').innerHTML = `${rcfg.credits ? '' : '<p class="warnbox"><b>Store credits are off for now.</b> Approved returns are paid by check until the controller approves credits.</p>'}<div class="stats" style="margin-top:0"><div class="stat"><span class="meta">Checks pending</span><br><b class="big">${fmt(sum(byMethod(all).filter(r => r.method === 'check' && r.color !== 'green')))}</b><br><span class="meta">${all.filter(r => r.method === 'check' && r.color !== 'green').length} returns</span></div><div class="stat"><span class="meta">Credits pending (owed to stores)</span><br><b class="big">${fmt(sum(all.filter(r => r.method === 'credit' && r.color !== 'green')))}</b><br><span class="meta">${all.filter(r => r.method === 'credit' && r.color !== 'green').length} returns</span></div><div class="stat"><span class="meta">Past target, or credit unused ${checkDays}+ days</span><br><b class="big">${fmt(sum(all.filter(r => r.color === 'red')))}</b><br><span class="meta">${all.filter(r => r.color === 'red').length} returns</span></div></div>
      <div class="toolbar" style="padding:16px 0 0"><div class="filters">${Object.entries(groups).map(([k, [l, g]]) => `<button class="pill${k === ledgerFilter ? ' on' : ''}" data-lf="${k}">${l} (${g.length})</button>`).join('')}<span class="meta" style="margin:0 6px">·</span>${[['all', 'Checks and credits'], ['check', 'Checks'], ['credit', 'Credits']].map(([k, l]) => `<button class="pill${k === ledgerMethod ? ' on' : ''}" data-lm="${k}">${l}</button>`).join('')}</div><a class="btn" href="/api/returns/admin/credits?format=csv" download>Export for accounting (.csv)</a></div>
      <table class="table"><thead><tr><th></th><th>Store</th><th>Return</th><th>Check or credit</th><th>Amount</th><th>Status</th><th>Approved</th><th>Requested</th><th>Invoice #</th><th>Check # / order</th><th>Sent / applied</th><th>Rep</th></tr></thead><tbody>${list.map(c => `<tr class="click" data-claim="${esc(c.id)}"><td><span class="dot d-${c.color}" title="${esc(c.status)}"></span></td><td>${esc(c.store)}</td><td>${esc(c.ref)}<br><span class="meta">${esc(c.lane)}</span></td><td>${c.method === 'credit' ? 'Credit' : 'Check'}</td><td>${fmt(c.cents)}</td><td>${esc(c.status)}${c.checkDueOn && c.color !== 'green' ? `<br><span class="meta">check due ${esc(shortDay(c.checkDueOn))}</span>` : ''}</td><td>${esc(shortDay(c.approvedOn) || '—')}</td><td>${esc(shortDay(c.requestedOn) || '—')}</td><td>${esc(c.invoice || '—')}</td><td>${c.appliedOrder ? esc(c.appliedOrder) : c.checkNumber ? esc(c.checkNumber) : '—'}</td><td>${esc(shortDay(c.appliedOn || c.checkOn) || '—')}</td><td>${esc(c.rep || '—')}</td></tr>`).join('') || '<tr><td colspan="12">Nothing here.</td></tr>'}</tbody></table>`;
    app.querySelectorAll('[data-lf]').forEach(b => b.onclick = () => { ledgerFilter = b.dataset.lf; draw(); });
    app.querySelectorAll('[data-lm]').forEach(b => b.onclick = () => { ledgerMethod = b.dataset.lm; draw(); });
    app.querySelectorAll('tr[data-claim]').forEach(tr => tr.onclick = guard(async () => { const {id} = await api('by-source/return/' + encodeURIComponent(tr.dataset.claim)); openPane(id, '#cpane'); }));
  };
  draw();
}

/* ---------- dashboard ---------- */
async function dashboard() {
  app.innerHTML = '<p class="meta pad">Loading…</p>'; const s = await api('stats');
  const max = a => Math.max(1, ...a.map(x => x.n));
  const bars = (rows, keyName, m) => rows.map(r => `<div class="bar"><span>${esc(r[keyName] || '—')}</span><i style="width:${Math.max(4, Math.round(150 * r.n / m))}px;flex:none"></i><b>${r.n}</b>${r.open ? `<span class="meta">${r.open} open</span>` : ''}</div>`).join('');
  app.innerHTML = `<div class="page"><h2>Dashboard</h2><p class="meta">All tickets, including the imported Asana history.</p><div class="stats">
    <div class="stat"><span class="meta">Average days to close (last 90 days)</span><br><b class="big">${s.avgDaysToClose ?? '—'}</b></div>
    <div class="stat"><h3>By issue type</h3>${bars(s.byFamily, 'family', max(s.byFamily))}</div>
    <div class="stat"><h3>Tickets per month</h3>${bars(s.byMonth.map(m => ({...m, month: new Date(m.month + '-15T12:00:00Z').toLocaleDateString('en-US', {month: 'short', year: '2-digit', timeZone: 'UTC'})})), 'month', max(s.byMonth))}</div>
    <div class="stat"><h3>Stores with the most tickets</h3>${bars(s.topStores, 'store', max(s.topStores))}</div></div></div>`;
}

/* ---------- Asana import ---------- */
function importer() {
  app.innerHTML = `<div class="page"><h2>Import the Asana CSL log</h2>
    <p class="meta" style="font-size:14px;max-width:70ch">Upload the CSL Issue Tracker's <b>Data</b> tab (File › Download › .xlsx or .csv) or an Asana CSV export of the CSL project. Each Asana task comes in once: running it again updates tickets that haven't been worked on the board since, and never creates duplicates. Open tasks land on the board; finished ones go to the Archive. Comments and attachments stay in Asana; the export doesn't include them.</p>
    <p style="margin-top:16px"><label class="btn or" for="file">Choose file</label><input type="file" id="file" accept=".xlsx,.csv" class="hidden"></p><div id="imp"></div></div>`;
  $('#file').onchange = guard(async e => {
    const f = e.target.files[0]; if (!f) return; const out = $('#imp'); out.innerHTML = '<p class="meta">Reading the file…</p>';
    const sheets = await readSheetFile(f);
    let rows = null; for (const s of sheets) { const h = s.rows.findIndex(r => r.some(c => String(c).trim() === 'Task ID') && r.some(c => String(c).trim() === 'Name')); if (h >= 0) { const head = s.rows[h].map(c => String(c).trim()); rows = s.rows.slice(h + 1).map(r => Object.fromEntries(head.map((k, i) => [k, r[i] ?? '']))).filter(r => r['Task ID'] && r.Name); break; } }
    if (!rows) throw Error('Couldn’t find the Asana columns (Task ID, Name). Upload the Data tab or an Asana CSV export.');
    const seen = new Set(); rows = rows.filter(r => !seen.has(r['Task ID']) && seen.add(r['Task ID']));
    const tot = {added: 0, updated: 0, skipped: 0, unmatched: 0};
    for (let i = 0; i < rows.length; i += 300) { out.innerHTML = `<p class="meta">Importing ${Math.min(i + 300, rows.length)} of ${rows.length}…</p>`; const r = await api('import/asana', {rows: rows.slice(i, i + 300)}); for (const k in tot) tot[k] += r[k]; }
    out.innerHTML = `<div class="stat" style="margin-top:12px"><b>Done.</b> ${rows.length} Asana tasks read (duplicates removed). ${tot.added} new tickets, ${tot.updated} updated, ${tot.skipped} skipped. ${tot.unmatched ? `${tot.unmatched} didn't match a store from the 5rd list; they keep the store name from the title, and you can match them from the ticket.` : ''}<p><a href="#board">Open the board</a> · <a href="#archive">Open the archive</a></p></div>`;
    data = null;
  });
}

start();
