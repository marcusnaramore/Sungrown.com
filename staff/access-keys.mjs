// Sign-in keys: a way in that doesn't depend on Google, for when Google sign-in is down
// or for people Google won't let through. A key signs you in as one email; that email's
// teams and level come from the Users page as usual. Only SHA-256 hashes are stored.
//
// BOOTSTRAP_KEYS: a first key for an Admin, kept here (as a hash) so it works without
// Cloudflare or Google access. Remove the line, or let it expire, once Google sign-in works.
// Admins make everyone else's keys on the Users page (stored in D1, table staff_keys).
export const BOOTSTRAP_KEYS = [
  {email: 'mnaramore@sungrown.com', hash: 'f91d2f7402e8df90a12cc1518648a92471c2b0798024adf2484119ff4a11f1bc', expires: '2027-01-26'},
];

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const sha = async s => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(x => x.toString(16).padStart(2, '0')).join('');
export const normKey = k => String(k || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const keyHash = k => sha(normKey(k));

export function newKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  const k = Array.from(bytes, b => ALPHABET[b % 32]).join('');
  return k.match(/.{5}/g).join('-');
}

export async function ensureKeys(env) {
  await env.RETURNS_DB.prepare('CREATE TABLE IF NOT EXISTS staff_keys(hash TEXT PRIMARY KEY, email TEXT NOT NULL, label TEXT, created TEXT, expires TEXT, by TEXT, revoked TEXT, last_used TEXT)').run();
}

/** Returns the email a key signs in as, or null. */
export async function findKey(env, key) {
  const n = normKey(key); if (n.length !== 20) return null;
  const h = await sha(n), today = new Date().toISOString();
  const boot = BOOTSTRAP_KEYS.find(k => k.hash === h && k.expires > today.slice(0, 10));
  if (boot) return boot.email;
  await ensureKeys(env);
  const row = await env.RETURNS_DB.prepare('SELECT * FROM staff_keys WHERE hash=?').bind(h).first();
  if (!row || row.revoked || (row.expires && row.expires < today)) return null;
  await env.RETURNS_DB.prepare('UPDATE staff_keys SET last_used=? WHERE hash=?').bind(today, h).run();
  return row.email;
}
