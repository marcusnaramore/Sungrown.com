// Gmail delivery for VMI proposals and reminders, with Cc, Reply-To and a PDF attachment.
// Sends as vmi@sungrown.com, connected once by an Admin under Accounts (returns/mail-authorization.mjs, box 'vmi').
import {mailAuthorization} from '../returns/mail-authorization.mjs';

const b64 = bytes => {let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s);};
const utf8 = v => b64(new TextEncoder().encode(String(v)));
const wrap = s => s.match(/.{1,76}/g)?.join('\r\n') || '';
const header = v => String(v || '').replace(/[\r\n]/g, ' ').trim();
const subjectHeader = v => {const out = []; let cur = ''; for (const ch of String(v)) {if (new TextEncoder().encode(cur + ch).length > 42) {out.push(cur); cur = '';} cur += ch;} if (cur) out.push(cur); return out.map(c => '=?UTF-8?B?' + utf8(c) + '?=').join('\r\n ');};
const list = a => (Array.isArray(a) ? a : String(a || '').split(/[,;\s]+/)).map(x => String(x).trim().toLowerCase()).filter(x => /^[^@\s<>]+@[^@\s<>]+\.[a-z]{2,}$/.test(x));

export const emailEnabled = env => env.RETURNS_MODE !== 'preview' && env.VMI_EMAIL_ENABLED === 'true';
export const addresses = list;

/** Builds the raw MIME message. Exported for tests and for the "saved, not sent" record. */
export function buildMessage(env, m) {
  const id = m.messageId, mixed = 'sgm-' + id.slice(0, 24), alt = 'sga-' + id.slice(0, 24);
  const lines = [
    `From: ${header(env.VMI_FROM || env.RETURNS_FROM || 'Sungrown VMI Team <vmi@sungrown.com>')}`,
    `To: ${list(m.to).join(', ')}`,
    ...(list(m.cc).length ? [`Cc: ${list(m.cc).join(', ')}`] : []),
    `Reply-To: ${header(env.VMI_REPLY_TO || 'vmi@sungrown.com')}`,
    `Subject: ${subjectHeader(m.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <vmi-${id}@sungrown.com>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`, '',
    `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, '',
    `--${alt}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(utf8(m.text)),
    `--${alt}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(utf8(m.html || m.text)),
    `--${alt}--`,
  ];
  for (const a of m.attachments || []) {
    const name = header(a.name).replace(/"/g, '');
    lines.push(`--${mixed}`, `Content-Type: ${a.type || 'application/pdf'}; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, 'Content-Transfer-Encoding: base64', '', wrap(a.base64));
  }
  lines.push(`--${mixed}--`, '');
  return lines.join('\r\n');
}

/** Sends through Gmail. Returns {sent:true,id} or throws with a message staff can act on. */
export async function sendMail(env, m) {
  if (!list(m.to).length) throw Error('This store has no buyer email on file. Add one under Accounts.');
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw Error('Google mail is not configured.');
  const refresh = await mailAuthorization(env, 'vmi');
  const ex = await fetch('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: refresh, grant_type: 'refresh_token'})});
  if (!ex.ok) throw Error('Google mail authorization failed (' + ex.status + '). Reconnect vmi@sungrown.com under Accounts.');
  const {access_token} = await ex.json();
  const raw = utf8(buildMessage(env, m)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  let r;
  try { r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {method: 'POST', headers: {authorization: 'Bearer ' + access_token, 'content-type': 'application/json'}, body: JSON.stringify({raw})}); }
  catch { throw Error('Delivery is uncertain. Check Sent mail for "' + m.subject + '" before sending again.'); }
  if (!r.ok) {
    if (r.status >= 500) throw Error('Delivery is uncertain. Check Sent mail before sending again.');
    // Say why, in plain words: the usual causes are a disabled Gmail API or a missing send permission.
    let why = ''; try { const e = (await r.json()).error || {}; why = String(e.message || '').slice(0, 220); if (/has not been used|is disabled|SERVICE_DISABLED/i.test(why + JSON.stringify(e.details || ''))) why = 'The Gmail API is turned off in Google Cloud. Enable it (APIs & Services → Library → Gmail API), wait a minute, then try again.'; else if (/insufficient|scope/i.test(why)) why = 'Google did not give permission to send. Add the gmail.send scope in Google Cloud, then click Reconnect.'; } catch {}
    throw Error('Google rejected the message (' + r.status + ')' + (why ? ': ' + why : '.'));
  }
  const receipt = await r.json();
  return {sent: true, id: receipt.id};
}
