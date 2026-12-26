// Sungrown VMI team board (/vmi/team/). Talks to /api/vmi/*; sign-in is the shared staff session.
const $ = s => document.querySelector(s);
const app = $('#app'), nav = $('#nav'), who = $('#who'), notice = $('#notice');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const money = n => n === null || n === undefined ? '–' : '$' + Number(n).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const when = iso => iso ? new Date(iso).toLocaleString('en-US', {timeZone: 'America/Los_Angeles', weekday: 'short', hour: 'numeric', minute: '2-digit'}) : '';
const day = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const label = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'});
const today = () => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles'}).format(new Date());
const monday = iso => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const REASONS = {'no-response': "Buyer didn't respond", 'no-need': 'Buyer does not see a need to replenish', 'no-budget': 'Buyer does not have current budget', other: 'Other (add a note)'};
// The six steps as a row: done, current, still to come.
const stagesBox = o => { const s = stage(o), at = STAGES.findIndex(x => x[0] === s);
  return `<ol class="stages">${STAGES.map(([k, n, l], i) => `<li class="${s === 'cancelled' ? '' : i < at ? 'done' : i === at ? 'now' : ''}"><i>${i < at && s !== 'cancelled' ? '✓' : n}</i>${esc(l)}</li>`).join('')}</ol>`; };
// The six stages (server: stageOf in vmi/core.mjs), plus Cancelled.
const STAGES = [['build', '1', 'Ready to build'], ['built', '2', 'Order built'], ['sent', '3', 'Order sent'], ['received', '4', 'Approval / edits received'], ['inputted', '5', 'Input to Cultivera'], ['confirmed', '6', 'Approved on Cultivera']];
const STATUS = {...Object.fromEntries(STAGES.map(([k, , l]) => [k, l])), cancelled: 'Cancelled'};
const COLOR = {build: '#C9CFD1', built: '#C98A12', sent: '#7FA3D9', received: '#2457A6', inputted: '#4C9A6E', confirmed: '#1E6B44', cancelled: '#A8322A'};
const ORDER = ['confirmed', 'inputted', 'received', 'sent', 'built', 'build', 'cancelled'];
const stage = o => o.stage || 'build';
const chip = o => `<span class="chip st-${stage(o)}">${esc(STATUS[stage(o)])}${stage(o) === 'sent' && o.status === 'viewed' ? ' · opened' : ''}${stage(o) === 'received' && o.approval ? ' · ' + esc(o.approval.as === 'As-is' ? 'as-is' : 'with edits') : ''}</span>`;
const buyerPage = (o, cls = 'btn quiet sm') => o.po ? `<a class="${cls}" href="/vmi/order/#staff=${o.id}" target="_blank" rel="noopener">Buyer page</a>` : '';
let me = null, cfg = {}, week = monday(today()), data = null, people = null, fSpec = 'All', fStat = 'All', remKind = new Date().getDay() >= 4 ? 'thu' : 'wed';
try { const w = sessionStorage.getItem('vmi-week'); if (w) week = w; } catch {}

async function api(path, body) {
  const init = {credentials: 'same-origin', headers: {}};
  if (body !== undefined) { init.method = 'POST'; init.headers['content-type'] = 'application/json'; init.headers['x-csrf-token'] = me?.csrf || ''; init.body = JSON.stringify(body); }
  const r = await fetch('/api/vmi/' + path, init); let d = {}; try { d = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(d.error || 'Request failed.'), {status: r.status});
  return d;
}
function flash(msg, err = false) { notice.textContent = msg; notice.classList.toggle('err', err); notice.classList.remove('hidden'); clearTimeout(flash.t); flash.t = setTimeout(() => notice.classList.add('hidden'), err ? 7000 : 3500); }
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { flash(e.message, true); if (e.status === 401) start(); } };

/* ---------- view-only people (Marketing, Finance, new Sungrown sign-ins) ----------
   They see everything and can comment. The server enforces this too; here we just grey out what they can't use. */
const ALWAYS = '[data-wk],[data-spec],[data-stat],#cm,#cm *,#out';
let frozen = null, frozenWeek = null; // the finalized week's record, when the screen shows one
// While email is in test mode, every staff page says so, so nobody mistakes a test for a real send.
function testBanner() {
  document.querySelector('.testmode')?.remove();
  if (cfg.mailTest) app.insertAdjacentHTML('afterbegin', `<p class="warnbox testmode" style="margin-top:14px"><b>Email test mode.</b> Every email the tool sends goes only to ${esc(cfg.testTo)}, marked [TEST]. No store gets anything, and orders don't change when you send. An Admin switches it to Live under Accounts.</p>`);
}
function lock() {
  if (frozen && me) {
    app.querySelectorAll('#add,#planbtn,#copy2,label[for=po],#clearpo').forEach(f => f.remove());
    if (!app.querySelector('.frozen')) app.insertAdjacentHTML('afterbegin', `<p class="warnbox frozen" style="margin-top:14px"><b>This week was finalized</b> by ${esc(frozen.by)} on ${esc(when(frozen.at))}. It's read-only: comments and the Cultivera steps still work. ${(me.roles || []).some(r => ['lead', 'manager'].includes(r)) ? '<button class="btn quiet sm" id="reopenwk">Reopen week</button>' : 'An Admin or manager can reopen it.'}</p>`);
    app.querySelectorAll('button,input,select,textarea').forEach(el => { if (el.matches(ALWAYS + ',#keyed,[data-keyed],#confirmed,[data-conf],#cultcancel,[data-cxl],#reinstated,#reopenwk,#cpmail,#cp') || el.closest('#cm')) return; el.disabled = true; el.title = 'Week finalized'; });
    const ro = $('#reopenwk'); if (ro && !ro.onclick) ro.onclick = guard(async () => { await api('week/reopen', {week: frozenWeek}); frozen = null; flash('Week reopened.'); await loadWeek(); route(); });
    return;
  }
  if (!me || !me.can || me.can.work) return;
  const keyOk = me.can.key;
  app.querySelectorAll('#add,label[for=po],#clearpo').forEach(f => f.remove());
  // Say so plainly: greyed-out buttons with no explanation look like a bug.
  if (!app.querySelector('.viewonly')) app.insertAdjacentHTML('afterbegin', `<p class="warnbox viewonly" style="margin-top:14px"><b>You're signed in as ${esc(me.email)}, which is view only.</b> You can see every order and comment, but not upload POs or send. An Admin can add this account to the VMI Specialist team on the Users page${(me.roles || []).includes('lead') ? ' (<a href="/admin/users/">open Users</a>)' : ''}.</p>`);
  app.querySelectorAll('button,input,select,textarea').forEach(el => {
    if (el.matches(ALWAYS) || (keyOk && el.matches('#keyed,[data-keyed],#confirmed,[data-conf],#cultcancel,[data-cxl],#reinstated'))) return;
    el.disabled = true; el.title = 'View only';
  });
}
new MutationObserver(() => { lock(); if (cfg.mailTest && !app.querySelector('.testmode')) testBanner(); }).observe(app, {childList: true, subtree: false});

