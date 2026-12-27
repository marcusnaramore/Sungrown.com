// /api/users/* — the Users page (/admin/users/). Admins add people, set teams and level, and turn access off.
import {staffSession} from '../returns/core.mjs';
import {ensureKeys, newKey, keyHash} from './access-keys.mjs';
import {TEAMS, LEVELS, directory, ensureUsers, cleanUser, staffDomain, onDomain, rolesFor} from './directory.mjs';

class HttpError extends Error { constructor(m, s) { super(m); this.status = s; } }
const fail = (m, s = 400) => { throw new HttpError(m, s); };
const json = (d, s = 200) => new Response(JSON.stringify(d), {status: s, headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'}});
const now = () => new Date().toISOString();
const clean = (v, n = 120) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const isEmail = v => /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i.test(v);
const isAdmin = s => (s.roles || []).includes('lead');

export async function logEvent(env, email, who, action, data) {
  await ensureUsers(env);
  await env.RETURNS_DB.prepare('INSERT INTO staff_user_events VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(), email, who, action, now(), data ? JSON.stringify(data) : null).run();
}

async function everyone(env) {
  const all = await directory(env);
  const signIns = (await env.RETURNS_DB.prepare("SELECT email, MAX(at) at FROM staff_user_events WHERE action='signed in' GROUP BY email").all()).results;
  const last = Object.fromEntries(signIns.map(r => [r.email, r.at]));
  // Sungrown accounts that signed in on their own but have no entry yet: View only until an Admin sets them up.
  for (const email of Object.keys(last)) if (!all[email] && onDomain(env, email)) all[email] = {name: email, teams: [], level: 'view', roles: ['view'], source: 'domain', active: true};
  return Object.entries(all).map(([email, m]) => ({email, name: m.name, teams: m.teams, level: m.level, roles: m.roles, source: m.source, active: m.active, protected: !!m.protected, lastSignIn: last[email] || null}))
    .sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
}

async function saveRow(env, email, data, active) {
  const t = now();
  await env.RETURNS_DB.prepare('INSERT INTO staff_users(email,data,active,created,updated) VALUES(?,?,?,?,?) ON CONFLICT(email) DO UPDATE SET data=excluded.data, active=excluded.active, updated=excluded.updated')
    .bind(email, JSON.stringify(data), active ? 1 : 0, t, t).run();
}

export async function handle(req, env) {
  try {
    const url = new URL(req.url), path = url.pathname.replace(/^\/api\/users\/?/, '').replace(/\/$/, '');
    if (!env.RETURNS_DB) fail('Staff storage is not configured.', 503);
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.get('origin') !== url.origin) fail('Request origin is not allowed.', 403);
    await ensureUsers(env);
    if (path === 'config') return json({mode: env.RETURNS_MODE === 'preview' ? 'preview' : 'live', google: !!env.GOOGLE_CLIENT_ID, domain: staffDomain(env)});

    const s = await staffSession(req, env);
    const me = {email: s.email, name: s.name || s.email, teams: s.teams || [], level: s.level, roles: s.roles || [], csrf: s.csrf, admin: isAdmin(s)};
    if (path === 'me') return json({staff: me});
    if (!me.admin) fail('Only Admins can manage users.', 403);

    if (path === 'list' && req.method === 'GET') {
      const events = (await env.RETURNS_DB.prepare("SELECT email,who,action,at,data FROM staff_user_events WHERE action<>'signed in' ORDER BY at DESC LIMIT 80").all()).results
        .map(e => ({...e, data: e.data ? JSON.parse(e.data) : null}));
      return json({teams: TEAMS, levels: LEVELS, domain: staffDomain(env), users: await everyone(env), events});
    }

    // Sign-in keys (no Google needed). The key itself is shown once; only its hash is kept.
    if (path === 'keys' && req.method === 'GET') {
      await ensureKeys(env);
      const rows = (await env.RETURNS_DB.prepare('SELECT hash,email,label,created,expires,by,revoked,last_used FROM staff_keys ORDER BY created DESC LIMIT 200').all()).results;
      return json({keys: rows.map(r => ({id: r.hash.slice(0, 16), email: r.email, label: r.label, created: r.created, expires: r.expires, by: r.by, revoked: r.revoked, lastUsed: r.last_used}))});
    }
    if (path === 'keys/create' && req.method === 'POST') {
      let k; try { k = await req.json(); } catch { fail('Invalid request.'); }
      const email = clean(k.email, 160).toLowerCase(); if (!isEmail(email)) fail('Enter a valid email address.');
      const m = (await directory(env))[email]; if (!m && !onDomain(env, email)) fail('Add this person on the Users page first, then make their key.');
      if (m && !m.active) fail('This account is turned off.');
      const days = Math.min(Math.max(Math.round(Number(k.days) || 14), 1), 60), key = newKey(), t = now(), expires = new Date(Date.now() + days * 864e5).toISOString();
      await ensureKeys(env);
      await env.RETURNS_DB.prepare('INSERT INTO staff_keys(hash,email,label,created,expires,by) VALUES(?,?,?,?,?,?)').bind(await keyHash(key), email, clean(k.label, 80), t, expires, me.email).run();
      await logEvent(env, email, me.email, 'sign-in key made', {days});
      return json({key, email, expires});
    }
    if (path === 'keys/revoke' && req.method === 'POST') {
      let k; try { k = await req.json(); } catch { fail('Invalid request.'); }
      await ensureKeys(env); const id = String(k.id || '').replace(/[^0-9a-f]/g, '').slice(0, 16); if (id.length !== 16) fail('Unknown key.');
      const row = await env.RETURNS_DB.prepare('SELECT hash,email FROM staff_keys WHERE substr(hash,1,16)=?').bind(id).first(); if (!row) fail('Unknown key.', 404);
      await env.RETURNS_DB.prepare('UPDATE staff_keys SET revoked=? WHERE hash=?').bind(now(), row.hash).run();
      await logEvent(env, row.email, me.email, 'sign-in key turned off', null);
      return json({ok: true});
    }

    let b;
    try { b = await req.json(); } catch { fail('Invalid request.'); }
    const email = clean(b.email, 160).toLowerCase();
    if (!isEmail(email)) fail('Enter a valid email address.');
    const all = await directory(env), current = all[email];

    if (path === 'save' && req.method === 'POST') {
      const next = {name: clean(b.name) || current?.name || email, ...cleanUser(b)};
      if (current?.protected && next.level !== 'admin') fail('This person is on the emergency Admin list (RETURNS_STAFF). Remove them there first.', 409);
      if (email === me.email && next.level !== 'admin') fail('You cannot remove your own Admin level. Ask another Admin.', 409);
      await saveRow(env, email, next, current ? current.active : true);
      const before = current ? {name: current.name, teams: current.teams, level: current.level} : null;
      await logEvent(env, email, me.email, current ? 'changed' : 'added', {before, after: next});
      return json({ok: true, user: {email, ...next, roles: rolesFor(next)}, users: await everyone(env)});
    }

    if (path === 'active' && req.method === 'POST') {
      const active = b.active === true;
      if (email === me.email && !active) fail('You cannot turn off your own access.', 409);
      if (current?.protected && !active) fail('This person is on the emergency Admin list (RETURNS_STAFF). Remove them there first.', 409);
      const data = {name: current?.name || email, teams: current?.teams || [], level: current?.level || 'view'};
      await saveRow(env, email, data, active);
      if (!active) await env.RETURNS_DB.prepare('DELETE FROM staff_sessions WHERE email=?').bind(email).run();
      await logEvent(env, email, me.email, active ? 'turned on' : 'turned off', null);
      return json({ok: true, users: await everyone(env)});
    }
    fail('Not found.', 404);
  } catch (e) {
    if (e instanceof HttpError || (e && Number.isInteger(e.status) && e.status >= 400 && e.status < 600 && e.message)) return json({error: e.message}, e.status);
    console.error(e);
    return json({error: 'Something went wrong.'}, 500);
  }
}
