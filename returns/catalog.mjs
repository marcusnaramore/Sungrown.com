// Store list (5RD), shipped-package lookup (OMS export), rep requests and pending credits.
// Kept separate from core.mjs; core passes its shared helpers in as `h`.

const DAY = 86400000;
export const WINDOWS = ['90', '180', '365', 'always'];
const SUPPORT_KINDS = ['delivery', 'label', 'billing', 'other'];
const REQUEST_KINDS = { delivery: 'Order or delivery issue', label: 'Labels or packaging issue', billing: 'Invoice or credit question', other: 'Something else', discuss: 'Buyer wants to talk with their rep', extended_window: 'Ask about a 180-day return window', slow_sellers: 'Talk to my rep about slow sellers' };
const ACCEPTED = ['Accepted', 'PartiallyAccepted'];

const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const license = s => String(s ?? '').trim().replace(/\.0+$/, '').replace(/^0+(?=\d)/, '');
export const storeKey = (lic, name) => (license(lic) ? 'L' + license(lic) + ':' : 'N:') + slug(name);
export function normalizeWindow(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (s.startsWith('always')) return 'always';
  const n = s.match(/\d+/)?.[0];
  return WINDOWS.includes(n) ? n : '90';
}
// Cloudflare Pages does not run D1 migrations on deploy, so the tables this module needs are
// created on first use (identical to migration 0005; safe to run both). Policy changes are NOT applied
// here in the live workspace: run migration 0005 deliberately. The fictional preview applies them itself.
const ready = new WeakSet();
const DDL = [
  "CREATE TABLE IF NOT EXISTS stores(key TEXT PRIMARY KEY,license TEXT,name TEXT NOT NULL,rep TEXT,route TEXT,segment TEXT,parent TEXT,return_window TEXT NOT NULL DEFAULT '90',updated TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS stores_license ON stores(license)',
  'CREATE TABLE IF NOT EXISTS shipments(id TEXT PRIMARY KEY,license TEXT NOT NULL,client TEXT,tsid TEXT NOT NULL,order_number TEXT,product TEXT,units REAL,unit_cents INTEGER,status TEXT,delivered TEXT NOT NULL,imported TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS shipments_tsid ON shipments(tsid)',
  'CREATE INDEX IF NOT EXISTS shipments_delivered ON shipments(delivered)',
  'CREATE INDEX IF NOT EXISTS shipments_license ON shipments(license, delivered)',
  'CREATE TABLE IF NOT EXISTS rep_requests(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,idempotency TEXT UNIQUE NOT NULL,data TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1)',
  "INSERT OR IGNORE INTO configuration VALUES('rep_emails','{}')",
  "INSERT OR IGNORE INTO configuration VALUES('catalog','{}')",
];
export async function ensureSchema(h, env) {
  if (ready.has(env.RETURNS_DB)) return;
  for (const sql of DDL) await h.q(env, sql).run();
  if (env.RETURNS_MODE === 'preview')
    await h.q(env, "UPDATE configuration SET data=json_set(data,'$.submitDays',90,'$.completeDays',100,'$.quickLimit',20000,'$.trustWindowDays',30) WHERE key='policy' AND json_extract(data,'$.trustWindowDays') IS NULL").run();
  ready.add(env.RETURNS_DB);
}

const windowDays = w => (w === 'always' ? null : Number(w || 90));

async function config(h, env, key) {
  const r = await h.q(env, 'SELECT data FROM configuration WHERE key=?', key).first();
  return r ? JSON.parse(r.data) : {};
}
async function saveConfig(h, env, key, data) {
  await h.q(env, 'INSERT INTO configuration(key,data) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data', key, JSON.stringify(data)).run();
}

// ---------- Imports (staff only, live workspace only) ----------

