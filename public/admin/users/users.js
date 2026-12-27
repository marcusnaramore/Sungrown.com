// Sungrown Users page (/admin/users/). Admins give people teams and a level; everything else follows from that.
const $ = s => document.querySelector(s);
const app = $('#app'), nav = $('#nav'), who = $('#who'), notice = $('#notice');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const when = iso => iso ? new Date(iso).toLocaleString('en-US', {timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) : 'Never';
let me = null, cfg = {}, data = null, editing = null, filter = 'active';

// What each team and level unlocks. Keep in step with staff/directory.mjs and the role checks in each app.
const CAN = {
  sales: 'Returns: see claims, log returns for a store, see credits. VMI: build, send and remind. Academy: learner.',
  marketing: 'VMI: see orders and comment. No Returns access.',
  fulfillment: 'Returns: see claims. VMI: see orders, comment, and mark approved orders keyed into Cultivera.',
  returns: 'Returns: own claims, review, decide within limits, plan pickups and records.',
  vmi: 'VMI: assignments, proposals, reminders, key-in. No Returns access.',
  finance: 'Returns: record payments and credits, reports. VMI: see orders and comment.',
};
const LEVEL_CAN = {
  view: 'Sees VMI orders and can comment. Teams are ignored at this level.',
  member: 'Whatever their teams allow.',
  manager: 'Their teams, plus VMI work and Academy team progress.',
  admin: 'Everything, including this page, returns policy and leadership approvals.',
};

async function api(path, body) {
  const init = {credentials: 'same-origin', headers: {}};
  if (body !== undefined) { init.method = 'POST'; init.headers['content-type'] = 'application/json'; init.headers['x-csrf-token'] = me?.csrf || ''; init.body = JSON.stringify(body); }
  const r = await fetch('/api/users/' + path, init); let d = {}; try { d = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(d.error || 'Request failed.'), {status: r.status});
  return d;
}
function flash(msg, err = false) { notice.textContent = msg; notice.classList.toggle('err', err); notice.classList.remove('hidden'); clearTimeout(flash.t); flash.t = setTimeout(() => notice.classList.add('hidden'), err ? 7000 : 3500); }
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { flash(e.message, true); if (e.status === 401) start(); } };
const teamName = k => (data.teams.find(t => t[0] === k) || [k, k])[1];
const levelName = k => (data.levels.find(l => l[0] === k) || [k, k])[1];

async function start() {
  try { cfg = await api('config'); } catch { cfg = {}; }
  try { me = (await api('me')).staff; } catch (e) { me = null; return signin(e.status === 403 ? e.message : ''); }
  who.innerHTML = `<span>${esc(me.name)}</span><button id="out">Sign out</button>`;
  $('#out').onclick = guard(async () => { await fetch('/api/returns/logout', {method: 'POST', headers: {'x-csrf-token': me.csrf}, credentials: 'same-origin'}); me = null; start(); });
  nav.innerHTML = '<a href="/vmi/team/">VMI</a><a href="/admin/returns/">Returns</a><a href="/academy/">Academy</a><a href="/admin/users/" class="on">Users</a>';
  if (!me.admin) { app.innerHTML = `<div style="max-width:620px;padding:40px 0"><h1 style="font-size:36px">Users</h1><p class="lede">Only Admins can change who has access. You are signed in as <b>${esc(me.name)}</b> (${esc(me.email)}).</p><p class="meta">Ask a Sungrown Admin if your team or level looks wrong.</p></div>`; return; }
  await load(); render();
}
function signin(msg) {
  nav.innerHTML = ''; who.innerHTML = '';
  app.innerHTML = `<div style="max-width:560px;padding:40px 0"><h1 style="font-size:40px">Users</h1>
   <p class="lede">Who can sign in to Sungrown's staff tools, and what they can do.</p>
   ${msg ? `<p class="warnbox">${esc(msg)}</p>` : ''}
   ${cfg.google ? `<p style="margin-top:22px"><a class="btn pri" href="/api/returns/auth/google?next=%2Fadmin%2Fusers%2F">Sign in with Google</a></p>` : ''}
   ${cfg.mode === 'preview' ? `<p class="meta" style="margin-top:26px">Preview: fictional people only. Sign in as</p><div class="actions"><button class="btn" data-demo="lead@demo.example">Admin</button><button class="btn" data-demo="vmi@demo.example">VMI specialist</button></div>` : ''}</div>`;
  app.querySelectorAll('[data-demo]').forEach(b => b.onclick = guard(async () => {
    const r = await fetch('/api/returns/demo-login', {method: 'POST', credentials: 'same-origin', headers: {'content-type': 'application/json'}, body: JSON.stringify({email: b.dataset.demo})});
    const d = await r.json(); if (!r.ok) throw Error(d.error || 'Sign-in failed.'); start();
  }));
}
async function load() { data = await api('list'); }

