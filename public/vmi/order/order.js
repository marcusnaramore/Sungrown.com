// Buyer order page (/vmi/order/#<private link>). The link stays in the URL hash, so it never reaches server logs.
const $ = s => document.querySelector(s);
const app = $('#app'), notice = $('#notice');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const money = n => n === null || n === undefined ? '' : '$' + Number(n).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const when = iso => new Date(iso).toLocaleString('en-US', {timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
const link = location.hash.slice(1);
// Sungrown staff open this page from the VMI Board (#staff=<order id>) to enter a buyer's answer they got
// by phone or text. They're signed in; everything they do is recorded as entered by them for the buyer.
const staffOrder = (link.match(/^staff=([0-9a-f-]{36})$/) || [])[1] || null;
let staffCsrf = '', staffMe = null, reasons = {};
// One buyer with several locations gets one link (#g<token>): an overview of every location, each opening as a normal order page.
const groupTok = (link.match(/^g([a-f0-9]{48})$/) || [])[1] || null;
let current = null, grp = null;
const today = () => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles'}).format(new Date());
let o = null, dec = {}, saveT = null, myName = '';
try { myName = localStorage.getItem('vmi-name') || ''; } catch {}

const headers = () => staffOrder ? {'x-vmi-order': staffOrder, 'x-csrf-token': staffCsrf} : groupTok ? {'x-vmi-group': groupTok, ...(current ? {'x-vmi-order': current} : {})} : {'x-vmi-link': link};
async function api(path, body) {
  const init = {headers: headers(), credentials: 'same-origin'};
  if (body !== undefined) { init.method = 'POST'; init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const r = await fetch('/api/vmi/' + path, init); let d = {}; try { d = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong. Try again.'), {status: r.status});
  return d;
}
function flash(msg, err = false) { notice.textContent = msg; notice.classList.toggle('err', err); notice.classList.remove('hidden'); clearTimeout(flash.t); flash.t = setTimeout(() => notice.classList.add('hidden'), err ? 7000 : 3500); }
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { flash(e.message, true); } };

const base = r => r.units;
const final = r => { const d = dec[r.i] || {}; return d.dec === 'rm' ? 0 : d.dec === 'adj' && Number.isFinite(d.adj) ? d.adj : base(r); };
const changes = () => o.rows.filter(r => { const d = dec[r.i] || {}; return d.dec === 'rm' || (d.dec === 'adj' && Number.isFinite(d.adj) && d.adj !== base(r)); }).length;
const totals = () => ({units: o.rows.reduce((a, r) => a + final(r), 0), dollars: o.rows.reduce((a, r) => a + final(r) * (r.unit || 0), 0)});
const closed = () => !!(o.approval || o.skip);

function row(r) {
  const d = dec[r.i] || {}, b = base(r), cover = r.upd ? Math.round(((r.oh || 0) + final(r)) / r.upd) : null;
  const st = d.dec === 'ok' ? ['ok', 'Approved'] : d.dec === 'adj' ? ['adj', 'Adjusted'] : d.dec === 'rm' ? ['rm', 'Removed'] : null;
  return `<div class="ln ${d.dec === 'rm' ? 'rmd' : ''}" data-i="${r.i}">
   <div class="nm"><b>${esc(r.strain)}</b><small>${r.unit ? money(r.unit) + ' each' : ''}${r.listUnit ? ` <s>${money(r.listUnit)}</s>` : ''}${st ? ` · <span class="state ${st[0]}">${st[1]}</span>` : ''}</small></div>
   <div class="v x">${r.upd !== null && r.upd !== undefined ? r.upd + '/day' : '–'}</div><div class="v x">${r.oh ?? '–'}</div><div class="v x">${r.rec ?? '–'}</div>
   <div class="v po">${final(r) !== b ? `<s>${b}</s> <b>${final(r)}</b>${final(r) > b ? `<small class="up">+${final(r) - b} more</small>` : ''}` : b}${r.rec !== null && r.rec !== undefined && r.rec !== b ? `<small>recommended ${r.rec}</small>` : ''}</div>
   <div class="v lt">${r.unit ? `${final(r) !== b ? `<s>${money(b * r.unit)}</s> ` : ''}<b>${money(final(r) * r.unit)}</b>` : '–'}</div>
   <div class="dec">${['ok', 'adj', 'rm'].map(k => `<button class="ab ${k} ${d.dec === k ? 'on' : ''}" data-a="${k}" ${closed() ? 'disabled' : ''} aria-pressed="${d.dec === k}">${{ok: 'Approve', adj: 'Adjust', rm: 'Remove'}[k]}</button>`).join('')}</div>
   ${d.dec === 'adj' ? `<div class="sub"><label for="a${r.i}">Units you want (more or fewer)</label><input type="number" min="0" id="a${r.i}" value="${Number.isFinite(d.adj) ? d.adj : b}" ${closed() ? 'disabled' : ''}><span class="meta">Proposed ${b} stays on record${cover !== null ? ` · about ${cover} days of cover` : ''}</span><input type="text" id="n${r.i}" placeholder="Note (strain swap, timing…)" value="${esc(d.note || '')}" ${closed() ? 'disabled' : ''}></div>` : ''}
   ${d.dec === 'rm' ? `<div class="sub rm"><span class="meta">Removed from this order. Proposed ${b} stays on record.</span><input type="text" id="n${r.i}" placeholder="Why? (overstocked, slow seller, swap…)" value="${esc(d.note || '')}" ${closed() ? 'disabled' : ''}></div>` : ''}
   ${d.dec !== 'adj' && d.dec !== 'rm' ? (d.note || d.noteOpen ? `<div class="sub note"><label for="n${r.i}">Note</label><input type="text" id="n${r.i}" placeholder="Anything about this line for the Sungrown team" value="${esc(d.note || '')}" ${closed() ? 'disabled' : ''}></div>` : closed() ? '' : `<div class="addnote"><button class="linkbtn" data-note="${r.i}">+ Add a note</button></div>`) : ''}
  </div>`;
}
function render() {
  const t = totals(), ch = changes();
  const groups = [...new Set(o.rows.map(r => r.brand + ' · ' + r.line))];
  app.innerHTML = `${groupTok ? `<div class="grpbar"><div class="wrap"><a href="#" id="toall">← All ${grp ? grp.locations.length : ''} ${esc(grp?.name || '')} locations</a></div></div>` : ''}${staffOrder ? `<div class="staffbar"><div class="wrap"><b>Sungrown view.</b> You're signed in as ${esc(staffMe?.name || '')}. Anything you approve, change or cancel here is recorded as entered by you for the buyer. <a href="/vmi/team/#order/${staffOrder}">Back to the order</a></div></div>` : ''}<section class="bhead"><div class="wrap bhead-in"><div>
    <p style="margin:0">Sungrown VMI · Week of ${esc(new Date(o.week + 'T12:00:00Z').toLocaleDateString('en-US', {month: 'long', day: 'numeric', timeZone: 'UTC'}))}${o.orderNo ? ' · Order #' + esc(o.orderNo) : ''}</p>
    <h1>${esc(o.store)}</h1>
    ${o.approval ? `<span class="done">Approved ${o.approval.as === 'As-is' ? 'as proposed' : 'with ' + ch + ' change' + (ch === 1 ? '' : 's')} · ${esc(when(o.approval.at))}</span>` : o.skip ? `<span class="done">Cancelled: ${esc(o.skip.reason)}</span>` : `<p>Approve by ${esc(o.deadline)}${today() > o.lateAfter ? ' (now late: approve today to avoid cuts)' : ''}. Last-minute changes close ${esc(o.lastCall)}. Inventory is held once you approve.</p><p><button class="btn pri" id="all" ${o.rows.length ? '' : 'disabled'} style="margin-top:6px">${ch ? `Approve all · keep my ${ch} change${ch === 1 ? '' : 's'}` : 'Approve all'}</button></p>`}
   </div><div class="tot"><b>${o.hasPO ? money(t.dollars) : t.units + ' units'}</b>${o.hasPO ? t.units + ' units' : ''}${ch ? ' · ' + ch + ' change' + (ch === 1 ? '' : 's') : ''}</div></div></section>
   ${o.summary.length ? `<section class="why"><div class="wrap"><h2>Why these quantities</h2><ul>${o.summary.map(s => `<li>${esc(s)}</li>`).join('')}</ul>${o.hasPO ? '<p class="meta" style="margin:8px 0 0"><a href="#" id="pdf">Open the Cultivera PO (PDF)</a></p>' : ''}</div></section>` : ''}
   <main class="wrap">
    ${o.rows.length ? `<p class="meta" style="margin-top:18px">Nothing needs editing: Approve all accepts every line as proposed. Use Adjust or Remove only where you want a change.</p>
    <div class="lines ${o.rows.some(r => r.rec != null || r.upd != null || r.oh != null) ? '' : 'norec'}"><div class="ln hd"><div>Product</div><div class="v x">Sells</div><div class="v x">On hand</div><div class="v x">Recommended</div><div class="v">${o.hasPO ? 'Units' : 'Proposed'}</div><div class="v">Line total</div><div style="text-align:right">Your call (optional)</div></div>
    ${groups.map(g => { const rs = o.rows.filter(r => r.brand + ' · ' + r.line === g); return `<div class="grp">${esc(g)}<span>${rs.reduce((a, r) => a + final(r), 0)} units</span></div>${rs.map(row).join('')}`; }).join('')}</div>` : '<p class="lede" style="margin-top:24px">Your order is still being prepared. Check back soon.</p>'}
    <div class="closing">
     <section><h2>Comments</h2>${o.comments.map(c => `<div class="cmt ${c.side}"><b>${esc(c.who)}</b><small>${esc(when(c.at))}</small><div>${esc(c.text)}</div></div>`).join('') || '<p class="meta">Questions or context for the Sungrown team? Leave them here.</p>'}
      <form id="cm"><div class="cmtform"><input type="text" id="ct" placeholder="Add a comment for the Sungrown team" aria-label="Comment"><button class="btn quiet">Post</button></div><input type="text" id="nm" placeholder="Your name" value="${esc(myName)}" aria-label="Your name" style="margin-top:8px;max-width:260px"></form></section>
     <section>${closed() ? `<h2>${o.approval ? (staffOrder ? 'Recorded' : 'Thank you') : 'Cancelled'}</h2><p class="meta">${o.approval ? (staffOrder ? 'The approval is recorded for the buyer. It now shows as step 4 on the Board.' : `Your order is approved${o.approval.signature ? `, signed by ${esc(o.approval.signature.name)} on ${esc(when(o.approval.signature.at))}` : ''}. Sungrown will confirm delivery.`) : 'We will pick up again next cycle.'}</p>` : `<h2>Ready?</h2>
      <p class="meta">${o.rows.filter(r => !(dec[r.i]?.dec)).length} lines untouched. Approve all accepts them as proposed.</p>
      <label class="meta" style="display:flex;gap:8px;align-items:center;margin:10px 0"><input type="checkbox" id="fut" checked style="width:20px;height:20px"> Use my adjustments for future proposals too</label>
      ${staffOrder ? '' : `<div class="sign" id="signbox"><label class="f" for="sg">Sign to approve: type your full name</label>
       <input type="text" id="sg" autocomplete="name" placeholder="Full name" value="${esc(myName)}">
       <label class="meta" style="display:flex;gap:8px;align-items:flex-start;margin:10px 0 0"><input type="checkbox" id="auth" style="width:20px;height:20px;flex:none"> I'm authorized to approve this order for ${esc(o.store)}${o.orderNo ? ' (order #' + esc(o.orderNo) + ')' : ''}, with the changes shown.</label></div>`}
      <div style="display:flex;flex-wrap:wrap;gap:10px"><button class="btn pri" id="all2" ${o.rows.length ? '' : 'disabled'}>${staffOrder ? 'Record approval' : ch ? 'Sign and approve with ' + ch + ' change' + (ch === 1 ? '' : 's') : 'Sign and approve'}${o.hasPO ? ' · ' + money(t.dollars) : ''}</button><button class="btn quiet" id="skip">Cancel this order…</button></div>
      <div id="skipbox"></div>`}
      ${o.rules.length ? `<p class="meta" style="margin-top:16px">On file for your store: ${o.rules.map(esc).join(' · ')}</p>` : ''}
      <p class="meta">Questions? ${esc(o.specialist)} (VMI)${o.rep ? ' or ' + esc(o.rep) + ' (your rep)' : ''}.</p></section>
    </div></main>`;
  bind();
}
function save() { clearTimeout(saveT); saveT = setTimeout(guard(async () => { const r = await api('buyer/decide', {decisions: dec}); o = r.order; }), 500); }
function bind() {
  app.querySelectorAll('.ln[data-i]').forEach(el => {
    const i = +el.dataset.i, r = o.rows.find(x => x.i === i);
    el.querySelectorAll('[data-a]').forEach(b => b.onclick = () => { const a = b.dataset.a, d = dec[i] || {}; dec[i] = d.dec === a ? {dec: '', note: d.note || ''} : {dec: a, adj: a === 'adj' ? (Number.isFinite(d.adj) ? d.adj : base(r)) : null, note: d.note || ''}; render(); save(); if (a === 'adj') $('#a' + i)?.focus(); });
    const q = el.querySelector('input[type=number]'); if (q) q.onchange = () => { dec[i].adj = Math.max(0, Math.round(Number(q.value) || 0)); render(); save(); };
    const n = el.querySelector('.sub input[type=text]'); if (n) n.onchange = () => { dec[i] = {...(dec[i] || {dec: ''}), note: n.value.slice(0, 300)}; save(); };
  });
  // Approving needs a signature (typed full name + authorization) unless Sungrown staff is recording it for the buyer.
  const approve = guard(async () => {
    let signature = null;
    if (!staffOrder) {
      const nm = ($('#sg')?.value || '').trim();
      if (nm.split(/\s+/).length < 2 || nm.length < 4 || !$('#auth')?.checked) { $('#signbox').classList.add('need'); $('#signbox').scrollIntoView({behavior: 'smooth', block: 'center'}); throw Error('To approve, type your full name and tick the box.'); }
      signature = {name: nm, agree: true}; myName = nm; try { localStorage.setItem('vmi-name', nm); } catch {}
    }
    clearTimeout(saveT); const r = await api('buyer/approve', {decisions: dec, future: $('#fut')?.checked ?? true, name: myName, signature}); o = r.order; load(); flash(staffOrder ? 'Approval recorded.' : 'Signed and approved. Thank you!'); scrollTo({top: 0});
  });
  $('#all') && ($('#all').onclick = () => { if (staffOrder) return approve(); $('#signbox').scrollIntoView({behavior: 'smooth', block: 'center'}); $('#sg').focus(); });
  $('#all2') && ($('#all2').onclick = approve);
  $('#toall') && ($('#toall').onclick = guard(async e => { e.preventDefault(); current = null; grp = await api('buyer/group'); renderGroup(); scrollTo({top: 0}); }));
  app.querySelectorAll('[data-note]').forEach(b => b.onclick = () => { const i = +b.dataset.note; dec[i] = {...(dec[i] || {dec: ''}), noteOpen: true}; render(); $('#n' + i)?.focus(); });
  $('#skip') && ($('#skip').onclick = () => {
    const opts = Object.entries(reasons).filter(([k]) => staffOrder || k !== 'no-response');
    $('#skipbox').innerHTML = `<form id="sk" style="margin-top:12px"><label class="f">${staffOrder ? 'Why is this order cancelled?' : 'Why not this time?'}</label>
      <div style="display:grid;gap:6px;margin:6px 0">${opts.map(([k, l]) => `<label style="display:flex;gap:8px;align-items:center"><input type="radio" name="why" value="${k}"> ${esc(k === 'other' ? 'Other (add a note)' : staffOrder ? l : l.replace(/^Buyer does not/, 'We don’t').replace('see a need', 'need').replace('have current budget', 'have budget right now'))}</label>`).join('')}</div>
      <input id="sr" type="text" placeholder="Note (needed for Other)"><div class="actions"><button class="btn">Cancel this order</button></div></form>`;
    $('#sk').onsubmit = guard(async e => { e.preventDefault(); const code = (document.querySelector('input[name=why]:checked') || {}).value; if (!code) throw Error('Choose a reason.'); const r = await api('buyer/cancel', {code, note: $('#sr').value, name: myName}); o = r.order; load(); });
  });
  $('#cm').onsubmit = guard(async e => { e.preventDefault(); const text = $('#ct').value.trim(); if (!text) return; myName = $('#nm').value.trim(); try { localStorage.setItem('vmi-name', myName); } catch {} const r = await api('buyer/comment', {text, name: myName}); o = r.order; load(); });
  $('#pdf') && ($('#pdf').onclick = guard(async e => { e.preventDefault(); const w = window.open('', '_blank'); const r = await fetch('/api/vmi/buyer/po', {headers: headers(), credentials: 'same-origin'}); if (!r.ok) { w?.close(); throw Error('The PO is not available.'); } const url = URL.createObjectURL(await r.blob()); if (w) w.location = url; else location.href = url; }));
}
const STAGE = {build: 'Being prepared', built: 'Being prepared', sent: 'Waiting for you', received: 'Approved', inputted: 'Approved', confirmed: 'Approved', cancelled: 'Cancelled'};
function renderGroup() {
  const g = grp, open = g.locations.filter(l => l.hasPO && !l.approval && !l.skip), all = g.locations.reduce((a, l) => a + (l.total || 0), 0), sum = open.reduce((a, l) => a + (l.total || 0), 0);
  app.innerHTML = `<section class="bhead"><div class="wrap bhead-in"><div>
    <p style="margin:0">Sungrown VMI · Week of ${esc(new Date(g.week + 'T12:00:00Z').toLocaleDateString('en-US', {month: 'long', day: 'numeric', timeZone: 'UTC'}))} · ${g.locations.length} locations</p>
    <h1>${esc(g.name)}</h1>
    ${open.length ? `<p>Approve by ${esc(g.deadline)}${today() > g.lateAfter ? ' (now late: approve today to avoid cuts)' : ''}. Last-minute changes close ${esc(g.lastCall)}.</p>` : '<span class="done">Every location is answered. Thank you!</span>'}
   </div><div class="tot"><b>${money(all)}</b>${g.locations.length} locations</div></div></section>
   <main class="wrap">
    <p class="meta" style="margin-top:18px">Open a location to review its lines, adjust or remove items and leave notes. Or approve every open location at once below.</p>
    <div class="locs">${g.locations.map(l => `<button class="loc" data-loc="${l.id}"><span><b>${esc(l.store)}</b><small>${l.orderNo ? 'Order #' + esc(l.orderNo) + ' · ' : ''}${l.units ?? '–'} units</small></span><span class="lt"><b>${l.total !== null ? money(l.total) : ''}</b><small class="st ${l.approval ? 'ok' : l.skip ? 'rm' : ''}">${l.approval ? (l.approval.as === 'As-is' ? 'Approved' : 'Approved with edits') : esc(STAGE[l.stage] || '')}</small></span><span class="go">Review →</span></button>`).join('')}</div>
    ${open.length ? `<section class="closing" style="grid-template-columns:1fr"><section><h2>Approve all ${open.length} open location${open.length === 1 ? '' : 's'}</h2>
      <p class="meta">Uses any changes you've already made inside a location; everything else is approved as proposed.</p>
      <div class="sign" id="signbox"><label class="f" for="sg">Sign to approve: type your full name</label><input type="text" id="sg" autocomplete="name" placeholder="Full name" value="${esc(myName)}">
       <label class="meta" style="display:flex;gap:8px;align-items:flex-start;margin:10px 0 0"><input type="checkbox" id="auth" style="width:20px;height:20px;flex:none"> I'm authorized to approve these orders for ${esc(open.map(l => l.store).join(', '))}.</label></div>
      <label class="meta" style="display:flex;gap:8px;align-items:center;margin:10px 0"><input type="checkbox" id="fut" checked style="width:20px;height:20px"> Use my adjustments for future proposals too</label>
      <button class="btn pri" id="allg">Sign and approve ${open.length} location${open.length === 1 ? '' : 's'} · ${money(sum)}</button></section></section>` : ''}
    <p class="meta" style="margin:26px 0">Questions? ${esc(g.specialist || 'Your Sungrown VMI specialist')} (VMI).</p></main>`;
  app.querySelectorAll('[data-loc]').forEach(b => b.onclick = guard(async () => { current = b.dataset.loc; const r = await api('buyer'); o = r.order; reasons = r.reasons || {}; load(); scrollTo({top: 0}); }));
  $('#allg') && ($('#allg').onclick = guard(async () => {
    const nm = ($('#sg').value || '').trim();
    if (nm.split(/\s+/).length < 2 || nm.length < 4 || !$('#auth').checked) { $('#signbox').classList.add('need'); throw Error('To approve, type your full name and tick the box.'); }
    myName = nm; try { localStorage.setItem('vmi-name', nm); } catch {}
    grp = await api('buyer/group/approve', {signature: {name: nm, agree: true}, future: $('#fut').checked}); renderGroup(); flash(`Signed and approved ${grp.approved} location${grp.approved === 1 ? '' : 's'}. Thank you!`); scrollTo({top: 0});
  }));
}

function load() { dec = {}; for (const r of o.rows) if (r.dec || r.note) dec[r.i] = {dec: r.dec || '', adj: r.adj, note: r.note || ''}; render(); }

(async () => {
  if (staffOrder) {
    try { const m = await fetch('/api/vmi/me', {credentials: 'same-origin'}); if (!m.ok) throw Error(); const d = await m.json(); staffMe = d.staff; staffCsrf = staffMe.csrf; }
    catch { app.innerHTML = `<main class="wrap" style="padding:60px 24px"><h1>Sign in first</h1><p class="lede">Open the VMI Team page, sign in, then use Buyer page again.</p><p><a class="btn pri" href="/vmi/team/">VMI Team</a></p></main>`; return; }
  }
  else if (groupTok) {
    try { grp = await api('buyer/group'); renderGroup(); }
    catch (e) { app.innerHTML = `<main class="wrap" style="padding:60px 24px"><h1>We couldn't open these orders</h1><p class="lede">${esc(e.message)}</p></main>`; }
    return;
  }
  else if (!/^[a-f0-9]{48}$/.test(link)) { app.innerHTML = `<main class="wrap" style="padding:60px 24px"><h1>This link is incomplete</h1><p class="lede">Open the order from the most recent Sungrown VMI email, or ask your Sungrown contact for a new link.</p></main>`; return; }
  try { const r = await api('buyer'); o = r.order; reasons = r.reasons || {}; load(); }
  catch (e) { app.innerHTML = `<main class="wrap" style="padding:60px 24px"><h1>We couldn't open this order</h1><p class="lede">${esc(e.message)}</p></main>`; }
})();