export async function importShipments(h, env, body, s) {
  if (env.RETURNS_MODE === 'preview') h.fail('Preview uses fictional data only. Import real order data in the live staff workspace.', 403);
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length || rows.length > 2000) h.fail('Send between 1 and 2,000 rows at a time.');
  const imported = h.now(), statements = [];
  let skipped = 0, first = null, last = null;
  for (const r of rows) {
    const tsid = String(r.tsid ?? '').trim(), lic = license(r.license), delivered = String(r.delivered ?? '');
    const units = Number(r.units), price = Number(r.price);
    if (!/^\d{6,24}$/.test(tsid) || !/^\d{1,9}$/.test(lic) || !/^\d{4}-\d{2}-\d{2}$/.test(delivered) || !(units > 0) || !(price >= 0)) { skipped++; continue; }
    const unitCents = Math.round((price / units) * 100);
    const id = await h.hash([r.manifest, tsid, lic, r.order, units, price].join('|'));
    statements.push(h.q(env, 'INSERT OR REPLACE INTO shipments(id,license,client,tsid,order_number,product,units,unit_cents,status,delivered,imported) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      id, lic, h.clean(r.client, 140), tsid, h.clean(r.order, 40), h.clean(r.product, 240), units, unitCents, h.clean(r.status, 40), delivered, imported));
    first = !first || delivered < first ? delivered : first;
    last = !last || delivered > last ? delivered : last;
  }
  for (let i = 0; i < statements.length; i += 100) await env.RETURNS_DB.batch(statements.slice(i, i + 100));
  const c = await config(h, env, 'catalog');
  c.shipments = { importedAt: imported, by: s.email, latestBatch: { first, last, saved: statements.length, skipped } };
  await saveConfig(h, env, 'catalog', c);
  return { saved: statements.length, skipped };
}

export async function importStores(h, env, body, s) {
  if (env.RETURNS_MODE === 'preview') h.fail('Preview uses fictional data only. Import the real store list in the live staff workspace.', 403);
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const run = h.clean(body.importId, 60);
  if (!run || rows.length > 2000) h.fail('Send up to 2,000 store rows per request with an import ID.');
  const overrides = await config(h, env, 'window_overrides');
  const statements = [];
  for (const r of rows) {
    const name = h.clean(r.name, 140);
    if (!name) continue;
    const key = storeKey(r.license, name);
    let w = normalizeWindow(r.window);
    if (w === '90' && overrides[key]) w = overrides[key];
    statements.push(h.q(env, 'INSERT OR REPLACE INTO stores(key,license,name,rep,route,segment,parent,return_window,updated) VALUES(?,?,?,?,?,?,?,?,?)',
      key, license(r.license) || null, name, h.clean(r.rep, 80) || null, h.clean(r.route, 120) || null, h.clean(r.segment, 60) || null, h.clean(r.parent, 140) || null, w, run));
  }
  for (let i = 0; i < statements.length; i += 100) await env.RETURNS_DB.batch(statements.slice(i, i + 100));
  let removed = 0;
  if (body.final === true) {
    const result = await h.q(env, 'DELETE FROM stores WHERE updated<>?', run).run();
    removed = result.meta.changes;
    const c = await config(h, env, 'catalog');
    c.stores = { importedAt: h.now(), by: s.email };
    await saveConfig(h, env, 'catalog', c);
  }
  return { saved: statements.length, removed };
}

// The shipment totals scan the whole table (100,000+ rows), so they are worked out once per upload and kept.
export async function catalogSummary(h, env) {
  const c = await config(h, env, 'catalog');
  const cached = await config(h, env, 'catalog_summary');
  const stores = await h.q(env, 'SELECT COUNT(*) n, SUM(CASE WHEN license IS NULL THEN 1 ELSE 0 END) unlicensed FROM stores').first();
  const { results: exceptions } = await h.q(env, "SELECT key,name,license,return_window FROM stores WHERE return_window<>'90' ORDER BY name").all();
  const { results: reps } = await h.q(env, "SELECT COALESCE(rep,'(no rep)') rep, COUNT(*) n FROM stores GROUP BY COALESCE(rep,'(no rep)') ORDER BY n DESC").all();
  const stamp = [c.shipments?.importedAt, c.stores?.importedAt].join('|');
  let ship, unmatched;
  if (cached.stamp === stamp && cached.ship) ({ ship, unmatched } = cached);
  else {
    ship = await h.q(env, 'SELECT COUNT(*) n, MIN(delivered) first, MAX(delivered) last, COUNT(DISTINCT license) stores FROM shipments').first();
    ({ results: unmatched } = await h.q(env, "SELECT license, MAX(client) client, COUNT(*) n FROM shipments WHERE license NOT IN (SELECT license FROM stores WHERE license IS NOT NULL) GROUP BY license ORDER BY client").all());
    await saveConfig(h, env, 'catalog_summary', { stamp, ship, unmatched });
  }
  return { imports: c, shipments: ship, stores, exceptions, reps, repEmails: await config(h, env, 'rep_emails'), teamEmails: await teamEmails(h, env), unmatched, fallback: repFallback(env) };
}

export async function saveRepEmails(h, env, body) {
  const map = {};
  for (const [rep, address] of Object.entries(body.repEmails || {})) {
    const e = h.email(address);
    if (!e) continue;
    if (!/^\S+@\S+\.\S+$/.test(e)) h.fail(`Enter a valid email for ${rep}.`);
    map[h.clean(rep, 80)] = e;
  }
  await saveConfig(h, env, 'rep_emails', map);
  return { repEmails: map };
}

// Returns team and Sales Director addresses for staff notices (Returns settings).
export async function teamEmails(h, env) {
  const saved = await config(h, env, 'team_emails');
  if (env.RETURNS_MODE === 'preview') return { returns: 'owner@demo.example', director: 'lead@demo.example' };
  return { returns: saved.returns || env.RETURNS_TEAM_EMAIL || 'returns@sungrown.com', director: saved.director || '' };
}
export async function saveTeamEmails(h, env, body) {
  const out = {};
  for (const k of ['returns', 'director']) {
    const e = h.email(body[k]);
    if (e && !/^\S+@\S+\.\S+$/.test(e)) h.fail(`Enter a valid ${k === 'returns' ? 'returns team' : 'Sales Director'} email.`);
    out[k] = e || '';
  }
  await saveConfig(h, env, 'team_emails', out);
  return { teamEmails: out };
}
// Emails staff about a return: who is any of 'returns', 'rep', 'director'. One email per address; safe to call twice with the same key.
export async function notifyTeam(h, env, req, c, who, key, subject, message) {
  const team = await teamEmails(h, env), repEmails = await config(h, env, 'rep_emails');
  const rep = env.RETURNS_MODE === 'preview' ? 'rep@demo.example' : (c.rep && repEmails[c.rep]) || null;
  const to = [...new Set([who.includes('returns') && team.returns, who.includes('rep') && rep, who.includes('director') && team.director].filter(Boolean).map(x => x.toLowerCase()))];
  const origin = new URL(req.url).origin, link = `${origin}/support/team/#return/${c.id}`;
  const amount = c.approvedCents ?? c.requestedCents;
  const facts = `Store: ${c.store}\nReturn: ${c.ref}${amount != null ? ` · $${(amount / 100).toFixed(2)}` : ''}\nBuyer: ${c.email}\nRep: ${c.rep || 'none on file'}`;
  const text = `${message}\n\n${facts}\n\nItems:\n${c.product || ''}\n\nOpen it: ${link}`;
  const html = `<p>${h.html(message)}</p><p>${h.html(facts).replace(/\n/g, '<br>')}</p><pre style="white-space:pre-wrap">${h.html(c.product || '')}</pre><p><a href="${link}">Open the return</a></p>`;
  for (const addr of to) {
    const k = `team-${key}-${addr}`;
    await h.q(env, 'INSERT OR IGNORE INTO outbox(id,claim_id,event_key,recipient,payload) VALUES(?,?,?,?,?)', h.uid(), 'team:' + c.id, k, addr, JSON.stringify({ subject: `${c.store} · ${c.ref} · ${subject}`, text, html, link })).run();
    const m = await h.q(env, 'SELECT id,state FROM outbox WHERE event_key=?', k).first();
    if (m.state === 'pending') await h.deliver(env, m.id);
  }
  return to;
}

// ---------- Public store list and package lookup ----------

export async function listStores(h, env) {
  const { results } = await h.q(env, 'SELECT key,name FROM stores ORDER BY name').all();
  return results;
}

export async function storeByKey(h, env, key) {
  if (key) await ensureSchema(h, env);
  return key ? await h.q(env, 'SELECT * FROM stores WHERE key=?', h.clean(key, 200)).first() : null;
}

export async function lookup(h, env, store, tsidInput) {
  const tsid = String(tsidInput ?? '').replace(/\D/g, '');
  if (!store) h.fail('Choose your store from the list first.');
  if (tsid.length < 6) h.fail('Enter the package barcode number (the long number on the label).');
  const statuses = ACCEPTED.map(() => '?').join(',');
  const shipment = store.license
    ? await h.q(env, `SELECT * FROM shipments WHERE tsid=? AND license=? AND status IN (${statuses}) ORDER BY delivered DESC LIMIT 1`, tsid, store.license, ...ACCEPTED).first()
    : await h.q(env, `SELECT * FROM shipments WHERE tsid=? AND lower(client)=lower(?) AND status IN (${statuses}) ORDER BY delivered DESC LIMIT 1`, tsid, store.name, ...ACCEPTED).first();
  const days = windowDays(store.return_window);
  if (!shipment) return { tsid, found: false, windowDays: days };
  const age = Math.floor((Date.parse(h.washingtonDate(h.now())) - Date.parse(shipment.delivered)) / DAY);
  return { tsid, found: true, product: shipment.product, orderNumber: shipment.order_number, delivered: shipment.delivered,
    unitCents: shipment.unit_cents, shippedUnits: shipment.units, daysSinceDelivery: age, windowDays: days, withinWindow: days == null || age <= days };
}

// Find a store's own deliveries by product name ("elite candy apple"), newest first.
// Each word must appear in the product name; if nothing matches every word, allow one miss (typos).
export async function productSearch(h, env, store, qInput) {
  if (!store) h.fail('Choose your store from the list first.');
  const words = [...new Set(String(qInput ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2))].slice(0, 6);
  if (!words.length) h.fail('Type a few letters of the product name.');
  const statuses = ACCEPTED.map(() => '?').join(',');
  const { results = [] } = store.license
    ? await h.q(env, `SELECT tsid, product, order_number, delivered, units, unit_cents FROM shipments WHERE license=? AND status IN (${statuses}) ORDER BY delivered DESC LIMIT 5000`, store.license, ...ACCEPTED).all()
    : await h.q(env, `SELECT tsid, product, order_number, delivered, units, unit_cents FROM shipments WHERE lower(client)=lower(?) AND status IN (${statuses}) ORDER BY delivered DESC LIMIT 5000`, store.name, ...ACCEPTED).all();
  const scored = results.map(r => ({ r, score: words.filter(w => String(r.product || '').toLowerCase().includes(w)).length }));
  const best = Math.max(0, ...scored.map(s => s.score));
  const need = best === words.length ? words.length : Math.max(1, words.length - 1);
  if (best < need) return { matches: [] };
  const days = windowDays(store.return_window), today = Date.parse(h.washingtonDate(h.now())), seen = new Set(), matches = [];
  for (const { r, score } of scored.filter(s => s.score >= need).sort((a, b) => b.score - a.score || String(b.r.delivered).localeCompare(String(a.r.delivered)))) {
    if (seen.has(r.tsid)) continue;
    seen.add(r.tsid);
    const age = Math.floor((today - Date.parse(r.delivered)) / DAY);
    matches.push({ tsid: r.tsid, product: r.product, orderNumber: r.order_number, delivered: r.delivered, shippedUnits: r.units, unitCents: r.unit_cents, daysSinceDelivery: age, withinWindow: days == null || age <= days });
    if (matches.length >= 15) break;
  }
  return { matches, windowDays: days };
}

// Per-item reasons feed the product quality report, so each names the actual problem (Dec 21, 2026: no generic "customer return").
// A store's return list (CSV, spreadsheet, pasted text or a manifest PDF's text): find barcodes and match them to the store's deliveries.
// A small number on the same line as a barcode is taken as its quantity; the buyer checks every row before submitting.
export async function readList(h, env, store, text) {
  if (!store) h.fail('Choose your store from the list first.');
  const found = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const codes = [...line.matchAll(/\d[\d-]{8,30}\d/g)].map(m => m[0].replace(/\D/g, '')).filter(d => d.length >= 10 && d.length <= 24);
    for (const tsid of codes) {
      const rest = line.replace(/\d[\d-]{8,30}\d/g, ' ');
      const nums = [...rest.matchAll(/(?:^|[\s,;|])(\d{1,4})(?=$|[\s,;|])/g)].map(m => Number(m[1])).filter(n => n > 0 && n < 10000);
      if (!found.has(tsid)) found.set(tsid, nums.length === 1 ? nums[0] : null);
    }
    if (found.size >= 60) break;
  }
  if (!found.size) h.fail('We couldn’t find any barcodes in that list. Barcodes are the long numbers on each package label.');
  const lines = [], missing = [];
  for (const [tsid, qty] of [...found].slice(0, 50)) {
    const r = await lookup(h, env, store, tsid);
    if (r.found) lines.push({ ...r, qty: Math.max(1, Math.min(qty || 1, r.shippedUnits || 9999)), qtyGuessed: !qty });
    else missing.push(tsid);
  }
  return { lines, missing };
}

