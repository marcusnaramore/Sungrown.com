// Sungrown CRM (/crm/): Deals board, Lead engine, Organizations, Activities, Analytics. Talks to /api/crm/*.
// Sign-in is the shared staff session. The server enforces every permission; the page only hides what you can't use.
const $ = s => document.querySelector(s);
const app = $('#app'), nav = $('#nav'), who = $('#who'), notice = $('#notice'), drawer = $('#drawer'), din = $('#drawer-in');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const usd = n => '$' + Math.round(Number(n || 0)).toLocaleString('en-US');
const label = iso => iso ? new Date(iso.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'}) : '';
const when = iso => iso ? new Date(iso).toLocaleString('en-US', {timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) : '';
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const monday = iso => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const tags = d => [d.type === 'Recovery' && '<span class="tag recover">Recover</span>', ...(d.labels || []).map(l => `<span class="tag ${l.toLowerCase()}">${esc(l)}</span>`), d.role && `<span class="tag">${esc(d.role)}</span>`, d.status === 'won' && '<span class="tag won">Won</span>', d.status === 'lost' && '<span class="tag lost">Lost</span>'].filter(Boolean).join('');
const readFile = f => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsText(f); });

let me = null, meta = {}, people = {reps: [], people: []}, blocks = [], block = null;
let f = {rep: 'me', week: 'all', label: 'all', q: ''};
try { Object.assign(f, JSON.parse(sessionStorage.getItem('crm-f') || '{}')); block = sessionStorage.getItem('crm-block'); } catch {}
const keep = () => { try { sessionStorage.setItem('crm-f', JSON.stringify(f)); if (block) sessionStorage.setItem('crm-block', block); } catch {} };

async function api(path, body) {
  const init = {credentials: 'same-origin', headers: {}};
  if (body !== undefined) { init.method = 'POST'; init.headers['content-type'] = 'application/json'; init.headers['x-csrf-token'] = me?.csrf || ''; init.body = JSON.stringify(body); }
  const r = await fetch('/api/crm/' + path, init); let d = {}; try { d = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(d.error || 'Request failed.'), {status: r.status});
  return d;
}
function flash(msg, err = false) { notice.textContent = msg; notice.classList.toggle('err', err); notice.classList.remove('hidden'); clearTimeout(flash.t); flash.t = setTimeout(() => notice.classList.add('hidden'), err ? 7000 : 3500); }
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { flash(e.message, true); if (e.status === 401) start(); } };
const closeDrawer = () => { drawer.classList.add('hidden'); din.innerHTML = ''; };
const openDrawer = html => { din.innerHTML = `<button class="btn quiet sm x" id="dx">Close</button>${html}`; drawer.classList.remove('hidden'); $('#dx').onclick = closeDrawer; drawer.scrollTop = 0; };
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });

/* ---------- sign-in ---------- */
async function start() {
  let cfg = {}; try { cfg = await api('config'); } catch {}
  try { meta = await api('me'); me = meta.staff; } catch (e) { me = null; return signin(cfg, e.status === 403 ? e.message : ''); }
  who.innerHTML = `<span>${esc(me.name)}${me.can.work ? '' : ' · view only'}</span><a href="/vmi/team/">VMI</a><button id="out">Sign out</button>`;
  $('#out').onclick = guard(async () => { await fetch('/api/returns/logout', {method: 'POST', headers: {'x-csrf-token': me.csrf}, credentials: 'same-origin'}); me = null; start(); });
  people = await api('people');
  blocks = (await api('blocks')).blocks;
  if (!block || !blocks.some(b => b.block === block)) block = blocks.find(b => b.block <= meta.today)?.block || blocks[0]?.block || null;
  route();
}
function signin(cfg, msg) {
  nav.innerHTML = ''; who.innerHTML = '';
  app.innerHTML = `<div style="max-width:560px;padding:40px 0"><h1 style="font-size:40px">Sungrown CRM</h1>
   <p class="lede">Deals, leads, stores and activities for the sales team. Sign in with your Sungrown Google account.</p>
   ${msg ? `<p class="warnbox">${esc(msg)}</p>` : ''}
   ${cfg.google ? `<p style="margin-top:22px"><a class="btn pri" href="/api/returns/auth/google?next=%2Fcrm%2F">Sign in with Google</a></p>` : ''}
   ${cfg.mode === 'preview' ? `<p class="meta" style="margin-top:26px">Preview: fictional data only. Sign in as</p><div class="actions">${[['lead', 'Leadership'], ['rep', 'Sales rep'], ['vmi', 'VMI specialist (view only)']].map(([r, l]) => `<button class="btn" data-demo="${r}@demo.example">${l}</button>`).join('')}</div>` : ''}</div>`;
  app.querySelectorAll('[data-demo]').forEach(b => b.onclick = guard(async () => {
    const r = await fetch('/api/returns/demo-login', {method: 'POST', credentials: 'same-origin', headers: {'content-type': 'application/json'}, body: JSON.stringify({email: b.dataset.demo})});
    const d = await r.json(); if (!r.ok) throw Error(d.error || 'Sign-in failed.'); me = d.staff; await api('demo-seed', {}); start();
  }));
}

/* ---------- routing ---------- */
const VIEWS = [['deals', 'Deals'], ['engine', 'Lead engine'], ['orgs', 'Organizations'], ['people', 'People'], ['activities', 'Activities'], ['analytics', 'Analytics']];
function route() {
  if (!me) return;
  const v = (location.hash.slice(1) || 'deals').split('/')[0];
  nav.innerHTML = VIEWS.map(([k, l]) => `<a href="#${k}" class="${k === v ? 'on' : ''}">${l}</a>`).join('');
  closeDrawer();
  const go = {deals: dealsView, engine: engineView, orgs: orgsView, people: peopleView, activities: activitiesView, analytics: analyticsView}[v] || dealsView;
  guard(go)();
}
addEventListener('hashchange', route);

const blockPicker = () => blocks.length ? `<div><label class="f" for="blk">Block</label><select id="blk">${blocks.map(b => `<option value="${b.block}" ${b.block === block ? 'selected' : ''}>${esc(b.label)} · ${label(b.block)} (${b.deals} deals)</option>`).join('')}</select></div>` : '';
const bindBlock = then => { const s = $('#blk'); if (s) s.onchange = () => { block = s.value; keep(); then(); }; };
const repName = d => d.ownerName || (people.people.find(p => p.email === d.owner) || {}).name || d.owner;
const mine = d => d.owner === me.email || (d.ownerName || '').toLowerCase() === (me.name || '').toLowerCase();