/* ---------- sign-in ---------- */
async function start() {
  try { cfg = await api('config'); } catch { cfg = {}; }
  try { const r = await api('me'); me = r.staff; cfg.email = r.email; cfg.mailTest = r.mailTest; cfg.testTo = r.testTo; } catch (e) { me = null; return signin(e.status === 403 ? e.message : ''); }
  who.innerHTML = `<span>${esc(me.name)}${me.can && !me.can.work ? ' · view only' : ''}</span>${(me.roles || []).includes('lead') ? '<a href="/admin/users/">Users</a>' : ''}<button id="out">Sign out</button>`;
  $('#out').onclick = guard(async () => { await fetch('/api/returns/logout', {method: 'POST', headers: {'x-csrf-token': me.csrf}, credentials: 'same-origin'}); me = null; start(); });
  people = await api('people');
  route();
}
/* ---------- Help: public/vmi/team/help.md, the one place the how-to lives ---------- */
// A small Markdown reader for that file: headings, paragraphs, lists, tables, bold, links.
function md(src) {
  const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, l, u) => /^(https?:|\/|#)/.test(u.replace(/&amp;/g, '&')) ? `<a href="${u}">${l}</a>` : l);
  const out = [], lines = src.replace(/\r/g, '').split('\n'); let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^(#{1,3})\s+(.*)/))) { const n = m[1].length; out.push(`<h${n + 1}${n === 1 ? ' style="font-size:34px"' : ''}>${inline(m[2])}</h${n + 1}>`); i++; continue; }
    if (/^\|/.test(l)) {
      const rows = []; while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = r => r.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const body = rows.filter((r, k) => k !== 1 || !/^[\s|:-]+$/.test(r));
      out.push(`<div class="scroll"><table class="perm"><thead><tr>${cells(body[0]).map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.slice(1).map(r => `<tr>${cells(r).map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`); continue;
    }
    if (/^\s*(-|\d+\.)\s/.test(l)) {
      const ordered = /^\d+\./.test(l.trim()); const items = [];
      while (i < lines.length && /^\s*(-|\d+\.)\s/.test(lines[i])) {
        const sub = /^\s{2,}/.test(lines[i]), text = lines[i].replace(/^\s*(-|\d+\.)\s+/, '');
        if (sub && items.length) items[items.length - 1].sub.push(text); else items.push({text, sub: []});
        i++;
      }
      out.push(`<${ordered ? 'ol' : 'ul'} class="help-list">${items.map(x => `<li>${inline(x.text)}${x.sub.length ? `<ul>${x.sub.map(s => `<li>${inline(s)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`); continue;
    }
    const para = []; while (i < lines.length && lines[i].trim() && !/^(#|\||\s*(-|\d+\.)\s)/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}
let helpText = null;
async function helpView() {
  if (helpText === null) { const r = await fetch('/vmi/team/help.md', {cache: 'no-cache'}); helpText = r.ok ? await r.text() : '# Help\n\nThe help page could not be loaded.'; }
  app.innerHTML = `<article class="help">${md(helpText)}</article>${me ? '' : '<p style="margin:28px 0"><a class="btn pri" href="#">Back to sign-in</a></p>'}`;
  try { localStorage.setItem('vmi-help-seen', '1'); } catch {}
  if (!me) app.querySelector('a.btn.pri').onclick = e => { e.preventDefault(); start(); };
}

function signin(msg) {
  nav.innerHTML = ''; who.innerHTML = '';
  app.innerHTML = `<div style="max-width:560px;padding:40px 0"><h1 style="font-size:40px">VMI team sign-in</h1>
   <p class="lede">Assignments, proposals, reminders and approvals for Sungrown VMI stores. Use your Sungrown Google account, or the personal Google account you were invited with.</p>
   ${msg ? `<p class="warnbox">${esc(msg)}</p>` : ''}
   ${cfg.google ? `<p style="margin-top:22px"><a class="btn pri" href="/api/returns/auth/google?next=%2Fvmi%2Fteam%2F">Sign in with Google</a></p>` : ''}
   <p class="meta" style="margin-top:18px"><a href="#" id="helpout">How the VMI tool works</a></p>
   ${cfg.mode === 'preview' ? `<p class="meta" style="margin-top:26px">Preview: fictional data only. Sign in as</p><div class="actions">${[['vmi', 'VMI specialist'], ['lead', 'Leadership'], ['rep', 'Sales rep'], ['marketing', 'Marketing (view only)'], ['fulfillment', 'Fulfillment']].map(([r, l]) => `<button class="btn" data-demo="${r}@demo.example">${l}</button>`).join('')}</div>` : ''}</div>`;
  app.querySelectorAll('[data-demo]').forEach(b => b.onclick = guard(async () => {
    const r = await fetch('/api/returns/demo-login', {method: 'POST', credentials: 'same-origin', headers: {'content-type': 'application/json'}, body: JSON.stringify({email: b.dataset.demo})});
    const d = await r.json(); if (!r.ok) throw Error(d.error || 'Sign-in failed.'); me = d.staff; await api('demo-seed', {}); start();
  }));
  $('#helpout').onclick = e => { e.preventDefault(); helpView(); };
}

/* ---------- routing ---------- */
const TABS = [['board', 'Board'], ['due', 'Due for approval'], ['reminders', 'Reminders'], ['key', 'Cultivera'], ['accounts', 'Accounts'], ['help', 'Help']];
async function loadWeek() { data = await api('week?w=' + week); try { sessionStorage.setItem('vmi-week', week); } catch {} }
const open = o => stage(o) === 'sent';
const notSent = o => ['build', 'built'].includes(stage(o));
const toKey = o => stage(o) === 'received';
const toConfirm = o => stage(o) === 'inputted';
const toCancel = o => stage(o) === 'cancelled' && o.po && !o.cultCancelled;
async function route() {
  if (!me) return;
  const [view, id] = (location.hash.slice(1) || 'board').split('/');
  await loadWeek();
  nav.innerHTML = TABS.map(([k, l]) => `<a href="#${k}" class="${view === k ? 'on' : ''}">${l}${k === 'due' ? `<b>${data.orders.filter(o => open(o) || notSent(o)).length}</b>` : k === 'key' && data.orders.some(o => toKey(o) || toConfirm(o) || toCancel(o)) ? `<b>${data.orders.filter(o => toKey(o) || toConfirm(o) || toCancel(o)).length}</b>` : ''}</a>`).join('');
  frozen = ['board', 'due', 'reminders', 'key', 'plan', 'group'].includes(view) || !view ? data?.final || null : frozen; frozenWeek = week;
  ({board, due, reminders, key: keyView, accounts, help: guard(helpView), plan: guard(planView), group: guard(() => groupView(decodeURIComponent(id || ''))), order: () => orderView(id)}[view] || board)();
  app.focus({preventScroll: true});
}
window.addEventListener('hashchange', guard(route));
function weekPicker() {
  return `<div class="weekpick"><button class="btn quiet" data-wk="-7" aria-label="Previous week">←</button><b>Week of ${label(week)}</b><button class="btn quiet" data-wk="7" aria-label="Next week">→</button>${week !== monday(today()) ? `<button class="btn quiet" data-wk="0">This week</button>` : ''}</div>`;
}
function bindWeek() { app.querySelectorAll('[data-wk]').forEach(b => b.onclick = guard(async () => { week = b.dataset.wk === '0' ? monday(today()) : day(week, +b.dataset.wk); route(); })); }

/* ---------- board ---------- */
function nextStep(o) {
  const s = stage(o);
  if (s === 'build') return `<span class="next">Build it in Cultivera, upload the PO</span>`;
  if (s === 'built') return `<span class="next warn">Send it</span>`;
  if (s === 'received') return `<span class="next warn">${o.changes ? `Input ${o.changes} change${o.changes === 1 ? '' : 's'} into Cultivera` : 'Input the approval into Cultivera'}</span>`;
  if (s === 'inputted') return `<span class="next warn">Mark approved on Cultivera</span>`;
  if (s === 'cancelled') return o.po && !o.cultCancelled ? `<span class="next warn">Cancel #${esc(o.po.orderNo || '')} in Cultivera</span>` : `<span class="next">${esc(o.skip?.reason || 'Cancelled')}</span>`;
  if (s === 'confirmed') return `<span class="next">Done</span>`;
  if (open(o)) return `<span class="next${today() > data.lateAfter ? ' warn' : ''}">${today() > data.lateAfter ? 'Late · ' : ''}${o.reminders.length ? esc(o.reminders.map(r => r.kind === 'wed' ? 'Wed late notice' : 'Thu last call').join(', ')) + ' sent' : 'Waiting on buyer'}</span>`;
  return `<span class="next">Closed</span>`;
}
// Lead -> proposal -> approval, for stores that came from the lead engine (as on the Performance Tracker).
function funnel(os) {
  const led = os.filter(o => o.lead && o.lead.value !== null && o.lead.value !== undefined); if (!led.length) return '';
  const sum = f => led.reduce((a, o) => a + (f(o) || 0), 0);
  const lead = sum(o => o.lead.value), prop = sum(o => o.total), appr = sum(o => o.approval && stage(o) !== 'cancelled' ? (o.approval?.total ?? o.total) : 0);
  const pct = (a, b) => b ? ` (${Math.round(a / b * 100)}%)` : '';
  return `<p class="meta" style="margin:-4px 0 14px">From the lead engine, ${led.length} store${led.length === 1 ? '' : 's'}: lead <b>${money(lead)}</b> → proposed <b>${money(prop)}</b>${pct(prop, lead)} → approved <b>${money(appr)}</b>${pct(appr, lead)}</p>`;
}

/* ---------- import the plan from the lead engine ---------- */
let planCsvText = null;
async function planView() {
  app.innerHTML = `<div class="head"><h1>Import plan from lead engine</h1></div><p class="meta">Reading the VMI Plan tab…</p>`;
  let r;
  try { r = await api('plan/preview', {from: week, ...(planCsvText ? {csv: planCsvText} : {})}); }
  catch (e) { if (e.status !== 409) throw e; r = null; }
  const upload = `<p class="meta" style="margin-top:14px">${r && r.connected ? 'Or use' : 'The lead engine isn’t connected yet. Use'} a CSV instead: in the sheet, open the VMI Plan tab, File → Download → CSV, then choose it here.</p><input type="file" id="plancsv" accept=".csv,text/csv">`;
  if (!r) { app.innerHTML = `<div class="head"><h1>Import plan from lead engine</h1></div>${upload}`; bindUpload(); return; }
  const ws = r.weeks;
  app.innerHTML = `<div class="head"><h1>Import plan from lead engine</h1></div>
   <p class="lede">${ws.length ? `From the week of ${esc(label(r.from))}. Stores already on the board are skipped, so it’s safe to import again.` : 'Nothing in the plan from this week on.'}${r.source === 'upload' ? ' Using the CSV you chose.' : ''}</p>
   ${r.problems.length ? `<div class="warnbox">${r.problems.map(esc).join('<br>')}</div>` : ''}
   ${ws.map(w => `<section class="step"><h3><label style="display:flex;gap:10px;align-items:center"><input type="checkbox" data-pw="${w.week}" ${w.new ? 'checked' : 'disabled'}> ${esc(w.label || '')} · Proposals Monday ${esc(label(w.week))}</label></h3>
     <p class="meta">${w.stores} store${w.stores === 1 ? '' : 's'} · lead ${money(w.leadValue)} · <b>${w.new} new</b>${w.onBoard ? `, ${w.onBoard} already on the board` : ''}${w.paused ? `, ${w.paused} paused` : ''}</p>
     <div class="checks">${w.bySpecialist.map(s => `<span class="tag">${esc(s.name)} · ${s.count}</span>`).join('')}</div>
     ${w.unmatched.length ? `<p class="meta">Not on the Users page yet, so assigned by name only: ${esc(w.unmatched.join(', '))}</p>` : ''}</section>`).join('')}
   <div class="actions">${ws.some(w => w.new) ? '<button class="btn pri" id="doimport">Import</button>' : ''}<a class="btn quiet" href="#board">Back to board</a></div>${upload}`;
  bindUpload();
  const go = $('#doimport'); if (go) go.onclick = guard(async () => {
    const weeks = [...app.querySelectorAll('[data-pw]:checked')].map(i => i.dataset.pw); if (!weeks.length) return flash('Tick at least one week.', true);
    go.disabled = true;
    const res = await api('plan/import', {from: week, weeks, ...(planCsvText ? {csv: planCsvText} : {})});
    planCsvText = null; flash(`Added ${res.added} store${res.added === 1 ? '' : 's'}${res.linked ? `; added lead values to ${res.linked} already on the board` : ''}.`);
    week = weeks[0]; location.hash = '#board'; route();
  });
}
function bindUpload() {
  const f = $('#plancsv'); if (f) f.onchange = guard(async () => { const file = f.files[0]; if (!file) return; if (file.size > 2000000) throw Error('That file is too big for a plan.'); planCsvText = await file.text(); planView(); });
}

// Close out a week so nobody works it by accident later.
function finalizePanel() {
  if (!data || data.final || !me?.can?.work || !data.orders.length) return;
  const os = data.orders, waiting = os.filter(open), unsent = os.filter(notSent), cult = os.filter(o => toKey(o) || toConfirm(o));
  app.insertAdjacentHTML('beforeend', `<section class="step" id="finalize" style="margin-top:30px"><h3>Finalize the week of ${esc(label(week))}</h3>
   <p class="meta">Makes this week read-only so nobody works it by accident later. Comments and the Cultivera steps still work, and buyers can no longer change their orders. An Admin or manager can reopen it.</p>
   <p class="meta">${waiting.length} waiting on the buyer · ${unsent.length} not sent · ${cult.length} still to finish in Cultivera</p>
   ${waiting.length ? `<label class="meta" style="display:flex;gap:8px;align-items:center;margin:8px 0"><input type="checkbox" id="fincancel" checked style="width:18px;height:18px"> Cancel the ${waiting.length} still waiting on the buyer (reason: buyer didn't respond)</label>` : ''}
   <div class="actions"><button class="btn quiet" id="finbtn">Finalize week</button></div></section>`);
  $('#finbtn').onclick = guard(async () => {
    const b = $('#finbtn'); if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Click again to finalize the week of ' + label(week); return; }
    const r = await api('week/finalize', {week, cancelUnanswered: !!$('#fincancel')?.checked}); flash(`Week finalized${r.final.cancelled ? `; ${r.final.cancelled} unanswered order${r.final.cancelled === 1 ? '' : 's'} cancelled` : ''}.`); await loadWeek(); route();
  });
}

// Buyers who look after several locations this week (same buyer emails): send those together.
async function groupsPanel() {
  const box = $('#groups'); if (!box) return;
  const r = await api('groups?w=' + week).catch(() => null); if (!r) { box.innerHTML = ''; return; }
  // Groups come from matching buyer emails, so without emails there is nothing to match.
  if (!r.groups.length) { box.innerHTML = r.noEmail ? `<div class="grpstrip meta">${r.noEmail} of ${r.orders} stores this week have no buyer email yet, so buyers with several locations can't be spotted. <a href="#accounts">Load buyer emails from the Master Sheet</a> (Accounts).</div>` : ''; return; }
  box.innerHTML = `<div class="grpstrip"><b>One buyer, several locations:</b> ${r.groups.map(g => { const built = g.orders.filter(o => o.hasPO).length, together = g.orders.filter(o => o.groupId).length;
    return `<a class="tag" href="#group/${encodeURIComponent(g.key)}">${esc(g.name)} · ${g.orders.length} locations${together ? ' · sent together' : built ? ` · ${built} built` : ''}</a>`; }).join('')}</div>`;
}

/* ---------- send several locations to one buyer together ---------- */
async function groupView(key) {
  const r = await api('groups?w=' + week), g = r.groups.find(x => x.key === key);
  if (!g) { app.innerHTML = `<div class="head"><h1>Send together</h1></div><p class="lede">That group isn't on the board for this week any more.</p><p><a class="btn quiet" href="#board">Back to the board</a></p>`; return; }
  const ready = g.orders.filter(o => o.hasPO && ['built', 'sent'].includes(o.stage)), together = g.orders.some(o => o.groupId), sum = ready.reduce((a, o) => a + (o.total || 0), 0);
  app.innerHTML = `<a href="#board" class="meta">← Board</a><div class="head"><h1>${esc(g.name)}: send together</h1></div>
   <p class="lede">${esc(g.buyerName || 'One buyer')} (${esc(g.buyers.join(', '))}) looks after ${g.orders.length} locations this week. Send them in one email with every PO attached and one page where they can open each location or approve them all at once.</p>
   <div class="scroll"><table class="stack" style="margin-top:14px"><thead><tr><th>Location</th><th>PO</th><th class="n">Total</th><th>Status</th><th></th></tr></thead><tbody>
   ${g.orders.map(o => `<tr><td data-l="Location"><a href="#order/${o.id}"><b>${esc(o.store)}</b></a></td><td data-l="PO" class="meta">${o.hasPO ? '#' + esc(o.orderNo) : 'Not uploaded'}</td><td data-l="Total" class="n">${o.total !== null ? money(o.total) : ''}</td><td data-l="Status">${chip(o)}${o.groupId ? ' <span class="meta">sent together</span>' : ''}</td><td>${ready.includes(o) ? '<span class="done">In this send</span>' : '<span class="meta">Not included</span>'}</td></tr>`).join('')}</tbody></table></div>
   ${ready.length < g.orders.length ? `<p class="meta">Locations without a PO, or already answered, aren't included. Upload the missing POs first if you want them in the same email.</p>` : ''}
   <div class="actions">${ready.length ? `${cfg.email ? `<button class="btn pri" id="gsend">${together ? 'Resend' : 'Send'} ${ready.length} locations · ${money(sum)}</button>` : ''}<button class="btn ${cfg.email ? 'quiet' : 'pri'}" id="gmanual">${together ? 'Resend myself' : 'Send it myself'} · ${ready.length} location${ready.length === 1 ? '' : 's'}</button>` : '<span class="meta">Nothing ready to send yet.</span>'}</div>
   <div id="mail"></div><div id="link"></div>`;
  const go = async manual => {
    const res = await api('group/send', {week, key, manual, resend: together}); await loadWeek();
    if (res.test) { flash(`Test mode: the group email went to ${res.to} only. No store got anything.`); return groupView(key); }
    if (res.emailed) { flash(`Emailed ${res.sentCount} locations to ${g.buyers.join(', ')}.`); return groupView(key); }
    draftPanel(res.draft, res.link); flash('Recorded as sent. Now send the email from Gmail.');
  };
  $('#gsend') && ($('#gsend').onclick = guard(() => go(false)));
  $('#gmanual') && ($('#gmanual').onclick = guard(() => go(true)));
}
// The Gmail-ready email for "Send it myself" (one or several PDFs).
function draftPanel(m, link) {
  const files = (m.attachments || (m.attachment ? [m.attachment] : [])).map(a => ({name: a.name, url: URL.createObjectURL(new Blob([Uint8Array.from(atob(a.base64), c => c.charCodeAt(0))], {type: 'application/pdf'}))}));
  const gmail = 'https://mail.google.com/mail/?view=cm&fs=1&' + new URLSearchParams({to: m.to.join(','), cc: m.cc.join(','), su: m.subject}).toString();
  $('#mail').innerHTML = `<div class="mail"><div class="mh"><span>To</span><div>${esc(m.to.join(', ') || 'No buyer email on file')}</div>${m.cc.length ? `<span>Cc</span><div>${esc(m.cc.join(', '))}</div>` : ''}<span>Subject</span><div><b>${esc(m.subject)}</b></div>${files.length ? `<span>Attach</span><div>${files.map(f => `<a href="${f.url}" download="${esc(f.name)}">${esc(f.name)}</a>`).join(' · ')}</div>` : ''}</div><div class="mb">${m.html}</div></div>
   <ol class="meta" style="margin:12px 0 0 18px;padding:0"><li>Click <b>Open Gmail</b> (To, Cc and Subject are filled in).</li><li>Click <b>Copy email</b> and paste it into the message.</li><li>Download ${files.length > 1 ? 'the POs' : 'the PO'} and attach, then send.</li></ol>
   <div class="actions"><a class="btn pri" href="${esc(gmail)}" target="_blank" rel="noopener">Open Gmail</a><button class="btn" id="cpmail">Copy email</button>${files.map(f => `<a class="btn quiet" href="${f.url}" download="${esc(f.name)}">Download ${esc(f.name)}</a>`).join('')}</div>`;
  $('#cpmail').onclick = async () => { try { await navigator.clipboard.write([new ClipboardItem({'text/html': new Blob([m.html], {type: 'text/html'}), 'text/plain': new Blob([m.text], {type: 'text/plain'})})]); flash('Email copied. Paste it into Gmail.'); } catch { navigator.clipboard.writeText(m.text).then(() => flash('Email copied.')); } };
  $('#link').innerHTML = `<p class="meta" style="margin-top:12px">The buyer link is in the email. On its own (private; replaces any earlier link):</p><div class="linkbox"><input type="text" readonly value="${esc(link)}"><button class="btn quiet" id="cp">Copy</button></div>`;
  $('#cp').onclick = () => navigator.clipboard.writeText(link).then(() => flash('Link copied.'));
}

// Specialist picker: Users-page people who do VMI work, plus names from the lead engine not set up yet.
const specList = () => people.specialists.length ? people.specialists : [{email: me.email, name: me.name}];
const specOptions = (sel, selName) => specList().map((p, i) => `<option value="${i}" ${(p.email && p.email === sel) || (!p.email && selName && p.name === selName) ? 'selected' : ''}>${esc(p.name)}${p.nameOnly ? ' (not on Users page yet)' : ''}</option>`).join('');
const specPick = v => specList()[Number(v)];

function board() {
  const os = data.orders; const specs = [...new Set(os.map(o => o.specialist?.name).filter(Boolean))].sort();
  const list = os.filter(o => (fSpec === 'All' || o.specialist?.name === fSpec) && (fStat === 'All' || (fStat === 'Open' ? open(o) : fStat === 'To do' ? (notSent(o) || toKey(o) || toConfirm(o)) : true)));
  const n = k => os.filter(o => stage(o) === k).length;
  const approved = os.filter(o => ['received', 'inputted', 'confirmed'].includes(stage(o)));
  app.innerHTML = `<div class="head"><h1>${os.length ? `${approved.length} of ${os.length} stores approved, ${os.filter(open).length} waiting on buyers` : 'No stores assigned this week yet'}</h1>${weekPicker()}</div>
   ${(() => { try { return localStorage.getItem('vmi-help-seen'); } catch { return '1'; } })() ? '' : '<p class="warnbox" style="margin-top:10px">New here? <a href="#help"><b>Read how the VMI tool works</b></a>: the weekly rhythm, the six statuses and what replaces the old tracker. Takes 3 minutes.</p>'}
   <div id="groups"></div>
   <p class="meta" style="margin-top:6px">Approvals due ${esc(data.deadline)} (Tuesday). Wednesday is late; last call ${esc(data.lastCall)}.${cfg.email ? '' : ' Email is off: sending records the proposal and gives you the buyer link to share.'}</p>
   ${os.length ? `<div class="strip" aria-hidden="true">${ORDER.map(k => n(k) ? `<i style="width:${n(k) / os.length * 100}%;background:${COLOR[k]}"></i>` : '').join('')}</div>
   <div class="legend">${ORDER.filter(n).map(k => `<span style="--c:${COLOR[k]}">${STATUS[k]} ${n(k)}</span>`).join('')}</div>
   <div class="stats"><div class="stat"><b>${money(os.reduce((a, o) => a + (o.total || 0), 0))}</b><span>on POs this week</span></div><div class="stat"><b>${money(approved.reduce((a, o) => a + (o.approval?.total ?? o.total ?? 0), 0))}</b><span>approved</span></div><div class="stat"><b>${os.filter(notSent).length}</b><span>not sent yet</span></div><div class="stat"><b>${os.filter(o => toKey(o) || toConfirm(o) || toCancel(o)).length}</b><span>to finish in Cultivera</span></div></div>${funnel(os)}` : ''}
   <form class="add" id="add"><div><label class="f" for="st">Add a store to this week</label><input id="st" type="text" list="stores" placeholder="Store name, as in 5RD" autocomplete="off" required><datalist id="stores">${(people.stores || []).map(s => `<option value="${esc(s.name)}">`).join('')}${(people.accounts || []).map(a => `<option value="${esc(a.store)}">`).join('')}</datalist></div>
    <div><label class="f" for="sp">Specialist</label><select id="sp">${specOptions(me.email)}</select>${specList().some(p => p.nameOnly) ? '<small class="meta" style="display:block;margin-top:4px">Names marked "not on Users page yet" can\'t sign in until an Admin adds them as VMI Specialist.</small>' : ''}</div>
    <div class="actions" style="margin:0"><button class="btn pri" type="submit">Add</button><button class="btn quiet" type="button" id="copy2">Copy from 2 weeks ago</button><button class="btn" type="button" id="planbtn">Import plan from lead engine</button></div></form>
   ${os.length ? `<div class="bar"><div class="seg" role="group" aria-label="Specialist">${['All', ...specs].map(x => `<button data-spec="${esc(x)}" class="${fSpec === x ? 'on' : ''}">${esc(x.split(' ')[0])}</button>`).join('')}</div><div class="seg" role="group" aria-label="Show">${['All', 'Open', 'To do'].map(x => `<button data-stat="${x}" class="${fStat === x ? 'on' : ''}">${x}</button>`).join('')}</div></div>
   <div class="scroll"><table class="stack"><thead><tr><th>Store</th><th>Specialist</th><th>Rep</th><th class="n">PO total</th><th>Status</th><th>Sent</th><th>Next step</th><th></th></tr></thead><tbody>
   ${list.map(o => `<tr class="go" data-id="${o.id}"><td data-l="Store"><a href="#order/${o.id}"><b>${esc(o.store)}</b></a>${o.auto ? ' <span class="meta">auto-approve</span>' : ''}${o.lead ? `<br><span class="meta">Lead ${money(o.lead.value)}${o.lead.type ? ' · ' + esc(o.lead.type) : ''}</span>` : ''}</td><td data-l="Specialist">${esc(o.specialist?.name || '')}</td><td data-l="Rep">${esc(o.rep)}</td><td class="n" data-l="PO total">${money(o.total)}</td><td data-l="Status">${chip(o)}</td><td data-l="Sent" class="meta">${esc(when(o.sent?.at))}</td><td data-l="Next">${nextStep(o)}</td><td>${buyerPage(o)}</td></tr>`).join('')}
   </tbody></table></div>` : `<p class="lede">Add each store you're building this week, or copy the list from two weeks ago for biweekly stores.</p>`}`;
  groupsPanel(); finalizePanel();
  bindWeek();
  app.querySelectorAll('[data-spec]').forEach(b => b.onclick = () => { fSpec = b.dataset.spec; board(); });
  app.querySelectorAll('[data-stat]').forEach(b => b.onclick = () => { fStat = b.dataset.stat; board(); });
  app.querySelectorAll('tr.go').forEach(r => r.onclick = e => { if (!e.target.closest('a')) location.hash = '#order/' + r.dataset.id; });
  const store = $('#st'), sp = $('#sp');
  $('#add').onsubmit = guard(async e => { e.preventDefault(); const p = specPick(sp.value) || me; const rep = (people.stores || []).find(s => s.name === store.value)?.rep || ''; const r = await api('assign', {week, rows: [{store: store.value, specialist: p.email, specialistName: p.name, rep}]}); flash(r.added ? 'Added.' : 'Already on this week, or paused under Accounts.'); route(); });
  $('#planbtn').onclick = () => { planCsvText = null; location.hash = '#plan'; };
  $('#copy2').onclick = guard(async () => { const prev = await api('week?w=' + day(week, -14)); if (!prev.orders.length) return flash('Nothing was assigned two weeks ago.', true); const r = await api('assign', {week, rows: prev.orders.map(o => ({store: o.store, specialist: o.specialist?.email, specialistName: o.specialist?.name, rep: o.rep}))}); flash(`Copied ${r.added} store${r.added === 1 ? '' : 's'}. Paused accounts were left out.`); route(); });
}

/* ---------- order detail ---------- */
function csvRows(text) { const rows = []; let row = [], cell = '', q = false; for (let i = 0; i < text.length; i++) { const c = text[i]; if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; } else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c; } if (cell || row.length) { row.push(cell); rows.push(row); } return rows.filter(r => r.some(x => x.trim())); }
function readRecommendation(text) {
  const rows = csvRows(text); const hi = rows.findIndex(r => r.some(c => /recommended order qty|order qty/i.test(c))); if (hi < 0) throw Error('This CSV has no "Recommended Order Qty" column. Use Download CSV in the dashboard Order Assistant.');
  const h = rows[hi].map(c => c.trim().toLowerCase()); const col = re => h.findIndex(c => re.test(c));
  const P = [h.indexOf('product'), h.indexOf('product name'), h.findIndex(c => /product/.test(c) && !/line|category|brand/.test(c))].find(x => x >= 0) ?? -1, R = col(/recommended order qty|^order qty/), U = col(/units ?\/ ?day|units per day/), S = col(/^stock$|current.*units|on.?hand/), O = col(/reorder/), T = col(/^status/);
  if (P < 0) throw Error('This CSV has no Product column. Columns found: ' + rows[hi].join(', '));
  const n = v => { const x = Number(String(v ?? '').replace(/[^0-9.\-]/g, '')); return Number.isFinite(x) ? x : null; };
  return rows.slice(hi + 1).filter(r => r[P]?.trim() && !/^(total|order \d)/i.test(r[P])).map(r => ({product: r[P].trim(), rec: n(r[R]) || 0, upd: U >= 0 ? n(r[U]) : null, oh: S >= 0 ? n(r[S]) : null, rop: O >= 0 ? n(r[O]) : null, status: T >= 0 ? r[T] : ''}));
}
const b64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
// The Order Assistant step stays in the code but is hidden until the dashboard side is fully built.
// Set to true to bring it back; orders that already have a recommendation still use it.
const SHOW_RECOMMENDATION = false;

async function orderView(id) {
  let n = 0; const step = () => ++n;
  const {order: o, detail: d} = await api('order/' + id);
  frozen = (data && data.week === o.week ? data : await api('week?w=' + o.week)).final || null; frozenWeek = o.week;
  const sent = !!o.sent, closed = ['approved', 'skipped', 'cancelled'].includes(o.status);
  const rows = d.rows;
  app.innerHTML = `<p><a href="#board">← Week of ${label(o.week)}</a></p>
   <div class="head"><div><h1>${esc(o.store)}</h1><p class="meta" style="margin-top:6px"><label for="spx">Specialist</label> <select id="spx" class="inline">${specList().some(p => (p.email && p.email === o.specialist?.email) || (!p.email && p.name === o.specialist?.name)) ? '' : `<option value="cur" selected>${esc(o.specialist?.name || 'Nobody')}</option>`}${specOptions(o.specialist?.email, o.specialist?.name)}</select>${o.rep ? ' · rep ' + esc(o.rep) : ''}${o.po?.orderNo ? ' · Cultivera #' + esc(o.po.orderNo) : ''}</p></div><div>${chip(o)}</div></div>
   <div class="cols"><div>
    ${SHOW_RECOMMENDATION ? `<section class="step"><h3><em>${step()}</em>Order Assistant recommendation ${o.rec ? `<span class="done">${o.rec.selected} products · ${o.rec.units} units</span>` : ''}</h3>
     <p class="meta">Optional, but it's what gives buyers the "why". In the dashboard's Order Assistant, pick the store and use Download CSV.</p>
     <div class="actions"><label class="btn quiet" for="rec">${o.rec ? 'Replace CSV' : 'Upload Order Assistant CSV'}</label><input type="file" id="rec" accept=".csv,text/csv" hidden>${o.rec ? `<span class="meta">${esc(o.rec.by)}, ${esc(when(o.rec.at))}</span>` : ''}</div></section>` : ''}
    <section class="step"><h3><em>${step()}</em>Cultivera PO ${o.po ? `<span class="done">${o.po.lines} lines · ${o.po.units} units · ${money(o.po.total)}</span>` : ''}</h3>
     <p class="meta">Build the order in Cultivera, download the purchase order PDF and upload it here. The buyer sees exactly what's on it.</p>
     <div class="actions"><label class="btn ${o.po ? 'quiet' : 'pri'}" for="po">${o.po ? 'Replace PO' : 'Upload Cultivera PO (PDF)'}</label><input type="file" id="po" accept="application/pdf,.pdf" hidden>${o.po && !o.approval ? '<button class="btn quiet" id="clearpo" type="button">Clear PO</button>' : ''}${o.po ? `<span class="meta">${esc(o.po.file)} · ${esc(o.po.by)}, ${esc(when(o.po.at))}</span>` : ''}</div>
     <div id="powarn"></div>
     ${rows.length ? `<div class="scroll" style="margin-top:12px"><table><thead><tr><th>Product</th><th class="n">Rec.</th><th class="n">${o.po ? 'PO' : 'Proposed'}</th><th>Buyer</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.strain)}<div class="meta">${esc(r.brand)} · ${esc(r.line)}</div></td><td class="n">${r.rec ?? '–'}</td><td class="n"><b>${r.units}</b>${r.rec !== null && r.rec !== r.units ? '<div class="meta">differs</div>' : ''}</td><td>${r.dec === 'adj' ? `<span class="state adj">Adjusted to ${r.adj}</span>` : r.dec === 'rm' ? '<span class="state rm">Removed</span>' : r.dec === 'ok' ? '<span class="state ok">Approved</span>' : '<span class="meta">–</span>'}${r.note ? `<div class="meta">“${esc(r.note)}”</div>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}</section>
    <section class="step"><h3><em>${step()}</em>Buyer and note</h3>
     <form id="who2"><div class="row2"><div><label class="f" for="bn">Buyer name</label><input id="bn" type="text" value="${esc(o.buyerName)}"></div><div><label class="f" for="be">Buyer emails</label><input id="be" type="text" value="${esc(o.buyers.join(', '))}" placeholder="buyer@store.com"></div></div>
     <div class="row2" style="margin-top:10px"><div><label class="f" for="cc">Cc</label><input id="cc" type="text" value="${esc(o.cc.join(', '))}" placeholder="rep, fulfillment"></div><div><label class="f" for="nt">Note in the email (optional)</label><input id="nt" type="text" value="${esc(o.note)}" placeholder="e.g. CBD Drops are low this week"></div></div>
     <div class="actions"><button class="btn quiet" type="submit">Save</button><span class="meta">${o.contact ? `From the Master Sheet (${esc(o.contact.name)}${o.contact.how === 'close' ? ', close spelling: check it' : ''}). Editing here keeps your version for this order.` : 'Change the defaults for this store under Accounts.'}</span></div></form></section>
    <section class="step"><h3><em>${step()}</em>${sent ? 'Sent' : 'Preview and send'} ${sent ? `<span class="done">${esc(o.sent.by)}, ${esc(when(o.sent.at))} · ${esc(o.sent.email)}</span>` : ''}</h3>
     <div class="actions"><button class="btn quiet" id="preview" ${o.po ? '' : 'disabled'}>Preview email</button>${!sent
       ? `${cfg.email ? `<button class="btn pri" id="send" ${o.po ? '' : 'disabled'}>Send proposal</button>` : ''}<button class="btn ${cfg.email ? 'quiet' : 'pri'}" id="manual" ${o.po ? '' : 'disabled'}>Send it myself</button>`
       : closed ? '' : `${cfg.email ? '<button class="btn quiet" id="resend">Resend with a new link</button>' : ''}<button class="btn quiet" id="remanual">Resend myself with a new link</button>`}</div>
     ${!sent && o.po ? `<p class="meta">${cfg.email ? '<b>Send proposal</b> emails the buyer from Sungrown. ' : ''}<b>Send it myself</b> creates the buyer link and gives you the email, ready to paste into Gmail with the PO attached.</p>` : ''}
     <div id="mail"></div><div id="link"></div><div id="grouphint"></div></section>
   </div><div>
    ${d.rules ? `<section class="step"><h3>Store rules</h3><ul class="meta" style="padding-left:18px;margin:6px 0 0">${d.rules.split('\n').filter(Boolean).map(r => `<li>${esc(r)}</li>`).join('')}</ul></section>` : ''}
    <section class="step"><h3>Status</h3>${o.reinstate ? `<p class="warnbox"><b>This order was cancelled in Cultivera</b> (${esc(when(o.reinstate.cancelledAt))}) and then reopened by ${esc(o.reinstate.by)}. Reinstate it in Cultivera, or rebuild the PO there, before inputting the buyer's answer. <button class="btn pri sm" id="reinstated">Reinstated in Cultivera</button></p>` : ''}${stagesBox(o)}
     ${o.approval ? `<p class="meta" style="margin-top:10px">${o.approval.as === 'As-is' ? 'Approved as proposed' : `Approved with ${o.changes} change${o.changes === 1 ? '' : 's'}`} · ${esc(o.approval.by || '')}, ${esc(when(o.approval.at))}${o.approval.total !== undefined && o.approval.total !== null ? ' · ' + money(o.approval.total) : ''}</p>` : ''}
     ${o.approval?.signature ? `<p class="meta"><b>Signed by ${esc(o.approval.signature.name)}</b>, ${esc(when(o.approval.signature.at))}${o.approval.signature.ip ? ' · from ' + esc(o.approval.signature.ip) : ''} · link sent to ${esc((o.approval.signature.sentTo || []).join(', ') || 'no email on file')} · record ${esc(o.approval.signature.fingerprint || '')}</p>` : o.approval?.entered ? `<p class="meta">Entered by ${esc(o.approval.entered)} for the buyer (not signed by the buyer).</p>` : ''}
     ${o.keyed ? `<p class="meta">Input to Cultivera: ${esc(o.keyed.by)}, ${esc(when(o.keyed.at))}</p>` : ''}${o.confirmed ? `<p class="meta">Approved on Cultivera: ${esc(o.confirmed.by)}, ${esc(when(o.confirmed.at))}</p>` : ''}
     ${stage(o) === 'cancelled' && o.skip ? `<p class="meta" style="margin-top:10px"><b>Cancelled:</b> ${esc(o.skip.reason)} · ${esc(o.skip.by || '')}, ${esc(when(o.skip.at))}${o.cultCancelled ? ` · cancelled in Cultivera by ${esc(o.cultCancelled.by)}, ${esc(when(o.cultCancelled.at))}` : o.po ? ' · <b>still open in Cultivera</b>' : ''}</p>` : ''}
     <div class="actions">
      ${stage(o) === 'sent' || stage(o) === 'built' ? `${buyerPage(o, 'btn pri')}<span class="meta" style="align-self:center">Got the buyer's answer by phone or text? Enter it on the buyer page.</span>` : ''}
      ${stage(o) === 'received' ? `<button class="btn pri" id="keyed">Approval / edits input to Cultivera</button>` : ''}
      ${stage(o) === 'inputted' ? `<button class="btn pri" id="confirmed">Marked approved on Cultivera</button>` : ''}
      ${toCancel(o) ? `<button class="btn pri" id="cultcancel">Cancelled in Cultivera (#${esc(o.po.orderNo || '')})</button>` : ''}
      ${stage(o) === 'cancelled' || o.approval ? `<button class="btn quiet" data-st="reopen">Reopen</button>` : `<button class="btn quiet" id="cancelbtn">Cancel order…</button>`}
      ${!sent ? '<button class="btn quiet" id="remove">Remove from week</button>' : ''}</div>
     <form id="cancelform" class="edit hidden" style="margin-top:10px"><label class="f">Why is this order cancelled?</label>
      <div class="checks" style="flex-direction:column;gap:6px">${Object.entries(REASONS).map(([k, l]) => `<label><input type="radio" name="why" value="${k}"> ${esc(l)}</label>`).join('')}</div>
      <input type="text" id="whynote" placeholder="Note (needed for Other)" style="margin-top:6px">
      <div class="actions"><button class="btn pri">Cancel this order</button><button class="btn quiet" type="button" id="cancelno">Keep it</button></div></form></section>
    <section class="step feed"><h3>Comments and activity</h3>
     ${d.events.map(e => `<div class="ev ${e.kind === 'history' ? 'history' : e.side}"><b>${esc(e.who)}</b> <span class="meta">${esc(when(e.at))}</span><div>${esc(e.text)}</div></div>`).join('') || '<p class="meta">Nothing yet.</p>'}
     <form id="cm" class="cmtform"><input type="text" id="ct" placeholder="Comment for the buyer and team"><button class="btn quiet">Post</button></form></section>
   </div></div>`;
  const reload = () => orderView(id);
  if ($('#rec')) $('#rec').onchange = guard(async e => { const f = e.target.files[0]; if (!f) return; const lines = readRecommendation(await f.text()); await api(`order/${id}/recommendation`, {updated: o.updated, lines, fileName: f.name, targetDays: 14}); flash(`Recommendation added: ${lines.filter(l => l.rec > 0).length} products.`); reload(); });
  $('#po').onchange = guard(async e => { const f = e.target.files[0]; if (!f) return; if (f.size > 1800000) throw Error('That PDF is over 1.8 MB.'); flash('Reading the PO…'); const r = await api(`order/${id}/po`, {updated: o.updated, fileName: f.name, pdf: b64(await f.arrayBuffer())}); await reload(); if (r.warning) $('#powarn').innerHTML = `<p class="warnbox">${esc(r.warning)}</p>`; flash(`PO #${r.order.po.orderNo} read: ${r.order.po.lines} lines, ${money(r.order.po.total)}.`); });
  $('#who2').onsubmit = guard(async e => { e.preventDefault(); await api(`order/${id}/edit`, {updated: o.updated, buyerName: $('#bn').value, buyers: $('#be').value, cc: $('#cc').value, note: $('#nt').value}); flash('Saved.'); reload(); });
  $('#preview').onclick = guard(async () => { const m = await api(`order/${id}/compose`, {}); $('#mail').innerHTML = `<div class="mail"><div class="mh"><span>To</span><div>${esc(m.to.join(', ') || 'No buyer email yet')}</div>${m.cc.length ? `<span>Cc</span><div>${esc(m.cc.join(', '))}</div>` : ''}<span>Subject</span><div><b>${esc(m.subject)}</b></div>${m.attachment ? `<span>Attached</span><div>${esc(m.attachment)}</div>` : ''}</div><div class="mb">${m.html}</div></div>`; });
  const send = async resend => { const r = await api(`order/${id}/send`, {resend}); if (r.test) { await reload(); return flash(`Test mode: emailed to ${r.to} only. The store got nothing and the order did not change.`); } await reload(); $('#link').innerHTML = `<p class="meta" style="margin-top:12px">${r.emailed ? 'Emailed. ' : 'Email is off, so nothing was emailed. '}Buyer link (private, replaces any earlier link):</p><div class="linkbox"><input type="text" readonly value="${esc(r.link)}" id="lk"><button class="btn quiet" id="cp">Copy</button></div>`; $('#cp').onclick = () => navigator.clipboard.writeText(r.link).then(() => flash('Link copied.'), () => { $('#lk').select(); }); flash(r.order.status === 'approved' ? 'Sent and auto-approved.' : 'Proposal sent.'); };
  $('#send') && ($('#send').onclick = guard(() => send(false)));
  api('groups?w=' + o.week).then(r => { const g = r.groups.find(x => x.orders.some(y => y.id === id)); const box = $('#grouphint'); if (g && box) box.innerHTML = `<p class="warnbox" style="margin-top:12px"><b>${esc(g.buyerName || 'This buyer')}</b> also buys for ${g.orders.length - 1} other ${esc(g.name)} location${g.orders.length === 2 ? '' : 's'} this week. <a href="#group/${encodeURIComponent(g.key)}"><b>Send them together</b></a>: one email, every PO attached, one page to approve them all.</p>`; }).catch(() => {});
  $('#clearpo') && ($('#clearpo').onclick = guard(async () => {
    const b = $('#clearpo');
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = sent ? 'Click again: clears the PO and stops the buyer link' : 'Click again to clear the PO'; return; }
    await api(`order/${id}/clearpo`, {updated: o.updated}); flash('PO cleared. The order is back to Ready to build.'); reload();
  }));
  $('#spx') && ($('#spx').onchange = guard(async () => { const p = specPick($('#spx').value); if (!p) return; await api(`order/${id}/edit`, {updated: o.updated, specialist: p.email, specialistName: p.name}); flash(`Reassigned to ${p.name}.`); reload(); }));
  $('#manual') && ($('#manual').onclick = guard(() => sendManual(false)));
  $('#remanual') && ($('#remanual').onclick = guard(() => sendManual(true)));
  $('#resend') && ($('#resend').onclick = guard(() => send(true)));
  // Manual send: the link is created and recorded as sent; the specialist pastes the email into their own Gmail.
  const sendManual = async resend => {
    const r = await api(`order/${id}/send`, {resend, manual: true}); await reload();
    const m = r.draft, pdf = m.attachment ? URL.createObjectURL(new Blob([Uint8Array.from(atob(m.attachment.base64), c => c.charCodeAt(0))], {type: 'application/pdf'})) : '';
    const gmail = 'https://mail.google.com/mail/?view=cm&fs=1&' + new URLSearchParams({to: m.to.join(','), cc: m.cc.join(','), su: m.subject}).toString();
    $('#mail').innerHTML = `<div class="mail"><div class="mh">
       <span>To</span><div>${esc(m.to.join(', ') || 'No buyer email on file: add one under Accounts')} ${m.to.length ? '<button class="btn quiet sm" data-copy="to">Copy</button>' : ''}</div>
       ${m.cc.length ? `<span>Cc</span><div>${esc(m.cc.join(', '))} <button class="btn quiet sm" data-copy="cc">Copy</button></div>` : ''}
       <span>Subject</span><div><b>${esc(m.subject)}</b> <button class="btn quiet sm" data-copy="su">Copy</button></div>
       ${m.attachment ? `<span>Attach</span><div><a href="${pdf}" download="${esc(m.attachment.name)}">${esc(m.attachment.name)}</a> (download, then attach)</div>` : ''}</div>
       <div class="mb" id="mbody">${m.html}</div></div>
     <ol class="meta" style="margin:12px 0 0 18px;padding:0"><li>Click <b>Open Gmail</b> (To, Cc and Subject are filled in).</li><li>Click <b>Copy email</b> and paste it into the message.</li><li>Download the PO and attach it, then send.</li></ol>
     <div class="actions"><a class="btn pri" href="${esc(gmail)}" target="_blank" rel="noopener">Open Gmail</a><button class="btn" id="cpmail">Copy email</button>${m.attachment ? `<a class="btn quiet" href="${pdf}" download="${esc(m.attachment.name)}">Download PO</a>` : ''}</div>`;
    const copy = (s, what) => navigator.clipboard.writeText(s).then(() => flash(what + ' copied.'), () => flash('Copy did not work: select the text and copy it.', true));
    app.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copy({to: m.to.join(', '), cc: m.cc.join(', '), su: m.subject}[b.dataset.copy], {to: 'To', cc: 'Cc', su: 'Subject'}[b.dataset.copy]));
    $('#cpmail').onclick = async () => {
      try { await navigator.clipboard.write([new ClipboardItem({'text/html': new Blob([m.html], {type: 'text/html'}), 'text/plain': new Blob([m.text], {type: 'text/plain'})})]); flash('Email copied. Paste it into Gmail.'); }
      catch { copy(m.text, 'Email'); }
    };
    $('#link').innerHTML = `<p class="meta" style="margin-top:12px">The buyer link is in the email. On its own (private; replaces any earlier link):</p><div class="linkbox"><input type="text" readonly value="${esc(r.link)}" id="lk"><button class="btn quiet" id="cp">Copy</button></div>`;
    $('#cp').onclick = () => copy(r.link, 'Link');
    flash(r.order.status === 'approved' ? 'Recorded and auto-approved.' : 'Recorded as sent. Now send the email from Gmail.');
  };
  $('#keyed') && ($('#keyed').onclick = guard(async () => { await api(`order/${id}/keyed`, {updated: o.updated}); flash('Marked as input to Cultivera.'); reload(); }));
  $('#reinstated') && ($('#reinstated').onclick = guard(async () => { await api(`order/${id}/reinstated`, {updated: o.updated}); flash('Marked as reinstated in Cultivera.'); reload(); }));
  $('#cultcancel') && ($('#cultcancel').onclick = guard(async () => { await api(`order/${id}/cultcancel`, {updated: o.updated}); flash('Marked as cancelled in Cultivera.'); reload(); }));
  $('#confirmed') && ($('#confirmed').onclick = guard(async () => { await api(`order/${id}/confirmed`, {updated: o.updated}); flash('Marked approved on Cultivera. Done.'); reload(); }));
  $('#cancelbtn') && ($('#cancelbtn').onclick = () => { $('#cancelform').classList.remove('hidden'); $('#cancelbtn').disabled = true; });
  $('#cancelno') && ($('#cancelno').onclick = () => { $('#cancelform').classList.add('hidden'); $('#cancelbtn').disabled = false; });
  $('#cancelform') && ($('#cancelform').onsubmit = guard(async e => {
    e.preventDefault(); const code = (app.querySelector('input[name=why]:checked') || {}).value; if (!code) throw Error('Choose a reason.');
    await api(`order/${id}/status`, {updated: o.updated, to: 'cancelled', code, note: $('#whynote').value}); flash('Order cancelled.'); reload();
  }));
  app.querySelectorAll('[data-st]').forEach(b => b.onclick = guard(async () => { await api(`order/${id}/status`, {updated: o.updated, to: b.dataset.st}); flash('Reopened.'); reload(); }));
  $('#remove') && ($('#remove').onclick = guard(async () => { await api(`order/${id}/remove`, {}); flash('Removed from this week.'); location.hash = '#board'; }));
  $('#cm').onsubmit = guard(async e => { e.preventDefault(); const t = $('#ct').value.trim(); if (!t) return; await api(`order/${id}/comment`, {text: t}); reload(); });
}

/* ---------- due for approval (everyone) ---------- */
function due() {
  const list = data.orders.filter(o => open(o) || notSent(o));
  const reps = [...new Set(list.map(o => o.rep || 'No rep'))].sort();
  app.innerHTML = `<div class="head"><h1>${list.length} VMI orders due for approval · ${money(list.reduce((a, o) => a + (o.total || 0), 0))}</h1>${weekPicker()}</div>
   <p class="meta" style="margin-top:6px">Everyone at Sungrown sees this list. Approvals due ${esc(data.deadline)} (Tuesday); Wednesday is late; last call ${esc(data.lastCall)}. Non-VMI orders stay on the weekly orders-due email.</p>
   ${reps.map(r => { const g = list.filter(o => (o.rep || 'No rep') === r); return `<div class="rep"><h2>${esc(r)} <span class="meta">${g.length} · ${money(g.reduce((a, o) => a + (o.total || 0), 0))}</span></h2><div class="scroll"><table class="stack"><thead><tr><th>Store</th><th>Specialist</th><th>Status</th><th>Last buyer activity</th><th class="n">PO total</th></tr></thead><tbody>${g.map(o => `<tr class="go" data-id="${o.id}"><td data-l="Store"><a href="#order/${o.id}">${esc(o.store)}</a></td><td data-l="Specialist">${esc(o.specialist?.name || '')}</td><td data-l="Status">${chip(o)}</td><td data-l="Activity" class="meta">${esc(when(o.lastBuyer)) || 'None yet'}</td><td class="n" data-l="PO total">${money(o.total)}</td></tr>`).join('')}</tbody></table></div></div>`; }).join('') || '<p class="lede">Nothing is waiting on a buyer.</p>'}`;
  bindWeek();
  app.querySelectorAll('tr.go').forEach(r => r.onclick = e => { if (!e.target.closest('a')) location.hash = '#order/' + r.dataset.id; });
}

/* ---------- reminders ---------- */
async function reminders() {
  const p = await api('reminders', {kind: remKind, week, preview: true});
  const wed = remKind === 'wed';
  app.innerHTML = `<div class="head"><h1>${p.count} store${p.count === 1 ? '' : 's'} get the ${wed ? 'Wednesday late notice' : 'Thursday last call'}</h1>${weekPicker()}</div>
   <p class="meta" style="margin-top:6px">Send at 8:30 AM PT. ${wed ? 'Wednesday tells buyers their order is late (due Tuesday).' : 'Thursday is last call: changes close at 2:00 PM PT.'} Approved, skipped, cancelled and not-yet-sent stores are left out, and no store gets the same reminder twice. Each buyer gets a fresh private link.</p>
   <div class="bar"><div class="seg"><button data-k="wed" class="${wed ? 'on' : ''}">Wednesday late notice</button><button data-k="thu" class="${wed ? '' : 'on'}">Thursday last call</button></div></div>
   <div class="cols" style="margin-top:6px"><div>${p.count ? `<div class="scroll"><table class="stack"><thead><tr><th>Store</th><th>Buyer</th><th>Status</th><th class="n">PO total</th></tr></thead><tbody>${p.stores.map(s => `<tr><td data-l="Store">${esc(s.store)}</td><td data-l="Buyer" class="meta">${esc(s.buyers.join(', ') || 'No email')}</td><td data-l="Status">${chip(s)}</td><td class="n" data-l="PO total">${money(s.total)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="lede">Nobody needs this reminder right now.</p>'}</div>
   <div><div class="mail"><div class="mh"><span>Subject</span><div><b>${esc(p.sample.subject)}</b></div></div><div class="mb" style="white-space:pre-line">${esc(p.sample.text)}</div></div>
    <div class="actions"><button class="btn pri" id="rs" ${p.count ? '' : 'disabled'}>Send ${p.count} now</button></div>${p.email ? '' : '<p class="meta">Email is off: this records the reminders and refreshes links, but sends nothing.</p>'}</div></div>`;
  bindWeek();
  app.querySelectorAll('[data-k]').forEach(b => b.onclick = guard(async () => { remKind = b.dataset.k; reminders(); }));
  $('#rs') && ($('#rs').onclick = guard(async () => { $('#rs').disabled = true; const r = await api('reminders', {kind: remKind, week}); if (r.test) { flash(`Test mode: ${r.samples.length} sample reminder${r.samples.length === 1 ? '' : 's'} (of ${r.of}) went to ${r.to} only. Nothing was recorded, so you can send them for real later.${r.failed.length ? ' Failed: ' + r.failed.map(f => f.store + ' (' + f.error + ')').join('; ') : ''}`, !!r.failed.length); $('#rs').disabled = false; return; } flash(`${r.sent.length} sent${r.failed.length ? ', ' + r.failed.length + ' failed: ' + r.failed.map(f => f.store + ' (' + f.error + ')').join('; ') : ''}.`, !!r.failed.length); route(); }));
}

/* ---------- to key in ---------- */
async function keyView() {
  const list = data.orders.filter(toKey), done = data.orders.filter(toConfirm);
  const [details, cx] = await Promise.all([Promise.all(list.map(o => api('order/' + o.id))), api('cultivera/cancels')]);
  const cancels = cx.orders, total = list.length + done.length + cancels.length;
  app.innerHTML = `<div class="head"><h1>Cultivera: ${total} order${total === 1 ? '' : 's'} to finish</h1>${weekPicker()}</div>
   <p class="meta" style="margin-top:6px">Step 4 → 5: put the buyer's approval and any edits into Cultivera. Step 5 → 6: once the order is approved on Cultivera, mark it here.</p>
   <h2 style="margin-top:22px">Input into Cultivera <span class="meta">${list.length}</span></h2>
   ${details.map(({order: o, detail: d}) => { const ch = d.rows.filter(r => r.dec === 'rm' || (r.dec === 'adj' && r.adj !== r.units) || r.note); return `<div class="rep"><h2><a href="#order/${o.id}">${esc(o.store)}</a> <span class="meta">#${esc(o.po?.orderNo || '')} · ${esc(o.specialist?.name || '')} · ${o.approval?.as === 'As-is' ? 'approved as proposed' : 'approved with edits'} ${esc(when(o.approval?.at))}</span></h2>
    ${ch.length ? `<div class="scroll"><table><thead><tr><th>Product</th><th class="n">On PO</th><th class="n">Change to</th><th>Buyer note</th></tr></thead><tbody>${ch.map(r => `<tr><td>${esc(r.product)}</td><td class="n">${r.units}</td><td class="n"><b>${r.dec === 'rm' ? 'Remove' : r.dec === 'adj' && r.adj !== r.units ? r.adj : 'No change'}</b></td><td class="meta">${esc(r.note)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="meta">No line changes: the PO stands as built.</p>'}${o.reinstate ? '<p class="warnbox">This order was cancelled in Cultivera earlier: reinstate it or rebuild the PO there first.</p>' : ''}${o.approval?.signature ? `<p class="meta">Signed by ${esc(o.approval.signature.name)}</p>` : o.approval?.entered ? `<p class="meta">Entered by ${esc(o.approval.entered)} for the buyer</p>` : ''}
    <div class="actions"><button class="btn pri" data-keyed="${o.id}" data-u="${esc(o.updated)}">Approval / edits input to Cultivera</button></div></div>`; }).join('') || '<p class="meta">Nothing waiting.</p>'}
   <h2 style="margin-top:22px">Cancel in Cultivera <span class="meta">${cancels.length} · any week</span></h2>
   <p class="meta">These orders were cancelled here but their PO was built in Cultivera. Cancel each one there, then mark it.</p>
   ${cancels.length ? `<div class="scroll"><table class="stack"><tbody>${cancels.map(o => `<tr><td data-l="Store"><a href="#order/${o.id}"><b>${esc(o.store)}</b></a> <span class="meta">#${esc(o.po?.orderNo || '')} · week of ${esc(label(o.week))}</span></td><td data-l="Why" class="meta">${esc(o.skip?.reason || 'Cancelled')}</td><td><button class="btn pri sm" data-cxl="${o.id}" data-u="${esc(o.updated)}">Cancelled in Cultivera</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="meta">Nothing waiting.</p>'}
   <h2 style="margin-top:22px">Mark approved on Cultivera <span class="meta">${done.length}</span></h2>
   ${done.length ? `<div class="scroll"><table class="stack"><tbody>${done.map(o => `<tr><td data-l="Store"><a href="#order/${o.id}"><b>${esc(o.store)}</b></a> <span class="meta">#${esc(o.po?.orderNo || '')}</span></td><td data-l="Input" class="meta">${esc(o.keyed?.by || '')}, ${esc(when(o.keyed?.at))}</td><td><button class="btn pri sm" data-conf="${o.id}" data-u="${esc(o.updated)}">Marked approved on Cultivera</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="meta">Nothing waiting.</p>'}`;
  bindWeek();
  app.querySelectorAll('[data-keyed]').forEach(b => b.onclick = guard(async () => { await api(`order/${b.dataset.keyed}/keyed`, {updated: b.dataset.u}); flash('Marked as input to Cultivera.'); route(); }));
  app.querySelectorAll('[data-cxl]').forEach(b => b.onclick = guard(async () => { await api(`order/${b.dataset.cxl}/cultcancel`, {updated: b.dataset.u}); flash('Marked as cancelled in Cultivera.'); route(); }));
  app.querySelectorAll('[data-conf]').forEach(b => b.onclick = guard(async () => { await api(`order/${b.dataset.conf}/confirmed`, {updated: b.dataset.u}); flash('Marked approved on Cultivera.'); route(); }));
}

/* ---------- accounts ---------- */
function accounts() {
  const accts = people.accounts || [];
  const edit = (a = {}) => `<form id="acct" class="step"><h3>${a.store ? esc(a.store) : 'Store settings'}</h3>
   <div class="row2"><div><label class="f" for="as">Store</label><input id="as" type="text" list="stores2" value="${esc(a.store || '')}" required><datalist id="stores2">${(people.stores || []).map(s => `<option value="${esc(s.name)}">`).join('')}</datalist></div><div><label class="f" for="ar">Rep</label><input id="ar" type="text" value="${esc(a.rep || '')}"></div></div>
   <div class="row2" style="margin-top:10px"><div><label class="f" for="an">Buyer name</label><input id="an" type="text" value="${esc(a.buyerName || '')}"></div><div><label class="f" for="ab">Buyer emails</label><input id="ab" type="text" value="${esc((a.buyers || []).join(', '))}"></div></div>
   <div class="row2" style="margin-top:10px"><div><label class="f" for="ac">Cc on proposals</label><input id="ac" type="text" value="${esc((a.cc || []).join(', '))}"></div><div><label class="f" for="ap">Paused until</label><input id="ap" type="date" value="${esc(a.pauseUntil || '')}"></div></div>
   <div style="margin-top:10px"><label class="f" for="au"><input id="au" type="checkbox" ${a.auto ? 'checked' : ''}> Auto-approve: proposals close as approved when sent</label></div>
   <div style="margin-top:10px"><label class="f" for="rl">Store rules (one per line; shown to the buyer and the specialist)</label><textarea id="rl">${esc(a.rules || '')}</textarea></div>
   <div class="actions"><button class="btn pri">Save store</button></div></form>`;
  app.innerHTML = `<div class="head"><h1>Store accounts</h1></div><p class="lede">Buyer contacts, Cc lists, pauses, auto-approval and store rules. New proposals pick these up automatically.</p>
   ${(me.roles || []).includes('lead') ? '<section class="step" id="sender"><h3>Sending from vmi@sungrown.com</h3><p class="meta">Loading…</p></section>' : ''}
   <section class="step" id="contacts"><h3>Buyer emails from the Master Sheet</h3><p class="meta">Loading…</p></section>
   <div class="cols"><div><div class="scroll"><table class="stack"><thead><tr><th>Store</th><th>Buyers</th><th>Settings</th></tr></thead><tbody>${accts.map((a, i) => `<tr class="go" data-i="${i}"><td data-l="Store"><b>${esc(a.store)}</b></td><td data-l="Buyers" class="meta">${esc((a.buyers || []).join(', '))}</td><td data-l="Settings" class="meta">${[a.auto ? 'Auto-approve' : '', a.pauseUntil ? 'Paused until ' + label(a.pauseUntil) : ''].filter(Boolean).join(' · ')}</td></tr>`).join('') || '<tr><td class="meta">No store settings yet.</td></tr>'}</tbody></table></div></div><div id="ed">${edit()}</div></div>`;
  const bind = () => { $('#acct').onsubmit = guard(async e => { e.preventDefault(); await api('account', {store: $('#as').value, rep: $('#ar').value, buyerName: $('#an').value, buyers: $('#ab').value, cc: $('#ac').value, pauseUntil: $('#ap').value, auto: $('#au').checked, rules: $('#rl').value}); people = await api('people'); flash('Saved.'); accounts(); }); };
  bind();
  app.querySelectorAll('tr.go').forEach(r => r.onclick = () => { $('#ed').innerHTML = edit(accts[+r.dataset.i]); bind(); });
  contactsPanel(); senderPanel();
}

// Admins connect vmi@sungrown.com once (Google sign-in as that mailbox), then send themselves a test.
async function senderPanel() {
  const box = $('#sender'); if (!box) return;
  const m = await api('mail').catch(e => ({error: e.message}));
  if (m.error) { box.innerHTML = `<h3>Sending from vmi@sungrown.com</h3><p class="warnbox">${esc(m.error)}</p>`; return; }
  box.innerHTML = `<h3>Sending from ${esc(m.mailbox)} ${m.connected ? '<span class="done">Connected</span>' : ''}</h3>
   <p class="meta">${m.connected ? `Connected${m.connectedAt ? ' ' + esc(when(m.connectedAt)) : ''}${m.connectedBy ? ' by ' + esc(m.connectedBy) : ''}. ` : `Not connected yet. Click Connect, then sign in to Google as <b>${esc(m.mailbox)}</b> (not your own account) and allow sending. `}
   Proposals come from ${esc(m.from)}.</p>
   ${m.killed ? '<p class="warnbox">Email is switched off in Cloudflare (VMI_EMAIL_ENABLED=false). Remove that setting to use these options.</p>' : ''}
   <div class="mailmode">${[['off', 'Off', 'Nothing is emailed. Specialists use Send it myself.'], ['test', 'Test', 'Every email goes only to the test address below, marked [TEST]. No store gets anything, and no order changes.'], ['live', 'Live', 'Proposals and reminders go to buyers.']].map(([k, l, d]) => `<label class="mm ${m.mode === k ? 'on' : ''}"><input type="radio" name="mm" value="${k}" ${m.mode === k ? 'checked' : ''} ${m.admin && m.connected && !m.killed ? '' : 'disabled'}><b>${l}</b><span class="meta">${d}</span></label>`).join('')}</div>
   <div class="row2" id="mmtest" ${m.mode === 'test' ? '' : 'hidden'}><div><label class="f" for="mmto">Test address</label><input id="mmto" type="email" value="${esc(m.testTo)}"></div></div>
   ${m.setBy ? `<p class="meta">Set to <b>${esc(m.mode)}</b> by ${esc(m.setBy)} ${esc(when(m.setAt))}.</p>` : ''}
   <div class="actions">${m.admin && m.connected && !m.killed ? '<button class="btn quiet" id="mmsave">Save email setting</button>' : ''}${m.canConnect ? `<button class="btn ${m.connected ? 'quiet' : 'pri'}" id="mconnect">${m.connected ? 'Reconnect' : 'Connect ' + esc(m.mailbox)}</button>` : '<span class="meta">Connecting needs the live site and the RETURNS_MAIL_KEY setting.</span>'}${m.connected ? '<button class="btn quiet" id="mtest">Send me a test email</button>' : ''}</div>`;
  $('#mconnect') && ($('#mconnect').onclick = guard(async () => {
    const r = await fetch('/api/returns/auth/mail?box=vmi', {method: 'POST', credentials: 'same-origin', headers: {'x-csrf-token': me.csrf}}); const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.url) throw Error(d.error || 'Could not start the connection.'); location.href = d.url;
  }));
  box.querySelectorAll('input[name=mm]').forEach(x => x.onchange = () => { $('#mmtest').hidden = x.value !== 'test' || !x.checked; box.querySelectorAll('.mm').forEach(l => l.classList.toggle('on', l.querySelector('input').checked)); });
  let armed = false;
  $('#mmsave') && ($('#mmsave').onclick = guard(async () => {
    const mode = box.querySelector('input[name=mm]:checked')?.value;
    if (mode === 'live' && m.mode !== 'live' && !armed) { armed = true; $('#mmsave').textContent = 'Click again to go live: buyers will get real emails'; $('#mmsave').classList.add('danger'); return; }
    const r = await api('mail/mode', {mode, testTo: $('#mmto').value}); cfg.email = r.mode !== 'off'; cfg.mailTest = r.mode === 'test'; cfg.testTo = r.testTo;
    flash(r.mode === 'test' ? `Test mode on. Every email now goes only to ${r.testTo}.` : r.mode === 'live' ? 'Live: emails now go to buyers.' : 'Email is off. Specialists use Send it myself.'); senderPanel(); testBanner();
  }));
  $('#mtest') && ($('#mtest').onclick = guard(async () => { const r = await api('mail/test', {}); flash(`Test sent to ${r.to}. Check that inbox.`); }));
}

// Buyer emails come from the Master Store & Product Data Sheet (tab "VMI Contact Database").
// Emails typed here under a store, or on an order, win over the sheet.
async function contactsPanel(res) {
  const box = $('#contacts'); if (!box) return;
  const r = res || await api('contacts').catch(e => ({error: e.message}));
  if (r.error) { box.innerHTML = `<h3>Buyer emails from the Master Sheet</h3><p class="warnbox">${esc(r.error)}</p>`; return; }
  const missing = r.matches.filter(m => !m.contact), how = {listed: '', exact: '', chain: 'chain row', prefix: 'name starts the same', close: 'close spelling: check'};
  box.innerHTML = `<h3>Buyer emails from the Master Sheet ${r.count ? `<span class="done">${r.count} contacts</span>` : ''}</h3>
   <p class="meta">${r.last ? `Last updated ${esc(when(r.last.at))} by ${esc(r.last.by)}${r.last.source === 'upload' ? ' (CSV upload)' : ''}.` : 'Not loaded yet.'} Orders with no buyer email of their own use the matching row from the <b>VMI Contact Database</b> tab: buyer emails, Cc and who to greet.</p>
   <div class="actions"><button class="btn" id="csync">Update from the sheet</button><label class="btn quiet" for="ccsv">Upload the tab as CSV</label><input type="file" id="ccsv" accept=".csv,text/csv" hidden></div>
   ${r.problems.length ? `<p class="meta">Skipped: ${esc(r.problems.join(' · '))}</p>` : ''}
   ${r.matches.length ? `<details ${missing.length ? 'open' : ''} style="margin-top:10px"><summary class="meta">${missing.length ? `<b>${missing.length} store${missing.length === 1 ? '' : 's'} on the board with no contact row</b>` : 'Every store on the board has a contact row'} (this week and next)</summary>
     <table class="stack" style="margin-top:8px"><tbody>${r.matches.map(m => `<tr><td data-l="Store">${esc(m.store)}</td><td data-l="Contact row" class="meta">${m.contact ? esc(m.contact) + (how[m.how] ? ` <i>(${how[m.how]})</i>` : '') : '<b style="color:var(--remove,#B23A2E)">Missing: add it to the sheet or set emails below</b>'}</td></tr>`).join('')}</tbody></table></details>` : ''}`;
  $('#csync').onclick = guard(async () => { $('#csync').disabled = true; try { const x = await api('contacts/sync', {}); flash(`Loaded ${x.count} contacts.`); contactsPanel(x); } catch (e) { $('#csync').disabled = false; if (e.status === 409) flash('The sheet is not connected yet: download the VMI Contact Database tab as CSV and upload it here.', true); else throw e; } });
  $('#ccsv').onchange = guard(async e => { const f = e.target.files[0]; if (!f) return; const x = await api('contacts/sync', {csv: await f.text()}); flash(`Loaded ${x.count} contacts.`); contactsPanel(x); });
}

start();
