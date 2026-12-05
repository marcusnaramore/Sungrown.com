// Brand asset portal backend (Cloudflare Pages Functions).
//
// Google Drive folder "B2B Retailer Portal" is the master library. The "B2B Portal – Asset Tags"
// Google Sheet holds the tags for every file. An admin runs "Sync from Drive", which copies the
// files marked "Show on portal = Yes" into the R2 bucket (fast web storage) and publishes a
// manifest that the portal page reads. Retailers sign in with one shared password.
//
// Bindings and secrets (Cloudflare Pages → Settings):
//   ASSETS_BUCKET            R2 bucket binding
//   ASSETS_PASSWORD          retailer password (secret)
//   ASSETS_ADMIN_PASSWORD    admin password for sync (secret)
//   ASSETS_SESSION_KEY       random string used to sign sign-in cookies (secret)
//   GOOGLE_SA_KEY            service account JSON key (secret)
//   ASSETS_DRIVE_FOLDER_ID   Drive folder id (var)
//   ASSETS_SHEET_ID          tagging sheet id (var)

export const SHEET_TAB = 'Assets';
export const COLUMNS = ['File ID', 'File name', 'Drive folder', 'Brand', 'Product line', 'Intended use', 'Format', 'Title', 'Description', 'Show on portal', 'Last synced', 'Featured'];
const SESSION_DAYS = 30;
const enc = new TextEncoder();

class HttpError extends Error { constructor(message, status = 400, code) { super(message); this.status = status; this.code = code; } }
const fail = (message, status, code) => { throw new HttpError(message, status, code); };
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

// ---------- tags ----------

export function formatOf(mime = '', name = '') {
  if (mime.startsWith('image/')) return 'Image';
  if (mime.startsWith('video/')) return 'Video';
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return 'PDF';
  if (/zip/.test(mime)) return 'Zip';
  return 'Other';
}

const BRANDS = ['Full Spec', 'Drops', 'Thrills', 'Cookies', 'Leafwerx', 'Solr Bear', 'Sungrown'];

function lineFor(brand, n, f) {
  const has = (re, t = n) => re.test(t);
  if (brand === 'Full Spec') {
    if (has(/galaxy/) || has(/galaxy/, f)) return 'Galaxy Series';
    if (has(/elite|duality/)) return 'Elite';
    if (has(/cadet/)) return 'Cadet';
    if (has(/equil/) || has(/equilibrium/, f)) return 'Equilibrium Edibles';
    if (has(/multiverse/)) return 'Multiverse';
    if (has(/afterburner/)) return 'Afterburner Pre-Rolls';
    if (has(/badder/)) return 'Concentrates';
    if (has(/warp drive/)) return 'Warp Drive Battery';
    return 'All Full Spec';
  }
  if (brand === 'Drops') return has(/logo|animated/, f) ? 'All Drops' : (has(/\/ cbd/, f) || has(/cbd/)) ? 'CBD Gummies' : 'Rosin Gummies';
  if (brand === 'Cookies') return has(/cannabis terps/) ? 'Cannabis Terps Cartridge' : has(/bar/) ? 'Cookies Bar' : 'All Cookies';
  if (brand === 'Thrills') {
    if (has(/erasr|eraser|straincard/) || has(/erasr/, f)) return 'ERASR';
    if (has(/go-?cart/)) return 'Go-Cart';
    if (has(/threesome/)) return 'Threesome 3-Pack';
    if (has(/daydream/)) return 'Daydreams';
    if (has(/flavortank/, n.replace(/\s/g, '')) || has(/flavor tank/, f)) return 'Flavor Tank';
    if (has(/flavorstrain/) || has(/flavorstrain/, f)) return 'FlavorStrains Cartridge';
    return 'All Thrills';
  }
  if (brand === 'Leafwerx') return has(/big blazer/) ? 'Big Blazer' : has(/badder/) ? 'Badder' : has(/hash/) ? 'Dry Sift Hash' : 'All Leafwerx';
  if (brand === 'Solr Bear') return has(/badder/) ? 'Live Rosin Badder' : has(/\bxl\b/) ? 'Live Rosin XL Cartridge' : has(/solr rolls/) ? 'Solr Rolls' : 'All Solr Bear';
  return brand ? 'All ' + brand : '';
}