/* ---------- Deals board ---------- */
async function dealsView() {
  const data = block ? await api('deals?block=' + block) : {deals: []};
  const deals = data.deals;
  const reps = [...new Set(deals.map(repName))].sort();
  const weeks = [...new Set(deals.map(d => d.week))].sort((a, b) => a - b);
  const shown = deals.filter(d => (f.rep === 'all' || (f.rep === 'me' ? mine(d) : repName(d) === f.rep)) && (f.week === 'all' || String(d.week) === f.week) && (f.label === 'all' || (f.label === 'Recovery' ? d.type === 'Recovery' : (d.labels || []).includes(f.label))) && (!f.q || (d.title + ' ' + (d.orgName || '')).toLowerCase().includes(f.q.toLowerCase())));
  const thisWeek = monday(meta.today);
  const planned = shown.reduce((a, d) => a + (d.planned || 0), 0), approved = shown.filter(d => ['approved', 'prior'].includes(d.stage) || d.status === 'won').reduce((a, d) => a + (d.value || 0), 0);
  app.innerHTML = `<div class="head"><div><h1>Deals</h1><p class="meta">${block ? esc(blocks.find(b => b.block === block)?.label || '') + ' · ' + label(block) + ' to ' + label(addDays(block, 26)) : 'No blocks yet. Run the lead engine to create one.'}</p></div>
    <div class="actions">${me.can.work ? '<button class="btn quiet" id="newdeal">Add deal</button>' : ''}</div></div>
    <div class="filters">${blockPicker()}
      <div><label class="f" for="frep">Rep</label><select id="frep"><option value="me">My deals</option><option value="all">Everyone</option>${reps.map(r => `<option ${f.rep === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></div>
      <div><label class="f" for="fwk">Week</label><select id="fwk"><option value="all">All 4 weeks</option>${weeks.map(w => `<option value="${w}" ${String(w) === f.week ? 'selected' : ''}>W${w}</option>`).join('')}</select></div>
      <div><label class="f" for="flab">Type</label><select id="flab">${['all', 'VMI', 'Growth', 'Recovery'].map(l => `<option value="${l}" ${f.label === l ? 'selected' : ''}>${l === 'all' ? 'All deals' : l}</option>`).join('')}</select></div>
      <div class="grow"><label class="f" for="fq">Search</label><input type="text" id="fq" value="${esc(f.q)}" placeholder="Store or title"></div></div>
    <div class="stats"><div class="stat"><b>${shown.length}</b><span>deals shown</span></div><div class="stat"><b>${usd(planned)}</b><span>planned</span></div><div class="stat"><b>${usd(approved)}</b><span>approved</span></div><div class="stat"><b>${planned ? Math.round(approved / planned * 100) : 0}%</b><span>of plan</span></div></div>
    <div class="board" id="board">${meta.stages.map(s => { const list = shown.filter(d => d.stage === s.key); return `<section class="col" data-stage="${s.key}"><h3><span>${esc(s.name)}</span><span>${list.length}</span></h3><p class="sum">${usd(list.reduce((a, d) => a + (d.value || 0), 0))}</p>
      ${list.map(d => `<article class="card" draggable="${me.can.work}" data-id="${d.id}"><b>${esc(d.orgName || d.title)}</b><span class="meta">${esc(d.title.split(' | ')[0])} · ${esc(repName(d))}</span><div>${tags(d)}</div><div class="ln2"><span>${usd(d.value)}</span><span class="${d.due < thisWeek && d.status === 'open' && !['approved', 'prior', 'likely-lost'].includes(d.stage) ? 'late' : ''}">${d.nextActivity ? 'Next: ' + label(d.nextActivity) : 'Due ' + label(d.due)}</span></div></article>`).join('')}</section>`; }).join('')}</div>`;
  for (const [id, k] of [['frep', 'rep'], ['fwk', 'week'], ['flab', 'label']]) $('#' + id).onchange = e => { f[k] = e.target.value; keep(); dealsView(); };
  $('#fq').oninput = e => { f.q = e.target.value; keep(); clearTimeout(dealsView.t); dealsView.t = setTimeout(() => { dealsView().then(() => { const i = $('#fq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 300); };
  bindBlock(dealsView);
  if ($('#newdeal')) $('#newdeal').onclick = newDeal;
  app.querySelectorAll('.card').forEach(c => {
    c.onclick = guard(() => dealPanel(c.dataset.id));
    c.ondragstart = e => { e.dataTransfer.setData('text/plain', c.dataset.id); c.classList.add('dragging'); };
    c.ondragend = () => c.classList.remove('dragging');
  });
  app.querySelectorAll('.col').forEach(col => {
    col.ondragover = e => { e.preventDefault(); col.classList.add('over'); };
    col.ondragleave = () => col.classList.remove('over');
    col.ondrop = guard(async e => { e.preventDefault(); col.classList.remove('over'); const id = e.dataTransfer.getData('text/plain'); const d = deals.find(x => x.id === id); if (!d || d.stage === col.dataset.stage) return; await api('deal', {id, stage: col.dataset.stage, _updated: d._updated}); dealsView(); });
  });
}

async function newDeal() {
  const orgs = (await api('orgs')).orgs.filter(o => !o.closed && !o.parentName);
  openDrawer(`<h2>Add a deal</h2><p class="meta">For new business or a store outside this block's leads.</p>
    <label class="f" for="nd-org">Organization</label><input type="text" id="nd-org" list="nd-orgs" placeholder="Start typing a store or group"><datalist id="nd-orgs">${orgs.map(o => `<option value="${esc(o.name)}">`).join('')}</datalist>
    <div class="row2" style="margin-top:10px"><div><label class="f" for="nd-val">Value ($)</label><input type="number" id="nd-val" min="0" step="100"></div><div><label class="f" for="nd-due">Due week (Monday)</label><input type="date" id="nd-due" value="${monday(meta.today)}"></div></div>
    <label class="f" for="nd-pipe" style="margin-top:10px">Board</label><select id="nd-pipe"><option value="monthly">Monthly Orders</option><option value="new-business">New Business</option></select>
    <div class="actions"><button class="btn pri" id="nd-go">Add deal</button></div>`);
  $('#nd-go').onclick = guard(async () => {
    const name = $('#nd-org').value.trim(), org = orgs.find(o => o.name === name);
    await api('deal', {orgId: org?.id, orgName: name, value: $('#nd-val').value, due: $('#nd-due').value, block, pipeline: $('#nd-pipe').value});
    flash('Deal added to 0 Lead Pool.'); closeDrawer(); dealsView();
  });
}

async function dealPanel(id) {
  const {deal: d, activities, history, orders, people: dpeople = []} = await api('deal?id=' + id);
  const can = me.can.work;
  openDrawer(`<p class="meta">${esc(d.title.split(' | ')[0])} · due ${label(d.due)}${d.mode ? ' · ' + esc(d.mode) : ''}</p><h2>${esc(d.orgName || d.title)}</h2><div>${tags(d)}</div>
    <div class="stagebar">${meta.stages.map(s => `<button data-st="${s.key}" class="${s.key === d.stage ? 'on' : ''}" ${can ? '' : 'disabled'}>${esc(s.name)}</button>`).join('')}</div>
    <dl class="kv"><dt>Title</dt><dd>${esc(d.title)}</dd><dt>Owner</dt><dd>${esc(repName(d))}</dd><dt>Planned</dt><dd>${usd(d.planned)} (${esc(d.type || 'Manual')})</dd>${d.contact ? `<dt>Contact</dt><dd>${esc(d.contact)}</dd>` : ''}${d.address ? `<dt>Address</dt><dd>${esc(d.address)}</dd>` : ''}${d.orgId ? `<dt>Store</dt><dd><a href="#orgs" data-org="${esc(d.orgId)}">Open organization</a></dd>` : ''}${d.status !== 'open' ? `<dt>Closed</dt><dd>${esc(d.status)}${d.lostReason ? ' · ' + esc(d.lostReason) : ''}</dd>` : ''}</dl>
    ${dpeople.length ? `<h3>People</h3><ul class="feed">${dpeople.map(x => `<li><a href="#" data-person="${x.id}">${esc(x.name)}</a>${x.leadBuyer ? ' <span class="tag vmi">Lead buyer</span>' : ''}${x.role ? ' · ' + esc(x.role) : ''}<span class="meta">${esc([x.email, x.phone].filter(Boolean).join(' · '))}</span></li>`).join('')}</ul>` : ''}
    ${(d.stores || []).length > 1 ? `<p class="meta">Stores: ${d.stores.map(s => esc(s.name) + (s.vmi ? ' (VMI)' : '')).join(', ')}</p>` : ''}
    ${can ? `<div class="row2"><div><label class="f" for="dv">Value ($)</label><input type="number" id="dv" value="${d.value ?? 0}" min="0" step="50"></div><div><label class="f" for="dd">Due week</label><input type="date" id="dd" value="${d.due}"></div></div>
    <div class="row2" style="margin-top:10px"><div><label class="f" for="dl">Lost reason</label><select id="dl"><option value="">—</option>${meta.lostReasons.map(r => `<option ${d.lostReason === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></div><div><label class="f" for="do">Owner</label><select id="do">${[...people.reps, ...(people.reps.some(p => p.email === d.owner) ? [] : [{email: d.owner, name: repName(d)}])].map(p => `<option value="${esc(p.email)}" ${p.email === d.owner ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></div>
    <div class="actions"><button class="btn pri" id="dsave">Save</button>${d.status === 'open' ? '<button class="btn quiet" id="dwon">Mark won</button><button class="btn quiet" id="dlost">Mark lost</button>' : '<button class="btn quiet" id="dopen">Reopen</button>'}</div>` : ''}
    <h3>Activities</h3>
    ${can ? `<div class="grid3"><div><label class="f" for="at">Type</label><select id="at">${meta.activityTypes.map(t => `<option>${t}</option>`).join('')}</select></div><div><label class="f" for="ad">Date</label><input type="date" id="ad" value="${meta.today}"></div><div><label class="f">&nbsp;</label><label class="check"><input type="checkbox" id="adone" checked> Done</label></div></div>
    ${dpeople.length ? `<label class="f" for="ap" style="margin-top:8px">With</label><select id="ap"><option value="">—</option>${dpeople.map(x => `<option value="${x.id}" ${x.leadBuyer ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}
    <label class="f" for="an" style="margin-top:8px">What happened / what's next</label><textarea id="an" placeholder="e.g. Buyer approved as-is; budget tight until Jan 1"></textarea><div class="actions"><button class="btn" id="aadd">Log activity</button></div>` : ''}
    <ul class="feed">${activities.map(a => `<li class="${a.done ? 'done' : ''}"><label class="check"><input type="checkbox" data-act="${a.id}" ${a.done ? 'checked' : ''} ${can ? '' : 'disabled'}><span><b>${esc(a.type)}</b> · ${esc(a.subject)}${a.note ? '<br>' + esc(a.note) : ''}<span class="meta">${label(a.due)} · ${esc(a.ownerName || '')}</span></span></label></li>`).join('') || '<li class="meta">No activities yet.</li>'}</ul>
    <h3>Recent orders</h3><ul class="feed">${orders.map(o => `<li>${label(o.date)} · ${esc(o.client)} · <b>${usd(o.total)}</b> <span class="meta">#${esc(o.orderNo)}</span></li>`).join('') || '<li class="meta">No orders in the last 8 weeks.</li>'}</ul>
    <h3>History</h3>${can ? `<div class="cmtform"><input type="text" id="hn" placeholder="Add a note"><button class="btn quiet" id="hadd">Add</button></div>` : ''}
    <ul class="feed">${history.map(h => `<li>${esc(h.text)}<span class="meta">${esc(h.who)} · ${when(h.at)}</span></li>`).join('')}</ul>`);
  const save = async body => { await api('deal', {id: d.id, _updated: d._updated, ...body}); await dealPanel(d.id); if ((location.hash || '#deals').startsWith('#deals')) dealsView().then(() => drawer.classList.remove('hidden')); };
  din.querySelectorAll('[data-st]').forEach(b => b.onclick = guard(() => save({stage: b.dataset.st})));
  din.querySelectorAll('[data-org]').forEach(a => a.onclick = guard(e => { e.preventDefault(); orgPanel(a.dataset.org); }));
  din.querySelectorAll('[data-person]').forEach(a => a.onclick = guard(e => { e.preventDefault(); personPanel(a.dataset.person); }));
  if (!can) return;
  const owner = () => { const o = $('#do'); return {owner: o.value, ownerName: o.options[o.selectedIndex].text}; };
  $('#dsave').onclick = guard(() => save({value: $('#dv').value, due: $('#dd').value, lostReason: $('#dl').value, ...owner()}));
  if ($('#dwon')) $('#dwon').onclick = guard(() => save({status: 'won'}));
  if ($('#dlost')) $('#dlost').onclick = guard(() => save({status: 'lost', lostReason: $('#dl').value}));
  if ($('#dopen')) $('#dopen').onclick = guard(() => save({status: 'open'}));
  $('#aadd').onclick = guard(async () => { await api('activity', {dealId: d.id, personId: $('#ap') ? $('#ap').value : '', type: $('#at').value, due: $('#ad').value, done: $('#adone').checked, note: $('#an').value}); flash('Activity logged.'); dealPanel(d.id); });
  din.querySelectorAll('[data-act]').forEach(c => c.onchange = guard(async () => { await api('activity', {id: c.dataset.act, done: c.checked}); dealPanel(d.id); }));
  $('#hadd').onclick = guard(async () => { const t = $('#hn').value.trim(); if (!t) return; await api('deal', {id: d.id, _updated: d._updated, note: t}); dealPanel(d.id); });
}

/* ---------- Lead engine ---------- */
async function engineView() {
  const next = blocks.length ? addDays(blocks[0].block, 28) : monday(meta.today);
  const settings = await api('engine/settings');
  app.innerHTML = `<div class="head"><div><h1>Lead engine</h1><p class="lede">Builds a 4-week block of deals from the store list and order history: scheduled leads by cadence, one recovery lead for slipping stores, split groups as Point / Support, VMI and Growth tagged. VMI stores also land on the VMI board.</p></div></div>
    ${meta.lastRun ? `<p class="meta">Last run: ${esc(meta.lastRun.label)} by ${esc(meta.lastRun.by)}, ${when(meta.lastRun.at)} · ${meta.lastRun.created} deals, ${meta.lastRun.vmiAdded} VMI board entries.</p>` : ''}
    <p class="meta">Store list: ${meta.storesImport ? `${meta.storesImport.count} rows, imported ${when(meta.storesImport.at)}` : 'not imported yet'} · Orders: ${meta.ordersImport ? `imported ${when(meta.ordersImport.at)}` : 'not imported yet'} (<a href="#orgs">Organizations</a>)</p>
    <div class="filters"><div><label class="f" for="es">Block starts (Monday of week 1)</label><input type="date" id="es" value="${next}"></div><div><label class="f" for="ea">Order history as of</label><input type="date" id="ea" value="${meta.today}"></div><div><label class="f">&nbsp;</label><button class="btn pri" id="ego">Preview block</button></div></div>
    <div id="eout"></div>
    ${me.can.admin ? `<div class="section"><h2>Settings</h2><div class="filters"><div><label class="f" for="erv">Recovery lead value ($)</label><input type="number" id="erv" value="${settings.recoveryValue}"></div><div><label class="f" for="emo">Minimum order ($)</label><input type="number" id="emo" value="${settings.minOrder}"></div><div><label class="f">&nbsp;</label><button class="btn quiet" id="esave">Save settings</button></div></div>
    <p class="meta">VMI anchors for stores on a 3+ week VMI cycle (Sungrown ID = first Monday), one per line:</p><textarea id="eanc" placeholder="WA - 123 = 2026-01-05">${Object.entries(settings.anchors || {}).map(([k, v]) => `${esc(k)} = ${v}`).join('\n')}</textarea>
    ${blocks.length ? `<h2 style="margin-top:28px">Close a block</h2><p class="meta">At the end of a block: Approved deals are won; everything still open is lost (Likely Lost keeps its reason).</p><div class="filters">${blockPicker()}<div><label class="f">&nbsp;</label><button class="btn quiet" id="eclose">Close block</button></div></div>` : ''}</div>` : ''}`;
  $('#ego').onclick = guard(preview);
  bindBlock(() => {});
  if ($('#esave')) $('#esave').onclick = guard(async () => {
    const anchors = Object.fromEntries($('#eanc').value.split('\n').map(l => l.split('=').map(x => x.trim())).filter(([k, v]) => k && /^\d{4}-\d{2}-\d{2}$/.test(v || '')));
    await api('engine/settings', {recoveryValue: $('#erv').value, minOrder: $('#emo').value, anchors}); flash('Settings saved.');
  });
  if ($('#eclose')) $('#eclose').onclick = guard(async () => { if (!confirm('Close this block? Approved deals become won and every other open deal becomes lost.')) return; const r = await api('blocks/close', {block: $('#blk').value}); flash(`Closed: ${r.won} won, ${r.lost} lost.`); });
}
async function preview() {
  const body = {start: $('#es').value, asOf: $('#ea').value};
  const r = await api('engine/preview', body), out = $('#eout');
  const fresh = r.leads.filter(l => !l.exists);
  const tbl = (obj, name, sort = true) => `<table><thead><tr><th>${name}</th><th class="n">Leads</th><th class="n">Value</th></tr></thead><tbody>${(sort ? Object.entries(obj).sort() : Object.entries(obj)).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${v.count}</td><td class="n">${usd(v.value)}</td></tr>`).join('')}</tbody></table>`;
  out.innerHTML = `<div class="stats"><div class="stat"><b>${r.totals.leads}</b><span>leads in ${esc(r.label)}</span></div><div class="stat"><b>${usd(r.totals.value)}</b><span>planned value</span></div><div class="stat"><b>${fresh.length}</b><span>new (not created yet)</span></div><div class="stat"><b>${r.problems.length}</b><span>stores to review</span></div></div>
    ${me.can.admin ? `<div class="actions"><label class="check"><input type="checkbox" id="evmi" checked> Put VMI stores on the VMI board</label><button class="btn pri" id="egen" ${fresh.length ? '' : 'disabled'}>Create ${fresh.length} deals</button></div>` : ''}
    <div class="cols"><div>${tbl(r.totals.byWeek, 'Week', false)}</div><div>${tbl(r.totals.byType, 'Type')}</div></div>
    <div class="section"><h2>By rep</h2>${tbl(r.totals.byRep, 'Rep')}</div>
    ${r.problems.length ? `<div class="section"><h2>Stores to review</h2><p class="meta">These get no leads until fixed on the Organizations page.</p><ul class="problems">${r.problems.map(p => `<li><a href="#orgs" data-org="${esc(p.id)}">${esc(p.name || p.id)}</a>: ${esc(p.issue)}</li>`).join('')}</ul></div>` : ''}
    ${r.unmatched.length ? `<div class="section"><h2>Order names not matched to a store</h2><p class="meta">Add the name as an alias on the right store so its orders count.</p><ul class="problems">${r.unmatched.slice(0, 40).map(u => `<li>${esc(u.client)} · ${u.count} order${u.count > 1 ? 's' : ''}</li>`).join('')}</ul></div>` : ''}
    <div class="section"><h2>Leads</h2><div class="scroll"><table class="stack"><thead><tr><th>Title</th><th>Rep</th><th>Due</th><th class="n">Value</th><th>Status</th></tr></thead><tbody>${r.leads.map(l => `<tr><td data-l="Title">${esc(l.title)}</td><td data-l="Rep">${esc(l.rep)}</td><td data-l="Due">${label(l.due)}</td><td data-l="Value" class="n">${usd(l.value)}</td><td data-l="Status">${l.exists ? '<span class="chip">Already created</span>' : '<span class="chip ready">New</span>'}</td></tr>`).join('')}</tbody></table></div></div>`;
  out.querySelectorAll('[data-org]').forEach(a => a.onclick = guard(e => { e.preventDefault(); orgPanel(a.dataset.org); }));
  if ($('#egen')) $('#egen').onclick = guard(async () => {
    if (!confirm(`Create ${fresh.length} deals in 0 Lead Pool for ${r.label}?`)) return;
    const g = await api('engine/generate', {...body, feedVmi: $('#evmi').checked});
    flash(`${g.created} deals created${g.vmiAdded ? `, ${g.vmiAdded} stores added to the VMI board` : ''}.`);
    blocks = (await api('blocks')).blocks; block = g.block; keep(); meta = await api('me'); preview();
  });
}

/* ---------- Organizations ---------- */
async function orgsView() {
  const {orgs} = await api('orgs');
  const q = sessionStorage.getItem('crm-oq') || '';
  const draw = () => {
    const t = $('#oq').value.toLowerCase(); sessionStorage.setItem('crm-oq', $('#oq').value);
    const rows = orgs.filter(o => !t || (o.name + ' ' + o.id + ' ' + (o.rep || '') + ' ' + (o.city || '')).toLowerCase().includes(t));
    $('#olist').innerHTML = rows.slice(0, 400).map(o => `<tr class="go" data-org="${esc(o.id)}"><td data-l="Name">${esc(o.name)}${o.closed ? ' <span class="tag lost">Closed</span>' : ''}${o.parentName ? `<br><span class="meta">${esc(o.parentName)}</span>` : ''}</td><td data-l="ID">${esc(o.id)}</td><td data-l="Rep">${esc(o.rep)}</td><td data-l="Cadence">${esc(o.cadence ? o.cadence + ' wk' : '')}</td><td data-l="VMI">${esc([o.vmiStatus, o.vmiWeek].filter(Boolean).join(' · '))}</td><td data-l="Last order">${label(o.lastOrder)}</td></tr>`).join('');
    $('#ocount').textContent = `${rows.length} of ${orgs.length}`;
    app.querySelectorAll('[data-org]').forEach(r => r.onclick = guard(() => orgPanel(r.dataset.org)));
  };
  app.innerHTML = `<div class="head"><div><h1>Organizations</h1><p class="meta">The store list: stores, parent groups, reps, cadence and VMI settings. This replaces the 5rd tab.</p></div></div>
    ${me.can.admin ? `<div class="section" style="margin-top:14px"><h2>Import</h2><div class="cols"><div><p class="meta">Store list (5rd tab). Matched by Sungrown ID; notes and closed marks made here are kept.</p><div class="actions"><label class="btn quiet">Upload 5rd CSV<input type="file" id="sf" accept=".csv,text/csv" hidden></label><button class="btn quiet" id="ss">Read 5rd from Google</button></div><div id="sout"></div></div>
    <div><p class="meta">Orders (Cultivera Order Summary). Upserted by order number.</p><div class="actions"><label class="btn quiet">Upload orders CSV<input type="file" id="of" accept=".csv,text/csv" hidden></label><button class="btn quiet" id="os">Read orders from Google</button></div><div id="oout"></div></div></div></div>` : ''}
    <div class="filters"><div class="grow"><label class="f" for="oq">Search</label><input type="text" id="oq" value="${esc(q)}" placeholder="Name, Sungrown ID, rep or city"></div><p class="meta" id="ocount"></p></div>
    <div class="scroll"><table class="stack"><thead><tr><th>Name</th><th>ID</th><th>Rep</th><th>Cadence</th><th>VMI</th><th>Last order</th></tr></thead><tbody id="olist"></tbody></table></div>`;
  $('#oq').oninput = draw; draw();
  if (!me.can.admin) return;
  const stores = async body => {
    const p = await api('orgs/preview', body);
    $('#sout').innerHTML = `<p class="meta">${p.count} rows (${p.stores} stores, ${p.parents} groups): ${p.added} new, ${p.changed} changed.</p>${p.problems.length ? `<ul class="problems">${p.problems.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}<button class="btn pri" id="sgo">Import ${p.count} rows</button>`;
    $('#sgo').onclick = guard(async () => { await api('orgs/import', body); flash('Store list imported.'); meta = await api('me'); orgsView(); });
  };
  const orders = async body => { const r = await api('orders/import', body); $('#oout').innerHTML = `<p class="meta">${r.count} orders imported, latest ${label(r.latest)}. ${r.unmatched.length ? r.unmatched.length + ' customer names not matched to a store (see Lead engine → Preview).' : 'All names matched.'}</p>`; meta = await api('me'); };
  $('#sf').onchange = guard(async e => stores({csv: await readFile(e.target.files[0])}));
  $('#ss').onclick = guard(() => stores({}));
  $('#of').onchange = guard(async e => orders({csv: await readFile(e.target.files[0])}));
  $('#os').onclick = guard(() => orders({}));
}
const ORG_FIELDS = [['rep', 'Rep'], ['cadence', 'Cadence (weeks)'], ['vmiStatus', 'VMI status (yes, auto, pause)'], ['vmiWeek', 'VMI week (Blue, Orange, Weekly or Both, 1–4)'], ['vmiSpecialist', 'VMI specialist'], ['sharedRole', 'Shared role (Point / Support)'], ['contact', 'Buyer contact'], ['contactEmail', 'Buyer email'], ['groupContact', 'Multi-store buyer'], ['phone', 'Store phone'], ['segment', 'Segment']];
async function orgPanel(id) {
  const {org: o, members, orders, deals, activities, people: opeople = []} = await api('org?id=' + encodeURIComponent(id));
  const edit = me.can.admin;
  openDrawer(`<p class="meta">${esc(o.id)} · ${esc(o.kind === 'parent' ? 'Parent group' : o.rollsUp ? 'Store in ' + o.parentName : 'Store')}${o.market ? ' · ' + esc(o.market) : ''}</p><h2>${esc(o.name)}</h2>
    <dl class="kv">${o.address ? `<dt>Address</dt><dd>${esc(o.address)}</dd>` : ''}${o.license ? `<dt>License</dt><dd>${esc(o.license)}</dd>` : ''}${o.growth ? '<dt>Growth</dt><dd>Growth account</dd>' : ''}${o.pipedriveId ? `<dt>Pipedrive</dt><dd>Org ${esc(o.pipedriveId)}</dd>` : ''}</dl>
    ${members.length ? `<p class="meta">Stores in this group: ${members.map(m => `<a href="#" data-org="${esc(m.id)}">${esc(m.name)}</a> (${esc(m.rep)}${m.sharedRole ? ', ' + esc(m.sharedRole) : ''})`).join(', ')}</p>` : ''}
    <h3>People</h3><ul class="feed">${opeople.map(x => `<li><a href="#" data-person="${x.id}">${esc(x.name)}</a>${x.leadBuyer ? ' <span class="tag vmi">Lead buyer</span>' : ''}${x.role ? ' · ' + esc(x.role) : ''}<span class="meta">${esc([(x.emails || [])[0], (x.phones || [])[0]].filter(Boolean).join(' · '))}</span></li>`).join('') || '<li class="meta">No people linked yet.</li>'}</ul>
    ${me.can.work ? `<button class="btn quiet sm" id="oaddp">Add a person</button>` : ''}
    <h3>Lead rules</h3>${ORG_FIELDS.map(([k, l]) => edit ? `<label class="f" for="of-${k}" style="margin-top:8px">${l}</label><input type="text" id="of-${k}" value="${esc(o[k] || '')}">` : (o[k] ? `<p><span class="meta">${l}:</span> ${esc(o[k])}</p>` : '')).join('')}
    ${edit ? `<label class="f" for="of-al" style="margin-top:8px">Other names in order data (comma-separated)</label><input type="text" id="of-al" value="${esc((o.aliases || []).join(', '))}">
    <label class="f" for="of-notes" style="margin-top:8px">Notes</label><textarea id="of-notes">${esc(o.notes || '')}</textarea>
    <div class="actions"><label class="check"><input type="checkbox" id="of-g" ${o.growth ? 'checked' : ''}> Growth account</label><label class="check"><input type="checkbox" id="of-c" ${o.closed ? 'checked' : ''}> Closed (no leads)</label></div><div class="actions"><button class="btn pri" id="osave">Save</button></div>` : (o.notes ? `<p>${esc(o.notes)}</p>` : '')}
    <h3>Deals</h3><ul class="feed">${deals.map(d => `<li><a href="#" data-deal="${d.id}">${esc(d.title)}</a> · ${usd(d.value)} <span class="meta">${esc(d.stageName)}${d.status !== 'open' ? ' · ' + esc(d.status) : ''}</span></li>`).join('') || '<li class="meta">No deals yet.</li>'}</ul>
    <h3>Orders</h3><ul class="feed">${orders.map(r => `<li>${label(r.date)} · ${esc(r.client)} · <b>${usd(r.total)}</b> <span class="meta">#${esc(r.orderNo)}${r.status ? ' · ' + esc(r.status) : ''}</span></li>`).join('') || '<li class="meta">No orders matched to this store.</li>'}</ul>
    <h3>Activities</h3><ul class="feed">${activities.map(a => `<li><b>${esc(a.type)}</b> · ${esc(a.subject)}${a.note ? '<br>' + esc(a.note) : ''}<span class="meta">${label(a.due)} · ${esc(a.ownerName || '')}</span></li>`).join('') || '<li class="meta">None yet.</li>'}</ul>`);
  din.querySelectorAll('[data-org]').forEach(a => a.onclick = guard(e => { e.preventDefault(); orgPanel(a.dataset.org); }));
  din.querySelectorAll('[data-deal]').forEach(a => a.onclick = guard(e => { e.preventDefault(); dealPanel(a.dataset.deal); }));
  din.querySelectorAll('[data-person]').forEach(a => a.onclick = guard(e => { e.preventDefault(); personPanel(a.dataset.person); }));
  if ($('#oaddp')) $('#oaddp').onclick = guard(() => personPanel(null, {id: o.id, name: o.name}));
  if (edit) $('#osave').onclick = guard(async () => {
    const b = {id: o.id, aliases: $('#of-al').value, notes: $('#of-notes').value, growth: $('#of-g').checked, closed: $('#of-c').checked};
    for (const [k] of ORG_FIELDS) b[k] = $('#of-' + k).value;
    await api('org', b); flash('Saved. Preview the lead engine again to see the effect.'); orgPanel(o.id);
  });
}

/* ---------- People ---------- */
let orgCache = null;
const orgList = async () => orgCache || (orgCache = (await api('orgs')).orgs.filter(o => !o.closed));
async function peopleView() {
  const {people} = await api('people/list');
  const st = {q: sessionStorage.getItem('crm-pq') || '', show: sessionStorage.getItem('crm-pshow') || 'all'};
  app.innerHTML = `<div class="head"><div><h1>People</h1><p class="meta">Buyers and contacts at each store and group. ${meta.peopleImport ? `Last import ${when(meta.peopleImport.at)} by ${esc(meta.peopleImport.by)}.` : 'Not imported yet.'}</p></div><div class="actions">${me.can.work ? '<button class="btn quiet" id="padd">Add a person</button>' : ''}</div></div>
    ${me.can.admin ? `<div class="section" style="margin-top:14px"><h2>Import</h2><p class="meta">Upload the Master Contacts sheet or a Pipedrive People export as a CSV. People are matched by Contact ID, Pipedrive ID or email, and linked to an organization by Pipedrive org ID or company name. Rows marked archived or merge are skipped; changes made here (lead buyer, notes, archived) are kept.</p><div class="actions"><label class="btn quiet">Upload people CSV<input type="file" id="pf" accept=".csv,text/csv" hidden></label></div><div id="pout"></div></div>` : ''}
    <div class="filters"><div class="grow"><label class="f" for="pq">Search</label><input type="text" id="pq" value="${esc(st.q)}" placeholder="Name, store, email or phone"></div>
    <div><label class="f" for="ps">Show</label><select id="ps">${[['all', 'Everyone'], ['buyers', 'Lead buyers'], ['nolink', 'Not linked to a store'], ['archived', 'Archived']].map(([v, l]) => `<option value="${v}" ${st.show === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div><p class="meta" id="pcount"></p></div>
    <div class="scroll"><table class="stack"><thead><tr><th>Name</th><th>Organization</th><th>Role</th><th>Email</th><th>Phone</th></tr></thead><tbody id="plist"></tbody></table></div>`;
  const draw = () => {
    const t = $('#pq').value.toLowerCase(), sh = $('#ps').value; sessionStorage.setItem('crm-pq', $('#pq').value); sessionStorage.setItem('crm-pshow', sh);
    const rows = people.filter(x => (sh === 'archived' ? x.archived : !x.archived) && (sh !== 'buyers' || x.leadBuyer) && (sh !== 'nolink' || !x.orgId) && (!t || [x.name, x.orgName, x.company, x.email, x.phone].join(' ').toLowerCase().includes(t)));
    $('#plist').innerHTML = rows.slice(0, 500).map(x => `<tr class="go" data-person="${x.id}"><td data-l="Name">${esc(x.name)}${x.leadBuyer ? ' <span class="tag vmi">Lead buyer</span>' : ''}</td><td data-l="Organization">${esc(x.orgName || (x.company ? x.company + ' (not linked)' : ''))}</td><td data-l="Role">${esc(x.role)}</td><td data-l="Email">${esc(x.email)}</td><td data-l="Phone">${esc(x.phone)}</td></tr>`).join('');
    $('#pcount').textContent = `${rows.length} of ${people.length}`;
    app.querySelectorAll('[data-person]').forEach(r => r.onclick = guard(() => personPanel(r.dataset.person)));
  };
  $('#pq').oninput = draw; $('#ps').onchange = draw; draw();
  if ($('#padd')) $('#padd').onclick = guard(() => personPanel(null));
  if ($('#pf')) $('#pf').onchange = guard(async e => {
    const csv = await readFile(e.target.files[0]); const pv = await api('people/preview', {csv});
    $('#pout').innerHTML = `<p class="meta">${pv.count} people: ${pv.added} new, ${pv.changed} already here; ${pv.linked} linked to an organization, ${pv.unlinked} not linked; ${pv.skipped || 0} archived rows skipped.</p>${pv.problems.length ? `<ul class="problems">${pv.problems.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}<button class="btn pri" id="pgo">Import ${pv.count} people</button>`;
    $('#pgo').onclick = guard(async () => { await api('people/import', {csv}); flash('People imported.'); meta = await api('me'); peopleView(); });
  });
}
async function personPanel(id, forOrg) {
  const data = id ? await api('person?id=' + id) : {person: {name: '', emails: [], phones: [], orgId: forOrg?.id || ''}, org: forOrg || null, activities: [], deals: []};
  const p = data.person, can = me.can.work, orgs = can ? await orgList() : [];
  const orgName = data.org ? data.org.name : '';
  openDrawer(`<p class="meta">${id ? 'Person' : 'New person'}${p.pipedriveId ? ' · Pipedrive ' + esc(p.pipedriveId) : ''}${p.contactId ? ' · ' + esc(p.contactId) : ''}</p><h2>${esc(p.name || 'Add a person')}</h2>
    ${data.org ? `<p><a href="#" data-org="${esc(data.org.id)}">${esc(orgName)}</a>${p.leadBuyer ? ' <span class="tag vmi">Lead buyer</span>' : ''}</p>` : (p.company ? `<p class="meta">Company in the import: ${esc(p.company)} (not linked)</p>` : '')}
    ${can ? `<label class="f" for="pn">Name</label><input type="text" id="pn" value="${esc(p.name)}">
    <label class="f" for="po" style="margin-top:8px">Organization</label><input type="text" id="po" list="po-list" value="${esc(orgName)}" placeholder="Store or group"><datalist id="po-list">${orgs.map(o => `<option value="${esc(o.name)}">`).join('')}</datalist>
    <label class="f" for="pr" style="margin-top:8px">Role</label><input type="text" id="pr" value="${esc(p.role || '')}" placeholder="Buyer, Inventory manager, Owner">
    <label class="f" for="pe" style="margin-top:8px">Emails (comma-separated)</label><input type="text" id="pe" value="${esc((p.emails || []).join(', '))}">
    <label class="f" for="pp" style="margin-top:8px">Phones (comma-separated)</label><input type="text" id="pp" value="${esc((p.phones || []).join(', '))}">
    <label class="f" for="pno" style="margin-top:8px">Notes</label><textarea id="pno">${esc(p.notes || '')}</textarea>
    <div class="actions"><label class="check"><input type="checkbox" id="plb" ${p.leadBuyer ? 'checked' : ''}> Lead buyer</label>${id ? `<label class="check"><input type="checkbox" id="parc" ${p.archived ? 'checked' : ''}> Archived</label>` : ''}</div>
    <div class="actions"><button class="btn pri" id="psave">${id ? 'Save' : 'Add person'}</button></div>`
    : `<dl class="kv"><dt>Role</dt><dd>${esc(p.role || '')}</dd><dt>Email</dt><dd>${esc((p.emails || []).join(', '))}</dd><dt>Phone</dt><dd>${esc((p.phones || []).join(', '))}</dd></dl>${p.notes ? `<p>${esc(p.notes)}</p>` : ''}`}
    ${id ? `<h3>Open deals at this store</h3><ul class="feed">${data.deals.map(d => `<li><a href="#" data-deal="${d.id}">${esc(d.title)}</a> · ${usd(d.value)} <span class="meta">${esc(d.stageName)}</span></li>`).join('') || '<li class="meta">None.</li>'}</ul>
    <h3>Activities with this person</h3><ul class="feed">${data.activities.map(a => `<li><b>${esc(a.type)}</b> · ${esc(a.subject)}${a.note ? '<br>' + esc(a.note) : ''}<span class="meta">${label(a.due)} · ${esc(a.ownerName || '')}</span></li>`).join('') || '<li class="meta">None yet.</li>'}</ul>` : ''}`);
  din.querySelectorAll('[data-org]').forEach(a => a.onclick = guard(e => { e.preventDefault(); orgPanel(a.dataset.org); }));
  din.querySelectorAll('[data-deal]').forEach(a => a.onclick = guard(e => { e.preventDefault(); dealPanel(a.dataset.deal); }));
  if (!can) return;
  $('#psave').onclick = guard(async () => {
    const on = $('#po').value.trim(), org = orgs.find(o => o.name === on);
    if (on && !org) throw Error('Pick the organization from the list.');
    const r = await api('person', {id: id || undefined, name: $('#pn').value, orgId: org ? org.id : '', role: $('#pr').value, emails: $('#pe').value, phones: $('#pp').value, notes: $('#pno').value, leadBuyer: $('#plb').checked, ...(id ? {archived: $('#parc').checked} : {})});
    flash(id ? 'Saved.' : 'Person added.'); personPanel(r.person.id);
    if ((location.hash || '').startsWith('#people')) peopleView().then(() => drawer.classList.remove('hidden'));
  });
}

/* ---------- Activities ---------- */
async function activitiesView() {
  const owner = sessionStorage.getItem('crm-aowner') || me.email, show = sessionStorage.getItem('crm-ashow') || 'open';
  const {activities} = await api(`activities?owner=${encodeURIComponent(owner)}&show=${show}`);
  const t = meta.today;
  const groups = show === 'done' ? [['Done', activities]] : [['Overdue', activities.filter(a => a.due < t)], ['Today', activities.filter(a => a.due === t)], ['Coming up', activities.filter(a => a.due > t)]];
  app.innerHTML = `<div class="head"><div><h1>Activities</h1><p class="meta">Calls, emails, visits and tasks. Log them from a deal so they count toward it.</p></div></div>
    <div class="filters"><div><label class="f" for="aow">Whose</label><select id="aow"><option value="${esc(me.email)}">Mine</option><option value="all" ${owner === 'all' ? 'selected' : ''}>Everyone</option>${people.reps.filter(p => p.email !== me.email).map(p => `<option value="${esc(p.email)}" ${owner === p.email ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
    <div><label class="f" for="ash">Show</label><select id="ash"><option value="open">To do</option><option value="done" ${show === 'done' ? 'selected' : ''}>Done</option></select></div></div>
    ${groups.map(([name, list]) => list.length ? `<div class="section"><h2>${name} <span class="meta">${list.length}</span></h2><ul class="feed">${list.map(a => `<li class="${a.done ? 'done' : ''}"><label class="check"><input type="checkbox" data-act="${a.id}" ${a.done ? 'checked' : ''} ${me.can.work ? '' : 'disabled'}><span><b>${esc(a.type)}</b> · ${esc(a.subject)}${a.dealTitle ? ` · <a href="#" data-deal="${a.dealId}">${esc(a.dealTitle)}</a>` : ''}${a.note ? '<br>' + esc(a.note) : ''}<span class="meta">${label(a.due)} · ${esc(a.ownerName || '')}</span></span></label></li>`).join('')}</ul></div>` : '').join('') || '<p class="meta section">Nothing here.</p>'}`;
  $('#aow').onchange = e => { sessionStorage.setItem('crm-aowner', e.target.value); activitiesView(); };
  $('#ash').onchange = e => { sessionStorage.setItem('crm-ashow', e.target.value); activitiesView(); };
  app.querySelectorAll('[data-act]').forEach(c => c.onchange = guard(async () => { await api('activity', {id: c.dataset.act, done: c.checked}); activitiesView(); }));
  app.querySelectorAll('[data-deal]').forEach(a => a.onclick = guard(e => { e.preventDefault(); dealPanel(a.dataset.deal); }));
}

/* ---------- Analytics ---------- */
async function analyticsView() {
  if (!block) { app.innerHTML = '<h1>Analytics</h1><p class="meta section">No blocks yet.</p>'; return; }
  const a = await api('analytics?block=' + block);
  const reps = Object.entries(a.byRep).sort((x, y) => y[1].planned - x[1].planned);
  const types = [...new Set(Object.values(a.activity).flatMap(o => Object.keys(o)))].sort();
  const nameOf = e => (people.people.find(p => p.email === e) || {}).name || e;
  app.innerHTML = `<div class="head"><div><h1>Analytics</h1><p class="meta">${esc(a.label)} · ${label(a.block)} to ${label(addDays(a.block, 26))} · ${a.deals} deals</p></div></div>
    <div class="filters">${blockPicker()}</div>
    <div class="section"><h2>By rep</h2><div class="scroll"><table class="stack"><thead><tr><th>Rep</th><th class="n">Deals</th><th class="n">Planned</th><th class="n">Approved</th><th>% of plan</th><th class="n">Open</th><th class="n">Lost / likely lost</th></tr></thead><tbody>${reps.map(([r, x]) => { const pct = x.planned ? Math.round(x.approved / x.planned * 100) : 0; return `<tr><td data-l="Rep">${esc(r)}</td><td data-l="Deals" class="n">${x.deals}</td><td data-l="Planned" class="n">${usd(x.planned)}</td><td data-l="Approved" class="n">${usd(x.approved)}</td><td data-l="% of plan"><span class="pct"><span class="bar"><i style="width:${Math.min(100, pct)}%"></i></span>${pct}%</span></td><td data-l="Open" class="n">${x.open}</td><td data-l="Lost" class="n">${x.lost}</td></tr>`; }).join('')}</tbody></table></div></div>
    <div class="cols"><div class="section"><h2>By stage</h2><table><thead><tr><th>Stage</th><th class="n">Deals</th><th class="n">Value</th></tr></thead><tbody>${meta.stages.map(s => a.byStage[s.key] ? `<tr><td>${esc(s.name)}</td><td class="n">${a.byStage[s.key].count}</td><td class="n">${usd(a.byStage[s.key].value)}</td></tr>` : '').join('')}</tbody></table></div>
    <div class="section"><h2>By week</h2><table><thead><tr><th>Week</th><th class="n">Deals</th><th class="n">Planned</th></tr></thead><tbody>${Object.entries(a.byWeek).map(([w, x]) => `<tr><td>${esc(w)}</td><td class="n">${x.count}</td><td class="n">${usd(x.planned)}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="section"><h2>Activities done this block</h2>${types.length ? `<div class="scroll"><table><thead><tr><th>Rep</th>${types.map(t => `<th class="n">${esc(t)}</th>`).join('')}</tr></thead><tbody>${Object.entries(a.activity).map(([e, o]) => `<tr><td>${esc(nameOf(e))}</td>${types.map(t => `<td class="n">${o[t] || 0}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="meta">None logged yet.</p>'}</div>`;
  bindBlock(analyticsView);
}

start();