export const ISSUES = ['Won’t fire', 'Leaking or clogged', 'Burnt or harsh taste', 'Battery or charging', 'Freshness or quality', 'Damaged packaging or label', 'User error', 'Uncertain', 'Other'];
export const MIXED_ISSUE = 'Multiple reasons (see items)';

// One reason for the whole return: the shared per-item reason, or a mixed label.
export function claimIssue(lines) {
  const set = [...new Set((lines || []).map(l => l.issue).filter(Boolean))];
  return set.length === 1 ? set[0] : set.length ? MIXED_ISSUE : '';
}

export async function priceLines(h, env, store, lines) {
  if (!Array.isArray(lines) || lines.length > 50) h.fail('Add up to 50 items per return.');
  const priced = [];
  for (const l of lines) {
    const qty = Number(l.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 9999) h.fail('Enter a whole-number quantity for each item.');
    const found = await lookup(h, env, store, l.tsid);
    const units = found.found ? Math.min(qty, found.shippedUnits || qty) : qty;
    const issue = h.clean(l.issue, 80) || null;
    if (issue && !ISSUES.includes(issue)) h.fail('Choose what went wrong for each item.');
    // A late item counts as $0 (Marcus, Dec 26, 2026). It stays on the return but never changes the amount or the process.
    const valueCents = found.found ? found.unitCents * units : null;
    priced.push({ ...found, qty, valueCents, lineCents: found.found && !found.withinWindow ? 0 : valueCents, issue, note: h.clean(l.note, 500) || null });
  }
  const matched = priced.every(l => l.found), payable = priced.filter(l => l.found && l.withinWindow);
  return { lines: priced, matched, totalCents: matched ? priced.reduce((n, l) => n + l.lineCents, 0) : null,
    earliestDelivery: (payable.length ? payable : priced.filter(l => l.found)).map(l => l.delivered).sort()[0] || null };
}