function useFor(n, f, last, ext) {
  if (/^(mp4|mov|gif|m4v|webm)$/.test(ext) || /\/ video|retail video/.test(f)) return 'Video';
  if (/logo/.test(last) || /logo/.test(n)) return 'Logos & brand';
  if (/menu photos?|menu graphics|product renders|product library|vertical/.test(f)) return 'Product photography';
  if (/print collateral|post cards|posters|merchandising|trade marketing/.test(f)) return 'Print';
  if (/tv screen|instagram|social|banner|thrillsfest/.test(f) || /lifestyle|banner|tv screen|screen asset|skate deck/.test(n)) return 'Digital & social';
  if (/print collateral|post cards|posters|merchandising|trade marketing/.test(f) || /postcard|table tent|poster|stand|banner_|flyer|11x17|5x7/.test(n)) return 'Print';
  if (/educational|product guide|strain|training|sales|onboarding/.test(f) || /edu|guide|training|toolkit|kit|straincard|menu\.pdf/.test(n)) return 'Education & training';
  if (/2 for \$80|promo/.test(f)) return 'Digital & social';
  return /^(png|jpe?g|tiff?|webp)$/.test(ext) ? 'Product photography' : 'Education & training';
}

// First-pass tags for a new Drive file. The top folder names the brand; product names in the file name set the line.
export function guessTags(folders, name, mime) {
  const n = name.toLowerCase();
  const f = folders.join(' / ').toLowerCase();
  const all = [...folders, name].join(' / ');
  let brand = BRANDS.find(b => (folders[0] || '').trim().toLowerCase() === b.toLowerCase()) || '';
  if (!brand) {
    if (/thrills|flavou?r ?tank|go-?cart|erase?r/i.test(all)) brand = 'Thrills';
    else if (/cookies|c bite/i.test(all)) brand = 'Cookies';
    else if (/drops/i.test(all)) brand = 'Drops';
    else if (/leafwerx/i.test(all)) brand = 'Leafwerx';
    else if (/solr/i.test(all)) brand = 'Solr Bear';
    else if (/full ?spec|equilibrium|cadet|elite|quantum|multiverse|afterburner|warp ?drive/i.test(all)) brand = 'Full Spec';
    else brand = 'Sungrown';
  }
  const ext = (n.match(/\.([a-z0-9]{2,5})$/) || [])[1] || '';
  const format = formatOf(mime, name);
  const line = lineFor(brand, n, f);
  const use = useFor(n, f, (folders[folders.length - 1] || '').toLowerCase(), ext);
  const show = !(/(^|\/ )archive( |$)/.test(f) || name.startsWith('.'));
  const title = name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[-_]?flattened$/i, '').replace(/[_]+/g, ' ').replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s+-\s*$/, '').replace(/\s{2,}/g, ' ').trim();
  return { brand, line, use, format, title, show };
}

export function rowsToRecords(rows) {
  return rows.filter(r => r && r[0]).map((r, i) => {
    const v = k => String(r[COLUMNS.indexOf(k)] ?? '').trim();
    return { row: i + 2, id: v('File ID'), name: v('File name'), folder: v('Drive folder'), brand: v('Brand'), line: v('Product line'), use: v('Intended use'), format: v('Format'), title: v('Title'), description: v('Description'), show: !/^no$/i.test(v('Show on portal')), featured: /^yes$/i.test(v('Featured')) };
  });
}

// Compare what should be on the portal with what is there now.
export function planSync(driveFiles, records, current) {
  const byId = new Map(records.map(r => [r.id, r]));
  const now = new Map((current?.assets || []).map(a => [a.id, a]));
  const wanted = [], copy = [];
  for (const f of driveFiles) {
    const rec = byId.get(f.id);
    if (!rec || !rec.show) continue;
    const entry = {
      id: f.id, featured: rec.featured, title: rec.title || f.name, description: rec.description, brand: rec.brand, line: rec.line, use: rec.use,
      format: rec.format || formatOf(f.mimeType, f.name), name: f.name, ext: (f.name.match(/\.([a-z0-9]{2,5})$/i) || [, ''])[1].toLowerCase(),
      mime: f.mimeType, size: Number(f.size || 0), md5: f.md5Checksum || '', modified: f.modifiedTime,
      width: f.imageMediaMetadata?.width || f.videoMediaMetadata?.width || null,
      height: f.imageMediaMetadata?.height || f.videoMediaMetadata?.height || null,
      duration: f.videoMediaMetadata?.durationMillis ? Math.round(Number(f.videoMediaMetadata.durationMillis) / 1000) : null,
      hasThumb: now.get(f.id)?.hasThumb ?? false,
    };
    wanted.push(entry);
    const prev = now.get(f.id);
    if (!prev || prev.md5 !== entry.md5 || prev.modified !== entry.modified) copy.push({ id: f.id, name: f.name, size: entry.size, mime: f.mimeType, thumbnailLink: f.thumbnailLink || '' });
  }
  const keep = new Set(wanted.map(w => w.id));
  const remove = [...now.keys()].filter(id => !keep.has(id));
  return { wanted, copy, remove };
}

