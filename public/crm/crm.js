// Sungrown CRM (/crm/): Deals board, Lead engine, Organizations, Activities, Analytics. Talks to /api/crm/*.
// Sign-in is the shared staff session. The server enforces every permission; the page only hides what you can't use.
import {contactLinks, quickLog, filterDrawer, foldable, CALL_OUTCOMES, movers} from './views.js';
const $ = s => document.querySelector(s);
const wide = () => matchMedia('(min-width: 760px)').matches;
const app = $('#app'), nav = $('#nav'), who = $('#who'), notice = $('#notice'), drawer = $('#drawer'), din = $('#drawer-in');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const usd = n => '$' + Math.round(Number(n || 0)).toLocaleString('en-US');
const label = iso => iso ? new Date(iso.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'}) : '';
const when = iso => iso ? new Date(iso).toLocaleString('en-US', {timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) : '';
// Records edited in the app keep their values on import; these are the fields where the file said something else.
// Tick a row to take the file's value; unticked rows keep the app value and stay protected.
const conflictTable = (list, total = list.length, what = 'record', first = false) => (first ? `<p class="notice-inline"><b>First import since the update.</b> Older edits made here can't be told apart from the file's values, so nothing in an existing ${what} is overwritten: every difference is listed below, blanks included. Tick the ones where the file is right.</p>` : '') + (!total ? '' : `<p class="meta"><b>${total} conflict${total > 1 ? 's' : ''}</b>: the app value is kept unless you tick "Use file".${total > list.length ? ` First ${list.length} shown; "all" also covers the rest.` : ''}</p><div class="scroll"><table class="stack conflicts"><thead><tr><th><label class="check"><input type="checkbox" data-accall> Use file (all)</label></th><th>Record</th><th>Field</th><th>Kept (app)</th><th>In the file</th></tr></thead><tbody>${list.map(c => `<tr><td data-l="Use file"><input type="checkbox" data-acc="${esc(c.id + '|' + c.field)}" aria-label="Use the file's ${esc(c.field)} for ${esc(c.name)}"></td><td data-l="Record">${esc(c.name)}${c.id && !/^[0-9a-f-]{30,}$/.test(c.id) ? ` <span class="meta">${esc(c.id)}</span>` : ''}</td><td data-l="Field">${esc(c.field)}</td><td data-l="Kept (app)">${esc(c.app || '(blank)')}</td><td data-l="In the file">${esc(c.file)}</td></tr>`).join('')}</tbody></table></div>`);
// What the admin ticked in a conflict table, for the import request.
function accepted(el) {
  const all = el.querySelector('[data-accall]');
  if (all) all.onchange = () => el.querySelectorAll('[data-acc]').forEach(x => { x.checked = all.checked; });
  return () => all && all.checked ? {acceptAll: true} : {accept: [...el.querySelectorAll('[data-acc]:checked')].map(x => x.dataset.acc)};
}
const historyBlock = rows => `<details class="section"><summary><h2>Edit history</h2></summary>${rows.length ? `<ul class="feed">${rows.map(h => `<li><b>${esc(h.field)}</b>: ${esc(h.before || '(blank)')} → ${esc(h.after || '(blank)')}<span class="meta">${when(h.at)} · ${esc(h.who)}</span></li>`).join('')}</ul>` : '<p class="meta">No changes recorded yet. Edits made here and changes from imports are listed from Dec 27, 2026.</p>'}</details>`;
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const monday = iso => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const tags = d => [d.type === 'Recovery' && '<span class="tag recover">Recover</span>', ...(d.labels || []).map(l => `<span class="tag ${l.toLowerCase()}">${esc(l)}</span>`), d.role && `<span class="tag">${esc(d.role)}</span>`, d.status === 'won' && '<span class="tag won">Won</span>', d.status === 'lost' && '<span class="tag lost">Lost</span>'].filter(Boolean).join('');
const actName = t => (meta.activityNames || {})[t] || t;
const readFile = f => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsText(f); });

let me = null, meta = {}, people = {reps: [], people: []}, blocks = [], block = null;
let f = {rep: 'me', week: 'all', label: 'all', q: ''};
try { Object.assign(f, JSON.parse(sessionStorage.getItem('crm-f') || '{}')); block = sessionStorage.getItem('crm-block'); } catch {}
const keep = () => { try { sessionStorage.setItem('crm-f', JSON.stringify(f)); if (block) sessionStorage.setItem('crm-block', block); } catch {} };

