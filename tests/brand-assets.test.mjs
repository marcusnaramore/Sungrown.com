import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle, gate, guessTags, planSync, rowsToRecords, signSession, readSession } from '../brand-assets/core.mjs';

function fakeBucket(objects = {}) {
  const store = new Map(Object.entries(objects).map(([k, v]) => [k, { data: new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v)), type: 'application/octet-stream' }]));
  return {
    store,
    async get(key, opts = {}) {
      const o = store.get(key);
      if (!o) return null;
      let offset = 0, length = o.data.length, range;
      const h = opts.range instanceof Headers ? opts.range.get('range') : null;
      if (h) {
        const [, a, b] = h.match(/bytes=(\d+)-(\d*)/);
        offset = Number(a); length = (b ? Number(b) : o.data.length - 1) - offset + 1; range = { offset, length };
      }
      const slice = o.data.slice(offset, offset + length);
      return { size: o.data.length, range, httpEtag: '"e"', body: new Blob([slice]).stream(), writeHttpMetadata: hd => hd.set('content-type', o.type), json: async () => JSON.parse(new TextDecoder().decode(o.data)) };
    },
    async put(key, value, opts) { const data = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(await new Response(value).arrayBuffer()); store.set(key, { data, type: opts?.httpMetadata?.contentType }); },
    async delete(keys) { for (const k of [].concat(keys)) store.delete(k); },
  };
}

const ORIGIN = 'https://portal.example';
const post = (path, body, cookie) => new Request(ORIGIN + '/api/brand-assets/' + path, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const get = (path, cookie, headers = {}) => new Request(ORIGIN + '/api/brand-assets/' + path, { headers: { ...(cookie ? { cookie } : {}), ...headers } });

test('guesses tags from real folder and file names', () => {
  assert.deepEqual(guessTags(['Flavor Tank Assets', 'Print Collateral'], 'Thrills-Banner_33x81-FlavorTank [3]-flattened.pdf', 'application/pdf'),
    { brand: 'Thrills', line: 'Flavor Tank', use: 'Print', format: 'PDF', title: 'Thrills-Banner 33x81-FlavorTank', show: true });
  const g = guessTags(['Thrills', 'Thrills - Menu Photos', 'Archive'], 'Thrills - FlavorStrains Go-Cart - All-In-One - Kiwi.png', 'image/png');
  assert.equal(g.line, 'Go-Cart'); assert.equal(g.use, 'Product photography'); assert.equal(g.show, false);
  assert.equal(guessTags(['Leafwerx', 'Leafwerx - Logos'], 'Leafwerx Logo Black.png', 'image/png').use, 'Logos & brand');
  assert.equal(guessTags(['Cookies', 'Cookies - Brand Kit (Logos, graphics)', 'Cookies - TV Screen Assets'], 'TV Screen (Cookies Bar 2 Packs).jpg', 'image/jpeg').use, 'Digital & social');
  const edu = guessTags(['Equilibrium Edibles'], 'Full Spec Equilibrium EDU Booklet - Digital.pdf', 'application/pdf');
  assert.equal(edu.brand, 'Full Spec');
  assert.equal(edu.line, 'Equilibrium Edibles');
  assert.equal(guessTags(['Flavor Tank Assets', 'Product Renders'], 'tank.png', 'image/png').use, 'Product photography');
  assert.equal(guessTags([], 'clip.mp4', 'video/mp4').format, 'Video');
});

test('plans copies, skips hidden files and removes dropped ones', () => {
  const drive = [
    { id: 'a', name: 'a.jpg', mimeType: 'image/jpeg', md5Checksum: '1', modifiedTime: 't1', size: '10' },
    { id: 'b', name: 'b.mp4', mimeType: 'video/mp4', md5Checksum: '2', modifiedTime: 't1', size: '20', videoMediaMetadata: { durationMillis: '15400', width: 1920, height: 1080 } },
    { id: 'c', name: 'c.pdf', mimeType: 'application/pdf', md5Checksum: '3', modifiedTime: 't1', size: '30' },
  ];
  const records = rowsToRecords([['a', 'a.jpg', '', 'Drops', '', 'Print', 'Image', 'A', '', 'Yes'], ['b', 'b.mp4', '', 'Thrills', '', 'Video', 'Video', 'B', '', ''], ['c', 'c.pdf', '', '', '', '', 'PDF', 'C', '', 'No']]);
  const current = { assets: [{ id: 'a', md5: '1', modified: 't1', hasThumb: true }, { id: 'old', md5: 'x' }] };
  const plan = planSync(drive, records, current);
  assert.deepEqual(plan.wanted.map(w => w.id), ['a', 'b']);
  assert.deepEqual(plan.copy.map(c => c.id), ['b']);
  assert.deepEqual(plan.remove, ['old']);
  assert.equal(plan.wanted[1].duration, 15);
  assert.equal(plan.wanted[0].hasThumb, true);
});

test('shared password gates the manifest and files; admin role is separate', async () => {
  const env = { ASSETS_PASSWORD: 'retail', ASSETS_ADMIN_PASSWORD: 'boss', ASSETS_SESSION_KEY: 'k', ASSETS_BUCKET: fakeBucket({ 'manifest.json': { assets: [{ id: 'a' }] }, 'files/a': '0123456789' }) };
  assert.equal((await handle(get('manifest'), env)).status, 401);
  assert.equal((await handle(post('login', { password: 'nope' }), env)).status, 401);
  const r = await handle(post('login', { password: 'retail' }), env);
  assert.equal(r.status, 200);
  const c = r.headers.get('set-cookie').split(';')[0];
  assert.equal((await handle(get('manifest', c), env)).status, 200);
  assert.equal((await handle(post('sync/plan', {}, c), env)).status, 403);
  const ranged = await handle(get('file/a', c, { range: 'bytes=2-5' }), env);
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(await ranged.text(), '2345');
  const dl = await handle(new Request(ORIGIN + '/api/brand-assets/file/a?download&name=Flyer.pdf', { headers: { cookie: c } }), env);
  assert.match(dl.headers.get('content-disposition'), /attachment; filename\*=UTF-8''Flyer\.pdf/);
  const admin = await handle(post('login', { password: 'boss' }), env);
  assert.equal((await admin.json()).role, 'admin');
});

test('rejects cross-origin posts and tampered cookies', async () => {
  const env = { ASSETS_PASSWORD: 'retail', ASSETS_SESSION_KEY: 'k' };
  const bad = new Request(ORIGIN + '/api/brand-assets/login', { method: 'POST', headers: { origin: 'https://evil.example' }, body: '{"password":"retail"}' });
  assert.equal((await handle(bad, env)).status, 403);
  const token = await signSession(env, 'retailer');
  assert.deepEqual(await readSession(env, new Request(ORIGIN, { headers: { cookie: 'sg_assets=' + token } })), { role: 'retailer' });
  assert.equal(await readSession(env, new Request(ORIGIN, { headers: { cookie: 'sg_assets=' + token.replace(/.$/, c => c === 'A' ? 'B' : 'A') } })), null);
  assert.equal(await readSession(env, new Request(ORIGIN, { headers: { cookie: 'sg_assets=' + await signSession(env, 'admin', -1) } })), null);
});

test('page gate redirects to login, admin page needs admin, preview passes through', async () => {
  const env = { ASSETS_PASSWORD: 'retail', ASSETS_SESSION_KEY: 'k' };
  const next = () => new Response('page');
  const r = await gate(new Request(ORIGIN + '/brand-assets/?brand=Drops'), env, next);
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /\/brand-assets\/login\/\?next=%2Fbrand-assets%2F%3Fbrand%3DDrops/);
  assert.equal(await (await gate(new Request(ORIGIN + '/brand-assets/login/'), env, next)).text(), 'page');
  const retail = 'sg_assets=' + await signSession(env, 'retailer');
  assert.equal(await (await gate(new Request(ORIGIN + '/brand-assets/', { headers: { cookie: retail } }), env, next)).text(), 'page');
  assert.equal((await gate(new Request(ORIGIN + '/brand-assets/admin/', { headers: { cookie: retail } }), env, next)).status, 302);
  assert.equal(await (await gate(new Request(ORIGIN + '/brand-assets/'), {}, next)).text(), 'page');
});