// ---------- sessions ----------

const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}
function sameText(a, b) {
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}
const sessionKey = env => env.ASSETS_SESSION_KEY || ((env.ASSETS_PASSWORD || '') + '|' + (env.ASSETS_ADMIN_PASSWORD || ''));

export async function signSession(env, role, days = SESSION_DAYS) {
  const payload = b64u(enc.encode(JSON.stringify({ r: role, e: Date.now() + days * 86400000 })));
  return payload + '.' + await hmac(sessionKey(env), payload);
}

export async function readSession(env, req) {
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)sg_assets=([^;]+)/);
  if (!m) return null;
  const [payload, sig] = m[1].split('.');
  if (!payload || !sig || !sameText(sig, await hmac(sessionKey(env), payload))) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64u(payload)));
    return data.e > Date.now() && ['retailer', 'admin'].includes(data.r) ? { role: data.r } : null;
  } catch { return null; }
}

const cookie = (value, req, maxAge) => `sg_assets=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${new URL(req.url).protocol === 'https:' ? '; Secure' : ''}`;
export const gateEnabled = env => Boolean(env.ASSETS_PASSWORD);

// ---------- Google (service account) ----------

async function googleToken(env) {
  if (!env.GOOGLE_SA_KEY) fail('Drive sync is not set up yet (missing service account key).', 503, 'not_configured');
  const sa = JSON.parse(env.GOOGLE_SA_KEY);
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claims = b64u(enc.encode(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })));
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(head + '.' + claims)));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + claims + '.' + sig }) });
  if (!r.ok) fail('Google rejected the service account key.', 502);
  return (await r.json()).access_token;
}

async function gget(token, url) {
  const r = await fetch(url, { headers: { authorization: 'Bearer ' + token } });
  if (!r.ok) fail(`Google request failed (${r.status}). Check that the folder and sheet are shared with the service account.`, 502);
  return r.json();
}

// Lists the folder tree one level at a time, asking about up to 40 folders per request,
// so a large library stays well under the Workers limit of 50 outbound requests per call.
export async function listDrive(token, rootId) {
  const files = [];
  const fields = 'nextPageToken,files(id,name,mimeType,size,md5Checksum,modifiedTime,thumbnailLink,parents,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis))';
  const paths = new Map([[rootId, []]]);
  let level = [rootId];
  const seen = new Set([rootId]);
  while (level.length) {
    const next = [];
    for (let i = 0; i < level.length; i += 40) {
      const chunk = level.slice(i, i + 40);
      const q = '(' + chunk.map(id => `'${id}' in parents`).join(' or ') + ') and trashed = false';
      let pageToken = '';
      do {
        const u = new URL('https://www.googleapis.com/drive/v3/files');
        u.search = new URLSearchParams({ q, fields, pageSize: '1000', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...(pageToken ? { pageToken } : {}) });
        const page = await gget(token, u);
        for (const f of page.files || []) {
          const parent = (f.parents || []).find(p => chunk.includes(p)) || chunk[0];
          const path = paths.get(parent) || [];
          if (f.mimeType === 'application/vnd.google-apps.folder') {
            if (!seen.has(f.id)) { seen.add(f.id); paths.set(f.id, [...path, f.name]); next.push(f.id); }
          } else if (!f.mimeType.startsWith('application/vnd.google-apps.')) { // Docs/Sheets/Slides can't be downloaded as-is
            const { parents, ...rest } = f;
            files.push({ ...rest, path });
          }
        }
        pageToken = page.nextPageToken || '';
      } while (pageToken);
    }
    level = next;
  }
  return files;
}

async function readSheet(token, sheetId) {
  const data = await gget(token, `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(SHEET_TAB + '!A2:L')}`);
  return data.values || [];
}