// ---------- Rep requests ----------

const repFallback = env => (env.RETURNS_MODE === 'preview' ? 'lead@demo.example' : env.REP_FALLBACK_EMAIL || 'marcus@sungrown.com');

export async function createRepRequest(h, env, req, body) {
  if (env.RETURNS_MODE !== 'preview' && env.INTAKE_ENABLED !== 'true') h.fail('Requests open when the returns portal launches. Please contact your rep directly.', 503);
  await h.limit(req, env, 'rep-request', 10);
  const kind = h.clean(body.kind, 40), contact = h.clean(body.name, 120), mail = h.email(body.email), note = h.clean(body.note, 1000), key = h.clean(body.idempotency, 100);
  if (!REQUEST_KINDS[kind] || !contact || !/^\S+@\S+\.\S+$/.test(mail) || key.length < 16) h.fail('Choose your store and enter your name and work email.');
  const support = SUPPORT_KINDS.includes(kind), orderNumber = h.clean(body.orderNumber, 40);
  if ((kind === 'discuss' || support) && !note) h.fail(support ? 'Tell us what’s going on.' : 'Tell us what you’d like to discuss.');
  if (env.RETURNS_MODE === 'preview' && !mail.endsWith('.example')) h.fail('Preview only: use a fictional email ending in .example.');
  const store = await storeByKey(h, env, body.storeKey);
  const storeName = store?.name || h.clean(body.store, 140);
  if (!storeName) h.fail('Choose your store.');
  const idem = await h.hash(mail + '|' + key);
  const existing = await h.q(env, 'SELECT id FROM rep_requests WHERE idempotency=?', idem).first();
  const done = support ? 'Thanks. We’ve got it and will follow up by email.' : 'Thanks. Your rep will reach out.';
  if (existing) return { message: done };
  const repEmails = await config(h, env, 'rep_emails');
  const repMail = env.RETURNS_MODE === 'preview' ? 'rep@demo.example' : store?.rep && repEmails[store.rep];
  const supportMail = env.RETURNS_MODE === 'preview' ? 'support@demo.example' : repFallback(env);
  // Support issues go to the support inbox and copy the rep; rep conversations go to the rep.
  const recipients = support ? [...new Set([supportMail, repMail].filter(Boolean))] : [repMail || repFallback(env)];
  const recipient = recipients.join(', ');
  const id = h.uid(), created = h.now();
  const data = { kind, storeKey: store?.key || null, store: storeName, rep: store?.rep || null, currentWindow: store?.return_window || null, contact, email: mail, note, orderNumber: orderNumber || null, status: 'New', created, recipient, history: [] };
  await h.q(env, 'INSERT OR IGNORE INTO rep_requests(id,idempotency,data) VALUES(?,?,?)', id, idem, JSON.stringify(data)).run();
  const origin = new URL(req.url).origin;
  const text = `${REQUEST_KINDS[kind]}\n\nStore: ${storeName}\n${orderNumber ? `Order: ${orderNumber}\n` : ''}Contact: ${contact} <${mail}>\nAssigned rep: ${store?.rep || 'None on file'}\n${kind === 'discuss' || kind === 'extended_window' ? `Current return window: ${store?.return_window || '90'} days\n` : ''}\n${note || '(No note)'}\n\nReply to the buyer directly, then update the ticket: ${origin}/support/team/`;
  for (const [n, to] of recipients.entries()) {
  const eventKey = 'rep-request-' + id + (n ? '-' + n : '');
  await h.q(env, 'INSERT OR IGNORE INTO outbox(id,claim_id,event_key,recipient,payload) VALUES(?,?,?,?,?)', h.uid(), 'rep-request:' + id, eventKey, to,
    JSON.stringify({ subject: `${storeName}${orderNumber ? ' · order ' + orderNumber : ''} · ${REQUEST_KINDS[kind]}`, text, link: `${origin}/support/team/`,
      html: `<h2>${h.html(REQUEST_KINDS[kind])}</h2><p><b>Store:</b> ${h.html(storeName)}<br>${orderNumber ? `<b>Order:</b> ${h.html(orderNumber)}<br>` : ''}<b>Contact:</b> ${h.html(contact)} &lt;${h.html(mail)}&gt;<br><b>Assigned rep:</b> ${h.html(store?.rep || 'None on file')}</p><p>${h.html(note || '(No note)')}</p><p><a href="${origin}/support/team/">Open the Customer Service board</a></p>` })).run();
  const mailRow = await h.q(env, 'SELECT id FROM outbox WHERE event_key=?', eventKey).first();
  await h.deliver(env, mailRow.id);
  }
  return { message: done };
}

