// The full return, worked from the customer service board. Same API, rules and roles as /admin/returns/:
// approval limits, destruction authorization and Finance steps are enforced by the server, not here.
import {api, esc, money, date, field, note, check, formBody, fileData, errorBox, setStaff, dispositionLabels, paymentLabels, preferenceNotice} from '/returns/shared.js';

const pathLabel = p => ({quick: 'Trust tier ($200)', standard: 'Owner review', large: 'Leadership + rep (over $1,500)', unreviewed: 'Not priced yet'}[p] || p);
const option = (v, s, on) => `<option value="${esc(v)}"${on ? ' selected' : ''}>${esc(s || v)}</option>`;
const LABELS = {assign: 'Assign owner & next step', review: 'Review product, timing & value', decision: 'Approve or deny', info: 'Ask the store for information', pickup: 'Schedule pickup', missed: 'Resolve a missed pickup', transfer: 'Add the store’s JSON link & CCRS manifest', 'picked-up': 'Mark picked up', records: 'Processed at the warehouse', payment: 'Finance: check sent or credit approved', 'credit-applied': 'Finance: credit applied to an order', 'credit-to-check': 'Finance: pay unused credit by check', outcome: 'Send the final outcome', destruction: 'Destroy at the store (no pickup)', note: 'Internal note', audit: 'Record audit review'};
const BUYER_SEES = ['info', 'decision', 'pickup', 'missed', 'picked-up', 'destruction', 'outcome', 'credit-applied', 'credit-to-check'];
let people = null, cfg = null;