test('admin sync: lists Drive, adds new files to the sheet, copies and publishes', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const bucket = fakeBucket();
  const env = { ASSETS_PASSWORD: 'retail', ASSETS_ADMIN_PASSWORD: 'boss', ASSETS_SESSION_KEY: 'k', ASSETS_BUCKET: bucket, GOOGLE_SA_KEY: JSON.stringify({ client_email: 'sa@x.iam.gserviceaccount.com', private_key: pem }), ASSETS_DRIVE_FOLDER_ID: 'root', ASSETS_SHEET_ID: 'sheet' };
  let sheet = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const u = String(input);
    if (u.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'tok' });
    if (u.includes('/drive/v3/files?')) {
      const q = new URL(u).searchParams.get('q');
      if (q.includes("'root'")) return Response.json({ files: [{ id: 'f1', name: 'Flavor Tank Assets', mimeType: 'application/vnd.google-apps.folder' }, { id: 'doc', name: 'Notes', mimeType: 'application/vnd.google-apps.document' }] });
      return Response.json({ files: [{ id: 'img1', name: 'tank.png', mimeType: 'image/png', size: '4', md5Checksum: 'm', modifiedTime: 't', thumbnailLink: 'https://lh3.example/thumb=s220' }] });
    }
    if (u.includes('/values/') && u.includes(':append')) { sheet.push(...JSON.parse(init.body).values); return Response.json({}); }
    if (u.includes('sheets.googleapis.com')) return Response.json({ values: sheet });
    if (u.includes('img1?alt=media')) return new Response('PNG!');
    if (u.startsWith('https://lh3.example/thumb=s1200')) return new Response('THUMB', { headers: { 'content-type': 'image/jpeg' } });
    throw new Error('unexpected fetch ' + u);
  };
  try {
    const login = await handle(post('login', { password: 'boss' }), env);
    const c = login.headers.get('set-cookie').split(';')[0];
    const plan = await (await handle(post('sync/plan', {}, c), env)).json();
    assert.equal(plan.newInSheet, 1);
    assert.deepEqual(plan.copy.map(x => x.id), ['img1']);
    assert.equal(sheet[0][3], 'Thrills');
    assert.equal(sheet[0][9], 'Yes');
    const copied = await (await handle(post('sync/copy', { id: 'img1' }, c), env)).json();
    assert.equal(copied.thumb, true);
    const done = await (await handle(post('sync/finish', { thumbs: { img1: true } }, c), env)).json();
    assert.equal(done.published, 1);
    const manifest = await (await handle(get('manifest', c), env)).json();
    assert.equal(manifest.assets[0].brand, 'Thrills');
    assert.equal(manifest.assets[0].hasThumb, true);
    assert.equal(await (await handle(get('file/img1', c), env)).text(), 'PNG!');
  } finally { globalThis.fetch = realFetch; }
});