export async function listRepRequests(h, env) {
  const { results } = await h.q(env, 'SELECT * FROM rep_requests ORDER BY seq DESC LIMIT 300').all();
  const { results: mails } = await h.q(env, "SELECT claim_id, state, error FROM outbox WHERE claim_id LIKE 'rep-request:%'").all();
  const mailState = Object.fromEntries(mails.map(m => [m.claim_id.slice(12), m]));
  return results.map(r => ({ id: r.id, ref: 'RQ-' + (1000 + r.seq), version: r.version, ...JSON.parse(r.data), email_state: mailState[r.id]?.state || null }));
}

export async function updateRepRequest(h, env, id, body, s) {
  const r = await h.q(env, 'SELECT * FROM rep_requests WHERE id=?', id).first();
  if (!r) h.fail('Request not found.', 404);
  if (body.version !== r.version) h.fail('Someone else updated this request. Refresh and try again.', 409);
  const data = JSON.parse(r.data), action = h.clean(body.action, 20), note = h.clean(body.note, 1000);
  const roles = h.rolesOf(s);
  if (action === 'contacted') data.status = 'Contacted';
  else if (action === 'approve' || action === 'decline') {
    if (!['discuss', 'extended_window'].includes(data.kind)) h.fail('Only return-window requests need a decision.');
    if (!roles.includes('lead')) h.fail('The Sales Director (leadership role) decides return-window requests.', 403);
    if (action === 'approve') {
      if (!data.storeKey) h.fail('This request is not linked to a store on the list. Add the store in 5RD first.');
      await h.q(env, "UPDATE stores SET return_window='180' WHERE key=? AND return_window IN ('90')", data.storeKey).run();
      const overrides = await config(h, env, 'window_overrides');
      overrides[data.storeKey] = '180';
      await saveConfig(h, env, 'window_overrides', overrides);
    }
    data.status = action === 'approve' ? '180 days approved' : 'Kept at 90 days';
  } else h.fail('Unknown action.');
  data.history = [...(data.history || []), { at: h.now(), by: s.email, action, note }];
  const result = await h.q(env, 'UPDATE rep_requests SET data=?,version=version+1 WHERE id=? AND version=?', JSON.stringify(data), id, r.version).run();
  if (!result.meta.changes) h.fail('Someone else updated this request. Refresh and try again.', 409);
  return { ok: true };
}