export async function renderReturn(host, claimId, me, onSaved) {
  setStaff({...me, role: me.roles[0]});
  const has = rs => rs.some(r => me.roles.includes(r));
  let c, extra;
  try {
    if (!people) people = (await api('admin/claims')).staff;
    if (!cfg) cfg = await api('config');
    c = (await api('admin/claims/' + claimId)).claim; extra = await api('admin/claims/' + claimId + '/events');
  } catch (e) {
    host.innerHTML = `<p class="meta">${e.status === 403 ? 'Your account can follow this ticket but not open the return itself. Ask an Admin to add you to the Returns Team, Sales or Finance on the Users page.' : esc(e.message)}</p>`;
    return;
  }
  const destroy = !!c.destructionAuthorizedAt, pickupLane = c.decision === 'approved' && !destroy, transferDone = !!(c.jsonLink && c.manifestName);
  const actions = [...has(['owner', 'lead']) ? ['assign', 'review', 'decision', 'info', ...destroy ? [] : ['pickup', 'missed', 'transfer'], ...destroy ? [] : ['picked-up', 'records'], 'outcome'] : has(['fulfillment']) && pickupLane ? ['picked-up'] : [], ...has(['finance']) ? ['payment', 'credit-applied', ...(c.creditStatus === 'pending' ? ['credit-to-check'] : [])] : [], ...(!c.paymentClockStart && (has(['lead']) || (c.path === 'quick' && has(['owner'])))) ? ['destruction'] : [], 'note', ...has(['lead', 'finance']) ? ['audit'] : []];
  const pick = (...xs) => xs.find(x => actions.includes(x)) || 'note';
  const suggest = c.status === 'Closed' ? 'note' : !c.owner ? pick('assign') : c.decision !== 'approved' ? (c.decision === 'denied' ? pick('outcome') : c.reviewChecks ? pick('decision') : pick('review'))
    : c.paymentDate ? (c.paymentMethod === 'credit' && !c.creditOrder ? pick('credit-applied') : pick('outcome'))
    : c.creditStatus === 'pending' ? pick('credit-applied')
    : c.paymentClockStart ? pick('payment')
    : c.path === 'quick' && !destroy ? pick('destruction', 'pickup')
    : !c.pickupDate ? pick('pickup', 'transfer') : !transferDone ? pick('transfer') : !c.pickedUpDate ? pick('picked-up') : pick('records');
  host.innerHTML = `<div class="rp">
    <div class="rp-head"><span class="tag f-Returns">${esc(c.ref)}</span><span class="tag">${esc(pathLabel(c.path))}</span><span class="tag">${esc(c.status)}</span>${c.disposition ? `<span class="tag">${esc(c.disposition)}</span>` : ''}</div>
    ${c.path === 'large' ? `<p class="rp-note"><b>Over $1,500 · leadership approves.</b> Bring the rep (${esc(c.rep || 'none on file')}) into the conversation before the buyer hears a decision.</p>` : ''}
    ${c.trustTier && !destroy ? '<p class="rp-note"><b>$200 or less.</b> This store’s returns total $200 or less over 30 days. Alexa approves, then authorizes destruction at the store. No pickup, JSON link or manifest needed. The Sales Director is copied.</p>' : ''}
    ${destroy ? `<p class="rp-note"><b>Destroyed at the store</b> · authorized ${date(c.destructionAuthorizedAt)} by ${esc(c.destructionAuthorizedBy || '')}. No transfer back to Sungrown.</p>` : pickupLane ? `<p class="rp-note"><b>Pickup lane.</b> Pickup ${c.pickupDate ? date(c.pickupDate) : 'not scheduled yet'} · JSON link ${c.jsonLink ? `<a href="${esc(c.jsonLink)}" target="_blank" rel="noopener noreferrer">open ↗</a>` : '<b>missing</b>'} · CCRS manifest ${c.manifestName ? esc(c.manifestName) + ' (see Attachments)' : '<b>missing</b>'}${c.pickedUpDate ? ` · picked up ${date(c.pickedUpDate)}` : ''}${!transferDone ? '<br>The store sends both from its return page. The driver can’t pick up until we have them.' : ''}</p>` : ''}
    <div class="rp-grid"><div><span class="meta">Requested</span><b>${money(c.requestedCents)}</b></div><div><span class="meta">Approved</span><b>${money(c.approvedCents)}</b></div><div><span class="meta">Next action</span><b>${esc(c.nextAction || '—')}</b></div><div><span class="meta">Next update</span><b>${date(c.nextUpdate)}</b></div></div>
    ${c.lines?.length ? `<div class="rp-scroll"><table class="table"><thead><tr><th>Product</th><th>Qty</th><th>Delivered</th><th>Value</th><th>Window</th><th>Why</th></tr></thead><tbody>${c.lines.map(l => `<tr><td>${esc(l.found ? l.product : 'Barcode ' + l.tsid + ' (not in order data)')}<br><span class="meta">${esc(l.tsid)}</span></td><td>${l.qty}</td><td>${l.found ? esc(l.orderNumber) + '<br>' + date(l.delivered) : '—'}</td><td>${l.found ? money(l.lineCents) : '—'}</td><td>${!l.found ? 'Check manually' : l.withinWindow ? 'Within ' + (l.windowDays == null ? '(always)' : l.windowDays + ' days') : '<b>Outside ' + l.windowDays + ' days</b>'}</td><td>${esc(l.issue || '—')}${l.note ? `<br><span class="meta">${esc(l.note)}</span>` : ''}</td></tr>`).join('')}</tbody></table></div>` : `<p><b>Product:</b> ${esc(c.product || 'See attached list')}</p>`}
    <p class="meta">Buyer: ${esc(c.email)} · Rep: ${esc(c.rep || 'not on file')} · Window: ${esc(c.returnWindow === 'always' ? 'always' : (c.returnWindow || '90') + ' days')} · Submitted ${date(c.submissionDate)}</p>
    ${c.retailerRequestedCents != null || c.dispositionPreference || c.paymentPreference ? `<p class="rp-note"><b>Buyer asked for:</b> ${c.retailerRequestedCents == null ? 'no amount' : money(c.retailerRequestedCents)} · ${esc(dispositionLabels[c.dispositionPreference] || 'no handling preference')} · ${esc(paymentLabels[c.paymentPreference] || 'no payment preference')}${c.paymentPreference === 'check' && c.checkMailing ? `<br>Check payable to ${esc(c.checkMailing.payableTo)}, ${esc([c.checkMailing.line1, c.checkMailing.line2, c.checkMailing.city, c.checkMailing.state, c.checkMailing.postalCode].filter(Boolean).join(', '))}` : ''}</p>` : ''}
    ${c.lastRetailerMessage ? `<p class="rp-note"><b>Latest from the buyer:</b> ${esc(c.lastRetailerMessage)}</p>` : ''}
    ${c.flags?.length ? `<p class="rp-note">Flags: ${esc(c.flags.join(', '))}</p>` : ''}
    ${c.paymentDate ? `<p class="meta">Paid: ${esc(c.paymentMethod || 'check')} ${date(c.paymentDate)} · ${esc(c.paymentReference || '')}</p>` : ''}
    <form class="rp-form" id="rp-form"><label for="rp-action">Return action</label><select id="rp-action">${actions.map(a => option(a, LABELS[a], a === suggest)).join('')}</select><div id="rp-fields"></div><div id="rp-error" class="rp-err hidden" tabindex="-1" role="alert"></div><button class="btn pri" id="rp-save">Save</button></form>
    <details><summary>Messages the buyer has seen (${(c.publicUpdates || []).length})</summary>${(c.publicUpdates || []).map(u => `<p class="meta">${date(u.date)} · ${esc(u.kind)}<br>${esc(u.message)}</p>`).join('') || '<p class="meta">Receipt only.</p>'}</details>
    <details><summary>Attachments (${extra.attachments.length})</summary>${extra.attachments.map(a => `<p><a href="/api/returns/admin/claims/${c.id}/attachment?id=${encodeURIComponent(a.id)}">${esc(a.name)} ↓</a></p>`).join('') || '<p class="meta">None.</p>'}</details>
    <details><summary>Emails to the buyer (${extra.emails.length})</summary>${extra.emails.map(m => `<div class="meta">${esc(m.state)} ${esc(m.error || '')} · ${m.attempts} attempts ${has(['owner', 'finance', 'lead']) && m.state === 'failed' ? `<button type="button" class="btn sm" data-retry="${m.id}">Retry</button>` : ''}${has(['owner', 'finance', 'lead']) && m.state === 'uncertain' ? `<p>Check Google Sent mail before retrying.</p><input id="rec-${m.id}" placeholder="What you checked (Message-ID, Sent mail)"><button type="button" class="btn sm" data-rec="${m.id}" data-result="sent">Confirmed sent</button> <button type="button" class="btn sm" data-rec="${m.id}" data-result="not_sent">Confirmed not sent</button>` : ''}</div>`).join('') || '<p class="meta">None yet.</p>'}</details>
    ${has(['owner', 'lead']) ? '<p><button type="button" class="btn sm" id="rp-revoke">Revoke the store’s private status links</button></p>' : ''}
    <details><summary>Return history (${extra.events.length})</summary>${extra.events.map(e => `<p class="meta">${date(e.created)} · ${esc(e.actor)} · ${esc(e.kind)}</p>`).join('') || '<p class="meta">No staff actions yet.</p>'}${c.internalNote ? `<p class="meta">Internal note: ${esc(c.internalNote)}</p>` : ''}</details>
  </div>`;
  const today = new Date().toISOString().slice(0, 10), tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  const $ = s => host.querySelector(s);
  const fields = () => {
    const a = $('#rp-action').value; const buyer = BUYER_SEES.includes(a) || (a === 'payment' && $('#method')?.value === 'credit');
    let h = buyer ? '<p class="rp-warn"><b>The store will get an email</b> with this update.</p>' : '<p class="meta">Internal only. The store is not emailed.</p>';
    if (a === 'assign') h += `<label for="owner">Owner</label><select id="owner" name="owner">${Object.entries(people).filter(([, s]) => (s.roles || []).some(r => ['owner', 'lead'].includes(r))).map(([m, s]) => option(m, s.name, m === (c.owner || me.email))).join('')}</select>${field('nextAction', 'Next action', 'text', c.nextAction, 'required')}${field('nextUpdate', 'Next update date', 'date', tomorrow, 'required')}`;
    if (a === 'review') h += `${field('requestedCents', 'Requested amount ($)', 'number', c.requestedCents == null ? '' : (c.requestedCents / 100).toFixed(2), 'min="0" step="0.01" required')}${field('purchaseValueCents', 'Verified purchase value ($)', 'number', c.purchaseValueCents == null ? (c.requestedCents == null ? '' : (c.requestedCents / 100).toFixed(2)) : (c.purchaseValueCents / 100).toFixed(2), 'min="0" step="0.01" required')}${field('deliveryDate', 'Delivery date', 'date', c.deliveryDate || today, 'required')}${field('relatedGroup', 'Related claim group', 'text', c.relatedGroup, 'required')}${[['checkProduct', 'Product verified'], ['checkQuantity', 'Quantity verified'], ['checkValue', 'Purchase value verified'], ['checkTiming', 'Timing checked'], ['checkDuplicates', 'Related claims and duplicates checked']].map(([k, l]) => check(k, l)).join('')}<label for="flags">Flags (comma separated)</label><input id="flags" name="flags" value="${esc((c.flags || []).join(', '))}">${check('reorderBlocked', 'Store says this is blocking a reorder', c.reorderBlocked)}${field('blocker', 'Who or what needs to act?', 'text', c.blocker)}`;
    if (a === 'decision') h += `<label for="decision">Decision</label><select id="decision" name="decision">${option('approved', 'Approve')}${option('denied', 'Not approved')}</select>${field('approvedCents', 'Approved amount ($)', 'number', c.requestedCents == null ? '' : (c.requestedCents / 100).toFixed(2), 'min="0" step="0.01" required')}${note('exceptionReason', 'Late exception reason (if any)')}`;
    const destroyText = 'Sungrown authorizes you to destroy the items on this return at your store. Record the destruction in CCRS as you normally would. There’s no need to send anything back or create a transfer to Sungrown. We’ll send your check or credit next.';
    if (['info', 'decision', 'pickup', 'missed', 'destruction', 'picked-up'].includes(a)) h += `${note('message', 'Message to the store', a === 'destruction' ? destroyText : a === 'picked-up' ? 'We picked up your return. Our warehouse will process it next.' : '', 'required')}${field('nextUpdate', 'Next update date', 'date', tomorrow, 'required')}`;
    if (a === 'pickup') h += field('pickupDate', 'Pickup date', 'date', tomorrow, 'required');
    if (a === 'transfer') h += `<p class="meta">Use this when the store sends these by email instead of from its return page.</p>${field('jsonLink', 'JSON link', 'url', c.jsonLink || '', 'placeholder="https://…"')}<label for="manifest-file">CCRS manifest${c.manifestName ? ` (on file: ${esc(c.manifestName)})` : ''}</label><input id="manifest-file" type="file" accept=".pdf,.csv,.jpg,.jpeg,.png">`;
    if (a === 'picked-up') h += field('pickedUpDate', 'Picked up on', 'date', today, 'required');
    if (a === 'records') h += `${field('receivedDate', 'Product received on', 'date', c.pickedUpDate || today, 'required')}${field('recordsDate', 'Processed on', 'date', today, 'required')}${note('records', 'What was received and processed', '', 'required')}${check('alreadyReimbursed', 'Already reimbursed by accounting: close with no payment (the store is emailed)')}`;
    if (a === 'payment') h += `<label for="method">Settle by</label><select id="method" name="method">${option('check', 'Check', c.paymentPreference !== 'credit')}${cfg.credits ? option('credit', 'Credit on the next order', c.paymentPreference === 'credit') : ''}</select>${cfg.credits ? '' : '<p class="meta">Store credits aren’t turned on yet, so returns are paid by check.</p>'}${field('paymentDate', 'Check issued / credit approved on', 'date', today, 'required')}${field('paidCents', 'Amount ($)', 'number', c.approvedCents == null ? '' : (c.approvedCents / 100).toFixed(2), 'required min="0" step="0.01"')}${field('paymentReference', 'Check number (checks only)', 'text', '')}${field('invoiceNumber', 'Cultivera invoice # (if one was made)', 'text', '')}`;
    if (a === 'credit-applied') h += `${field('orderNumber', 'Cultivera order the credit went on', 'text', '', 'required placeholder="55001"')}${field('appliedDate', 'Applied on', 'date', today, 'required')}${field('invoiceNumber', 'Invoice #', 'text', c.invoiceNumber || '')}`;
    if (a === 'credit-to-check') h += `<p class="meta">Open credit of ${money(c.approvedCents)} since ${date(c.creditApprovedDate)}. Use this when the store hasn't ordered within the check deadline, or asks for a check instead.</p>${field('paymentReference', 'Check number', 'text', '', 'required')}${field('paymentDate', 'Check date', 'date', today, 'required')}`;
    if (a === 'outcome') h += `<p class="meta">${c.paymentDate ? `The store is told: we issued ${money(c.approvedCents)} on ${date(c.paymentDate)}.` : 'The store is told this return was not approved.'}</p>${check('orderingResumed', 'Store resumed ordering', c.orderingResumed)}`;
    if (['note', 'audit'].includes(a)) h += note('note', a === 'audit' ? 'Audit finding' : 'Internal note', a === 'note' ? c.internalNote : '');
    $('#rp-fields').innerHTML = h; if ($('#method')) $('#method').onchange = fields;
  };
  $('#rp-action').onchange = fields; fields();
  $('#rp-form').onsubmit = async e => {
    e.preventDefault(); const btn = $('#rp-save'); btn.disabled = true;
    try {
      const b = formBody(e.currentTarget); b.action = $('#rp-action').value; b.version = c.version;
      for (const k of ['requestedCents', 'approvedCents', 'purchaseValueCents', 'paidCents']) if (k in b) b[k] = b[k] === '' ? null : Math.round(Number(b[k]) * 100);
      if ('flags' in b) b.flags = b.flags.split(',').map(x => x.trim()).filter(Boolean);
      if (b.action === 'transfer') { const f = $('#manifest-file').files[0]; if (f) b.manifest = {...await fileData(f), mime: /\.pdf$/i.test(f.name) ? 'application/pdf' : /\.csv$/i.test(f.name) ? 'text/csv' : f.type}; }
      await api('admin/claims/' + c.id, b); await onSaved(LABELS[b.action] + ' saved');
    } catch (err) { errorBox($('#rp-error'), err); } finally { btn.disabled = false; }
  };
  host.querySelectorAll('[data-rec]').forEach(b => b.onclick = async () => { try { await api('admin/reconcile-email', {id: b.dataset.rec, result: b.dataset.result, note: host.querySelector('#rec-' + b.dataset.rec).value}); await onSaved('Email marked ' + b.dataset.result.replace('_', ' ')); } catch (e) { errorBox($('#rp-error'), e); } });
  if ($('#rp-revoke')) $('#rp-revoke').onclick = async () => { await api('admin/claims/' + c.id + '/links', {}); $('#rp-revoke').textContent = 'All earlier links revoked'; $('#rp-revoke').disabled = true; };
  host.querySelectorAll('[data-retry]').forEach(b => b.onclick = async () => { await api('admin/retry', {id: b.dataset.retry}); await onSaved('Email retried'); });
}