async function api(path, body) {
  const init = {credentials: 'same-origin', headers: {}};
  if (body !== undefined && !/preview|export\//.test(path)) storeCache = null;   // any change can move the store numbers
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
  who.innerHTML = `<span>${esc(me.name)}${me.can.work ? '' : ' · view only'}</span><details class="tools"><summary>Tools</summary><div>${TOOLS.map(([h, l]) => `<a href="${h}">${esc(l)}</a>`).join('')}${me.can.admin ? '<a href="/admin/users/">Users</a>' : ''}</div></details><button id="out">Sign out</button>`;
  $('#out').onclick = guard(async () => { await fetch('/api/returns/logout', {method: 'POST', headers: {'x-csrf-token': me.csrf}, credentials: 'same-origin'}); me = null; start(); });
  people = await api('people');
  blocks = (await api('blocks')).blocks;
  if (!block || !blocks.some(b => b.block === block)) block = blocks.find(b => b.block <= meta.today)?.block || blocks[0]?.block || null;
  route();
  autoSync();
}
// The first person to open the CRM each day pulls WA orders from BigQuery (the server skips it if today's sync is done).
async function autoSync() {
  const s = meta.ordersSync;
  if (!meta.bigQuery || (s && s.day === meta.today && s.auto) || (s && s.failedAt && Date.now() - Date.parse(s.failedAt) < 3600000)) return;
  try { const r = await api('orders/sync', {auto: true}); if (!r.skipped) { meta = await api('me'); flash(`Orders refreshed from BigQuery: ${r.count} in the last ${Math.round((Date.parse(r.to) - Date.parse(r.from)) / 864e5)} days.`); } } catch { meta = await api('me').catch(() => meta); }
}
const syncLine = () => { const s = meta.ordersSync; return !s ? 'Not synced from BigQuery yet.' : s.ok === false ? `<b>Last sync failed</b> ${when(s.failedAt)}: ${esc(s.error)}${s.at ? ` Last good sync ${when(s.at)}.` : ''}` : `Synced from BigQuery ${when(s.at)} (${esc(s.by)}): ${s.count} orders ${label(s.from)}–${label(s.to)}, ${s.removed} removed, ${s.skipped} cancelled skipped.`; };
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
// Master market switch: NJ, WA or All. Every list, board, the dashboard and the lead engine follow it.
let market = sessionStorage.getItem('crm-market') || 'All';
const inMarket = m => market === 'All' || m === market;
const VIEWS = [['deals', 'Deals'], ['dashboard', 'Dashboard'], ['planner', 'Planner'], ['engine', 'Lead engine'], ['orgs', 'Organizations'], ['people', 'People'], ['activities', 'Activities'], ['analytics', 'Analytics'], ['data', 'Data'], ['help', 'Help']];
// The other staff tools, linked from every CRM page.
const TOOLS = [['/vmi/team/', 'VMI'], ['/qbr/', 'QBRs'], ['/performance/', 'Performance'], ['/support/team/', 'Returns & support'], ['/academy/', 'Academy']];
function route() {
  if (!me) return;
  const v = (location.hash.slice(1) || 'deals').split('/')[0];
  nav.innerHTML = VIEWS.filter(([k]) => k !== 'data' || me.can.admin).map(([k, l]) => `<a href="#${k}" class="${k === v || (k === 'orgs' && v === 'store') ? 'on' : ''}">${l}</a>`).join('')
    + `<span class="mkt" role="group" aria-label="Market">${['NJ', 'WA', 'All'].map(m => `<button data-mkt="${m}" class="${m === market ? 'on' : ''}" aria-pressed="${m === market}">${m}</button>`).join('')}</span>`;
  nav.querySelectorAll('[data-mkt]').forEach(b => b.onclick = () => { market = b.dataset.mkt; try { sessionStorage.setItem('crm-market', market); } catch {} route(); });
  closeDrawer();
  const go = {deals: dealsView, dashboard: dashboardView, planner: plannerView, engine: engineView, orgs: orgsView, store: storeView, people: peopleView, activities: activitiesView, analytics: analyticsView, help: helpView, data: dataView}[v] || dealsView;
  guard(go)();
}
addEventListener('hashchange', route);

const blockPicker = () => blocks.length ? `<div><label class="f" for="blk">Block</label><select id="blk">${blocks.map(b => `<option value="${b.block}" ${b.block === block ? 'selected' : ''}>${esc(b.label)} · ${label(b.block)} (${b.deals} deals)</option>`).join('')}</select></div>` : '';
const bindBlock = then => { const s = $('#blk'); if (s) s.onchange = () => { block = s.value; keep(); then(); }; };
const repName = d => d.ownerName || (people.people.find(p => p.email === d.owner) || {}).name || d.owner;
const mine = d => d.owner === me.email || (d.ownerName || '').toLowerCase() === (me.name || '').toLowerCase();

/* ---------- Deals board ---------- */
// Five boards, as in Pipedrive: WA / NJ Monthly Orders (4-week lead blocks), WA / NJ New Business, New Market Opportunities.
let pipe = sessionStorage.getItem('crm-pipe') || 'wa-monthly';
const boards = () => meta.pipelines.filter(p => market === 'All' || p.market === market || p.market === 'All');
const P = () => { const list = boards(); let p = list.find(x => x.key === pipe); if (!p) { p = list[0]; pipe = p.key; } return p; };
const stageInfo = k => meta.pipelines.flatMap(p => p.stages).find(s => s.key === k) || {};
const daysSince = iso => iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 864e5) : 0;
const stale = d => { const r = stageInfo(d.stage).rot; return d.status === 'open' && r && daysSince(d.stageAt || d.created) > r; };
const lateDeal = (d, thisWeek) => d.due < thisWeek && d.status === 'open' && !stageInfo(d.stage).won && !stageInfo(d.stage).lost && P().blocks;
let boardDeals = [];
async function dealsView() {
  const p = P();
  if (!f.show) f.show = 'open';
  const data = p.blocks ? (block ? await api(`deals?pipeline=${p.key}&block=${block}`) : {deals: []}) : await api(`deals?pipeline=${p.key}${f.show === 'closed' ? '&closed=1' : ''}`);
  const deals = boardDeals = data.deals;
  const reps = [...new Set(deals.map(repName))].sort();
  const weeks = [...new Set(deals.map(d => d.week))].sort((a, b) => a - b);
  const labelsOn = [...new Set(['VMI', 'Growth', ...deals.flatMap(d => d.labels || [])])];
  const focus = d => f.rep === 'all' || f.rep === 'me' ? mine(d) : repName(d) === f.rep;
  // A rep's view still shows the rest of any group they work (Floyd's), dimmed, so the whole company stays in view.
  const focusGroups = new Set(deals.filter(d => d.group && focus(d)).map(d => d.group));
  const shown = deals.filter(d => (f.rep === 'all' || focus(d) || (f.group !== false && d.group && focusGroups.has(d.group))) && (!p.blocks || f.week === 'all' || String(d.week) === f.week)
    && (f.label === 'all' || (f.label === 'Recovery' ? d.type === 'Recovery' : (d.labels || []).includes(f.label))) && (!f.q || (d.title + ' ' + (d.orgName || '') + ' ' + (d.group || '')).toLowerCase().includes(f.q.toLowerCase())));
  const counted = shown.filter(d => f.rep === 'all' || focus(d));
  const thisWeek = monday(meta.today);
  const planned = counted.reduce((a, d) => a + (d.planned || d.value || 0), 0), approved = counted.filter(d => stageInfo(d.stage).won || d.status === 'won').reduce((a, d) => a + (d.value || 0), 0);
  const dimOn = list => f.rep !== 'all' && list.some(focus) ? (d => !focus(d)) : (() => false);
  const dimAll = f.rep !== 'all' ? (d => !focus(d)) : (() => false);
  const card = (d, dim) => `<article class="card${dim ? ' dim' : ''}${stale(d) ? ' stale' : ''}" draggable="${me.can.work}" data-id="${d.id}"><b>${esc(d.orgName || d.title)}</b><span class="meta">${p.blocks ? esc(d.title.split(' | ')[0]) + ' · ' : ''}${esc(repName(d))}${d.group && f.group === false ? ' · ' + esc(d.group) : ''}</span><div>${tags(d)}${stale(d) ? `<span class="tag lost">Stale ${daysSince(d.stageAt || d.created)}d</span>` : ''}</div><div class="ln2"><span>${usd(d.value)}</span><span class="${lateDeal(d, thisWeek) ? 'late' : ''}">${d.nextActivity ? 'Next: ' + label(d.nextActivity) : p.blocks ? 'Due ' + label(d.due) : label(d.created)}</span></div></article>`;
  const groupCard = (g, list) => {
    const dim = dimOn(list), byRep = {};
    list.forEach(d => { const r = repName(d); byRep[r] ??= {n: 0, v: 0}; byRep[r].n++; byRep[r].v += d.value || 0; });
    return `<article class="card group"><button class="ghead" data-group="${esc(g)}"><b>${esc(g)}</b><span>${list.length} deals · ${usd(list.reduce((a, d) => a + (d.value || 0), 0))}</span></button>
      <p class="greps">${Object.entries(byRep).sort((x, y) => y[1].v - x[1].v).map(([r, x]) => `<span>${esc(r)} ${x.n} · ${usd(x.v)}</span>`).join('')}</p>
      <ul class="subs">${list.map(d => `<li class="sub${dim(d) ? ' dim' : ''}${f.rep !== 'all' && focus(d) ? ' own' : ''}${stale(d) ? ' stale' : ''}" draggable="${me.can.work}" data-id="${d.id}"><span class="sn">${esc(String(d.orgName || d.title).replace(g, '').replace(/^\s*[-–|:]\s*/, '') || d.orgName || d.title)}</span><span class="sr">${esc(repName(d))}</span><span class="sv">${usd(d.value)}</span>${(d.labels || []).includes('VMI') ? '<span class="tag vmi">VMI</span>' : ''}${d.type === 'Recovery' ? '<span class="tag recover">Recover</span>' : ''}</li>`).join('')}</ul></article>`;
  };
  const column = st => {
    const list = shown.filter(d => d.stage === st.key);
    const byGroup = new Map(); if (f.group !== false) list.forEach(d => { if (d.group) byGroup.set(d.group, [...(byGroup.get(d.group) || []), d]); });
    const groups = [...byGroup].filter(([, l]) => l.length > 1), inGroup = new Set(groups.flatMap(([, l]) => l.map(d => d.id)));
    const single = list.filter(d => !inGroup.has(d.id));
    const sumList = list.filter(d => f.rep === 'all' || focus(d));
    return `<section class="col" data-stage="${st.key}"><h3><span>${esc(st.name)}</span><span>${sumList.length}</span></h3><p class="sum">${usd(sumList.reduce((a, d) => a + (d.value || 0), 0))}</p>
      ${groups.sort((x, y) => x[0].localeCompare(y[0])).map(([g, l]) => groupCard(g, l)).join('')}${single.map(d => card(d, dimAll(d))).join('')}</section>`;
  };
  app.innerHTML = `<div class="head"><div><h1>${esc(p.name)}</h1><p class="meta">${p.blocks ? (block ? esc(blocks.find(b => b.block === block)?.label || '') + ' · ' + label(block) + ' to ' + label(addDays(block, 26)) : 'No blocks yet. Run the lead engine to create one.') : f.show === 'closed' ? 'Open deals plus those closed in the last 90 days.' : 'Open deals.'}</p></div>
    <div class="actions">${me.can.work ? '<button class="btn quiet" id="newdeal">Add deal</button>' : ''}</div></div>
    ${filterDrawer(`<div><label class="f" for="fpipe">Board</label><select id="fpipe">${boards().map(x => `<option value="${x.key}" ${x.key === p.key ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
      ${p.blocks ? blockPicker() : `<div><label class="f" for="fshow">Show</label><select id="fshow"><option value="open">Open deals</option><option value="closed" ${f.show === 'closed' ? 'selected' : ''}>Include closed (90 days)</option></select></div>`}
      <div><label class="f" for="frep">Rep</label><select id="frep"><option value="me">My deals</option><option value="all" ${f.rep === 'all' ? 'selected' : ''}>Everyone</option>${reps.map(r => `<option ${f.rep === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></div>
      ${p.blocks ? `<div><label class="f" for="fwk">Week</label><select id="fwk"><option value="all">All 4 weeks</option>${weeks.map(w => `<option value="${w}" ${String(w) === f.week ? 'selected' : ''}>W${w}</option>`).join('')}</select></div>` : ''}
      <div><label class="f" for="flab">Label</label><select id="flab">${['all', ...labelsOn, ...(p.blocks ? ['Recovery'] : [])].map(l => `<option value="${esc(l)}" ${f.label === l ? 'selected' : ''}>${l === 'all' ? 'All deals' : esc(l)}</option>`).join('')}</select></div>
      <div class="grow"><label class="f" for="fq">Search</label><input type="text" id="fq" value="${esc(f.q)}" placeholder="Store, group or title"></div>
      <div><label class="f" for="fgrp">Groups</label><select id="fgrp"><option value="1">Stacked</option><option value="0" ${f.group === false ? 'selected' : ''}>Store by store</option></select></div>`, [f.rep !== 'me', p.blocks && f.week !== 'all', f.label !== 'all', !!f.q, f.group === false, f.show === 'closed'].filter(Boolean).length, wide() || !!f.q)}
    <div class="stats"><div class="stat"><b>${counted.length}</b><span>${f.rep === 'all' ? 'deals' : 'deals (' + esc(f.rep === 'me' ? 'mine' : f.rep) + ')'}</span></div><div class="stat"><b>${usd(planned)}</b><span>${p.blocks ? 'planned' : 'pipeline value'}</span></div><div class="stat"><b>${usd(approved)}</b><span>${p.blocks ? 'approved' : 'won'}</span></div>${p.blocks ? `<div class="stat"><b>${planned ? Math.round(approved / planned * 100) : 0}%</b><span>of plan</span></div>` : ''}</div>
    <div class="board" id="board">${p.stages.map(column).join('')}</div>`;
  $('#fpipe').onchange = e => { pipe = e.target.value; sessionStorage.setItem('crm-pipe', pipe); f.week = 'all'; f.label = 'all'; keep(); dealsView(); };
  for (const [id, k] of [['frep', 'rep'], ['fwk', 'week'], ['flab', 'label'], ['fshow', 'show']]) if ($('#' + id)) $('#' + id).onchange = e => { f[k] = e.target.value; keep(); dealsView(); };
  $('#fgrp').onchange = e => { f.group = e.target.value === '1'; keep(); dealsView(); };
  $('#fq').oninput = e => { f.q = e.target.value; keep(); clearTimeout(dealsView.t); dealsView.t = setTimeout(() => { dealsView().then(() => { const i = $('#fq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 300); };
  bindBlock(dealsView);
  if ($('#newdeal')) $('#newdeal').onclick = newDeal;
  app.querySelectorAll('[data-group]').forEach(b => b.onclick = guard(e => { e.stopPropagation(); groupPanel(b.dataset.group); }));
  app.querySelectorAll('.card[data-id], .sub[data-id]').forEach(c => {
    c.onclick = guard(e => { e.stopPropagation(); dealPanel(c.dataset.id); });
    c.ondragstart = e => { e.stopPropagation(); e.dataTransfer.setData('text/plain', c.dataset.id); c.classList.add('dragging'); };
    c.ondragend = () => c.classList.remove('dragging');
  });
  app.querySelectorAll('.col').forEach(col => {
    col.ondragover = e => { e.preventDefault(); col.classList.add('over'); };
    col.ondragleave = () => col.classList.remove('over');
    col.ondrop = guard(async e => { e.preventDefault(); col.classList.remove('over'); const id = e.dataTransfer.getData('text/plain'); const d = deals.find(x => x.id === id); if (!d || d.stage === col.dataset.stage) return; await api('deal', {id, stage: col.dataset.stage, _updated: d._updated}); dealsView(); });
  });
}

// The whole company at once: every deal on this board for the group, totals by rep and by stage.
function groupPanel(g) {
  const list = boardDeals.filter(d => d.group === g), p = P();
  const byRep = {};
  list.forEach(d => { const r = repName(d); byRep[r] ??= {n: 0, planned: 0, won: 0, open: 0}; const x = byRep[r]; x.n++; x.planned += d.planned || d.value || 0; if (stageInfo(d.stage).won || d.status === 'won') x.won += d.value || 0; if (d.status === 'open' && !stageInfo(d.stage).won) x.open += d.value || 0; });
  const tot = Object.values(byRep).reduce((a, x) => ({n: a.n + x.n, planned: a.planned + x.planned, won: a.won + x.won, open: a.open + x.open}), {n: 0, planned: 0, won: 0, open: 0});
  openDrawer(`<p class="meta">${esc(p.name)}${p.blocks && block ? ' · ' + esc(blocks.find(b => b.block === block)?.label || '') : ''}</p><h2>${esc(g)}</h2>
    <div class="stats"><div class="stat"><b>${tot.n}</b><span>deals</span></div><div class="stat"><b>${usd(tot.planned)}</b><span>${p.blocks ? 'planned' : 'value'}</span></div><div class="stat"><b>${usd(tot.won)}</b><span>${p.blocks ? 'approved' : 'won'}</span></div></div>
    <h3>By rep</h3><table><thead><tr><th>Rep</th><th class="n">Deals</th><th class="n">${p.blocks ? 'Planned' : 'Value'}</th><th class="n">${p.blocks ? 'Approved' : 'Won'}</th></tr></thead><tbody>${Object.entries(byRep).sort((a, b) => b[1].planned - a[1].planned).map(([r, x]) => `<tr><td>${esc(r)}</td><td class="n">${x.n}</td><td class="n">${usd(x.planned)}</td><td class="n">${usd(x.won)}</td></tr>`).join('')}</tbody></table>
    <h3>Deals</h3>${p.stages.map(st => { const l = list.filter(d => d.stage === st.key); return l.length ? `<p class="meta" style="margin:10px 0 2px">${esc(st.name)}</p><ul class="feed">${l.map(d => `<li class="${mine(d) ? '' : 'dimrow'}"><a href="#" data-deal="${d.id}">${esc(d.orgName || d.title)}</a> · ${esc(repName(d))} · <b>${usd(d.value)}</b>${p.blocks ? ` <span class="meta">${esc(d.title.split(' | ')[0])}</span>` : ''}</li>`).join('')}</ul>` : ''; }).join('')}`);
  din.querySelectorAll('[data-deal]').forEach(a => a.onclick = guard(e => { e.preventDefault(); dealPanel(a.dataset.deal); }));
}

async function newDeal() {
  const orgs = (await api('orgs')).orgs.filter(o => !o.closed);
  const p = P();
  openDrawer(`<h2>Add a deal</h2><p class="meta">${p.key === 'new-markets' ? 'A partner or opportunity in a new state. It doesn\'t need to be on the store list.' : p.blocks ? 'A store outside this block\'s leads.' : 'A new product line for an existing store, or a new store.'}</p>
    <label class="f" for="nd-pipe">Board</label><select id="nd-pipe">${boards().map(x => `<option value="${x.key}" ${x.key === p.key ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
    <label class="f" for="nd-org" style="margin-top:10px">Organization</label><input type="text" id="nd-org" list="nd-orgs" placeholder="Store, group, or a new company name"><datalist id="nd-orgs">${orgs.map(o => `<option value="${esc(o.name)}">`).join('')}</datalist>
    <label class="f" for="nd-title" style="margin-top:10px">Title (optional)</label><input type="text" id="nd-title" placeholder="e.g. Full Spec All-In-Ones · new line">
    <div class="row2" style="margin-top:10px"><div><label class="f" for="nd-val">Value ($)</label><input type="number" id="nd-val" min="0" step="100"></div><div><label class="f" for="nd-due">${p.blocks ? 'Due week (Monday)' : 'Expected close'}</label><input type="date" id="nd-due" value="${monday(meta.today)}"></div></div>
    <div class="actions"><button class="btn pri" id="nd-go">Add deal</button></div>`);
  $('#nd-go').onclick = guard(async () => {
    const name = $('#nd-org').value.trim(), org = orgs.find(o => o.name === name), pk = $('#nd-pipe').value;
    if (!name && !$('#nd-title').value.trim()) throw Error('Enter an organization or a title.');
    await api('deal', {orgId: org?.id, orgName: name, title: $('#nd-title').value, value: $('#nd-val').value, due: $('#nd-due').value, block, pipeline: pk});
    const pp = meta.pipelines.find(x => x.key === pk); flash(`Deal added to ${pp.name} · ${pp.stages[0].name}.`); closeDrawer();
    if (pk !== pipe) { pipe = pk; sessionStorage.setItem('crm-pipe', pipe); } dealsView();
  });
}

// Stage progress bar: one segment per stage, filled up to the deal's stage; click a segment to move it there.
function progress(d, can) {
  const st = (meta.pipelines.find(x => x.key === d.pipeline) || meta.pipelines[0]).stages, cur = Math.max(0, st.findIndex(x => x.key === d.stage)), at = st[cur];
  const end = at.won ? ' won' : at.lost ? ' lost' : '', days = daysSince(d.stageAt || d.created);
  return `<div class="prog${end}"><div class="prog-bar">${st.map((x, i) => `<button type="button" data-st="${x.key}" class="seg${i < cur ? ' done' : ''}${i === cur ? ' on' : ''}" title="${esc(x.name)}" aria-label="${esc(x.name)}${i === cur ? ' (current stage)' : ''}" ${can ? '' : 'disabled'}></button>`).join('')}</div>
    <div class="prog-cap"><b>${esc(at.name)}</b><span>Stage ${cur + 1} of ${st.length}${d.status === 'open' && days ? ` · ${days} day${days === 1 ? '' : 's'} here` : ''}${d.status !== 'open' ? ' · ' + esc(d.status) : ''}</span></div>
    <div class="prog-names">${st.map((x, i) => `<span class="${i === cur ? 'on' : ''}">${esc(x.name.replace(/^\s*\d+:\s*/, ''))}</span>`).join('')}</div></div>`;
}
async function dealPanel(id) {
  const {deal: d, activities, history, orders, people: dpeople = []} = await api('deal?id=' + id);
  const can = me.can.work;
  const facts = `<dl class="kv"><dt>Title</dt><dd>${esc(d.title)}</dd><dt>Owner</dt><dd>${esc(repName(d))}</dd><dt>Planned</dt><dd>${usd(d.planned)} (${esc(d.type || 'Manual')})</dd>${d.group ? `<dt>Group</dt><dd><a href="#" data-grp="${esc(d.group)}">${esc(d.group)}</a></dd>` : ''}${d.approvedAt ? `<dt>Date approved</dt><dd>${label(d.approvedAt)}</dd>` : ''}${d.finalized ? `<dt>Finalized date &amp; amount</dt><dd>${esc(d.finalized)}</dd>` : ''}${d.contact ? `<dt>Contact</dt><dd>${esc(d.contact)}</dd>` : ''}${d.address ? `<dt>Address</dt><dd>${esc(d.address)}</dd>` : ''}${d.orgId ? `<dt>Store</dt><dd><a href="#store/${encodeURIComponent(d.orgId)}">Open store page</a></dd>` : ''}${d.status !== 'open' ? `<dt>Closed</dt><dd>${esc(d.status)}${d.lostReason ? ' · ' + esc(d.lostReason) : ''}</dd>` : ''}</dl>
    ${(d.stores || []).length > 1 ? `<p class="meta">Stores: ${d.stores.map(s => esc(s.name) + (s.vmi ? ' (VMI)' : '')).join(', ')}</p>` : ''}`;
  const fields = can ? `<div class="row2"><div><label class="f" for="dv">Value ($)</label><input type="number" id="dv" value="${d.value ?? 0}" min="0" step="50"></div><div><label class="f" for="dd">Due week</label><input type="date" id="dd" value="${d.due}"></div></div>
    <div class="row2" style="margin-top:10px"><div><label class="f" for="dl">Lost reason</label><select id="dl"><option value="">—</option>${meta.lostReasons.map(r => `<option ${d.lostReason === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></div><div><label class="f" for="do">Owner</label><select id="do">${[...people.reps, ...(people.reps.some(p => p.email === d.owner) ? [] : [{email: d.owner, name: repName(d)}])].map(p => `<option value="${esc(p.email)}" ${p.email === d.owner ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></div>
    <div class="row2" style="margin-top:10px"><div><label class="f" for="dfin">Finalized date &amp; amount</label><select id="dfin"><option value="">—</option>${meta.finalized.map(x => `<option ${d.finalized === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div><div><label class="f" for="dpipe">Board</label><select id="dpipe">${meta.pipelines.map(x => `<option value="${x.key}" ${x.key === d.pipeline ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div></div>
    <label class="f" style="margin-top:10px">Labels</label><div class="labels">${meta.labels.map(l => `<label class="check"><input type="checkbox" data-lab="${esc(l)}" ${(d.labels || []).includes(l) ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</div>
    <div class="actions"><button class="btn pri" id="dsave">Save</button>${d.status === 'open' ? '<button class="btn quiet" id="dwon">Mark won</button><button class="btn quiet" id="dlost">Mark lost</button>' : '<button class="btn quiet" id="dopen">Reopen</button>'}</div>` : '';
  const fullForm = can ? `<div class="grid3"><div><label class="f" for="at">Type</label><select id="at">${meta.activityTypes.map(t => `<option value="${t}">${esc(actName(t))}</option>`).join('')}</select></div><div><label class="f" for="ad">Date</label><input type="date" id="ad" value="${meta.today}"></div><div><label class="f">&nbsp;</label><label class="check"><input type="checkbox" id="adone" checked> Done</label></div></div>
    <label class="f" for="aout" style="margin-top:8px">Outcome</label><select id="aout"><option value="">—</option>${meta.outcomes.map(o => `<option>${esc(o)}</option>`).join('')}</select>
    ${dpeople.length ? `<label class="f" for="ap" style="margin-top:8px">With</label><select id="ap"><option value="">—</option>${dpeople.map(x => `<option value="${x.id}" ${x.leadBuyer ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}
    <label class="f" for="an" style="margin-top:8px">What happened / what's next</label><textarea id="an" placeholder="e.g. Buyer approved as-is; budget tight until Jan 1"></textarea><div class="actions"><button class="btn" id="aadd">Log activity</button></div>` : '';
  // Phone order: who and what first, one-tap logging, tappable contacts, stage; the 20-odd fields fold away.
  openDrawer(`<p class="meta">${esc(d.title.split(' | ')[0])} · due ${label(d.due)}${d.mode ? ' · ' + esc(d.mode) : ''} · ${usd(d.value)}</p><h2>${esc(d.orgName || d.title)}</h2><div>${tags(d)}</div>
    ${can ? quickLog(dpeople) : ''}
    ${dpeople.length ? `<ul class="feed people">${dpeople.map(x => `<li><a href="#" data-person="${x.id}">${esc(x.name)}</a>${x.leadBuyer ? ' <span class="tag vmi">Lead buyer</span>' : ''}${x.role ? ' · ' + esc(x.role) : ''}<span class="meta">${contactLinks(x)}</span></li>`).join('')}</ul>` : ''}
    <p class="meta">${esc(d.pipelineName)}</p>
    ${progress(d, can)}
    ${foldable('Deal details', facts + fields, wide())}
    <h3>Activities</h3>
    <ul class="feed">${activities.map(a => `<li class="${a.done ? 'done' : ''}"><label class="check"><input type="checkbox" data-act="${a.id}" ${a.done ? 'checked' : ''} ${can ? '' : 'disabled'}><span><b>${esc(actName(a.type))}</b>${a.outcome ? ' · ' + esc(a.outcome) : ''} · ${esc(a.subject)}${a.note ? '<br>' + esc(a.note) : ''}<span class="meta">${label(a.due)} · ${esc(a.ownerName || '')}</span></span></label></li>`).join('') || '<li class="meta">No activities yet.</li>'}</ul>
    ${can ? foldable('Log another type or plan one', fullForm, false) : ''}
    <h3>Recent orders</h3><ul class="feed">${orders.map(o => `<li>${label(o.date)} · ${esc(o.client)} · <b>${usd(o.total)}</b> <span class="meta">#${esc(o.orderNo)}</span></li>`).join('') || '<li class="meta">No orders in the last 8 weeks.</li>'}</ul>
    <h3>History</h3>${can ? `<div class="cmtform"><input type="text" id="hn" placeholder="Add a note"><button class="btn quiet" id="hadd">Add</button></div>` : ''}
    <ul class="feed">${history.map(h => `<li>${esc(h.text)}<span class="meta">${esc(h.who)} · ${when(h.at)}</span></li>`).join('')}</ul>`);
  const save = async body => { await api('deal', {id: d.id, _updated: d._updated, ...body}); await dealPanel(d.id); if ((location.hash || '#deals').startsWith('#deals')) dealsView().then(() => drawer.classList.remove('hidden')); };
  din.querySelectorAll('[data-st]').forEach(b => b.onclick = guard(() => save({stage: b.dataset.st})));
  din.querySelectorAll('[data-org]').forEach(a => a.onclick = guard(e => { e.preventDefault(); orgPanel(a.dataset.org); }));
  din.querySelectorAll('[data-person]').forEach(a => a.onclick = guard(e => { e.preventDefault(); personPanel(a.dataset.person); }));
  din.querySelectorAll('[data-grp]').forEach(a => a.onclick = guard(e => { e.preventDefault(); if (boardDeals.some(x => x.group === a.dataset.grp)) groupPanel(a.dataset.grp); }));
  if (!can) return;
  const owner = () => { const o = $('#do'); return {owner: o.value, ownerName: o.options[o.selectedIndex].text}; };
  $('#dsave').onclick = guard(() => save({value: $('#dv').value, due: $('#dd').value, lostReason: $('#dl').value, finalized: $('#dfin').value, labels: [...din.querySelectorAll('[data-lab]:checked')].map(x => x.dataset.lab), ...owner(), ...($('#dpipe').value !== d.pipeline ? {pipeline: $('#dpipe').value} : {})}));
  if ($('#dwon')) $('#dwon').onclick = guard(() => save({status: 'won'}));
  if ($('#dlost')) $('#dlost').onclick = guard(() => save({status: 'lost', lostReason: $('#dl').value}));
  if ($('#dopen')) $('#dopen').onclick = guard(() => save({status: 'open'}));
  $('#aadd').onclick = guard(async () => { await api('activity', {dealId: d.id, personId: $('#ap') ? $('#ap').value : '', type: $('#at').value, outcome: $('#aout').value, due: $('#ad').value, done: $('#adone').checked, note: $('#an').value}); flash('Activity logged.'); dealPanel(d.id); });
  let qtype = 'call';
  din.querySelectorAll('[data-q]').forEach(b => b.onclick = () => {
    qtype = b.dataset.q; din.querySelectorAll('[data-q]').forEach(x => x.classList.toggle('on', x === b));
    $('#qform').hidden = false; $('#qout').hidden = qtype !== 'call'; $('#qn').focus();
  });
  $('#qcancel').onclick = () => { $('#qform').hidden = true; din.querySelectorAll('[data-q]').forEach(x => x.classList.remove('on')); };
  $('#qsave').onclick = guard(async () => {
    const out = qtype === 'call' ? (din.querySelector('[name=qout]:checked') || {}).value : 'Completed';
    await api('activity', {dealId: d.id, personId: $('#qp') ? $('#qp').value : '', type: qtype, outcome: CALL_OUTCOMES.includes(out) || out === 'Completed' ? out : '', due: meta.today, done: true, note: $('#qn').value});
    flash({call: 'Call', visit: 'Visit', sample: 'Sample'}[qtype] + ' logged.'); dealPanel(d.id);
  });
  din.querySelectorAll('[data-act]').forEach(c => c.onchange = guard(async () => { await api('activity', {id: c.dataset.act, done: c.checked}); dealPanel(d.id); }));
  $('#hadd').onclick = guard(async () => { const t = $('#hn').value.trim(); if (!t) return; await api('deal', {id: d.id, _updated: d._updated, note: t}); dealPanel(d.id); });
}

/* ---------- Lead engine ---------- */
async function engineView() {
  const next = blocks.length ? addDays(blocks[0].block, 28) : monday(meta.today);
  const settings = await api('engine/settings');
  app.innerHTML = `<div class="head"><div><h1>Lead engine</h1><p class="lede">Builds a 4-week block of deals from the store list and order history: scheduled leads by cadence, one recovery lead for slipping stores, split groups as Point / Support, VMI and Growth tagged. VMI stores also land on the VMI board.</p></div></div>
    ${meta.lastRun ? `<p class="meta">Last run: ${esc(meta.lastRun.label)} by ${esc(meta.lastRun.by)}, ${when(meta.lastRun.at)} · ${meta.lastRun.created} deals, ${meta.lastRun.vmiAdded} VMI board entries.</p>` : ''}
    <p class="meta">Store list: ${meta.storesImport ? `${meta.storesImport.count} rows, imported ${when(meta.storesImport.at)}` : 'not imported yet'} · Orders: ${meta.ordersSync?.at ? `synced from BigQuery ${when(meta.ordersSync.at)}${meta.ordersSync.ok === false ? ' (latest sync failed)' : ''}` : meta.ordersImport ? `imported ${when(meta.ordersImport.at)}` : 'not imported yet'} (<a href="#orgs">Organizations</a>)</p>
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
  const body = {start: $('#es').value, asOf: $('#ea').value, market};
  const r = await api('engine/preview', body), out = $('#eout');
  const fresh = r.leads.filter(l => !l.exists);
  const tbl = (obj, name, sort = true) => `<table><thead><tr><th>${name}</th><th class="n">Leads</th><th class="n">Value</th></tr></thead><tbody>${(sort ? Object.entries(obj).sort() : Object.entries(obj)).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${v.count}</td><td class="n">${usd(v.value)}</td></tr>`).join('')}</tbody></table>`;
  out.innerHTML = `<div class="stats"><div class="stat"><b>${r.totals.leads}</b><span>leads in ${esc(r.label)}${r.market !== 'All' ? ' · ' + esc(r.market) : ''}</span></div><div class="stat"><b>${usd(r.totals.value)}</b><span>planned value</span></div><div class="stat"><b>${fresh.length}</b><span>new (not created yet)</span></div><div class="stat"><b>${r.problems.length}</b><span>stores to review</span></div></div>
    ${me.can.admin ? `<div class="actions"><label class="check"><input type="checkbox" id="evmi" checked> Put VMI stores on the VMI board</label><button class="btn pri" id="egen" ${fresh.length ? '' : 'disabled'}>Create ${fresh.length} deals</button></div>` : ''}
    <div class="cols"><div>${tbl(r.totals.byWeek, 'Week', false)}</div><div>${tbl(r.totals.byType, 'Type')}</div></div>
    <div class="section"><h2>By rep</h2>${tbl(r.totals.byRep, 'Rep')}</div>
    ${r.problems.length ? `<div class="section"><h2>Stores to review</h2><p class="meta">These get no leads until fixed on the Organizations page.</p><ul class="problems">${r.problems.map(p => `<li><a href="#orgs" data-org="${esc(p.id)}">${esc(p.name || p.id)}</a>: ${esc(p.issue)}</li>`).join('')}</ul></div>` : ''}
    ${r.unmatched.length ? `<div class="section"><h2>Order names not matched to a store</h2><p class="meta">Add the name as an alias on the right store so its orders count.</p><ul class="problems">${r.unmatched.slice(0, 40).map(u => `<li>${esc(u.client)} · ${u.count} order${u.count > 1 ? 's' : ''}</li>`).join('')}</ul></div>` : ''}
    <div class="section"><h2>Leads</h2><p class="meta">Laid out like the Block Leads tab. Creating them puts each one in its board's Monthly Lead Pool (WA or NJ), and VMI stores on the VMI board for their due Monday.</p>
      <div class="filters"><div><label class="f" for="lrep">Rep</label><select id="lrep"><option value="">Everyone</option>${[...new Set(r.leads.map(l => l.rep))].sort().map(x => `<option>${esc(x)}</option>`).join('')}</select></div>
      <div><label class="f" for="lwk">Week</label><select id="lwk"><option value="">All 4 weeks</option>${[...new Set(r.leads.map(l => l.week))].sort((a, b) => a - b).map(w => `<option value="${w}">W${w}</option>`).join('')}</select></div>
      <div><label class="f" for="ltype">Type</label><select id="ltype"><option value="">All</option>${[...new Set(r.leads.map(l => l.type))].sort().map(x => `<option>${esc(x)}</option>`).join('')}</select></div><p class="meta" id="lcount"></p></div>
      <div class="scroll"><table class="stack"><thead><tr><th>Week</th><th>Rep</th><th>Title</th><th>Type</th><th>Due</th><th class="n">Value</th><th>Contact</th><th>Status</th></tr></thead><tbody id="lrows"></tbody></table></div></div>`;
  const drawLeads = () => {
    const rp = $('#lrep').value, wk = $('#lwk').value, ty = $('#ltype').value;
    const list = r.leads.filter(l => (!rp || l.rep === rp) && (!wk || String(l.week) === wk) && (!ty || l.type === ty));
    $('#lrows').innerHTML = list.map(l => `<tr><td data-l="Week">W${l.week}</td><td data-l="Rep">${esc(l.rep)}${l.role ? ` <span class="meta">${esc(l.role)}</span>` : ''}</td><td data-l="Title">${esc(l.title)}</td><td data-l="Type">${esc(l.type)}${(l.labels || []).includes('VMI') ? ' <span class="tag vmi">VMI</span>' : ''}</td><td data-l="Due">${label(l.due)}</td><td data-l="Value" class="n">${usd(l.value)}</td><td data-l="Contact">${esc(l.contact || '')}</td><td data-l="Status">${l.exists ? '<span class="chip">Already created</span>' : '<span class="chip ready">New</span>'}</td></tr>`).join('');
    $('#lcount').textContent = `${list.length} leads · ${usd(list.reduce((a, l) => a + (l.value || 0), 0))}`;
  };
  ['#lrep', '#lwk', '#ltype'].forEach(x => $(x).onchange = drawLeads); drawLeads();
  out.querySelectorAll('[data-org]').forEach(a => a.onclick = guard(e => { e.preventDefault(); orgPanel(a.dataset.org); }));
  if ($('#egen')) $('#egen').onclick = guard(async () => {
    if (!confirm(`Create ${fresh.length} deals in the Monthly Lead Pool for ${r.label}${r.market !== 'All' ? ' (' + r.market + ' only)' : ''}?`)) return;
    const g = await api('engine/generate', {...body, feedVmi: $('#evmi').checked});
    flash(`${g.created} deals created${g.vmiAdded ? `, ${g.vmiAdded} stores added to the VMI board` : ''}.`);
    blocks = (await api('blocks')).blocks; block = g.block; keep(); meta = await api('me'); preview();
  });
}

/* ---------- Dashboard (cadence) ---------- */
// Current 30 / 90 stores, orders and dollars per account per month, by segment; filters below the market switch.
const ATTRS = [['growth', 'Growth'], ['vmi', 'VMI'], ['preferred', 'Preferred Partner'], ['prospect', 'Prospect']];
const CADENCE = [['declining', 'Declining (last 90)'], ['increasing', 'Increasing (last 90)'], ['recover', 'Recover (no order in 30 days)'], ['resuscitate', 'Resuscitate (no order in 90+ days)']];
// One set of filters shared by the Dashboard, Organizations and People, so a view set up on one page carries to the others.
let dash = {attrs: [], cad: [], rep: '', territory: '', q: '', sort: 'r90'};
try { Object.assign(dash, JSON.parse(sessionStorage.getItem('crm-dash') || '{}')); } catch {}
const saveDash = () => { try { sessionStorage.setItem('crm-dash', JSON.stringify(dash)); } catch {} };
const STATUS_NAME = {current: 'Current', recover: 'Recover', resuscitate: 'Resuscitate', never: 'No orders yet'};
const matchStore = (r, opts = {}) => (!dash.attrs.length || dash.attrs.some(a => hasAttr(r, a))) && (!dash.cad.length || dash.cad.some(c => hasCad(r, c)))
  && (opts.noRep || !dash.rep || r.rep === dash.rep) && (!dash.territory || r.territory === dash.territory);
const attrTags = r => [r.growth && '<span class="tag growth">Growth</span>', r.vmi && '<span class="tag vmi">VMI</span>', r.tier === 'preferred' && '<span class="tag pref">Preferred</span>', r.tier === 'prospect' && '<span class="tag">Prospect</span>'].filter(Boolean).join(' ');
function filterPanel(rows, {search = 'Store or group', extra = ''} = {}) {
  const reps = [...new Set(rows.map(r => r.rep).filter(Boolean))].sort(), terrs = [...new Set(rows.map(r => r.territory).filter(Boolean))].sort();
  return `<div class="section dfilters"><div><p class="f">Attributes</p><div class="checks">${ATTRS.map(([k, l]) => `<label class="check"><input type="checkbox" data-attr="${k}" ${dash.attrs.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}</div></div>
    <div><p class="f">Cadence</p><div class="checks">${CADENCE.map(([k, l]) => `<label class="check"><input type="checkbox" data-cad="${k}" ${dash.cad.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}</div></div>
    <div class="filters" style="margin:0"><div><label class="f" for="frep2">Rep</label><select id="frep2"><option value="">Everyone</option>${reps.map(r => `<option ${dash.rep === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></div>
    <div><label class="f" for="fter">Territory</label><select id="fter"><option value="">All territories</option>${terrs.map(r => `<option ${dash.territory === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></div>${extra}
    <div class="grow"><label class="f" for="fq2">Search</label><input type="text" id="fq2" value="${esc(dash.q)}" placeholder="${esc(search)}"></div>
    <div><label class="f">&nbsp;</label><button class="btn quiet" id="fclear">Clear filters</button></div></div>
    <p class="meta" style="margin:6px 0 0">Ticked boxes in the same row widen the list (Growth or VMI); the two rows narrow each other (Growth and Declining). These filters carry across Dashboard, Organizations and People.</p></div>`;
}
function bindFilterPanel(draw, rerender) {
  app.querySelectorAll('[data-attr]').forEach(c => c.onchange = () => { dash.attrs = [...app.querySelectorAll('[data-attr]:checked')].map(x => x.dataset.attr); saveDash(); draw(); });
  app.querySelectorAll('[data-cad]').forEach(c => c.onchange = () => { dash.cad = [...app.querySelectorAll('[data-cad]:checked')].map(x => x.dataset.cad); saveDash(); draw(); });
  $('#frep2').onchange = e => { dash.rep = e.target.value; saveDash(); rerender ? rerender() : draw(); };
  $('#fter').onchange = e => { dash.territory = e.target.value; saveDash(); draw(); };
  $('#fq2').oninput = e => { dash.q = e.target.value; saveDash(); draw(); };
  $('#fclear').onclick = () => { dash = {attrs: [], cad: [], rep: '', territory: '', q: '', sort: dash.sort}; saveDash(); rerender ? rerender() : route(); };
}
// Export: CSV download always; a new tab in the shared export sheet when Google Sheets export is set up.
// Exports are for Sales, Managers and Admins. Both kinds go through the server, which checks the role and logs each one.
const exportBar = id => !me.can.export ? '' : `<div class="actions" style="margin:0"><button class="btn quiet sm" id="${id}-csv">Export CSV</button>${meta.sheetExport ? `<button class="btn quiet sm" id="${id}-sheet">Open in Google Sheets</button>` : ''}</div>`;
function bindExport(id, title, getRows) {
  if (!$(`#${id}-csv`)) return;
  $(`#${id}-csv`).onclick = guard(async () => { const {csv} = await api('export/csv', {title, rows: getRows()}); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], {type: 'text/csv'})); a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${meta.today}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); });
  if ($(`#${id}-sheet`)) $(`#${id}-sheet`).onclick = guard(async () => { const w = window.open('', '_blank'); const r = await api('export/sheet', {title, rows: getRows()}); if (w) w.location = r.url; else location.href = r.url; });
}
// Every organization with its 30 / 90-day numbers (cached for a minute).
let storeCache = null;
async function storeRows() {
  if (storeCache && storeCache.at > Date.now() - 60000) return storeCache;
  const [{orgs}, cad] = await Promise.all([api('orgs'), api('cadence')]);
  const byId = new Map(cad.rows.map(r => [r.id, r]));
  const rows = orgs.map(o => ({...o, parent: o.parentName || '', o30: 0, r30: 0, o90: 0, r90: 0, rp90: 0, trend: '', trendPct: null, status: 'never', months: {}, last: o.lastOrder || '', ...(byId.get(o.id) || {}), rep: o.rep || '', territory: o.territory || ''}));
  return (storeCache = {at: Date.now(), asOf: cad.asOf, months: cad.months, trendPct: cad.trendPct, rows});
}
const hasAttr = (r, a) => a === 'growth' ? r.growth : a === 'vmi' ? r.vmi : a === 'preferred' ? r.tier === 'preferred' : a === 'prospect' ? r.tier === 'prospect' : false;
const hasCad = (r, c) => c === 'declining' || c === 'increasing' ? r.trend === c || (c === 'increasing' && r.trend === 'new') : r.status === c;
function summarize(rows) {
  const c30 = rows.filter(r => r.status === 'current').length, a90 = rows.filter(r => r.o90 > 0), o90 = a90.reduce((a, r) => a + r.o90, 0), r90 = a90.reduce((a, r) => a + r.r90, 0), rp = rows.reduce((a, r) => a + r.rp90, 0);
  return {n: rows.length, c30, c90: a90.length, perMo: a90.length ? o90 / 3 / a90.length : 0, usdMo: a90.length ? r90 / 3 / a90.length : 0, r90, vs: rp ? Math.round((r90 - rp) / rp * 100) : null};
}
async function dashboardView() {
  const data = await storeRows();
  const base = data.rows.filter(r => inMarket(r.market) && !r.closed && r.tier !== 'closed' && (r.kind === 'store' || r.last));
  const pct = (a, b) => b ? Math.round(a / b * 100) + '%' : '—';
  const vs = v => v === null ? '—' : `<span class="${v < 0 ? 'down' : v > 0 ? 'up' : ''}">${v > 0 ? '+' : ''}${v}%</span>`;
  app.innerHTML = `<div class="head"><div><h1>Dashboard</h1><p class="meta">${market === 'All' ? 'NJ and WA' : market} · orders through ${label(data.asOf)}. Current 30 = ordered in the last 30 days; Current 90 = in the last 90. Trend compares the last 90 days with the 90 before (±${data.trendPct}%).</p></div></div>
    ${filterPanel(base)}
    <div id="dkpi"></div>
    <div class="section"><h2>By segment</h2><p class="meta">For ${market === 'All' ? 'both markets' : market}${dash.rep ? ', ' + esc(dash.rep) : ''}${dash.territory ? ', ' + esc(dash.territory) : ''}; the attribute and cadence boxes don't apply here.</p><div class="scroll"><table><thead><tr><th>Segment</th><th class="n">Accounts</th><th class="n">Current 30</th><th class="n">Current 90</th><th class="n">% current 90</th><th class="n">Orders / month / account</th><th class="n">$ / month / account</th><th class="n">Revenue, last 90</th><th class="n">vs prior 90</th></tr></thead><tbody id="dseg"></tbody></table></div></div>
    <div class="section"><h2>Last 6 months</h2><div class="scroll"><table><thead><tr><th>Month</th><th class="n">Accounts ordering</th><th class="n">Orders</th><th class="n">Revenue</th><th class="n">Orders / account</th></tr></thead><tbody id="dmon"></tbody></table></div></div>
    <div class="section"><div class="head" style="margin:0"><div><h2 style="margin:0">Biggest growers</h2><p class="meta" id="gcount"></p></div><a class="btn quiet" href="#orgs">See the full list on Organizations</a></div>
      <div class="scroll"><table class="stack"><thead><tr><th>Store</th><th>Rep</th><th>Last order</th><th class="n">Revenue 90</th><th class="n">Prior 90</th><th class="n">vs prior 90</th><th>Status</th></tr></thead><tbody id="grows"></tbody></table></div></div>
    <div class="section"><div class="head" style="margin:0"><div><h2 style="margin:0">Biggest declines</h2><p class="meta" id="dcount"></p></div><a class="btn quiet" href="#orgs">See the full list on Organizations</a></div>
      <div class="scroll"><table class="stack"><thead><tr><th>Store</th><th>Rep</th><th>Last order</th><th class="n">Revenue 90</th><th class="n">Prior 90</th><th class="n">vs prior 90</th><th>Status</th></tr></thead><tbody id="drows"></tbody></table></div></div>`;
  const draw = () => {
    const scoped = base.filter(r => (!dash.rep || r.rep === dash.rep) && (!dash.territory || r.territory === dash.territory));
    const rows = scoped.filter(r => matchStore(r) && (!dash.q || (r.name + ' ' + r.parent).toLowerCase().includes(dash.q.toLowerCase())));
    const k = summarize(rows);
    $('#dkpi').innerHTML = `<div class="stats"><div class="stat"><b>${k.n}</b><span>accounts</span></div><div class="stat"><b>${k.c30}</b><span>Current 30 · ${pct(k.c30, k.n)}</span></div><div class="stat"><b>${k.c90}</b><span>Current 90 · ${pct(k.c90, k.n)}</span></div><div class="stat"><b>${k.perMo.toFixed(2)}</b><span>orders / month / account</span></div><div class="stat"><b>${usd(k.usdMo)}</b><span>$ / month / account</span></div><div class="stat"><b>${usd(k.r90)}</b><span>revenue, last 90 · ${k.vs === null ? '—' : (k.vs > 0 ? '+' : '') + k.vs + '%'}</span></div></div>`;
    const segs = [['Growth', scoped.filter(r => r.growth)], ['Preferred partners', scoped.filter(r => r.tier === 'preferred')], ['Regular partners', scoped.filter(r => r.tier === 'partner')], ['Prospects', scoped.filter(r => r.tier === 'prospect')], ['All accounts', scoped]];
    $('#dseg').innerHTML = segs.map(([n, l]) => { const x = summarize(l); return `<tr class="${n === 'All accounts' ? 'total' : ''}"><td>${n}</td><td class="n">${x.n}</td><td class="n">${x.c30}</td><td class="n">${x.c90}</td><td class="n">${pct(x.c90, x.n)}</td><td class="n">${x.perMo.toFixed(2)}</td><td class="n">${usd(x.usdMo)}</td><td class="n">${usd(x.r90)}</td><td class="n">${vs(x.vs)}</td></tr>`; }).join('');
    $('#dmon').innerHTML = data.months.slice().reverse().map(m => { const act = rows.filter(r => r.months[m]); const n = act.reduce((a, r) => a + r.months[m][0], 0), v = act.reduce((a, r) => a + r.months[m][1], 0); return `<tr><td>${new Date(m + '-15').toLocaleDateString('en-US', {month: 'short', year: 'numeric'})}${m === data.asOf.slice(0, 7) ? ' <span class="meta">so far</span>' : ''}</td><td class="n">${act.length}</td><td class="n">${n}</td><td class="n">${usd(v)}</td><td class="n">${act.length ? (n / act.length).toFixed(2) : '—'}</td></tr>`; }).join('');
    const {growers, drops} = movers(rows, 10);
    const moverRow = r => `<tr class="go" data-org="${esc(r.id)}"><td data-l="Store">${esc(r.name)} ${attrTags(r)}</td><td data-l="Rep">${esc(r.rep)}</td><td data-l="Last order" data-s="${esc(r.last || '')}">${r.last ? label(r.last) : '—'}</td><td data-l="Revenue 90" class="n">${usd(r.r90)}</td><td data-l="Prior 90" class="n">${usd(r.rp90)}</td><td data-l="vs prior 90" class="n">${r.rp90 > 0 ? vs(r.trendPct) : '<span class="up">new</span>'}</td><td data-l="Status"><span class="chip st-${r.status}">${STATUS_NAME[r.status]}</span></td></tr>`;
    $('#gcount').textContent = `The 10 stores with the biggest dollar gain, last 90 days vs the 90 before.`;
    $('#grows').innerHTML = growers.map(moverRow).join('') || '<tr><td colspan="7" class="meta">No growers in this view.</td></tr>';
    app.querySelectorAll('#grows [data-org]').forEach(t => t.onclick = guard(() => orgPanel(t.dataset.org)));
    $('#dcount').textContent = `${rows.length} stores match these filters; the 10 with the biggest dollar drop are here.`;
    $('#drows').innerHTML = drops.map(r => `<tr class="go" data-org="${esc(r.id)}"><td data-l="Store">${esc(r.name)} ${attrTags(r)}</td><td data-l="Rep">${esc(r.rep)}</td><td data-l="Last order" data-s="${esc(r.last || '')}">${r.last ? label(r.last) : '—'}</td><td data-l="Revenue 90" class="n">${usd(r.r90)}</td><td data-l="Prior 90" class="n">${usd(r.rp90)}</td><td data-l="vs prior 90" class="n">${vs(r.trendPct)}</td><td data-l="Status"><span class="chip st-${r.status}">${STATUS_NAME[r.status]}</span></td></tr>`).join('') || '<tr><td colspan="7" class="meta">No declines in this view.</td></tr>';
    app.querySelectorAll('#drows [data-org]').forEach(t => t.onclick = guard(() => orgPanel(t.dataset.org)));
  };
  bindFilterPanel(draw, dashboardView);
  draw();
}

/* ---------- Organizations ---------- */
async function orgsView() {
  const data = await storeRows();
  const all = data.rows.filter(r => inMarket(r.market));
  const vs = v => v === null ? '—' : `<span class="${v < 0 ? 'down' : v > 0 ? 'up' : ''}">${v > 0 ? '+' : ''}${v}%</span>`;
  let shown = [];
  app.innerHTML = `<div class="head"><div><h1>Organizations</h1><p class="meta">The store list (replaces the 5rd tab): every store and group with its rep, territory, cadence, VMI settings and last 30 / 90 days. Orders through ${label(data.asOf)}.</p></div></div>
    ${filterPanel(all, {search: 'Name, Sungrown ID, city or group', extra: `<div><label class="f" for="fclosed">Closed</label><select id="fclosed"><option value="">Hide closed</option><option value="1" ${dash.closed ? 'selected' : ''}>Show closed</option></select></div>`})}
    <div class="listbar"><p class="meta" id="ocount"></p>${exportBar('ox')}</div>
    <div class="scroll"><table class="stack"><thead><tr><th>Name</th><th>ID</th><th>Rep</th><th>Territory</th><th>Attributes</th><th class="n">Cadence</th><th>Last order</th><th class="n">Orders 90</th><th class="n">Revenue 90</th><th class="n">vs prior 90</th><th>Status</th></tr></thead><tbody id="olist"></tbody></table></div>
    ${me.can.admin ? '<p class="meta">Uploads and syncs are on the <a href="#data">Data</a> tab.</p>' : ''}`;
  const draw = () => {
    const t = dash.q.toLowerCase();
    shown = all.filter(r => (dash.closed || !r.closed) && matchStore(r) && (!t || (r.name + ' ' + r.id + ' ' + (r.city || '') + ' ' + r.parent).toLowerCase().includes(t)));
    $('#olist').innerHTML = shown.map(o => `<tr class="go" data-org="${esc(o.id)}"><td data-l="Name">${esc(o.name)}${o.closed ? ' <span class="tag lost">Closed</span>' : ''}${o.kind === 'parent' ? ' <span class="tag">Group</span>' : ''}${o.parent && o.kind === 'store' ? `<br><span class="meta">${esc(o.parent)}</span>` : ''}</td><td data-l="ID">${esc(o.id)}</td><td data-l="Rep">${esc(o.rep)}</td><td data-l="Territory">${esc(o.territory)}</td><td data-l="Attributes">${attrTags(o)}</td><td data-l="Cadence" class="n">${esc(o.cadence || '')}</td><td data-l="Last order" data-s="${esc(o.last || '')}">${o.last ? label(o.last) : '—'}</td><td data-l="Orders 90" class="n">${o.o90}</td><td data-l="Revenue 90" class="n">${usd(o.r90)}</td><td data-l="vs prior 90" class="n">${o.trend === 'new' ? '<span class="up">new</span>' : vs(o.trendPct)}</td><td data-l="Status"><span class="chip st-${o.status}">${STATUS_NAME[o.status]}</span></td></tr>`).join('') || '<tr><td colspan="11" class="meta">No organizations match.</td></tr>';
    $('#ocount').textContent = `${shown.length} of ${all.filter(r => dash.closed || !r.closed).length} organizations${market === 'All' ? '' : ' in ' + market}`;
    app.querySelectorAll('#olist [data-org]').forEach(r => r.onclick = () => { location.hash = 'store/' + encodeURIComponent(r.dataset.org); });
  };
  bindFilterPanel(draw);
  $('#fclosed').onchange = e => { dash.closed = !!e.target.value; saveDash(); draw(); };
  bindExport('ox', 'Organizations', () => [['Sungrown ID', 'Name', 'Market', 'Kind', 'Group', 'Rep', 'Territory', 'Route', 'City', 'Segment', 'Growth', 'VMI', 'VMI week', 'Cadence (weeks)', 'Last order', 'Orders 30', 'Revenue 30', 'Orders 90', 'Revenue 90', 'Revenue prior 90', 'vs prior 90 %', 'Status', 'Closed'],
    ...shown.map(o => [o.id, o.name, o.market, o.kind, o.parent, o.rep, o.territory, o.route || '', o.city || '', o.segment || '', o.growth ? 'yes' : '', o.vmi ? 'yes' : '', o.vmiWeek || '', o.cadence || '', o.last || '', o.o30, o.r30, o.o90, o.r90, o.rp90, o.trendPct ?? '', STATUS_NAME[o.status], o.closed ? 'yes' : ''])]);
  draw();
}
/* ---------- Data: every upload and sync in one place (Managers and Admins) ---------- */
function pipedriveLiveBlock() {
  const live = meta.pipedriveLive, url = location.origin + '/api/crm/pipedrive/webhook';
  return `<div class="section"><h2>Pipedrive live updates</h2>${meta.pipedriveLiveReady
    ? `<p class="meta">${live?.at ? `Last update from Pipedrive ${when(live.at)} (${esc(live.last || '')}); ${live.count || 0} so far.` : 'Ready, but nothing has arrived from Pipedrive yet.'} Activities added, changed or deleted in Pipedrive arrive here within seconds. Activities edited in the CRM are never overwritten, and nothing comes in while Pipedrive imports are off.</p>`
    : `<p class="meta">Not switched on yet. Activities added, changed or deleted in Pipedrive can arrive here within seconds, instead of waiting for the next upload.</p>`}
    <details><summary class="meta">How to set it up</summary><ol class="meta">
      <li>In Cloudflare (Workers &amp; Pages → sungrown-com → Settings → Variables and Secrets), add two secrets for Production: <b>PIPEDRIVE_WEBHOOK_USER</b> (any name, e.g. sungrown-crm) and <b>PIPEDRIVE_WEBHOOK_PASSWORD</b> (a long random password).</li>
      <li>In Pipedrive: Settings → Tools and apps → Webhooks → Create new webhook. Event action: <b>*</b> (all), event object: <b>activity</b>, endpoint URL: <code>${esc(url)}</code>, and the same HTTP username and password.</li>
      <li>Add or tick off an activity in Pipedrive and check the time above.</li></ol></details></div>`;
}
function bindPipedriveLive() {}
async function dataView() {
  if (!me.can.admin) { app.innerHTML = '<div class="head"><div><h1>Data</h1><p class="meta">Uploads and syncs are for Managers and Admins.</p></div></div>'; return; }
  const {imports} = await api('settings/imports');
  const s = meta.ordersSync, pd = meta.pipedriveImport || {}, live = meta.pipedriveLive;
  const ok = t => `<span class="chip st-current">${t}</span>`, bad = t => `<span class="chip st-resuscitate">${t}</span>`, idle = t => `<span class="chip">${t}</span>`;
  const last = x => x?.at ? `${when(x.at)}${x.by ? ' · ' + esc(x.by) : ''}` : '—';
  const sw = k => imports[k]?.off ? ' · import <b>off</b>' : '';
  const rows = [
    ['WA orders', 'BigQuery (Cultivera Order Summary), daily after 7:15 AM', s?.at ? last(s) : '—', !meta.bigQuery ? idle('Not set up') : s?.ok === false ? bad('Last sync failed') : s?.at ? ok(`${s.count} orders, ${label(s.from)}–${label(s.to)}`) : idle('Not synced yet')],
    ['Order uploads', 'CSV upload: NJ orders, or WA when BigQuery is down', last(meta.ordersImport), meta.ordersImport ? ok(`${meta.ordersImport.count} orders in the last file`) : idle('Not uploaded')],
    ['Store list', '5rd tab or CSV', last(meta.storesImport), (meta.storesImport ? ok(`${meta.storesImport.count} rows${meta.storesImport.conflicts ? ` · ${meta.storesImport.conflicts} conflicts kept` : ''}`) : idle('Not imported')) + sw('stores')],
    ['People', 'Master Contacts or Pipedrive People CSV', last(meta.peopleImport), (meta.peopleImport ? ok(`${meta.peopleImport.count} people${meta.peopleImport.conflicts ? ` · ${meta.peopleImport.conflicts} conflicts kept` : ''}`) : idle('Not imported')) + sw('people')],
    ['Pipedrive deals', 'CSV or Pipedrive API', last(pd.deals), (pd.deals ? ok(`${pd.deals.count} deals`) : idle('Not imported')) + sw('pipedrive')],
    ['Pipedrive activities', 'CSV or API, plus live updates', live?.at ? `${when(live.at)} · live` : last(pd.activities), (live?.at ? ok(`Live: ${live.count || 0} updates`) : pd.activities ? ok(`${pd.activities.count} activities`) : idle('Not imported')) + sw('pipedrive')],
  ];
  app.innerHTML = `<div class="head"><div><h1>Data</h1><p class="meta">Where each kind of data comes from, when it last came in, and the buttons to bring it in again. Organizations and People no longer hold these.</p></div></div>
    <div class="section"><h2>Status</h2><div class="scroll"><table class="stack"><thead><tr><th>Data</th><th>Comes from</th><th>Last in</th><th>Status</th></tr></thead><tbody>${rows.map(r => `<tr><td data-l="Data"><b>${r[0]}</b></td><td data-l="Comes from">${r[1]}</td><td data-l="Last in">${r[2]}</td><td data-l="Status">${r[3]}</td></tr>`).join('')}</tbody></table></div></div>
    <div id="iswitch"></div>
    ${pipedriveLiveBlock()}
<div class="section imports"><h2>Store list, orders and Pipedrive</h2><div class="cols"><div><p class="meta">Store list (5rd tab). Matched by Sungrown ID. A store edited here keeps its values: the file only fills blanks, and differences are listed before you import.</p><div class="actions"><label class="btn quiet">Upload 5rd CSV<input type="file" id="sf" accept=".csv,text/csv" hidden></label><button class="btn quiet" id="ss">Read 5rd from Google</button></div><div id="sout"></div></div>
    <div><p class="meta">WA orders come from BigQuery (Cultivera Order Summary), once a day when someone first opens the CRM after 7:15 AM, once the bot has finished. Each sync replaces the last 120 days, so changed and deleted orders are corrected; cancelled orders never count. A sync that would remove more than 5% of the orders (and at least 10) stops and changes nothing. ${syncLine()}</p><div class="actions"><button class="btn quiet" id="osync">Sync orders now</button><button class="btn quiet" id="oback">Reload 2 years</button></div>
    <p class="meta" style="margin-top:10px">NJ orders, or WA if BigQuery is down: upload the order summary as a CSV.</p><div class="actions"><label class="btn quiet">Upload WA orders CSV<input type="file" id="of" accept=".csv,text/csv" hidden></label><label class="btn quiet">Upload NJ orders CSV<input type="file" id="ofnj" accept=".csv,text/csv" hidden></label><button class="btn quiet" id="os">Read orders from Google</button></div><div id="oout"></div></div></div>
    <h2 style="margin-top:18px">Pipedrive deals &amp; activities</h2><p class="meta">Brings in open deals plus deals closed or updated in the last 180 days, and open activities plus those due or done in the last 180 days (older history belongs in the BigQuery vault). Import organizations and people first so everything links up. Running it again updates what's already here; a lead-engine deal for the same store and week takes the Pipedrive deal's place instead of doubling.${meta.pipedriveImport ? ' Last: ' + ['deals', 'activities'].filter(k => meta.pipedriveImport[k]).map(k => `${k} ${when(meta.pipedriveImport[k].at)} (${meta.pipedriveImport[k].count}, ${esc(meta.pipedriveImport[k].source)})`).join(' · ') + '.' : ''}</p>
    <div class="actions"><label class="btn quiet">Upload deals CSV<input type="file" id="pdd" accept=".csv,text/csv" hidden></label><label class="btn quiet">Upload activities CSV<input type="file" id="pda" accept=".csv,text/csv" hidden></label>${meta.pipedriveApi ? '<button class="btn quiet" id="pdapid">Pull deals from Pipedrive</button><button class="btn quiet" id="pdapia">Pull activities from Pipedrive</button>' : '<span class="meta">Pulling straight from Pipedrive needs an API token (PIPEDRIVE_API_TOKEN).</span>'}</div><div id="pdout"></div></div>
    <div class="section imports"><h2>People</h2><p class="meta">Upload the Master Contacts sheet or a Pipedrive People export as a CSV. People are matched by Contact ID, Pipedrive ID or email, and linked to an organization by Pipedrive org ID or company name. Rows marked archived or merge are skipped. A person edited here keeps their details: the file only fills blanks, and differences are listed before you import.</p><div class="actions"><label class="btn quiet">Upload people CSV<input type="file" id="pf" accept=".csv,text/csv" hidden></label></div><div id="pout"></div></div><div id="xlog"></div>`;
  const stores = async body => {
    const p = await api('orgs/preview', body);
    $('#sout').innerHTML = `<p class="meta">${p.count} rows (${p.stores} stores, ${p.parents} groups): ${p.added} new, ${p.changed} changed.</p>${conflictTable(p.conflicts, p.conflictCount, 'store', p.firstReview)}${p.problems.length ? `<ul class="problems">${p.problems.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}<button class="btn pri" id="sgo">Import ${p.count} rows</button>`;
    const acc = accepted($('#sout'));
    $('#sgo').onclick = guard(async () => { const r = await api('orgs/import', {...body, ...acc()}); flash(`Store list imported${r.conflictCount ? `: ${r.conflictCount} conflicts kept the app value` : ''}.`); meta = await api('me'); dataView(); });
  };
  const sync = async (days, force) => { $('#oout').innerHTML = '<p class="meta">Reading BigQuery…</p>'; try { const r = await api('orders/sync', {...(days ? {days} : {}), ...(force ? {force: true} : {})}); $('#oout').innerHTML = `<p class="meta">${r.count} orders ${label(r.from)}–${label(r.to)}, latest ${label(r.latest)}; ${r.removed} no longer in Cultivera removed; ${r.skipped} cancelled skipped. ${r.unmatched.length ? r.unmatched.length + ' customer names not matched to a store (see Lead engine → Preview).' : 'All names matched.'}</p>`; }
    catch (e) { if (e.status === 409 && /Sync anyway/.test(e.message)) { $('#oout').innerHTML = `<p class="problems">${esc(e.message)}</p><button class="btn quiet" id="oforce">Sync anyway</button>`; $('#oforce').onclick = guard(() => sync(days, true)); return; } throw e; }
    finally { meta = await api('me'); } };
  $('#osync').onclick = guard(() => sync());
  $('#oback').onclick = guard(() => sync(730));
  $('#ofnj').onchange = guard(async e => orders({market: 'NJ', csv: await readFile(e.target.files[0])}));
  const orders = async body => { const r = await api('orders/import', body); $('#oout').innerHTML = `<p class="meta">${r.count} orders imported${r.cancelled ? `, ${r.cancelled} cancelled skipped` : ''}, latest ${label(r.latest)}. ${r.unmatched.length ? r.unmatched.length + ' customer names not matched to a store (see Lead engine → Preview).' : 'All names matched.'}</p>`; meta = await api('me'); };
  $('#sf').onchange = guard(async e => stores({csv: await readFile(e.target.files[0])}));
  $('#ss').onclick = guard(() => stores({}));
  $('#of').onchange = guard(async e => orders({csv: await readFile(e.target.files[0])}));
  $('#os').onclick = guard(() => orders({}));
  const pdrive = async body => {
    $('#pdout').innerHTML = '<p class="meta">Reading…</p>';
    const r = await api('pipedrive/preview', body);
    const owners = Object.entries(r.owners || {}), stages = Object.entries(r.unknownStages || {});
    $('#pdout').innerHTML = `<p class="meta">${r.rows} ${r.kind} read; <b>${r.count}</b> in the ${r.days}-day window (${r.older} older left for the vault). ${r.kind === 'deals' ? `${r.added} new, ${r.updated} already here, ${r.merged} matched to lead-engine deals${r.reassigned ? ` (${r.reassigned} of them owned by a different rep in Pipedrive, who takes them over)` : ''}; ${r.unlinked} not linked to an organization.` : `${r.added} new; ${r.linkedDeals} linked to a deal, ${r.noDeal} without one; ${r.linkedOrgs} linked to an organization.`}</p>
      ${(r.unlinkedNames || []).length ? `<p class="meta">Not on the store list (kept, but not linked): ${r.unlinkedNames.map(esc).join(', ')}.</p>` : ''}
      ${owners.length ? `<p class="meta">Owners not matched to a staff account (kept by name, shown in their deals): ${owners.map(([n, c]) => `${esc(n)} (${c})`).join(', ')}.</p>` : ''}
      ${stages.length ? `<ul class="problems">${stages.map(([k, c]) => `<li>${c} skipped: unknown board/stage ${esc(k)}</li>`).join('')}</ul>` : ''}
      ${r.kind === 'deals' ? conflictTable(r.conflicts || [], r.conflictCount || 0, 'deal', r.firstReview) : r.firstReview ? '<p class="notice-inline"><b>First import since the update.</b> Activities already here are left as they are; only new ones are added.</p>' : ''}
      ${r.problems.length ? `<ul class="problems">${r.problems.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}<button class="btn pri" id="pdgo">Import ${r.count} ${r.kind}</button>`;
    // Sent in parts of 1,000 rows, one request each, so a big export stays inside Cloudflare's per-request limits.
    // Each part is safe to send again (deals and activities are keyed by their Pipedrive id).
    const acc = accepted($('#pdout'));
    $('#pdgo').onclick = guard(async () => {
      const go = $('#pdgo'); go.disabled = true; let done = 0; const choice = acc();
      try {
        for (let part = 0; ; part++) {
          go.textContent = `Importing… part ${part + 1}${r.parts ? ' of ' + r.parts : ''}`;
          const x = await api('pipedrive/import', {...body, ...choice, part}); done += x.count; r.parts = x.parts;
          if (x.last !== false) break;
        }
      } catch (e) { go.disabled = false; go.textContent = `Retry import (${done} imported so far)`; throw e; }
      flash(`Pipedrive ${r.kind} imported: ${done}.`); meta = await api('me'); dataView();
    });
  };
  $('#pdd').onchange = guard(async e => pdrive({kind: 'deals', csv: await readFile(e.target.files[0])}));
  $('#pda').onchange = guard(async e => pdrive({kind: 'activities', csv: await readFile(e.target.files[0])}));
  if ($('#pdapid')) $('#pdapid').onclick = guard(() => pdrive({kind: 'deals', source: 'api'}));
  if ($('#pdapia')) $('#pdapia').onclick = guard(() => pdrive({kind: 'activities', source: 'api'}));

  $('#pf').onchange = guard(async e => {
    const csv = await readFile(e.target.files[0]); const pv = await api('people/preview', {csv});
    $('#pout').innerHTML = `<p class="meta">${pv.count} people: ${pv.added} new, ${pv.changed} already here; ${pv.linked} linked to an organization, ${pv.unlinked} not linked; ${pv.skipped || 0} archived rows skipped.</p>${conflictTable(pv.conflicts || [], pv.conflictCount || 0, 'person', pv.firstReview)}${pv.problems.length ? `<ul class="problems">${pv.problems.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}<button class="btn pri" id="pgo">Import ${pv.count} people</button>`;
    const acc = accepted($('#pout'));
    $('#pgo').onclick = guard(async () => { await api('people/import', {csv, ...acc()}); flash('People imported.'); meta = await api('me'); dataView(); });
  });
  importSwitches($('#iswitch'));
  exportLog($('#xlog'));
  bindPipedriveLive();
}
async function exportLog(el = $('#iswitch')) {
  const {exports} = await api('exports');
  el.insertAdjacentHTML(el.id === 'xlog' ? 'beforeend' : 'afterend', `<details class="section"><summary><h2>Export log</h2></summary><p class="meta">Every CSV and Google Sheets export, newest first. Buyer emails and phones can be seen by Sales, Managers, Admins and VMI specialists; only Sales, Managers and Admins can export.</p>${exports.length ? `<div class="scroll"><table class="stack"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Kind</th><th class="n">Rows</th></tr></thead><tbody>${exports.map(e => `<tr><td data-l="When" data-s="${esc(e.at)}">${when(e.at)}</td><td data-l="Who">${esc(e.who)}</td><td data-l="What">${esc(e.title)}</td><td data-l="Kind">${e.kind === 'sheet' ? 'Google Sheets' : 'CSV'}</td><td data-l="Rows" class="n">${e.rows}</td></tr>`).join('')}</tbody></table></div>` : '<p class="meta">No exports yet.</p>'}</details>`);
}
// At cutover each import is turned off, so nothing from the old sheets or Pipedrive can overwrite the CRM.
async function importSwitches(el) {
  const {imports} = await api('settings/imports');
  el.innerHTML = `<p class="meta">Imports: ${Object.entries(imports).map(([k, v]) => `${esc(v.name)} <b>${v.off ? 'off' : 'on'}</b> <button class="btn quiet sm" data-imp="${k}" data-off="${v.off ? '' : '1'}">Turn ${v.off ? 'on' : 'off'}</button>`).join(' · ')}. Turn all three off at cutover, once the CRM is the source.</p>`;
  el.querySelectorAll('[data-imp]').forEach(b => b.onclick = guard(async () => { await api('settings/imports', {kind: b.dataset.imp, off: !!b.dataset.off}); flash('Saved.'); importSwitches(el); }));
}
const ORG_FIELDS = [['rep', 'Rep'], ['cadence', 'Cadence (weeks)'], ['vmiStatus', 'VMI status (yes, auto, pause)'], ['vmiWeek', 'VMI week (Blue, Orange, Weekly or Both, 1–4)'], ['vmiSpecialist', 'VMI specialist'], ['vmiConfidence', 'VMI confidence'], ['sharedRole', 'Shared role (Point / Support)'], ['contact', 'Buyer contact'], ['contactEmail', 'Buyer email'], ['groupContact', 'Multi-store buyer'], ['phone', 'Store phone'], ['segment', 'Segment']];
const STORE_FIELDS = [['address', 'Address'], ['city', 'City'], ['county', 'County'], ['territory', 'Territory'], ['route', 'Route'], ['license', 'License'], ['ubi', 'UBI'], ['tribal', 'Tribal'], ['monthAdded', 'Month added (YYYY MM)'], ['returnsException', 'Returns exception (days)'], ['storeClass', 'Class (used when there is no LCB revenue)']];
async function orgPanel(id) {
  const {org: o, members, orders, deals, activities, people: opeople = []} = await api('org?id=' + encodeURIComponent(id));
  const edit = me.can.admin;
  openDrawer(`<p class="meta">${esc(o.id)} · ${esc(o.kind === 'parent' ? 'Parent group' : o.rollsUp ? 'Store in ' + o.parentName : 'Store')}${o.market ? ' · ' + esc(o.market) : ''} · <a href="#store/${encodeURIComponent(o.id)}">Open store page</a></p><h2>${esc(o.name)}</h2>
    <dl class="kv">${o.address ? `<dt>Address</dt><dd>${esc(o.address)}</dd>` : ''}${o.route ? `<dt>Route</dt><dd>${esc(o.route)}</dd>` : ''}${o.license ? `<dt>License</dt><dd>${esc(o.license)}</dd>` : ''}${o.classNow ? `<dt>Class</dt><dd>${esc(o.classNow)}${o.lcbMonthly ? ` · ${usd(o.lcbMonthly)}/mo LCB` : ''}</dd>` : ''}${o.returnsException ? `<dt>Returns</dt><dd>${esc(o.returnsException)}-day exception</dd>` : ''}${o.growth ? '<dt>Growth</dt><dd>Growth account</dd>' : ''}${o.pipedriveId ? `<dt>Pipedrive</dt><dd>Org ${esc(o.pipedriveId)}</dd>` : ''}</dl>
    ${members.length ? `<p class="meta">Stores in this group: ${members.map(m => `<a href="#" data-org="${esc(m.id)}">${esc(m.name)}</a> (${esc(m.rep)}${m.sharedRole ? ', ' + esc(m.sharedRole) : ''})`).join(', ')}</p>` : ''}
    <h3>People</h3><ul class="feed">${opeople.map(x => `<li><a href="#" data-person="${x.id}">${esc(x.name)}</a>${x.leadBuyer ? ' <span class="tag vmi">Lead buyer</span>' : ''}${x.role ? ' · ' + esc(x.role) : ''}<span class="meta">${esc([(x.emails || [])[0], (x.phones || [])[0]].filter(Boolean).join(' · '))}</span></li>`).join('') || '<li class="meta">No people linked yet.</li>'}</ul>
    ${me.can.work ? `<button class="btn quiet sm" id="oaddp">Add a person</button>` : ''}
    ${edit ? `<h3>Store record</h3>${STORE_FIELDS.map(([k, l]) => `<label class="f" for="of-${k}" style="margin-top:8px">${l}</label><input type="text" id="of-${k}" value="${esc(o[k] || '')}">`).join('')}` : ''}
    <h3>Lead rules</h3>${ORG_FIELDS.map(([k, l]) => edit ? `<label class="f" for="of-${k}" style="margin-top:8px">${l}</label><input type="text" id="of-${k}" value="${esc(o[k] || '')}">` : (o[k] ? `<p><span class="meta">${l}:</span> ${esc(o[k])}</p>` : '')).join('')}
    ${edit ? `<label class="f" for="of-al" style="margin-top:8px">Other names in order data (comma-separated)</label><input type="text" id="of-al" value="${esc((o.aliases || []).join(', '))}">
    <label class="f" for="of-notes" style="margin-top:8px">Notes</label><textarea id="of-notes">${esc(o.notes || '')}</textarea>
    <div class="actions"><label class="check"><input type="checkbox" id="of-g" ${o.growth ? 'checked' : ''}> Growth account</label><label class="check"><input type="checkbox" id="of-c" ${o.closed ? 'checked' : ''}> Closed (no leads)</label></div><div class="actions"><button class="btn pri" id="osave">Save</button></div>` : (o.notes ? `<p>${esc(o.notes)}</p>` : '')}
    <h3>Deals</h3><ul class="feed">${deals.map(d => `<li><a href="#" data-deal="${d.id}">${esc(d.title)}</a> · ${usd(d.value)} <span class="meta">${esc(d.stageName)}${d.status !== 'open' ? ' · ' + esc(d.status) : ''}</span></li>`).join('') || '<li class="meta">No deals yet.</li>'}</ul>
    <h3>Orders</h3><ul class="feed">${orders.map(r => `<li>${label(r.date)} · ${esc(r.client)} · <b>${usd(r.total)}</b> <span class="meta">#${esc(r.orderNo)}${r.status ? ' · ' + esc(r.status) : ''}</span></li>`).join('') || '<li class="meta">No orders matched to this store.</li>'}</ul>
    <h3>Activities</h3><ul class="feed">${activities.map(a => `<li><b>${esc(actName(a.type))}</b>${a.outcome ? ' · ' + esc(a.outcome) : ''} · ${esc(a.subject)}${a.note ? '<br>' + esc(a.note) : ''}<span class="meta">${label(a.due)} · ${esc(a.ownerName || '')}</span></li>`).join('') || '<li class="meta">None yet.</li>'}</ul>`);
  din.querySelectorAll('[data-org]').forEach(a => a.onclick = guard(e => { e.preventDefault(); orgPanel(a.dataset.org); }));
  din.querySelectorAll('[data-deal]').forEach(a => a.onclick = guard(e => { e.preventDefault(); dealPanel(a.dataset.deal); }));
  din.querySelectorAll('[data-person]').forEach(a => a.onclick = guard(e => { e.preventDefault(); personPanel(a.dataset.person); }));
  if ($('#oaddp')) $('#oaddp').onclick = guard(() => personPanel(null, {id: o.id, name: o.name}));
  if (edit) $('#osave').onclick = guard(async () => {
    const b = {id: o.id, aliases: $('#of-al').value, notes: $('#of-notes').value, growth: $('#of-g').checked, closed: $('#of-c').checked};
    for (const [k] of [...ORG_FIELDS, ...STORE_FIELDS]) b[k] = $('#of-' + k).value;
    await api('org', b); flash('Saved. Preview the lead engine again to see the effect.'); orgPanel(o.id);
  });
}

/* ---------- People ---------- */
let orgCache = null;
const orgList = async () => orgCache || (orgCache = (await api('orgs')).orgs.filter(o => !o.closed));
async function peopleView() {
  if (!sorts['#people:plist']) sorts['#people:plist'] = {c: 0, dir: 1};   // A to Z by name until someone clicks a header
  const [{people}, data] = await Promise.all([api('people/list'), storeRows()]);
  const byOrg = new Map(data.rows.map(r => [r.id, r]));
  // Each person carries their store's attributes, rep and territory, so the same filters work here.
  const all = people.filter(x => market === 'All' || x.market === market || !x.orgId).map(x => { const o = byOrg.get(x.orgId) || {}; return {...x, rep: o.rep || '', territory: o.territory || '', tier: o.tier, growth: o.growth, vmi: o.vmi, trend: o.trend, status: o.status || 'never'}; });
  const st = {show: sessionStorage.getItem('crm-pshow') || 'all'};
  let shown = [];
  app.innerHTML = `<div class="head"><div><h1>People</h1><p class="meta">Buyers and contacts at each store and group. Attributes, cadence, rep and territory come from the person's store. ${meta.peopleImport ? `Last import ${when(meta.peopleImport.at)} by ${esc(meta.peopleImport.by)}.` : 'Not imported yet.'}</p></div><div class="actions">${me.can.work ? '<button class="btn quiet" id="padd">Add a person</button>' : ''}</div></div>
    ${filterPanel(all, {search: 'Name, store, email or phone', extra: `<div><label class="f" for="ps">Show</label><select id="ps">${[['all', 'Everyone'], ['buyers', 'Lead buyers'], ['nolink', 'Not linked to a store'], ['archived', 'Archived']].map(([v, l]) => `<option value="${v}" ${st.show === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`})}
    <div class="listbar"><p class="meta" id="pcount"></p>${exportBar('px')}</div>
    <div class="scroll"><table class="stack"><thead><tr><th>Name</th><th>Organization</th><th>Role</th><th>Rep</th><th>Territory</th><th>Email</th><th>Phone</th></tr></thead><tbody id="plist"></tbody></table></div>
    ${me.can.admin ? '<p class="meta">Uploads and syncs are on the <a href="#data">Data</a> tab.</p>' : ''}`;
  const draw = () => {
    const t = dash.q.toLowerCase(), sh = $('#ps').value; sessionStorage.setItem('crm-pshow', sh);
    shown = all.filter(x => (sh === 'archived' ? x.archived : !x.archived) && (sh !== 'buyers' || x.leadBuyer) && (sh !== 'nolink' || !x.orgId) && ((!dash.attrs.length && !dash.cad.length) || x.orgId) && matchStore(x) && (!t || [x.name, x.orgName, x.company, x.email, x.phone].join(' ').toLowerCase().includes(t)));
    $('#plist').innerHTML = shown.map(x => `<tr class="go" data-person="${x.id}"><td data-l="Name">${esc(x.name)}${x.leadBuyer ? ' <span class="tag vmi">Lead buyer</span>' : ''}</td><td data-l="Organization">${esc(x.orgName || (x.company ? x.company + ' (not linked)' : ''))}</td><td data-l="Role">${esc(x.role)}</td><td data-l="Rep">${esc(x.rep)}</td><td data-l="Territory">${esc(x.territory)}</td><td data-l="Email">${contactLinks({email: x.email})}</td><td data-l="Phone">${contactLinks({phone: x.phone})}</td></tr>`).join('') || '<tr><td colspan="7" class="meta">No people match.</td></tr>';
    $('#pcount').textContent = `${shown.length} of ${all.filter(x => !x.archived).length} people${market === 'All' ? '' : ' in ' + market}`;
    app.querySelectorAll('#plist [data-person]').forEach(r => r.onclick = guard(e => { if (e.target.closest('a')) return; return personPanel(r.dataset.person); }));
  };
  bindFilterPanel(draw);
  $('#ps').onchange = draw;
  bindExport('px', 'People', () => [['Name', 'Organization', 'Role', 'Lead buyer', 'Email', 'Phone', 'Rep', 'Territory', 'Pipedrive ID'], ...shown.map(x => [x.name, x.orgName || x.company, x.role, x.leadBuyer ? 'yes' : '', x.email, x.phone, x.rep, x.territory, x.pipedriveId])]);
  draw();
  if ($('#padd')) $('#padd').onclick = guard(() => personPanel(null));
}
async function personPanel(id, forOrg) {
  const hist = id ? (await api('history?kind=person&id=' + id)).history : [];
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
    : `<dl class="kv"><dt>Role</dt><dd>${esc(p.role || '')}</dd>${(p.phones || []).map(x => `<dt>Phone</dt><dd>${contactLinks({phone: x})}</dd>`).join('')}${(p.emails || []).map(x => `<dt>Email</dt><dd>${contactLinks({email: x})}</dd>`).join('')}</dl>${p.notes ? `<p>${esc(p.notes)}</p>` : ''}`}
    ${id ? `<h3>Open deals at this store</h3><ul class="feed">${data.deals.map(d => `<li><a href="#" data-deal="${d.id}">${esc(d.title)}</a> · ${usd(d.value)} <span class="meta">${esc(d.stageName)}</span></li>`).join('') || '<li class="meta">None.</li>'}</ul>
    <h3>Activities with this person</h3><ul class="feed">${data.activities.map(a => `<li><b>${esc(actName(a.type))}</b>${a.outcome ? ' · ' + esc(a.outcome) : ''} · ${esc(a.subject)}${a.note ? '<br>' + esc(a.note) : ''}<span class="meta">${label(a.due)} · ${esc(a.ownerName || '')}</span></li>`).join('') || '<li class="meta">None yet.</li>'}</ul>${historyBlock(hist)}` : ''}`);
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
    <div class="section insights" id="ains"><p class="meta">Loading insights…</p></div>
    ${groups.map(([name, list]) => list.length ? `<div class="section"><h2>${name} <span class="meta">${list.length}</span></h2><ul class="feed">${list.map(a => `<li class="${a.done ? 'done' : ''}"><label class="check"><input type="checkbox" data-act="${a.id}" ${a.done ? 'checked' : ''} ${me.can.work ? '' : 'disabled'}><span><b>${esc(actName(a.type))}</b>${a.outcome ? ' · ' + esc(a.outcome) : ''} · ${esc(a.subject)}${a.dealTitle ? ` · <a href="#" data-deal="${a.dealId}">${esc(a.dealTitle)}</a>` : ''}${a.note ? '<br>' + esc(a.note) : ''}<span class="meta">${label(a.due)} · ${esc(a.ownerName || '')}</span></span></label></li>`).join('')}</ul></div>` : '').join('') || '<p class="meta section">Nothing here.</p>'}`;
  $('#aow').onchange = e => { sessionStorage.setItem('crm-aowner', e.target.value); activitiesView(); };
  insightsBlock(owner).catch(e => { const b = $('#ains'); if (b) b.innerHTML = `<p class="meta">Insights couldn't load: ${esc(e.message)}</p>`; });
  $('#ash').onchange = e => { sessionStorage.setItem('crm-ashow', e.target.value); activitiesView(); };
  app.querySelectorAll('[data-act]').forEach(c => c.onchange = guard(async () => { await api('activity', {id: c.dataset.act, done: c.checked}); activitiesView(); }));
  app.querySelectorAll('[data-deal]').forEach(a => a.onclick = guard(e => { e.preventDefault(); dealPanel(a.dataset.deal); }));
}

/* ---------- Analytics ---------- */
async function analyticsView() {
  const p = P();
  const pick = `<div><label class="f" for="apipe">Board</label><select id="apipe">${boards().map(x => `<option value="${x.key}" ${x.key === p.key ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>`;
  const bindPipe = () => { $('#apipe').onchange = e => { pipe = e.target.value; sessionStorage.setItem('crm-pipe', pipe); analyticsView(); }; };
  if (p.blocks && !block) { app.innerHTML = `<h1>Analytics</h1><div class="filters">${pick}</div><p class="meta section">No blocks yet.</p>`; bindPipe(); return; }
  const a = await api(`analytics?pipeline=${p.key}&block=${block || ''}`);
  const reps = Object.entries(a.byRep).sort((x, y) => y[1].planned - x[1].planned);
  const types = [...new Set(Object.values(a.activity).flatMap(o => Object.keys(o)))].sort();
  const nameOf = e => (people.people.find(p => p.email === e) || {}).name || e;
  app.innerHTML = `<div class="head"><div><h1>Analytics</h1><p class="meta">${esc(p.name)} · ${a.blocks ? `${esc(a.label)} · ${label(a.block)} to ${label(addDays(a.block, 26))}` : 'open deals and the last 90 days'} · ${a.deals} deals</p></div></div>
    <div class="filters">${pick}${a.blocks ? blockPicker() : ''}</div>
    <div class="section"><h2>By rep</h2><div class="scroll"><table class="stack"><thead><tr><th>Rep</th><th class="n">Deals</th><th class="n">Planned</th><th class="n">Approved</th><th>% of plan</th><th class="n">Open</th><th class="n">Lost / likely lost</th></tr></thead><tbody>${reps.map(([r, x]) => { const pct = x.planned ? Math.round(x.approved / x.planned * 100) : 0; return `<tr><td data-l="Rep">${esc(r)}</td><td data-l="Deals" class="n">${x.deals}</td><td data-l="Planned" class="n">${usd(x.planned)}</td><td data-l="Approved" class="n">${usd(x.approved)}</td><td data-l="% of plan"><span class="pct"><span class="bar"><i style="width:${Math.min(100, pct)}%"></i></span>${pct}%</span></td><td data-l="Open" class="n">${x.open}</td><td data-l="Lost" class="n">${x.lost}</td></tr>`; }).join('')}</tbody></table></div></div>
    <div class="cols"><div class="section"><h2>By stage</h2><table><thead><tr><th>Stage</th><th class="n">Deals</th><th class="n">Value</th></tr></thead><tbody>${p.stages.map(s => a.byStage[s.key] ? `<tr><td>${esc(s.name)}</td><td class="n">${a.byStage[s.key].count}</td><td class="n">${usd(a.byStage[s.key].value)}</td></tr>` : '').join('')}</tbody></table></div>
    <div class="section"><h2>By week</h2><table><thead><tr><th>Week</th><th class="n">Deals</th><th class="n">Planned</th></tr></thead><tbody>${Object.entries(a.byWeek).map(([w, x]) => `<tr><td>${esc(w)}</td><td class="n">${x.count}</td><td class="n">${usd(x.planned)}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="section"><h2>Activities done this block</h2>${types.length ? `<div class="scroll"><table><thead><tr><th>Rep</th>${types.map(t => `<th class="n">${esc(t)}</th>`).join('')}</tr></thead><tbody>${Object.entries(a.activity).map(([e, o]) => `<tr><td>${esc(nameOf(e))}</td>${types.map(t => `<td class="n">${o[t] || 0}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="meta">None logged yet.</p>'}</div>`;
  bindBlock(analyticsView); bindPipe();
}

start();


/* ---------- Sortable tables, frozen headers ---------- */
// Every list table: the header row stays put while the list scrolls (.scroll caps its height), and a header click sorts
// (again to flip). On phones, where headers are hidden, a "Sort by" bar does the same. The sort survives redraws.
const sorts = {};
const cellKey = (r, c) => { const cell = r.cells[c]; if (!cell) return ''; const raw = (cell.dataset.s ?? cell.textContent).trim(); const n = Number(raw.replace(/[$,%+\s]/g, '')); return raw && raw !== '—' && /\d/.test(raw) && Number.isFinite(n) ? n : raw.toLowerCase(); };
function sortable(root = app) {
  root.querySelectorAll('table').forEach((t, i) => {
    const tb = t.tBodies[0], ths = [...(t.tHead?.rows[0]?.cells || [])];
    if (!tb || ths.length < 2 || t.dataset.sortable) return;
    t.dataset.sortable = 1;
    const key = location.hash.split('/')[0] + ':' + (tb.id || t.closest('.section')?.querySelector('h2')?.textContent || i);
    const ob = new MutationObserver(() => apply());
    const apply = () => {
      const st = sorts[key]; ths.forEach((h, j) => h.setAttribute('aria-sort', st && j === st.c ? (st.dir > 0 ? 'ascending' : 'descending') : 'none'));
      if (bar) { bar.querySelector('select').value = st ? st.c : ''; bar.querySelector('button').textContent = st && st.dir < 0 ? 'High to low' : 'Low to high'; }
      if (!st) return;
      ob.disconnect();
      const rows = [...tb.rows], blank = x => x === '' || x === '—';
      rows.sort((a, b) => { const x = cellKey(a, st.c), y = cellKey(b, st.c); if (x === y) return 0; if (blank(x)) return 1; if (blank(y)) return -1; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, {numeric: true})) * st.dir; });
      tb.append(...rows);
      ob.observe(tb, {childList: true});
    };
    const set = (c, dir) => { sorts[key] = {c, dir}; apply(); };
    ths.forEach((th, c) => {
      if (!th.textContent.trim()) return;
      th.classList.add('sorth'); th.tabIndex = 0;
      const go = () => { const st = sorts[key]; set(c, st && st.c === c ? -st.dir : (th.classList.contains('n') ? -1 : 1)); };
      th.onclick = go; th.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
    });
    let bar = null;
    if (t.classList.contains('stack')) {
      bar = document.createElement('div'); bar.className = 'sortbar';
      bar.innerHTML = `<label class="f">Sort by</label><select><option value="">As listed</option>${ths.map((h, c) => h.textContent.trim() ? `<option value="${c}">${esc(h.textContent.trim())}</option>` : '').join('')}</select><button class="btn quiet sm" type="button">Low to high</button>`;
      (t.closest('.scroll') || t).before(bar);
      bar.querySelector('select').onchange = e => { if (e.target.value === '') { delete sorts[key]; apply(); return; } const c = Number(e.target.value); set(c, ths[c].classList.contains('n') ? -1 : 1); };
      bar.querySelector('button').onclick = () => { const st = sorts[key]; if (st) set(st.c, -st.dir); };
    }
    ob.observe(tb, {childList: true}); apply();
  });
}
new MutationObserver(() => sortable(app)).observe(app, {childList: true, subtree: true});

/* ---------- Store page ---------- */
const TOPIC_TAG = {good: 'won', bad: 'lost', follow: 'recover', info: 'vmi'};
async function storeView() {
  const id = decodeURIComponent(location.hash.split('/')[1] || '');
  if (!id) { location.hash = 'orgs'; return; }
  const [{org: o, members, orders, deals, activities, people: opeople = [], counts = {}, notes = {learnings: []}}, {history = []}] = await Promise.all([api('org?id=' + encodeURIComponent(id)), api('history?kind=org&id=' + encodeURIComponent(id))]);
  const row = (k, l) => `<tr><td>${l}</td><td class="n">${(counts[k] || [0, 0])[0]}</td><td class="n">${(counts[k] || [0, 0])[1]}</td></tr>`;
  app.innerHTML = `<p class="meta"><a href="#orgs">Organizations</a> / ${esc(o.id)}</p>
    <div class="head"><div><h1>${esc(o.name)}</h1><p class="meta">${esc(o.kind === 'parent' ? 'Parent group' : o.rollsUp ? 'Store in ' + o.parentName : 'Store')}${o.market ? ' · ' + esc(o.market) : ''}${o.rep ? ' · ' + esc(o.rep) : ''}${o.route ? ' · ' + esc(o.route) : ''}${o.classNow ? ' · Class ' + esc(o.classNow) : ''}${o.segment ? ' · ' + esc(o.segment) : ''}</p></div>
    <div class="actions"><button class="btn quiet" id="sedit">${me.can.admin ? 'Edit store record' : 'Details'}</button></div></div>
    <div class="cols">
      <div class="section"><h2>Activity</h2><table><thead><tr><th>Type</th><th class="n">Last 30 days</th><th class="n">Last 90 days</th></tr></thead><tbody>${row('call', 'Calls')}${row('visit', 'Store visits')}${row('meeting', 'Meetings')}${row('sample', 'Samples')}</tbody></table>
        <p class="meta">Done activities logged against this store${members.length ? ' and its ' + members.length + ' stores' : ''}.</p></div>
      <div class="section"><h2>5 key learnings · last 30 days</h2>${notes.learnings.length ? `<ol class="learn">${notes.learnings.map(l => `<li><b>${esc(l.label)}</b> <span class="tag ${TOPIC_TAG[l.kind] || ''}">${l.count} note${l.count > 1 ? 's' : ''}</span>${l.quote ? `<br>"${esc(l.quote)}"<span class="meta"> ${label(l.date)}${l.who ? ' · ' + esc(l.who) : ''}</span>` : ''}</li>`).join('')}</ol>${notes.products.length ? `<p class="meta">Products mentioned: ${notes.products.map(p => `${esc(p.product)} (${p.count})`).join(', ')}</p>` : ''}<p class="meta">From ${notes.notes} activity notes. Topics are matched on keywords, not read by AI.</p>` : '<p class="meta">No activity notes in the last 30 days.</p>'}</div>
    </div>
    <div class="cols">
      <div class="section"><h2>People</h2><ul class="feed">${opeople.map(x => `<li><a href="#" data-person="${x.id}">${esc(x.name)}</a>${x.leadBuyer ? ' <span class="tag vmi">Lead buyer</span>' : ''}${x.role ? ' · ' + esc(x.role) : ''}<span class="meta">${contactLinks(x)}</span></li>`).join('') || '<li class="meta">No people linked yet.</li>'}</ul></div>
      <div class="section"><h2>Deals</h2><ul class="feed">${deals.slice(0, 12).map(d => `<li><a href="#" data-deal="${d.id}">${esc(d.title)}</a> · ${usd(d.value)} <span class="meta">${esc(d.stageName)}${d.status !== 'open' ? ' · ' + esc(d.status) : ''}</span></li>`).join('') || '<li class="meta">No deals yet.</li>'}</ul></div>
    </div>
    <div class="section"><h2>Recent activities</h2><ul class="feed">${activities.slice(0, 25).map(a => `<li><b>${esc(actName(a.type))}</b>${a.outcome ? ' · ' + esc(a.outcome) : ''} · ${esc(a.subject)}${a.note ? '<br>' + esc(a.note) : ''}<span class="meta">${label(a.due)} · ${esc(a.ownerName || '')}</span></li>`).join('') || '<li class="meta">None yet.</li>'}</ul></div>
    <div class="section"><h2>Orders</h2><div class="scroll"><table class="stack"><thead><tr><th>Date</th><th>Client</th><th>Order</th><th class="n">Total</th></tr></thead><tbody>${orders.map(r => `<tr><td data-l="Date" data-s="${esc(r.date)}">${label(r.date)}</td><td data-l="Client">${esc(r.client)}</td><td data-l="Order">#${esc(r.orderNo)}${r.status ? ' · ' + esc(r.status) : ''}</td><td data-l="Total" class="n">${usd(r.total)}</td></tr>`).join('') || '<tr><td colspan="4" class="meta">No orders matched to this store.</td></tr>'}</tbody></table></div></div>
    ${historyBlock(history)}`;
  $('#sedit').onclick = guard(() => orgPanel(o.id));
  app.querySelectorAll('[data-deal]').forEach(a => a.onclick = guard(e => { e.preventDefault(); dealPanel(a.dataset.deal); }));
  app.querySelectorAll('[data-person]').forEach(a => a.onclick = guard(e => { e.preventDefault(); personPanel(a.dataset.person); }));
}

/* ---------- Help ---------- */
function helpView() {
  const can = me.can;
  app.innerHTML = `<div class="head"><div><h1>Help</h1><p class="meta">How the CRM works, in short. Questions or something wrong: tell Marcus.</p></div></div>
  <div class="cols"><div class="section">
    <h2>Every day</h2>
    <ul class="feed"><li><b>Deals</b>: your board for this 4-week block. Tap a deal, then <b>Call</b>, <b>Visit</b> or <b>Sample</b> to log it in two taps. Move the deal along as the buyer answers.</li>
    <li><b>Planner</b>: who to call, visit and meet this week (60 calls, 17 or 5 visits, 5 meetings), from your recovers, win-backs, growing and declining stores. <b>Add</b> puts one on your list.</li>
    <li><b>Activities</b>: what's due and overdue, and your week's insights and coaching tips.</li>
    <li><b>Organizations</b>: every store. Tap one for its page: activity in the last 30 and 90 days, key learnings from notes, people, deals and orders.</li></ul>
    <h2>On a phone</h2>
    <ul class="feed"><li>Tap a phone number to call, <b>Text</b> to send a text, an email to write one.</li><li>Board filters are behind the <b>Filters</b> button; a deal's fields are under <b>Deal details</b>.</li></ul>
  </div><div class="section">
    <h2>Where the numbers come from</h2>
    <ul class="feed"><li><b>Orders</b>: WA orders come from BigQuery (Cultivera's Order Summary) once a day, when someone first opens the CRM. Each sync replaces the last 120 days, so changed and deleted orders are corrected. Cancelled orders never count. NJ orders are uploaded.</li>
    <li><b>Stores and contacts</b>: edited here. Once you change a store, contact or deal here, an import can only fill blanks; anything it disagrees with is listed for a Manager to check. Each store and contact has an <b>Edit history</b>.</li></ul>
    <h2>Who can do what</h2>
    <ul class="feed"><li><b>Sales</b>: work deals, log activities, edit contacts, export.</li><li><b>Managers and Admins</b>: also edit stores, run the lead engine, and use the <b>Data</b> tab: every upload and sync, their on/off switches, Pipedrive live updates and the export log.</li><li><b>VMI specialists</b>: see everything including buyer emails and phones; no editing or exports.</li><li><b>Everyone else</b> (view only, other teams): see the CRM without buyer emails, phones or notes.</li></ul>
    <p class="meta">You are: ${esc(me.name)} · ${can.admin ? 'Manager / Admin' : can.work ? 'Sales' : can.contacts ? 'VMI specialist' : 'view only'}.</p>
  </div></div>`;
}

/* ---------- Activity Planner ---------- */
// Smart ideas for the week's 60 calls, 17 (Field Week) or 5 (Follow-Up & Prep) store visits and 5 meetings, built from
// the rep's book: recovers, win-backs, growing stores and declining stores. Rule-based; see crm/insights.mjs.
const BUCKET = {recover: ['Recover', 'recover'], resuscitate: ['Win back', 'lost'], growing: ['Growing', 'growth'], declining: ['Declining', 'lost'], cadence: ['Due on cadence', 'vmi'], checkin: ['Check in', '']};
async function plannerView() {
  // A person (their email) or a "Rep Name" from the store list ("book:<name>").
  const pick = sessionStorage.getItem('crm-prep') || me.email, week = sessionStorage.getItem('crm-pweek') || monday(meta.today);
  const isBook = pick.startsWith('book:'), bookName = isBook ? pick.slice(5) : '';
  const p = await api(isBook ? `planner?book=${encodeURIComponent(bookName)}&week=${week}` : `planner?rep=${encodeURIComponent(pick)}&week=${week}`);
  const rep = p.rep || me.email, own = !isBook && pick === me.email, canSet = own || me.can.admin;
  const books = (p.books || []).filter(b => !b.email || !people.reps.some(x => x.email === b.email));
  const prog = (k, l) => { const d = p.done[k] || 0, t = p.targets[k]; return `<div class="kpi"><span class="meta">${l}</span><b>${d} <span class="meta">of ${t}</span></b><div class="bar"><i style="width:${Math.min(100, Math.round(d / t * 100))}%"></i></div></div>`; };
  const list = (key, items, type) => items.length ? `<div class="scroll"><table class="stack plan"><thead><tr><th>Store</th><th>Why</th><th>Route</th><th>Class</th><th class="n">Revenue 90</th><th>Last touch</th><th></th></tr></thead><tbody>${items.map((x, i) => `<tr class="${x.doneThisWeek ? 'done' : ''}"><td data-l="Store"><a href="#store/${encodeURIComponent(x.orgId)}">${esc(x.name)}</a> <span class="tag ${BUCKET[x.bucket][1]}">${BUCKET[x.bucket][0]}</span></td><td data-l="Why">${esc(x.why)}</td><td data-l="Route">${esc(x.route)}</td><td data-l="Class">${esc(x.storeClass)}</td><td data-l="Revenue 90" class="n">${usd(x.r90)}</td><td data-l="Last touch" data-s="${x.touchedDaysAgo ?? 9999}">${x.touchedDaysAgo === null ? '—' : x.touchedDaysAgo + ' days ago'}</td><td>${x.doneThisWeek ? '<span class="meta">Done this week</span>' : me.can.work ? `<button class="btn quiet sm" data-add="${key}:${i}">Add ${type === 'visit' ? 'visit' : type}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="meta">Nothing to suggest here this week.</p>';
  app.innerHTML = `<div class="head"><div><h1>Activity Planner</h1><p class="meta">${esc(p.repName)} · week of ${label(p.weekStart)}. Ideas for the week's calls, store visits and meetings, built from the book: recovers, win-backs, growing and declining stores. Rule-based, not AI.</p></div></div>
    <div class="filters"><div><label class="f" for="prep">Rep</label><select id="prep"><option value="${esc(me.email)}">Me</option><optgroup label="People">${people.reps.filter(x => x.email !== me.email).map(x => `<option value="${esc(x.email)}" ${pick === x.email ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>${books.length ? `<optgroup label="Reps in the store list">${books.map(b => `<option value="book:${esc(b.name)}" ${pick === 'book:' + b.name ? 'selected' : ''}>${esc(b.name)} (${b.count})</option>`).join('')}</optgroup>` : ''}</select></div>
      <div><label class="f" for="pwk">Week</label><select id="pwk">${[-7, 0, 7].map(n => { const w = addDays(monday(meta.today), n); return `<option value="${w}" ${w === week ? 'selected' : ''}>${n < 0 ? 'Last week' : n ? 'Next week' : 'This week'} · ${label(w)}</option>`; }).join('')}</select></div>
      <div><label class="f" for="pwt">Week type</label><select id="pwt" ${canSet ? '' : 'disabled'}><option value="field">Field Week · 17 visits</option><option value="followup" ${p.weekType === 'followup' ? 'selected' : ''}>Follow-Up &amp; Prep · 5 visits</option></select></div></div>
    <div class="kpis">${prog('call', 'Calls')}${prog('visit', 'Store visits')}${prog('meeting', 'Meetings')}${prog('sample', 'Samples')}</div>
    ${!p.storeCount ? `<div class="notice-inline"><b>No stores in the store list have ${esc(p.repName)} as their rep</b>, so there's nothing to plan yet. A book comes from each store's <b>Rep Name</b>: it matches the person's full name, a first name only they have, or the first part of their email. Pick a rep's book from the list:<div class="actions" style="margin-top:8px">${(p.books || []).slice(0, 12).map(b => `<button class="btn quiet sm" data-book="${esc(b.name)}">${esc(b.name)} · ${b.count}</button>`).join('')}</div></div>` : ''}
    <p class="meta">In ${esc(p.repName)}'s book (${p.storeCount} stores): ${p.buckets.recover} recover · ${p.buckets.resuscitate} win back · ${p.buckets.growing} growing · ${p.buckets.declining} declining · ${p.buckets.cadenceDue} due on cadence.</p>
    <div class="section"><h2>Meetings <span class="meta">${p.meetings.length}</span></h2><p class="meta">Biggest declines to assess, strongest growers to expand.</p>${list('meetings', p.meetings, 'meeting')}</div>
    <div class="section"><h2>Store visits <span class="meta">${p.visits.length}</span></h2><p class="meta">${p.routes.length ? 'Clustered on ' + p.routes.map(esc).join(', ') + '.' : 'Highest-value stores first.'}</p>${list('visits', p.visits, 'visit')}</div>
    <div class="section"><h2>Calls <span class="meta">${p.calls.length}</span></h2><p class="meta">Every recover first, then win-backs, declines, growers, stores due on their cadence and steady stores nobody has talked to in 3 weeks.</p>${list('calls', p.calls, 'call')}</div>`;
  $('#prep').onchange = e => { sessionStorage.setItem('crm-prep', e.target.value); plannerView(); };
  $('#pwk').onchange = e => { sessionStorage.setItem('crm-pweek', e.target.value); plannerView(); };
  $('#pwt').onchange = guard(async e => { await api('planner/week', {...(isBook ? {book: bookName} : {rep}), week: p.weekStart, type: e.target.value}); plannerView(); });
  app.querySelectorAll('[data-book]').forEach(b => b.onclick = () => { sessionStorage.setItem('crm-prep', 'book:' + b.dataset.book); plannerView(); });
  const typeOf = {meetings: 'meeting', visits: 'visit', calls: 'call'};
  app.querySelectorAll('[data-add]').forEach(b => b.onclick = guard(async () => {
    const [k, i] = b.dataset.add.split(':'), x = p[k][Number(i)], t = typeOf[k];
    const due = p.weekStart > meta.today ? p.weekStart : meta.today;
    await api('activity', {type: t, orgId: x.orgId, owner: rep, due, subject: `${actName(t)} · ${x.name}`, note: x.why});
    b.replaceWith(Object.assign(document.createElement('span'), {className: 'meta', textContent: 'Added'}));
  }));
}

/* ---------- Rep insights (Activities page) ---------- */
const insightList = (items, empty) => items.length ? `<ul class="feed">${items.map(x => `<li><b>${esc(x.text)}</b>${x.detail ? `<br><span class="meta">${esc(x.detail)}</span>` : ''}</li>`).join('')}</ul>` : `<p class="meta">${empty}</p>`;
async function insightsBlock(owner) {
  const box = $('#ains'); if (!box) return;
  const week = monday(meta.today);
  const r = await api(`insights?rep=${encodeURIComponent(owner)}&week=${week}`);
  if (owner === 'all') {
    box.innerHTML = `<h2>Insights · week of ${label(week)}</h2><div class="scroll"><table class="stack"><thead><tr><th>Rep</th><th class="n">Calls</th><th class="n">Visits</th><th class="n">Meetings</th><th class="n">Samples</th><th>Coaching</th></tr></thead><tbody>${r.reps.map(x => `<tr><td data-l="Rep">${esc(x.name)}</td>${['call', 'visit', 'meeting', 'sample'].map(k => `<td data-l="${k}" class="n">${x.counts[k]} / ${x.targets[k]}</td>`).join('')}<td data-l="Coaching">${esc(x.coaching[0] || '')}</td></tr>`).join('')}</tbody></table></div><p class="meta">Pick a rep under Whose for the full summary.</p>`;
    return;
  }
  const c = r.counts, t = r.targets;
  box.innerHTML = `<h2>Insights · ${esc(r.repName)} · week of ${label(week)}</h2>
    <p class="meta">Calls ${c.call} of ${t.call} · Store visits ${c.visit} of ${t.visit} · Meetings ${c.meeting} of ${t.meeting} · Samples ${c.sample} of ${t.sample}${r.topics.length ? ' · Big topics: ' + r.topics.map(x => `${esc(x.label.toLowerCase())} (${x.count})`).join(', ') : ''}</p>
    <div class="cols"><div><h3>Wins</h3>${insightList(r.wins, 'No wins logged yet this week.')}</div><div><h3>Follow up</h3>${insightList(r.followUps, 'Nothing waiting.')}</div><div><h3>Problems to fix</h3>${insightList(r.problems, 'No problems flagged.')}</div></div>
    <h3>Coaching</h3><ul class="feed">${r.coaching.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
    <p class="meta">Built from this week's activities and notes, the last 4 weeks' call and visit results, and orders. Rule-based, not AI.</p>`;
}