function teamBoxes(prefix, chosen = []) {
  return `<div class="checks" role="group" aria-label="Teams">${data.teams.map(([k, l]) => `<label title="${esc(CAN[k])}"><input type="checkbox" name="${prefix}team" value="${k}" ${chosen.includes(k) ? 'checked' : ''}>${esc(l)}</label>`).join('')}</div>`;
}
function levelSelect(id, chosen = 'member') {
  return `<select id="${id}">${data.levels.map(([k, l]) => `<option value="${k}" ${k === chosen ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
}
const picked = (root, prefix) => [...root.querySelectorAll(`input[name="${prefix}team"]:checked`)].map(i => i.value);
const source = u => u.protected ? 'Emergency Admin (Cloudflare)' : u.source === 'domain' ? 'Signed in on their own · View only' : u.source === 'list' ? 'From the Cloudflare staff list' : '';

function render() {
  const users = data.users.filter(u => filter === 'all' || (filter === 'active' ? u.active : !u.active));
  const newbies = data.users.filter(u => u.active && u.source === 'domain').length;
  app.innerHTML = `<div class="head" style="padding:28px 0 8px"><div><h1 style="font-size:36px">Users</h1>
     <p class="lede">${data.domain ? `Anyone with a verified <b>@${esc(data.domain)}</b> Google account can sign in as View only. Give them a team and level here.` : 'Only people listed here can sign in.'}</p></div></div>
   ${newbies ? `<p class="warnbox">${newbies} ${newbies === 1 ? 'person has' : 'people have'} signed in on their own and ${newbies === 1 ? 'is' : 'are'} View only. Set their team below.</p>` : ''}
   <section class="step"><h3>Add someone</h3>
    <form id="add" class="edit"><div class="cols" style="gap:12px"><div><label class="f" for="ae">Google email</label><input id="ae" type="email" required placeholder="name@${esc(data.domain || 'sungrown.com')}"></div>
     <div><label class="f" for="an">Name</label><input id="an" type="text" placeholder="First Last"></div></div>
     <label class="f">Teams</label>${teamBoxes('a')}
     <label class="f" for="al">Level</label>${levelSelect('al')}
     <div class="actions"><button class="btn pri">Add</button></div>
     <p class="meta">People outside @${esc(data.domain || 'sungrown.com')} (a personal Gmail, say) can only sign in once they are added here.</p></form></section>
   <section class="step" id="keys"><h3>Sign-in keys</h3><p class="meta">Loading…</p></section>
   <div class="bar" style="margin-top:24px"><div class="seg" role="group" aria-label="Show">${[['active', 'Active'], ['off', 'Turned off'], ['all', 'Everyone']].map(([k, l]) => `<button data-f="${k}" class="${filter === k ? 'on' : ''}">${l}</button>`).join('')}</div><span class="meta">${users.length} shown</span></div>
   <div class="scroll"><table class="stack users"><thead><tr><th>Person</th><th>Teams</th><th>Level</th><th>Last sign-in</th><th></th></tr></thead><tbody>
   ${users.map(u => `<tr class="${u.active ? '' : 'off'}"><td data-l="Person"><b>${esc(u.name)}</b><br><span class="meta">${esc(u.email)}</span>${source(u) ? `<br><span class="meta">${esc(source(u))}</span>` : ''}</td>
     <td data-l="Teams">${u.teams.map(t => `<span class="tag">${esc(teamName(t))}</span>`).join('') || '<span class="meta">None</span>'}</td>
     <td data-l="Level"><span class="tag lv ${u.level === 'admin' ? 'admin' : ''}">${esc(levelName(u.level))}</span>${u.active ? '' : ' <span class="meta">Off</span>'}</td>
     <td data-l="Last sign-in"><span class="meta">${esc(when(u.lastSignIn))}</span></td>
     <td><button class="btn quiet" data-edit="${esc(u.email)}">${editing === u.email ? 'Close' : 'Edit'}</button></td></tr>
     ${editing === u.email ? `<tr><td colspan="5">${editor(u)}</td></tr>` : ''}`).join('') || '<tr><td colspan="5" class="meta">Nobody here.</td></tr>'}
   </tbody></table></div>
   <section class="step" style="margin-top:28px"><h3>What teams and levels allow</h3><div class="scroll"><table class="perm"><tbody>
    ${data.teams.map(([k, l]) => `<tr><th>${esc(l)}</th><td>${esc(CAN[k])}</td></tr>`).join('')}
    ${data.levels.map(([k, l]) => `<tr><th>${esc(l)}</th><td>${esc(LEVEL_CAN[k])}</td></tr>`).join('')}</tbody></table></div>
    <p class="meta">Someone can be on more than one team. A Manager on the Sales Team gets Sales access plus manager views.</p></section>
   <section class="step"><h3>Recent changes</h3><div class="feed">${data.events.slice(0, 30).map(e => `<p><b>${esc(e.who)}</b> ${esc(e.action)} <b>${esc(e.email)}</b>${e.data?.after ? ` · ${esc(e.data.after.teams.map(teamName).join(', ') || 'no team')}, ${esc(levelName(e.data.after.level))}` : ''} <span class="meta">${esc(when(e.at))}</span></p>`).join('') || '<p class="meta">No changes yet.</p>'}</div></section>`;

  $('#add').onsubmit = guard(async ev => {
    ev.preventDefault();
    const r = await api('save', {email: $('#ae').value, name: $('#an').value, teams: picked($('#add'), 'a'), level: $('#al').value});
    data.users = r.users; await load(); flash(`Saved ${r.user.name}.`); render();
  });
  keysPanel();
  app.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f; render(); });
  app.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => { editing = editing === b.dataset.edit ? null : b.dataset.edit; render(); });
  const ed = $('#ed');
  if (ed) {
    ed.onsubmit = guard(async ev => {
      ev.preventDefault();
      await api('save', {email: editing, name: $('#en').value, teams: picked(ed, 'e'), level: $('#el').value});
      flash('Saved.'); editing = null; await load(); render();
    });
    const tg = $('#toggle');
    if (tg) tg.onclick = guard(async () => {
      const on = tg.dataset.on === '1';
      if (!on && !confirmOff()) return;
      await api('active', {email: editing, active: on}); flash(on ? 'Access turned back on.' : 'Access turned off and signed out.'); editing = null; await load(); render();
    });
  }
}
let offArmed = null;
function confirmOff() {
  // Two clicks instead of a browser dialog: the first arms, the second turns access off.
  const tg = $('#toggle');
  if (offArmed === editing) { offArmed = null; return true; }
  offArmed = editing; tg.textContent = 'Click again to turn off'; return false;
}
function editor(u) {
  const self = u.email === me.email;
  return `<form id="ed" class="edit"><label class="f" for="en">Name</label><input id="en" type="text" value="${esc(u.name)}">
   <label class="f">Teams</label>${teamBoxes('e', u.teams)}
   <label class="f" for="el">Level</label>${levelSelect('el', u.level)}
   ${u.protected ? '<p class="meta">On the emergency Admin list in Cloudflare (RETURNS_STAFF), so they always stay Admin.</p>' : ''}
   <div class="actions"><button class="btn pri">Save</button>
   ${self || u.protected ? '' : u.active ? '<button type="button" class="btn quiet" id="toggle" data-on="0">Turn off access</button>' : '<button type="button" class="btn" id="toggle" data-on="1">Turn access back on</button>'}</div></form>`;
}

