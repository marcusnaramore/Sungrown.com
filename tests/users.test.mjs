import {test} from 'node:test'; import assert from 'node:assert/strict'; import {DatabaseSync} from 'node:sqlite'; import {readFile} from 'node:fs/promises';
import {handle as returns} from '../returns/core.mjs'; import {handle as vmi} from '../vmi/core.mjs'; import {handle as users} from '../staff/users.mjs'; import {adapter} from '../returns/dev.mjs';
import {rolesFor, fromLegacy, memberOf} from '../staff/directory.mjs';
// Fictional people only.

const names = ['0001_returns.sql', '0002_delivery_receipts.sql', '0003_launch_policy_proposal.sql', '0004_confirm_monthly_cap_and_manual_exceptions.sql', '0005_catalog_trust_credits.sql', '0008_vmi.sql', '0009_staff_users.sql'];
const migrations = await Promise.all(names.map(n => readFile(new URL('../migrations/' + n, import.meta.url), 'utf8')));
function setup(extra = {}) {
  const db = new DatabaseSync(':memory:'); for (const m of migrations) db.exec(m);
  const env = {RETURNS_MODE: 'preview', RETURNS_DB: adapter(db), ...extra};
  const call = (fn, base) => async (path, body, auth, headers = {}) => { const r = await fn(new Request(`https://preview.example/api/${base}/` + path, {method: body === undefined ? 'GET' : 'POST', headers: {origin: 'https://preview.example', ...(body !== undefined ? {'content-type': 'application/json'} : {}), ...(auth ? {cookie: auth.cookie, 'x-csrf-token': auth.csrf} : {}), ...headers}, body: body === undefined ? undefined : JSON.stringify(body)}), env); return {status: r.status, body: await r.json().catch(() => ({})), headers: r.headers}; };
  const t = {db, env, returns: call(returns, 'returns'), vmi: call(vmi, 'vmi'), users: call(users, 'users')};
  t.login = async role => { const r = await t.returns('demo-login', {email: role + '@demo.example'}); assert.equal(r.status, 200, JSON.stringify(r.body)); return {cookie: r.headers.get('set-cookie').split(';')[0], csrf: r.body.staff.csrf}; };
  return t;
}

test('teams and level turn into the permissions each app checks', () => {
  assert.deepEqual(rolesFor({teams: ['vmi'], level: 'member'}), ['vmi']);
  assert.deepEqual(rolesFor({teams: ['sales'], level: 'manager'}).sort(), ['manager', 'rep']);
  assert.deepEqual(rolesFor({teams: ['returns', 'finance'], level: 'admin'}).sort(), ['finance', 'lead', 'owner']);
  assert.deepEqual(rolesFor({teams: ['sales'], level: 'view'}), ['view']);
  assert.deepEqual(rolesFor({teams: [], level: 'member'}), ['view']);
  assert.deepEqual(fromLegacy({role: 'owner', roles: ['owner', 'finance']}), {teams: ['returns', 'finance'], level: 'member'});
  assert.deepEqual(fromLegacy({role: 'lead'}), {teams: [], level: 'admin'});
});

test('view-only and marketing people see VMI and comment, but cannot build, send or open Returns', async () => {
  const t = setup(), lead = await t.login('lead'), mk = await t.login('marketing'), ful = await t.login('fulfillment');
  await t.vmi('demo-seed', {}, lead);
  const wk = await t.vmi('week', undefined, mk); assert.equal(wk.status, 200); assert.ok(wk.body.orders.length > 0);
  const me = await t.vmi('me', undefined, mk); assert.equal(me.body.staff.can.work, false);
  assert.equal((await t.vmi('assign', {rows: [{store: 'Pretend Store'}]}, mk)).status, 403);
  const o = wk.body.orders[0];
  assert.equal((await t.vmi(`order/${o.id}/comment`, {text: 'Looks good from marketing'}, mk)).status, 200);
  assert.equal((await t.vmi(`order/${o.id}/send`, {}, mk)).status, 403);
  const approved = wk.body.orders.find(x => x.status === 'approved');
  assert.notEqual((await t.vmi(`order/${approved.id}/keyed`, {updated: approved.updated}, ful)).status, 403);
  assert.equal((await t.vmi(`order/${approved.id}/keyed`, {updated: approved.updated}, mk)).status, 403);
  assert.equal((await t.returns('admin/claims', undefined, mk)).status, 403);
  assert.equal((await t.returns('me', undefined, mk)).status, 403);
  assert.equal((await t.returns('admin/claims', undefined, ful)).status, 200);
  const vmiSpec = await t.login('vmi'); assert.equal((await t.returns('admin/claims', undefined, vmiSpec)).status, 403);
});

