// Small page pieces for the CRM that work well on a phone (panel review item 3). No page access here, so the
// automatic tests can load this file in Node.
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

// A US number as a tap-to-call link target; anything else (an extension, a note) isn't made tappable.
export function telHref(phone) {
  const main = String(phone ?? '').split(/\s*(?:x|ext\.?|#)\s*\d+$/i)[0];
  let d = main.replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return d.length === 10 ? 'tel:+1' + d : '';
}
const okEmail = e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e || ''));
// Phone and email as links a thumb can hit: tap to call, tap to text, tap to email.
export function contactLinks({phone, email, phones, emails} = {}) {
  const ph = phone || (phones || [])[0] || '', em = email || (emails || [])[0] || '', tel = telHref(ph), out = [];
  if (ph) out.push(tel ? `<a class="tap" href="${tel}">${esc(ph)}</a> <a class="tap sms" href="${tel.replace('tel:', 'sms:')}" aria-label="Text ${esc(ph)}">Text</a>` : esc(ph));
  if (em) out.push(okEmail(em) ? `<a class="tap" href="mailto:${esc(em)}">${esc(em)}</a>` : esc(em));
  return out.join(' · ');
}

// The three things a rep logs most, at the top of a deal: one tap opens a short form, one more saves it as done.
export const QUICK = [['call', 'Call'], ['visit', 'Visit'], ['sample', 'Sample']];
export const CALL_OUTCOMES = ['Connected', 'Left voicemail', 'No answer'];
export function quickLog(people = []) {
  const lead = people.find(p => p.leadBuyer) || people[0];
  return `<div class="quick" role="group" aria-label="Log an activity">${QUICK.map(([k, l]) => `<button type="button" class="btn qbtn" data-q="${k}">${l}</button>`).join('')}</div>
  <div class="qform" id="qform" hidden>
    <div class="chips" id="qout">${CALL_OUTCOMES.map((o, i) => `<label class="chip"><input type="radio" name="qout" value="${esc(o)}" ${i === 0 ? 'checked' : ''}> ${esc(o)}</label>`).join('')}</div>
    ${people.length ? `<label class="f" for="qp">With</label><select id="qp"><option value="">—</option>${people.map(p => `<option value="${esc(p.id)}" ${lead && p.id === lead.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>` : ''}
    <label class="f" for="qn">What happened / what's next</label><textarea id="qn" rows="3" placeholder="e.g. Buyer approved as-is; budget tight until Jan 1"></textarea>
    <div class="actions"><button type="button" class="btn pri" id="qsave">Save</button><button type="button" class="btn quiet" id="qcancel">Cancel</button></div>
  </div>`;
}

// Board filters behind one button on a phone; open by default on a wide screen.
export function filterDrawer(inner, active = 0, open = false) {
  return `<details class="filterbox"${open ? ' open' : ''}><summary class="btn quiet">Filters${active ? ` · ${active} on` : ''}</summary><div class="filters">${inner}</div></details>`;
}
// The deal's fields (value, owner, labels…) folded away on a phone, so logging comes first.
export function foldable(title, inner, open = false, cls = '') {
  return `<details class="fold ${cls}"${open ? ' open' : ''}><summary><h3>${esc(title)}</h3></summary>${inner}</details>`;
}

// Dashboard: the stores with the biggest dollar change, last 90 days vs the 90 before. New stores (nothing in the prior
// 90) count as growers.
export function movers(rows, n = 10) {
  const gain = r => (r.r90 || 0) - (r.rp90 || 0);
  return {
    growers: rows.filter(r => gain(r) > 0).sort((a, b) => gain(b) - gain(a)).slice(0, n),
    drops: rows.filter(r => r.rp90 > 0 && gain(r) < 0).sort((a, b) => gain(a) - gain(b)).slice(0, n),
  };
}