async function appendRows(token, sheetId, rows) {
  if (!rows.length) return;
  const u = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(SHEET_TAB + '!A:L')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
  const r = await fetch(u, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ values: rows }) });
  if (!r.ok) fail('Could not add new files to the tagging sheet. Share it with the service account as an editor.', 502);
}

// ---------- R2 ----------

async function readJson(bucket, key) {
  const obj = await bucket.get(key);
  return obj ? obj.json() : null;
}

async function serveObject(req, bucket, key, { download, filename } = {}) {
  const obj = await bucket.get(key, { range: req.headers, onlyIf: req.headers });
  if (!obj) return new Response('Not found', { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('accept-ranges', 'bytes');
  headers.set('cache-control', 'private, max-age=86400');
  if (download) headers.set('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename || 'asset')}`);
  if (!('body' in obj)) return new Response(null, { status: 304, headers });
  const ranged = req.headers.has('range') && obj.range;
  if (ranged) {
    const offset = obj.range.offset ?? 0;
    const length = obj.range.length ?? obj.size - offset;
    headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    headers.set('content-length', String(length));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set('content-length', String(obj.size));
  return new Response(obj.body, { status: 200, headers });
}

// ---------- router ----------

export async function handle(req, env) {
  try {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/brand-assets\/?/, '').replace(/\/$/, '');
    if (req.method === 'POST' && req.headers.get('origin') !== url.origin) fail('Request origin is not allowed.', 403);

    if (path === 'login' && req.method === 'POST') {
      if (!gateEnabled(env)) fail('The portal password is not set up yet.', 503, 'not_configured');
      const { password = '' } = await req.json().catch(() => ({}));
      const role = env.ASSETS_ADMIN_PASSWORD && sameText(password, env.ASSETS_ADMIN_PASSWORD) ? 'admin' : sameText(password, env.ASSETS_PASSWORD) ? 'retailer' : null;
      if (!role) { await new Promise(r => setTimeout(r, 400)); fail('That password is not right.', 401); }
      return json({ role }, 200, { 'set-cookie': cookie(await signSession(env, role), req, SESSION_DAYS * 86400) });
    }
    if (path === 'logout' && req.method === 'POST') return json({ ok: true }, 200, { 'set-cookie': cookie('', req, 0) });

    const s = await readSession(env, req);
    const role = s?.role || (gateEnabled(env) ? null : 'preview');
    if (path === 'session') return json({ role, gate: gateEnabled(env), storage: Boolean(env.ASSETS_BUCKET), sync: Boolean(env.GOOGLE_SA_KEY), sheet: env.ASSETS_SHEET_ID ? `https://docs.google.com/spreadsheets/d/${env.ASSETS_SHEET_ID}/edit` : null });
    if (!role) fail('Please sign in.', 401, 'signin');

    if (path === 'manifest') {
      if (!env.ASSETS_BUCKET) fail('Asset storage is not set up yet.', 503, 'not_configured');
      return json((await readJson(env.ASSETS_BUCKET, 'manifest.json')) || { syncedAt: null, assets: [] });
    }
    let m;
    if ((m = path.match(/^(file|thumb)\/([\w-]+)$/)) && ['GET', 'HEAD'].includes(req.method)) {
      if (!env.ASSETS_BUCKET) fail('Asset storage is not set up yet.', 503, 'not_configured');
      const [, kind, id] = m;
      const name = url.searchParams.get('name') || id;
      return serveObject(req, env.ASSETS_BUCKET, (kind === 'file' ? 'files/' : 'thumbs/') + id, { download: url.searchParams.has('download'), filename: name });
    }

    if (path.startsWith('sync/')) {
      if (role !== 'admin') fail('Only admins can sync. Set ASSETS_PASSWORD and ASSETS_ADMIN_PASSWORD, then sign in with the admin password.', 403);
      if (!env.ASSETS_BUCKET) fail('Asset storage is not set up yet.', 503, 'not_configured');
      if (!env.ASSETS_DRIVE_FOLDER_ID || !env.ASSETS_SHEET_ID) fail('The Drive folder or tagging sheet id is missing.', 503, 'not_configured');
      if (req.method !== 'POST') fail('Use POST.', 405);
      const token = await googleToken(env);

      if (path === 'sync/plan') {
        const files = await listDrive(token, env.ASSETS_DRIVE_FOLDER_ID);
        let records = rowsToRecords(await readSheet(token, env.ASSETS_SHEET_ID));
        const known = new Set(records.map(r => r.id));
        const fresh = files.filter(f => !known.has(f.id));
        const newRows = fresh.map(f => {
          const g = guessTags(f.path, f.name, f.mimeType);
          return [f.id, f.name, f.path.join(' / '), g.brand, g.line, g.use, g.format, g.title, '', g.show ? 'Yes' : 'No', '', ''];
        });
        await appendRows(token, env.ASSETS_SHEET_ID, newRows);
        if (newRows.length) records = rowsToRecords(await readSheet(token, env.ASSETS_SHEET_ID));
        const current = await readJson(env.ASSETS_BUCKET, 'manifest.json');
        const plan = planSync(files, records, current);
        await env.ASSETS_BUCKET.put('pending.json', JSON.stringify({ createdAt: new Date().toISOString(), ...plan }), { httpMetadata: { contentType: 'application/json' } });
        return json({ newInSheet: newRows.length, copy: plan.copy.map(({ id, name, size }) => ({ id, name, size })), remove: plan.remove.length, total: plan.wanted.length, hidden: records.filter(r => !r.show).length });
      }

      if (path === 'sync/copy') {
        const { id } = await req.json().catch(() => ({}));
        const pending = await readJson(env.ASSETS_BUCKET, 'pending.json');
        const item = pending?.copy.find(c => c.id === id);
        if (!item) fail('That file is not in the current sync plan. Start the sync again.', 409);
        const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`, { headers: { authorization: 'Bearer ' + token } });
        if (!r.ok || !r.body) fail(`Could not download ${item.name} from Drive (${r.status}).`, 502);
        let body = r.body;
        const len = Number(item.size || r.headers.get('content-length') || 0);
        if (len && typeof FixedLengthStream === 'function') { const fl = new FixedLengthStream(len); r.body.pipeTo(fl.writable).catch(() => {}); body = fl.readable; }
        await env.ASSETS_BUCKET.put('files/' + id, body, { httpMetadata: { contentType: item.mime || 'application/octet-stream' } });
        let thumb = false;
        if (item.thumbnailLink) {
          const t = await fetch(item.thumbnailLink.replace(/=s\d+$/, '=s1200'), { headers: { authorization: 'Bearer ' + token } });
          if (t.ok) { await env.ASSETS_BUCKET.put('thumbs/' + id, await t.arrayBuffer(), { httpMetadata: { contentType: t.headers.get('content-type') || 'image/jpeg' } }); thumb = true; }
        }
        return json({ id, thumb });
      }

      if (path === 'sync/finish') {
        const { thumbs = {} } = await req.json().catch(() => ({}));
        const pending = await readJson(env.ASSETS_BUCKET, 'pending.json');
        if (!pending) fail('There is no sync in progress.', 409);
        for (const id of pending.remove) { await env.ASSETS_BUCKET.delete(['files/' + id, 'thumbs/' + id]); }
        const assets = pending.wanted.map(a => ({ ...a, hasThumb: thumbs[a.id] ?? a.hasThumb }));
        const manifest = { syncedAt: new Date().toISOString(), assets };
        await env.ASSETS_BUCKET.put('manifest.json', JSON.stringify(manifest), { httpMetadata: { contentType: 'application/json' } });
        await env.ASSETS_BUCKET.delete('pending.json');
        return json({ published: assets.length, removed: pending.remove.length, syncedAt: manifest.syncedAt });
      }
    }
    fail('Not found.', 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
    return json({ error: 'Something went wrong.', detail: String(e?.message || e) }, 500);
  }
}

// Gate for the /brand-assets/ pages.
export async function gate(req, env, next) {
  const url = new URL(req.url);
  if (!gateEnabled(env) || url.pathname.startsWith('/brand-assets/login') || url.pathname === '/brand-assets/portal.css') return next();
  const s = await readSession(env, req);
  const isAdminPage = url.pathname.startsWith('/brand-assets/admin');
  if (s && (!isAdminPage || s.role === 'admin')) return next();
  const to = new URL('/brand-assets/login/', url);
  to.searchParams.set('next', url.pathname + url.search);
  if (isAdminPage && s) to.searchParams.set('admin', '1');
  return Response.redirect(to.toString(), 302);
}