// ---------- Large returns: leadership approval with the rep in the conversation ----------

export async function notifyLargeReturn(h, env, req, c, p) {
  if (c.path !== 'large') return;
  const limit = p.approvalLimit || 150000;
  const repEmails = await config(h, env, 'rep_emails');
  const lead = repFallback(env);
  const rep = env.RETURNS_MODE === 'preview' ? 'rep@demo.example' : (c.rep && repEmails[c.rep]) || null;
  const origin = new URL(req.url).origin, link = `${origin}/support/team/#return/${c.id}`;
  const amount = '$' + ((c.relatedTotal ?? c.requestedCents ?? 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
  const subject = `${c.store} · ${c.ref} · ${amount} return needs leadership approval`;
  const text = `${c.store} submitted ${c.ref}: ${amount} (over the $${(limit / 100).toLocaleString('en-US')} approval line, counting this store's last 30 days).\n\nLeadership approves this one, with the store's rep in the conversation before the buyer hears a decision.\nRep: ${c.rep || 'none on file'}\nBuyer: ${c.email}\n\nItems:\n${c.product}\n\nOpen it: ${link}`;
  const html = `<p><b>${h.html(c.store)}</b> submitted <b>${h.html(c.ref)}</b>: <b>${h.html(amount)}</b>, over the $${(limit / 100).toLocaleString('en-US')} approval line (this store's last 30 days).</p><p>Leadership approves this one, with the store's rep in the conversation before the buyer hears a decision.<br>Rep: ${h.html(c.rep || 'none on file')} · Buyer: ${h.html(c.email)}</p><pre style="white-space:pre-wrap">${h.html(c.product)}</pre><p><a href="${link}">Open the return</a></p>`;
  const recipients = [...new Set([rep, lead].filter(Boolean))];
  for (const to of recipients) {
    const key = `large-${c.id}-${to}`;
    await h.q(env, 'INSERT OR IGNORE INTO outbox(id,claim_id,event_key,recipient,payload) VALUES(?,?,?,?,?)', h.uid(), 'large-return:' + c.id, key, to, JSON.stringify({ subject, text, html, link })).run();
    const m = await h.q(env, 'SELECT id,state FROM outbox WHERE event_key=?', key).first();
    if (m.state === 'pending') await h.deliver(env, m.id);
  }
}

// ---------- Payments ledger (checks and credits) ----------

// Every approved return from the moment payment is requested until the check is sent or the credit is used.
// Unused credits are due as a check after CREDIT_CHECK_DAYS (leadership rule, Dec 2026).
export const CREDIT_CHECK_DAYS = 90;
export function ledgerFrom(claims, today = new Date().toISOString().slice(0, 10)) {
  const age = d => d ? Math.max(0, Math.floor((Date.parse(today) - Date.parse(d)) / DAY)) : null;
  const plus = (d, n) => d ? new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10) : null;
  return claims
    .filter(c => c.decision === 'approved' && !c.alreadyReimbursed && (c.paymentClockStart || c.paymentMethod || c.creditStatus))
    .map(c => {
      const credit = c.paymentMethod === 'credit' || !!c.creditStatus;
      const method = c.creditStatus === 'converted' ? 'check' : credit ? 'credit' : c.paymentMethod || (c.paymentPreference === 'credit' ? 'credit' : 'check');
      let state;
      if (c.creditStatus === 'applied') state = 'applied';
      else if (c.creditStatus === 'converted' || (c.paymentDate && !credit)) state = 'sent';
      else if (c.creditStatus === 'pending') state = age(c.creditApprovedDate) >= CREDIT_CHECK_DAYS ? 'due' : 'open';
      else state = c.paymentTarget && c.paymentTarget < today ? 'late' : 'requested';
      const done = ['applied', 'sent'].includes(state), overdue = ['due', 'late'].includes(state);
      const requestedOn = c.paymentClockStart || c.creditApprovedDate || null;
      return { id: c.id, ref: c.ref, store: c.store, license: c.license || null, rep: c.rep || null, cents: c.creditCents ?? c.approvedCents, method, state,
        color: done ? 'green' : overdue ? 'red' : 'yellow',
        status: { applied: 'Credit applied', sent: 'Check sent', due: 'Credit unused 90 days · check due', open: 'Credit pending · next order', late: method === 'credit' ? 'Credit pending · past target' : 'Check pending · past target', requested: method === 'credit' ? 'Credit pending' : 'Check pending' }[state],
        lane: c.destructionAuthorizedAt ? 'Destroyed at store' : 'Picked up',
        approvedOn: c.decisionAt ? String(c.decisionAt).slice(0, 10) : null, requestedOn, targetOn: c.paymentTarget || null,
        creditOn: c.creditApprovedDate || null, daysOpen: c.creditStatus === 'pending' ? age(c.creditApprovedDate) : null,
        checkDueOn: c.creditStatus === 'pending' ? plus(c.creditApprovedDate, CREDIT_CHECK_DAYS) : null,
        appliedOrder: c.creditOrder || null, appliedOn: c.creditStatus === 'applied' ? c.paymentDate : null,
        checkNumber: method === 'check' && c.paymentDate ? c.paymentReference || null : null, checkOn: method === 'check' ? c.paymentDate || null : null,
        invoice: c.invoiceNumber || null, recordedBy: c.paymentRecordedBy || null };
    })
    .sort((a, b) => ['red', 'yellow', 'green'].indexOf(a.color) - ['red', 'yellow', 'green'].indexOf(b.color) || String(a.requestedOn || '').localeCompare(String(b.requestedOn || '')));
}
const csvCell = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? '"' + s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""') + '"' : s; };
export function ledgerCsv(rows) {
  const head = ['Return', 'Store', 'License', 'Rep', 'Check or credit', 'Amount', 'Status', 'Lane', 'Approved on', 'Payment requested on', 'Target date', 'Invoice #', 'Check number', 'Check date', 'Credit approved on', 'Applied to order', 'Applied on', 'Check due on (unused credit)', 'Recorded by'];
  const lines = rows.map(r => [r.ref, r.store, r.license, r.rep, r.method === 'credit' ? 'Credit' : 'Check', (Number(r.cents || 0) / 100).toFixed(2), r.status, r.lane, r.approvedOn, r.requestedOn, r.targetOn, r.invoice, r.checkNumber, r.checkOn, r.creditOn, r.appliedOrder, r.appliedOn, r.checkDueOn, r.recordedBy].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\r\n') + '\r\n';
}

// ---------- Fictional preview data ----------

export async function seedCatalog(h, env) {
  await ensureSchema(h, env);
  if ((await h.q(env, 'SELECT COUNT(*) n FROM stores').first()).n) return;
  const today = h.washingtonDate(h.now());
  const daysAgo = n => new Date(Date.parse(today) - n * DAY).toISOString().slice(0, 10);
  const stores = [
    ['900001', 'Cedar Retail · Demo', 'Sam · Sales rep', '90'],
    ['900002', 'Juniper Retail · Demo', 'Sam · Sales rep', '180'],
    ['900003', 'Cascade Retail · Demo', 'Sam · Sales rep', 'always'],
    ['', 'Tamarack Tribal Retail · Demo', '', '90'],
  ];
  for (const [lic, name, rep, w] of stores)
    await h.q(env, 'INSERT OR IGNORE INTO stores(key,license,name,rep,route,segment,parent,return_window,updated) VALUES(?,?,?,?,?,?,?,?,?)', storeKey(lic, name), lic || null, name, rep || null, 'Demo route', '2 - Partner', null, w, 'seed').run();
  const ships = [
    ['9000000000000101', '900001', 'Cedar Retail · Demo', 'Demo Cart · 1g · Sunrise (fictional)', 12, 1200, 20],
    ['9000000000000102', '900001', 'Cedar Retail · Demo', 'Demo All-in-One · 1g · Dusk (fictional)', 10, 1300, 140],
    ['9000000000000201', '900002', 'Juniper Retail · Demo', 'Demo Cart · 1g · Sunrise (fictional)', 20, 1150, 150],
    ['9000000000000301', '900003', 'Cascade Retail · Demo', 'Demo Gummies · 20pk (fictional)', 30, 650, 400],
    ['9000000000000401', '', 'Tamarack Tribal Retail · Demo', 'Demo Cart · 1g · Sunrise (fictional)', 8, 1200, 10],
  ];
  for (const [tsid, lic, client, product, units, unitCents, ago] of ships)
    await h.q(env, 'INSERT OR IGNORE INTO shipments(id,license,client,tsid,order_number,product,units,unit_cents,status,delivered,imported) VALUES(?,?,?,?,?,?,?,?,?,?,?)', 'seed-' + tsid, lic || 'TRIBAL', client, tsid, 'DEMO-' + tsid.slice(-3), product, units, unitCents, 'Accepted', daysAgo(ago), h.now()).run();
}