start();

// Sign-in keys: a way in without Google. The key shows once; send it to the person privately.
async function keysPanel() {
  const box = $('#keys'); if (!box) return;
  const r = await api('keys').catch(e => ({error: e.message}));
  if (r.error) { box.innerHTML = `<h3>Sign-in keys</h3><p class="warnbox">${esc(r.error)}</p>`; return; }
  const live = r.keys.filter(k => !k.revoked && (!k.expires || k.expires > new Date().toISOString()));
  box.innerHTML = `<h3>Sign-in keys</h3>
   <p class="meta">A key signs someone in without Google, as the email it was made for, with that person's usual teams and level. Use it when Google sign-in isn't working. The key is shown once: send it to them privately (a text, not a group channel).</p>
   <form id="kf" class="edit"><div class="cols" style="gap:12px"><div><label class="f" for="ke">For</label><select id="ke">${data.users.filter(u => u.active).map(u => `<option value="${esc(u.email)}">${esc(u.name)} · ${esc(u.email)}</option>`).join('')}</select></div>
    <div><label class="f" for="kd">Works for</label><select id="kd"><option value="7">7 days</option><option value="14" selected>14 days</option><option value="30">30 days</option></select></div></div>
    <div class="actions"><button class="btn pri">Make a key</button></div></form>
   <div id="knew"></div>
   ${live.length ? `<div class="scroll"><table class="stack users"><thead><tr><th>For</th><th>Made</th><th>Expires</th><th>Last used</th><th></th></tr></thead><tbody>${live.map(k => `<tr><td data-l="For">${esc(k.email)}</td><td data-l="Made"><span class="meta">${esc(when(k.created))} by ${esc(k.by)}</span></td><td data-l="Expires"><span class="meta">${esc(when(k.expires))}</span></td><td data-l="Last used"><span class="meta">${esc(k.lastUsed ? when(k.lastUsed) : 'Not yet')}</span></td><td><button class="btn quiet" data-revoke="${esc(k.id)}">Turn off</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="meta">No keys in use.</p>'}`;
  $('#kf').onsubmit = guard(async e => {
    e.preventDefault(); const k = await api('keys/create', {email: $('#ke').value, days: $('#kd').value});
    await keysPanel();
    $('#knew').innerHTML = `<div class="warnbox"><p><b>Key for ${esc(k.email)}</b> (works until ${esc(when(k.expires))}). Copy it now: it won't be shown again.</p><div class="linkbox" style="display:flex;gap:8px;margin-top:8px"><input type="text" readonly value="${esc(k.key)}" id="kk" style="flex:1;font-family:monospace;font-size:16px"><button class="btn quiet" id="kc">Copy</button></div><p class="meta" style="margin-top:6px">They go to the page they use (for example sungrown.com/vmi/team/), paste it under "Or sign in with a key", and click Sign in.</p></div>`;
    $('#kc').onclick = () => navigator.clipboard.writeText(k.key).then(() => flash('Key copied.'), () => $('#kk').select());
  });
  box.querySelectorAll('[data-revoke]').forEach(b => b.onclick = guard(async () => { await api('keys/revoke', {id: b.dataset.revoke}); flash('Key turned off.'); keysPanel(); }));
}