test('Admins manage users; changes take effect, are audited, and cannot lock out the emergency list', async () => {
  const t = setup(), lead = await t.login('lead'), rep = await t.login('rep'), spec = await t.login('vmi');
  assert.equal((await t.users('list', undefined, rep)).status, 403);
  assert.equal((await t.users('me', undefined, rep)).body.staff.admin, false);
  const list = await t.users('list', undefined, lead); assert.equal(list.status, 200); assert.ok(list.body.users.some(u => u.email === 'vmi@demo.example' && u.teams.includes('vmi')));
  // add a new person
  let r = await t.users('save', {email: 'New.Person@Demo.Example', name: 'New Person', teams: ['vmi', 'nonsense'], level: 'member'}, lead);
  assert.equal(r.status, 200); assert.deepEqual(r.body.user.teams, ['vmi']);
  assert.deepEqual((await memberOf(t.env, 'new.person@demo.example')).roles, ['vmi']);
  // promote the sales rep to manager: academy/VMI role checks see it immediately
  await t.users('save', {email: 'rep@demo.example', teams: ['sales'], level: 'manager'}, lead);
  assert.deepEqual((await t.vmi('me', undefined, rep)).body.staff.roles.sort(), ['manager', 'rep']);
  // the emergency Admin cannot be demoted or turned off, and you cannot demote yourself
  assert.equal((await t.users('save', {email: 'lead@demo.example', teams: [], level: 'member'}, lead)).status, 409);
  assert.equal((await t.users('active', {email: 'lead@demo.example', active: false}, lead)).status, 409);
  // turning someone off ends their session
  assert.equal((await t.vmi('week', undefined, spec)).status, 200);
  assert.equal((await t.users('active', {email: 'vmi@demo.example', active: false}, lead)).status, 200);
  assert.equal((await t.vmi('week', undefined, spec)).status, 401);
  assert.equal(await memberOf(t.env, 'vmi@demo.example'), null);
  // CSRF and origin still apply
  assert.equal((await t.users('save', {email: 'x@demo.example'}, {...lead, csrf: 'wrong'})).status, 403);
  assert.equal((await t.users('save', {email: 'x@demo.example'}, lead, {origin: 'https://evil.example'})).status, 403);
  const log = (await t.users('list', undefined, lead)).body.events.map(e => e.action);
  assert.ok(log.includes('added') && log.includes('changed') && log.includes('turned off'));
});

test('any verified Sungrown Google account signs in as View only; other accounts need to be added', async () => {
  const t = setup({RETURNS_MODE: 'live', GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', STAFF_DOMAIN: 'sungrown.example', RETURNS_STAFF: JSON.stringify({'boss@sungrown.example': {role: 'lead', name: 'Boss'}})});
  const keys = await crypto.subtle.generateKey({name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', keys.publicKey); jwk.kid = 'fixture';
  const encode = s => Buffer.from(typeof s === 'string' ? s : JSON.stringify(s)).toString('base64url');
  const original = globalThis.fetch;
  const signIn = async (mail, hd) => {
    const start = await returns(new Request('https://preview.example/api/returns/auth/google?next=%2Fadmin%2Fusers%2F'), t.env);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const saved = t.db.prepare('SELECT * FROM oauth_states ORDER BY rowid DESC').get();
    const signed = encode({alg: 'RS256', kid: 'fixture'}) + '.' + encode({iss: 'https://accounts.google.com', aud: 'test-client', exp: Math.floor(Date.now() / 1000) + 600, nonce: saved.nonce.startsWith('{') ? JSON.parse(saved.nonce).nonce : saved.nonce, email_verified: true, email: mail, hd, sub: 'sub-' + mail});
    const sig = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(signed))).toString('base64url');
    globalThis.fetch = async u => new Response(JSON.stringify(String(u).includes('/token') ? {id_token: signed + '.' + sig} : {keys: [jwk]}), {headers: {'content-type': 'application/json'}});
    return returns(new Request('https://preview.example/api/returns/auth/callback?state=' + state + '&code=fixture', {headers: {cookie: 'sg_oauth=' + state}}), t.env);
  };
  try {
    const r = await signIn('newbie@sungrown.example', 'sungrown.example'); assert.equal(r.status, 302, await r.clone().text());
    const auth = {cookie: r.headers.get('set-cookie').split(';')[0], csrf: ''};
    const me = await t.users('me', undefined, auth); assert.deepEqual(me.body.staff.roles, ['view']); assert.equal(me.body.staff.admin, false);
    assert.equal((await t.vmi('week', undefined, auth)).status, 200);
    assert.equal((await t.returns('admin/claims', undefined, auth)).status, 403);
    assert.equal((await signIn('outsider@gmail.example', undefined)).status, 403);
    assert.equal((await signIn('spoof@sungrown.example', undefined)).status, 403, 'a personal Google account using the domain name without hd is refused');
    // An Admin sees the newcomer and can turn them off; then they cannot sign in again.
    const boss = await signIn('boss@sungrown.example', 'sungrown.example'); assert.equal(boss.headers.get('location'), '/admin/users/');
    const bossAuth = {cookie: boss.headers.get('set-cookie').split(';')[0]};
    const meBoss = (await t.users('me', undefined, bossAuth)).body.staff; bossAuth.csrf = meBoss.csrf;
    const list = await t.users('list', undefined, bossAuth); assert.ok(list.body.users.some(u => u.email === 'newbie@sungrown.example' && u.source === 'domain' && u.lastSignIn));
    assert.equal((await t.users('active', {email: 'newbie@sungrown.example', active: false}, bossAuth)).status, 200);
    assert.equal((await signIn('newbie@sungrown.example', 'sungrown.example')).status, 403);
  } finally { globalThis.fetch = original; }
});

test('sign-in keys work without Google, keep the person\'s level, and can be turned off', async () => {
  const t = setup(), lead = await t.login('lead');
  assert.equal((await t.users('save', {email: 'pat.helper@gmail.example', name: 'Pat Helper', teams: ['vmi'], level: 'member'}, lead)).status, 200);
  const k = await t.users('keys/create', {email: 'pat.helper@gmail.example', days: 14}, lead); assert.equal(k.status, 200); assert.match(k.body.key, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
  assert.equal((await t.users('keys/create', {email: 'stranger@gmail.example'}, lead)).status, 400, 'only people on the Users page');
  t.env.RETURNS_MODE = 'live';
  const signIn = key => t.returns('auth/key', {key});
  assert.equal((await signIn('AAAAA-BBBBB-CCCCC-DDDDD')).status, 401);
  const ok = await signIn(k.body.key.toLowerCase().replace(/-/g, ' ')); assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.staff.email, 'pat.helper@gmail.example'); assert.deepEqual(ok.body.staff.roles, ['vmi']);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await t.vmi('me', undefined, {cookie, csrf: ok.body.staff.csrf})).status, 200, 'the session works on the VMI page');
  t.env.RETURNS_MODE = 'preview';
  const list = await t.users('keys', undefined, lead); assert.equal(list.body.keys.length, 1); assert.ok(list.body.keys[0].lastUsed);
  await t.users('keys/revoke', {id: list.body.keys[0].id}, lead);
  t.env.RETURNS_MODE = 'live';
  assert.equal((await signIn(k.body.key)).status, 401, 'a turned-off key stops working');
});
