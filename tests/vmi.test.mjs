import {test} from 'node:test'; import assert from 'node:assert/strict'; import {DatabaseSync} from 'node:sqlite'; import {readFile} from 'node:fs/promises'; import {deflateSync, inflateSync} from 'node:zlib';
import {handle as returns} from '../returns/core.mjs'; import {handle as vmi, weekOf, proposalEmail} from '../vmi/core.mjs'; import {adapter} from '../returns/dev.mjs';
import {parsePO, parsePOStrings, splitProduct, matchRecommendation} from '../vmi/po.mjs'; import {buildMessage} from '../vmi/mail.mjs';
// Fictional stores, buyers and POs only. Real VMI data lives in the private database.

const migrationNames = ['0001_returns.sql', '0002_delivery_receipts.sql', '0003_launch_policy_proposal.sql', '0004_confirm_monthly_cap_and_manual_exceptions.sql', '0005_catalog_trust_credits.sql', '0008_vmi.sql', '0010_vmi_contacts.sql', '0011_vmi_groups.sql', '0014_vmi_links.sql'];
const migrations = await Promise.all(migrationNames.map(n => readFile(new URL('../migrations/' + n, import.meta.url), 'utf8')));
function setup(extra = {}) {
  const db = new DatabaseSync(':memory:'); for (const m of migrations) db.exec(m);
  const env = {RETURNS_MODE: 'preview', RETURNS_DB: adapter(db), ...extra};
  const call = (fn, base) => async (path, body, auth, headers = {}) => { const r = await fn(new Request(`https://preview.example/api/${base}/` + path, {method: body === undefined ? 'GET' : 'POST', headers: {origin: 'https://preview.example', ...(body !== undefined ? {'content-type': 'application/json'} : {}), ...(auth ? {cookie: auth.cookie, 'x-csrf-token': auth.csrf} : {}), ...headers}, body: body === undefined ? undefined : JSON.stringify(body)}), env); const ct = r.headers.get('content-type') || ''; return {status: r.status, body: ct.includes('json') ? await r.json() : await r.arrayBuffer(), headers: r.headers}; };
  const t = {db, env, returns: call(returns, 'returns'), vmi: call(vmi, 'vmi')};
  t.login = async role => { const r = await t.returns('demo-login', {email: role + '@demo.example'}); assert.equal(r.status, 200); return {cookie: r.headers.get('set-cookie').split(';')[0], csrf: r.body.staff.csrf}; };
  return t;
}

// A fictional Cultivera-style PO, written the way Cultivera writes it: Tj strings in a Flate stream.
function fakePO(lines, {orderNo = '90001', store = 'Fictional Store - North', discount = 0} = {}) {
  const tokens = ['PURCHASE ORDER', 'Created By:', 'December 07, 2026', ' ' + orderNo, 'Order #:', 'Order Date:', 'Fictional Specialist', 'Edgemont Group, dba Sungrown', 'License: 000000', store, 'License #:', '000001', 'Est. Delivery Date :', 'Wednesday, December 16,', '2026', 'Product', 'Line Total', 'Unit Price', 'Units'];
  let sub = 0;
  lines.forEach(([name, units, unit, list], i) => { const total = units * unit; sub += units * (list || unit); tokens.push(String(i + 1), ...name.split('|'), ...(list ? [`$${(units * list).toFixed(2)}`, `$${total.toFixed(2)}`, `$${unit.toFixed(2)}`, `$${list.toFixed(2)}`] : [`$${total.toFixed(2)}`, `$${unit.toFixed(2)}`]), ` ${units.toFixed(2)}`); });
  const total = lines.reduce((a, [, u, p]) => a + u * p, 0);
  tokens.push(`$${sub.toLocaleString('en-US', {minimumFractionDigits: 2})}`, 'Sub Total:', 'Total Discount:', `($${(sub - total).toFixed(2)})`, 'Order Total:', `$${total.toLocaleString('en-US', {minimumFractionDigits: 2})}`, 'Page 1 of 1');
  const content = 'BT\n' + tokens.map(s => '(' + s.replace(/([()\\])/g, '\\$1') + ') Tj').join('\n') + '\nET';
  const z = deflateSync(Buffer.from(content, 'latin1'));
  return Buffer.concat([Buffer.from(`%PDF-1.7\n1 0 obj\n<</Length ${z.length}/Filter/FlateDecode>>\nstream\n`, 'latin1'), z, Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')]);
}
const LINES = [['Full Spec - Cadet - Cartridge - 1g - (H) Fictional|Kush', 20, 7.5], ['Full Spec - Elite - Cartridge - 1g - (I) Pretend|Punch', 10, 11, 12], ['Drops - Rosin Gummies - 20 Pack - Edible - 100mg - (Chill) Make Believe (DOH)', 5, 7]];

test('reads a Cultivera-style PO PDF: lines, discounts and totals', async () => {
  const po = await parsePO(new Uint8Array(fakePO(LINES)));
  assert.equal(po.orderNo, '90001'); assert.equal(po.store, 'Fictional Store - North'); assert.equal(po.lines.length, 3);
  assert.deepEqual(po.lines.map(l => [l.units, l.unit, l.total]), [[20, 7.5, 150], [10, 11, 110], [5, 7, 35]]);
  assert.equal(po.lines[1].listUnit, 12); assert.equal(po.lines[0].product, 'Full Spec - Cadet - Cartridge - 1g - (H) Fictional Kush');
  assert.equal(po.total, 295); assert.equal(po.discount, 10); assert.equal(po.units, 35);
  assert.equal(splitProduct(po.lines[0].product).strain, 'Fictional Kush');
  await assert.rejects(parsePO(new TextEncoder().encode('not a pdf')), /not a PDF/);
  assert.throws(() => parsePOStrings(['Hello']), /not a Cultivera purchase order/);
});

test('matches recommendation lines to PO lines by product words', () => {
  const rec = [{product: 'Full Spec - Cadet Cart - Fictional Kush 1g', rec: 20}, {product: 'Full Spec - Elite Cart - Pretend Punch 1g', rec: 5}];
  assert.equal(matchRecommendation('Full Spec - Cadet - Cartridge - 1g - (H) Fictional Kush', rec).rec, 20);
  assert.equal(matchRecommendation('Drops - Rosin Gummies - Cherry', rec), null);
});

test('proposal email states the deadline, link and summary; MIME carries Cc, Reply-To and the PO', () => {
  const o = {store: 'Fictional Store', week: '2026-12-14', buyerName: 'Pat Buyer', po: {orderNo: '90001', lines: [], units: 35, total: 295, discount: 10}};
  const m = proposalEmail(o, 'https://www.sungrown.com/vmi/order/#abc', 'Jordan');
  assert.match(m.subject, /Fictional Store · #90001 · Week of Dec 14/); assert.match(m.text, /end of day Tuesday, December 15/); assert.match(m.text, /close Thursday, December 17 at 2:00 PM PT/); assert.match(m.html, /vmi\/order\/#abc/); assert.match(m.text, /35 units/);
  const raw = buildMessage({}, {to: ['pat@demo.example'], cc: 'rep@demo.example', subject: m.subject, text: m.text, html: m.html, attachments: [{name: 'po.pdf', base64: 'JVBERg=='}], messageId: 'x'.repeat(32)});
  assert.match(raw, /^Cc: rep@demo\.example$/m); assert.match(raw, /^Reply-To: vmi@sungrown\.com$/m); assert.match(raw, /filename="po\.pdf"/);
});

test('week starts Monday (Pacific)', () => { assert.equal(weekOf('2026-12-17'), '2026-12-14'); assert.equal(weekOf('2026-12-14'), '2026-12-14'); assert.equal(weekOf('2026-12-20'), '2026-12-14'); });

test('full cycle: assign, account, recommendation, PO, send, buyer adjusts and approves, keyed', async () => {
  const t = setup(); const staff = await t.login('vmi'); const week = '2026-12-14';
  assert.equal((await t.vmi('week?w=' + week)).status, 401);
  assert.equal((await t.vmi('account', {store: 'Fictional Store - North', buyerName: 'Pat Buyer', buyers: 'pat@demo.example', cc: 'rep@demo.example', rules: 'Deliveries Mon–Thu'}, staff)).status, 200);
  const add = await t.vmi('assign', {week, rows: [{store: 'Fictional Store - North', specialist: 'vmi@demo.example', specialistName: 'Jordan'}, {store: 'Fictional Store - North'}]}, staff);
  assert.equal(add.body.added, 1);
  let wk = await t.vmi('week?w=' + week, undefined, staff); const id = wk.body.orders[0].id; let upd = wk.body.orders[0].updated;
  assert.deepEqual(wk.body.orders[0].buyers, ['pat@demo.example']);
  assert.equal((await t.vmi(`order/${id}/send`, {}, staff)).status, 400); // no PO yet
  let r = await t.vmi(`order/${id}/recommendation`, {updated: upd, lines: [{product: 'Full Spec - Cadet Cart - Fictional Kush 1g', rec: 20, upd: 1.3, oh: 1}, {product: 'Full Spec - Elite Cart - Pretend Punch 1g', rec: 5, upd: 0.3, oh: 4}, {product: 'Candy Apple', rec: 0, status: 'Fully Stocked'}], asOf: 'Dec 5'}, staff);
  assert.equal(r.status, 200, JSON.stringify(r.body)); upd = r.body.order.updated;
  assert.equal((await t.vmi(`order/${id}/po`, {updated: 'stale', pdf: fakePO(LINES).toString('base64')}, staff)).status, 409);
  r = await t.vmi(`order/${id}/po`, {updated: upd, fileName: 'po.pdf', pdf: fakePO(LINES).toString('base64')}, staff);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.order.status, 'ready'); assert.equal(r.body.order.total, 295); assert.equal(r.body.warning, '');
  assert.equal(r.body.detail.rows[1].rec, 5); assert.equal(r.body.detail.rows[1].units, 10);
  const compose = await t.vmi(`order/${id}/compose`, {}, staff); assert.equal(compose.status, 200); assert.match(compose.body.subject, /Fictional Store - North/); assert.deepEqual(compose.body.cc, ['rep@demo.example']);
  r = await t.vmi(`order/${id}/send`, {}, staff); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.emailed, false);
  const link = r.body.link.split('#')[1]; assert.match(link, /^[a-f0-9]{48}$/);
  assert.equal((await t.vmi(`order/${id}/send`, {}, staff)).status, 409);
  const B = (p, b) => t.vmi(p, b, null, {'x-vmi-link': link});
  assert.equal((await t.vmi('buyer', undefined, null, {'x-vmi-link': 'f'.repeat(48)})).status, 404);
  let bo = await B('buyer'); assert.equal(bo.status, 200); assert.equal(bo.body.order.rows.length, 3); assert.equal(bo.body.order.rows[0].rec, 20); assert.match(bo.body.order.deadline, /Tuesday, December 15/); assert.equal(bo.body.order.lateAfter, '2026-12-15');
  assert.equal((await t.vmi('week?w=' + week, undefined, staff)).body.orders[0].status, 'viewed');
  const pdf = await B('buyer/po'); assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  bo = await B('buyer/decide', {decisions: {0: {dec: 'ok'}, 1: {dec: 'adj', adj: 5, note: 'Plan is 5'}, 2: {dec: 'rm', note: 'Overstocked'}}});
  assert.equal(bo.status, 200); assert.equal(bo.body.order.rows[1].adj, 5);
  bo = await B('buyer/comment', {text: 'Thanks!', name: 'Pat'}); assert.equal(bo.body.order.comments.at(-1).text, 'Thanks!');
  assert.equal((await B('buyer/approve', {future: true})).status, 400, 'a buyer has to sign');
  assert.equal((await B('buyer/approve', {future: true, signature: {name: 'Pat', agree: true}})).status, 400, 'full name');
  assert.equal((await B('buyer/approve', {future: true, signature: {name: 'Pat Fictional', agree: false}})).status, 400, 'must confirm authority');
  bo = await B('buyer/approve', {future: true, signature: {name: 'Pat Fictional', agree: true}}); assert.equal(bo.status, 200); assert.equal(bo.body.order.approval.as, 'With edits');
  assert.deepEqual(Object.keys(bo.body.order.approval.signature), ['name', 'at'], 'the buyer sees their signature, not the audit details');
  assert.equal((await B('buyer/approve', {})).status, 409);
  wk = await t.vmi('week?w=' + week, undefined, staff); const o = wk.body.orders[0];
  assert.equal(o.status, 'approved'); assert.equal(o.changes, 2); assert.equal(o.keyed, null); assert.equal(o.approval.total, 150 + 55);
  r = await t.vmi(`order/${id}/keyed`, {updated: o.updated}, staff); assert.equal(r.status, 200); assert.ok(r.body.order.keyed);
});

test('approve all closes automatically; reminders reach only open orders; skip needs a reason', async () => {
  const t = setup(); const staff = await t.login('vmi'); const week = '2026-12-14';
  for (const s of ['Alpha Fictional', 'Beta Fictional', 'Gamma Fictional']) await t.vmi('account', {store: s, buyers: s.split(' ')[0].toLowerCase() + '@demo.example'}, staff);
  await t.vmi('assign', {week, rows: ['Alpha Fictional', 'Beta Fictional', 'Gamma Fictional'].map(store => ({store}))}, staff);
  const links = {};
  for (const o of (await t.vmi('week?w=' + week, undefined, staff)).body.orders) {
    let r = await t.vmi(`order/${o.id}/po`, {updated: o.updated, pdf: fakePO(LINES, {store: o.store}).toString('base64')}, staff); assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await t.vmi(`order/${o.id}/send`, {}, staff); links[o.store] = r.body.link.split('#')[1];
  }
  const A = (s, p, b) => t.vmi(p, b, null, {'x-vmi-link': links[s]});
  let r = await A('Alpha Fictional', 'buyer/approve', {signature: {name: 'Robin Fictional', agree: true}}); assert.equal(r.body.order.approval.as, 'As-is');
  assert.equal((await A('Beta Fictional', 'buyer/skip', {reason: ''})).status, 400);
  r = await A('Beta Fictional', 'buyer/skip', {reason: 'Holiday week'}); assert.equal(r.body.order.skip.reason, 'Other: Holiday week');
  const wk = (await t.vmi('week?w=' + week, undefined, staff)).body.orders;
  assert.ok(wk.find(o => o.store === 'Alpha Fictional').keyed, 'as-is approval needs no keying');
  const pre = await t.vmi('reminders', {kind: 'wed', week, preview: true}, staff);
  assert.equal(pre.status, 200); assert.deepEqual(pre.body.stores.map(s => s.store), ['Gamma Fictional']); assert.match(pre.body.sample.subject, /^Friendly reminder:/);
  r = await t.vmi('reminders', {kind: 'wed', week}, staff); assert.deepEqual(r.body.sent, ['Gamma Fictional']);
  assert.equal((await t.vmi('reminders', {kind: 'wed', week, preview: true}, staff)).body.count, 0, 'no double Wednesday reminder');
  assert.equal((await A('Gamma Fictional', 'buyer', undefined)).status, 200, 'the link in the proposal still works after a reminder');
  { const o = (await t.vmi('week?w=' + week, undefined, staff)).body.orders.find(x => x.store === 'Gamma Fictional'); const re = await t.vmi(`order/${o.id}/send`, {resend: true}, staff); assert.equal(re.status, 200);
    assert.equal((await A('Gamma Fictional', 'buyer', undefined)).status, 404, 'Resend replaces every earlier link'); assert.equal((await t.vmi('buyer', undefined, null, {'x-vmi-link': re.body.link.split('#')[1]})).status, 200); }
  assert.equal((await t.vmi('reminders', {kind: 'thu', week, preview: true}, staff)).body.count, 1);
});

test('auto-approve accounts close on send; paused accounts are not assigned', async () => {
  const t = setup(); const staff = await t.login('vmi'); const week = '2026-12-14';
  await t.vmi('account', {store: 'Auto Fictional', buyers: 'auto@demo.example', auto: true}, staff);
  await t.vmi('account', {store: 'Paused Fictional', buyers: 'p@demo.example', pauseUntil: '2027-01-05'}, staff);
  const add = await t.vmi('assign', {week, rows: [{store: 'Auto Fictional'}, {store: 'Paused Fictional'}]}, staff); assert.equal(add.body.added, 1);
  const o = (await t.vmi('week?w=' + week, undefined, staff)).body.orders[0];
  await t.vmi(`order/${o.id}/po`, {updated: o.updated, pdf: fakePO(LINES, {store: 'Auto Fictional'}).toString('base64')}, staff);
  const r = await t.vmi(`order/${o.id}/send`, {}, staff); assert.equal(r.body.order.status, 'approved'); assert.ok(r.body.order.keyed);
});

import {parsePlan as planParse, parseMonday as planMonday, csvRows as planCsvRows} from '../vmi/plan.mjs';
const PLAN = `Week,Proposal Monday,Store,Sungrown ID,Account,Store rep,Point rep,Support reps,Lead type,VMI specialist,Lead value,Inventory source,Proposal sent
W50,Mon Dec 7,Pretend Pines - North,WA - 901,Pretend Pines,Sam Fictional,,,Scheduled,Jordan,"$1,400",,FALSE
W50,Mon Dec 7,Make Believe Market,WA - 902,Make Believe,Sam Fictional,,,Recover,Avery,$2500,,FALSE
W51,Mon Dec 14,Pretend Pines - North,WA - 901,Pretend Pines,Sam Fictional,,,Scheduled,Jordan,"$1,300",,FALSE
W49,Mon Nov 30,Old Week Store,WA - 903,Old,Sam,,,Scheduled,Jordan,$900,,FALSE
,Someday,Broken Date Store,WA - 904,Broken,Sam,,,Scheduled,Jordan,$100,,FALSE`;

test('reads the lead engine VMI Plan by header name, including year-less Mondays', () => {
  const today = new Date('2026-12-09T12:00:00Z');
  assert.equal(planMonday('Mon Dec 7', 'W50', today), '2026-12-07');
  assert.equal(planMonday('Mon Jan 4', 'W1', new Date('2026-12-28T12:00:00Z')), '2027-01-04');
  assert.equal(planMonday('2026-12-09', '', today), '2026-12-07');
  assert.equal(planMonday('12/14/2026', '', today), '2026-12-14');
  const {rows, problems} = planParse(planCsvRows(PLAN), today);
  assert.equal(rows.length, 4); assert.equal(problems.length, 1); assert.match(problems[0], /Broken Date Store/);
  assert.deepEqual(rows[0], {week: '2026-12-07', weekLabel: 'W50', store: 'Pretend Pines - North', sungrownId: 'WA - 901', specialist: 'Jordan', leadValue: 1400, rep: 'Sam Fictional', leadType: 'Scheduled'});
  assert.match(planParse([['Store', 'Week']]).problems[0], /Missing columns: Proposal Monday, VMI specialist/);
});

test('imports the plan onto the board once, with specialists and lead values', async () => {
  const t = setup(), auth = await t.login('vmi'), mk = await t.login('marketing');
  const week = weekOf();
  // the sheet isn't connected in this test, so the CSV comes from an upload (or the published link below)
  assert.equal((await t.vmi('plan/preview', {from: '2026-12-07'}, auth)).status, 409);
  const csv = PLAN.replaceAll('Mon Dec 7', week).replaceAll('Mon Dec 14', new Date(Date.parse(week + 'T12:00:00Z') + 7 * 864e5).toISOString().slice(0, 10)).replace('Mon Nov 30', '2000-01-03');
  await t.vmi('assign', {week, rows: [{store: 'Make Believe Market'}]}, auth);
  const pre = await t.vmi('plan/preview', {from: week, csv}, auth); assert.equal(pre.status, 200, JSON.stringify(pre.body));
  assert.equal(pre.body.weeks.length, 2);
  const w1 = pre.body.weeks[0]; assert.equal(w1.stores, 2); assert.equal(w1.new, 1); assert.equal(w1.onBoard, 1); assert.equal(w1.leadValue, 3900);
  assert.deepEqual(w1.bySpecialist.map(s => s.name).sort(), ['Avery', 'Jordan · VMI specialist']); assert.deepEqual(w1.unmatched, ['Avery']);
  assert.equal((await t.vmi('plan/import', {from: week, csv}, mk)).status, 403);
  const imp = await t.vmi('plan/import', {from: week, csv, weeks: [week]}, auth); assert.equal(imp.body.added, 1); assert.equal(imp.body.linked, 1);
  const again = await t.vmi('plan/import', {from: week, csv}, auth); assert.equal(again.body.added, 1, 'only the second week is new'); assert.equal(again.body.linked, 0);
  assert.equal((await t.vmi('plan/import', {from: week, csv}, auth)).body.added, 0, 'importing twice adds nothing');
  const board = (await t.vmi('week?w=' + week, undefined, auth)).body.orders;
  const pines = board.find(o => o.store === 'Pretend Pines - North');
  assert.equal(pines.specialist.email, 'vmi@demo.example'); assert.equal(pines.rep, 'Sam Fictional'); assert.deepEqual([pines.lead.value, pines.lead.type, pines.lead.sungrownId], [1400, 'Scheduled', 'WA - 901']);
  assert.equal(board.find(o => o.store === 'Make Believe Market').lead.value, 2500);
  // the published-CSV link works the same way
  const orig = globalThis.fetch; t.env.VMI_PLAN_CSV_URL = 'https://docs.google.example/pub?output=csv';
  try { globalThis.fetch = async () => new Response(csv); const r = await t.vmi('plan/preview', {from: week}, auth); assert.equal(r.body.source, 'csv-link'); assert.equal(r.body.weeks[0].new, 0); }
  finally { globalThis.fetch = orig; }
});

// The newer Cultivera layout ("crystal-render"): one text block per cell, one glyph per Tj,
// Identity-H font codes that only mean something through the font's ToUnicode map. Fictional data.
function fakePOGlyphs(lines, opts = {}) {
  const src = fakePO(lines, opts).toString('latin1');
  const tokens = [...require_tokens(src)].flatMap(s => s === 'License: 000000' ? ['License:', '000000'] : [s]);
  const code = ch => (ch.charCodeAt(0) + 0x100).toString(16).padStart(4, '0').toUpperCase(); // shifted, so raw codes are meaningless
  const blocks = tokens.map(s => 'BT\n/F6 9 Tf\n1 0 0 -1 10 10 Tm\n' + [...s].map((c, i) => (i ? '5 0 Td ' : '') + `<${code(c)}> Tj`).join('\n') + '\nET');
  const content = deflateSync(Buffer.from('q\n' + blocks.join('\nQ\nq\n') + '\nQ', 'latin1'));
  const cmap = deflateSync(Buffer.from('/CIDInit /ProcSet findresource begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfrange\n<0120> <017E> <0020>\nendbfrange\nendcmap', 'latin1'));
  const parts = [`%PDF-1.4\n1 0 obj\n<</Type /Page\n/Resources <</Font <</F6 6 0 R>>>>\n/Contents 3 0 R>>\nendobj\n`,
    `3 0 obj\n<</Filter /FlateDecode\n/Length ${content.length}>> stream\n`, content, `\nendstream\nendobj\n`,
    `6 0 obj\n<</Type /Font\n/Subtype /Type0\n/BaseFont /AAAAAA+ArialMT\n/Encoding /Identity-H\n/ToUnicode 7 0 R>>\nendobj\n`,
    `7 0 obj\n<</Filter /FlateDecode\n/Length ${cmap.length}>> stream\n`, cmap, `\nendstream\nendobj\n%%EOF\n`];
  return Buffer.concat(parts.map(p => typeof p === 'string' ? Buffer.from(p, 'latin1') : p));
}
function require_tokens(src) {
  const z = src.slice(src.indexOf('stream\n') + 7, src.lastIndexOf('\nendstream'));
  const text = inflateSync(Buffer.from(z, 'latin1')).toString('latin1');
  return [...text.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(m => m[1].replace(/\\([()\\])/g, '$1'));
}

test('reads the newer Cultivera PO layout (glyph codes through ToUnicode)', async () => {
  const po = await parsePO(new Uint8Array(fakePOGlyphs(LINES)));
  assert.equal(po.orderNo, '90001'); assert.equal(po.store, 'Fictional Store - North'); assert.equal(po.lines.length, 3);
  assert.equal(po.lines[0].product, 'Full Spec - Cadet - Cartridge - 1g - (H) Fictional Kush');
  assert.deepEqual([po.lines[1].units, po.lines[1].unit, po.lines[1].listUnit], [10, 11, 12]);
  assert.equal(po.total, 20 * 7.5 + 10 * 11 + 5 * 7);
});

import {parseContactsCsv, matchContact} from '../vmi/contacts.mjs';
const CONTACTS = `Store Name,Email Notes,Response Fields,cc fields,Last Updated
Pretend Pines - All,Robin,"robin@pines.example, buying@pines.example","rep@sungrown.example,,lead@sungrown.example",7-21
Make Belive Market,Casey,casey@market.example,rep@sungrown.example,
No Email Store,Pat,,,`;

test('buyer emails come from the Master Sheet contact tab, matched forgivingly', async () => {
  const {contacts, problems} = parseContactsCsv(CONTACTS);
  assert.equal(contacts.length, 2); assert.match(problems[0], /No Email Store/);
  assert.deepEqual(contacts[0].cc, ['rep@sungrown.example', 'lead@sungrown.example']);
  assert.equal(matchContact('Pretend Pines - North', contacts).how, 'chain');
  assert.equal(matchContact('Make Believe Market', contacts).how, 'close');
  assert.equal(matchContact('Somewhere Else', contacts), null);

  const t = setup(), auth = await t.login('vmi'), week = weekOf();
  await t.vmi('assign', {week, rows: [{store: 'Pretend Pines - North'}, {store: 'Make Believe Market'}]}, auth);
  const sync = await t.vmi('contacts/sync', {csv: CONTACTS}, auth); assert.equal(sync.status, 200, JSON.stringify(sync.body));
  assert.equal(sync.body.count, 2); assert.ok(sync.body.matches.every(m => m.contact));
  const board = (await t.vmi('week?w=' + week, undefined, auth)).body.orders;
  const pines = (await t.vmi('order/' + board.find(o => o.store === 'Pretend Pines - North').id, undefined, auth)).body.order;
  assert.deepEqual(pines.buyers, ['robin@pines.example', 'buying@pines.example']); assert.equal(pines.buyerName, 'Robin'); assert.equal(pines.contact.how, 'chain');
  // a typed address wins and stays
  const edited = await t.vmi(`order/${pines.id}/edit`, {updated: pines.updated, buyers: 'someone@pines.example'}, auth);
  assert.equal(edited.status, 200, JSON.stringify(edited.body)); assert.deepEqual(edited.body.order.buyers, ['someone@pines.example']); assert.equal(edited.body.order.contact, null);
  assert.deepEqual((await t.vmi('order/' + pines.id, undefined, auth)).body.order.buyers, ['someone@pines.example']);
});

test('Send it myself: records the send and hands back the email, Gmail-ready', async () => {
  const t = setup(), auth = await t.login('vmi'), week = weekOf();
  await t.vmi('assign', {week, rows: [{store: 'Pretend Pines - North'}]}, auth);
  await t.vmi('contacts/sync', {csv: CONTACTS}, auth);
  let ready = (await t.vmi('week?w=' + week, undefined, auth)).body.orders[0];
  const up = await t.vmi(`order/${ready.id}/po`, {updated: ready.updated, fileName: 'po.pdf', pdf: fakePO(LINES).toString('base64')}, auth); assert.equal(up.status, 200, JSON.stringify(up.body));
  const r = await t.vmi(`order/${ready.id}/send`, {manual: true}, auth);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.emailed, false);
  assert.equal(r.body.order.status, 'sent'); assert.equal(r.body.order.sent.email, 'sent manually');
  assert.ok(r.body.draft.subject && r.body.draft.html.includes(r.body.link)); assert.deepEqual(r.body.draft.to, ['robin@pines.example', 'buying@pines.example']); assert.equal(r.body.draft.attachment.name, 'po.pdf');
  assert.equal((await t.vmi(`order/${ready.id}/send`, {manual: true}, auth)).status, 409, 'a second send needs resend');
  const again = await t.vmi(`order/${ready.id}/send`, {manual: true, resend: true}, auth); assert.notEqual(again.body.link, r.body.link);
});

test('six stages, cancel reasons, and staff entering the buyer\'s answer on the buyer page', async () => {
  const t = setup(), auth = await t.login('vmi'), mk = await t.login('marketing'), ful = await t.login('fulfillment'), week = weekOf();
  await t.vmi('assign', {week, rows: [{store: 'Stage Store - Fictional'}, {store: 'Cancel Store - Fictional'}]}, auth);
  let [a, c] = (await t.vmi('week?w=' + week, undefined, auth)).body.orders.sort((x, y) => x.store.localeCompare(y.store)).reverse();
  assert.equal(a.stage, 'build');
  a = (await t.vmi(`order/${a.id}/po`, {updated: a.updated, fileName: 'po.pdf', pdf: fakePO(LINES).toString('base64')}, auth)).body.order; assert.equal(a.stage, 'built');
  a = (await t.vmi(`order/${a.id}/send`, {manual: true}, auth)).body.order; assert.equal(a.stage, 'sent');
  // staff opens the buyer page from the board (no link needed) and enters the buyer's edits
  const asStaff = (path, body, who = auth) => t.vmi(path, body, who, {'x-vmi-order': a.id});
  const page = await asStaff('buyer'); assert.equal(page.status, 200); assert.ok(page.body.staff); assert.equal(page.body.order.status, 'sent', 'staff viewing does not count as the buyer opening it');
  assert.equal((await asStaff('buyer', undefined, mk)).status, 403);
  const ap = await asStaff('buyer/approve', {decisions: {0: {dec: 'adj', adj: 12}}}); assert.equal(ap.status, 200, JSON.stringify(ap.body));
  a = (await t.vmi('order/' + a.id, undefined, auth)).body.order; assert.equal(a.stage, 'received'); assert.match(a.approval.by, /for /);
  assert.equal((await t.vmi(`order/${a.id}/confirmed`, {updated: a.updated}, ful)).status, 400, 'input to Cultivera comes first');
  a = (await t.vmi(`order/${a.id}/keyed`, {updated: a.updated}, ful)).body.order; assert.equal(a.stage, 'inputted');
  assert.equal((await t.vmi(`order/${a.id}/confirmed`, {updated: a.updated}, mk)).status, 403);
  a = (await t.vmi(`order/${a.id}/confirmed`, {updated: a.updated}, ful)).body.order; assert.equal(a.stage, 'confirmed');
  // cancelling needs a reason; Other needs a note
  assert.equal((await t.vmi(`order/${c.id}/status`, {updated: c.updated, to: 'cancelled', code: 'other'}, auth)).status, 400);
  assert.equal((await t.vmi(`order/${c.id}/status`, {updated: c.updated, to: 'cancelled', code: 'nonsense'}, auth)).status, 400);
  c = (await t.vmi(`order/${c.id}/status`, {updated: c.updated, to: 'cancelled', code: 'no-budget'}, auth)).body.order;
  assert.equal(c.stage, 'cancelled'); assert.equal(c.skip.code, 'no-budget'); assert.equal(c.skip.reason, 'Buyer does not have current budget');
  c = (await t.vmi(`order/${c.id}/status`, {updated: c.updated, to: 'reopen'}, auth)).body.order; assert.equal(c.stage, 'build');
});

test('one buyer, several locations: send together, one link, approve all', async () => {
  const t = setup(), auth = await t.login('vmi'), week = weekOf();
  const stores = ['Pretend Pines - North', 'Pretend Pines - South', 'Pretend Pines - East', 'Make Believe Market'];
  await t.vmi('assign', {week, rows: stores.map(store => ({store}))}, auth);
  await t.vmi('contacts/sync', {csv: CONTACTS}, auth);
  let board = (await t.vmi('week?w=' + week, undefined, auth)).body.orders;
  for (const s of ['Pretend Pines - North', 'Pretend Pines - South']) { const o = board.find(x => x.store === s); assert.equal((await t.vmi(`order/${o.id}/po`, {updated: o.updated, fileName: s + '.pdf', pdf: fakePO(LINES).toString('base64')}, auth)).status, 200); }
  const gs = (await t.vmi('groups?w=' + week, undefined, auth)).body.groups;
  assert.equal(gs.length, 1, 'Make Believe Market has its own buyer'); assert.equal(gs[0].name, 'Pretend Pines'); assert.equal(gs[0].orders.length, 3);
  const sent = await t.vmi('group/send', {week, key: gs[0].key, manual: true}, auth); assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.sentCount, 2); assert.deepEqual(sent.body.skipped.map(s => s.store), ['Pretend Pines - East']);
  assert.equal(sent.body.draft.attachments.length, 2); assert.ok(sent.body.draft.attachments.every(a => a.name && /^[A-Za-z0-9+/]+=*$/.test(a.base64)), 'each PO comes back as real base64'); assert.deepEqual(sent.body.draft.to, ['robin@pines.example', 'buying@pines.example']);
  assert.match(sent.body.draft.text, /2 locations/);
  assert.equal((await t.vmi('group/send', {week, key: gs[0].key, manual: true}, auth)).status, 409, 'resend needs Resend');
  const tok = sent.body.link.split('#g')[1]; assert.match(tok, /^[a-f0-9]{48}$/);
  const G = (p, b, order) => t.vmi(p, b, null, {'x-vmi-group': tok, ...(order ? {'x-vmi-order': order} : {})});
  const view = await G('buyer/group'); assert.equal(view.status, 200); assert.equal(view.body.locations.length, 2); assert.equal(view.body.name, 'Pretend Pines');
  const north = view.body.locations.find(l => l.store.endsWith('North')), east = board.find(x => x.store.endsWith('East'));
  assert.equal((await G('buyer', undefined, east.id)).status, 404, 'a location outside the link stays closed');
  const page = await G('buyer', undefined, north.id); assert.equal(page.status, 200); assert.equal(page.body.group.count, 2);
  assert.equal((await G('buyer/decide', {decisions: {0: {dec: 'adj', adj: 25}}}, north.id)).status, 200);
  // reminders go out once for the group
  const rem = await t.vmi('reminders', {kind: 'wed', week}, auth); assert.deepEqual(rem.body.sent.sort(), ['Pretend Pines - North', 'Pretend Pines - South']);
  assert.equal((await G('buyer/group')).status, 200, 'the group link in the proposal still works after a reminder');
  // approving everything at once needs a signature
  const ord = (await t.vmi('order/' + north.id, undefined, auth)).body.order; assert.equal(ord.groupId !== null, true);
  const all = (await t.vmi('groups?w=' + week, undefined, auth)).body.groups[0];
  assert.ok(all.orders.find(o => o.id === north.id).groupId);
  const again = await t.vmi('group/send', {week, key: gs[0].key, manual: true, resend: true}, auth); assert.equal(again.status, 200);
  const tok2 = again.body.link.split('#g')[1], G2 = (p, b) => t.vmi(p, b, null, {'x-vmi-group': tok2});
  assert.equal((await G2('buyer/group/approve', {})).status, 400, 'signature required');
  const done = await G2('buyer/group/approve', {signature: {name: 'Robin Fictional', agree: true}}); assert.equal(done.status, 200, JSON.stringify(done.body)); assert.equal(done.body.approved, 2);
  assert.ok(done.body.locations.every(l => l.approval && l.approval.by === 'Robin Fictional'));
  const n2 = (await t.vmi('order/' + north.id, undefined, auth)).body.order;
  assert.equal(n2.approval.as, 'With edits', 'the saved adjustment was kept'); assert.ok(n2.approval.signature.fingerprint);
  assert.equal((await G2('buyer/group/approve', {signature: {name: 'Robin Fictional', agree: true}})).status, 409);
});

test('specialist picker and reassigning a store', async () => {
  const t = setup(), auth = await t.login('vmi'), lead = await t.login('lead'), week = weekOf();
  await t.vmi('plan/import', {from: week, csv: `Week,Proposal Monday,Store,VMI specialist,Lead value\nW1,${week},Plan Store - Fictional,Avery,$100`}, auth);
  const ppl = (await t.vmi('people', undefined, auth)).body.specialists;
  assert.ok(ppl.some(p => p.email === 'vmi@demo.example')); assert.ok(ppl.some(p => p.email === 'lead@demo.example'));
  assert.ok(ppl.some(p => p.name === 'Avery' && p.nameOnly && p.email === ''), 'lead-engine names not on the Users page are offered by name');
  await t.vmi('assign', {week, rows: [{store: 'Manual Store - Fictional', specialist: '', specialistName: 'Avery'}]}, lead);
  let o = (await t.vmi('week?w=' + week, undefined, auth)).body.orders.find(x => x.store === 'Manual Store - Fictional');
  assert.deepEqual(o.specialist, {email: '', name: 'Avery'}, 'a name-only pick is kept, not swapped for whoever added it');
  const r = await t.vmi(`order/${o.id}/edit`, {updated: o.updated, specialist: 'vmi@demo.example', specialistName: 'Jordan · VMI specialist'}, lead);
  assert.equal(r.status, 200); assert.equal(r.body.order.specialist.email, 'vmi@demo.example');
  assert.ok(r.body.detail.events.some(e => /Reassigned from Avery to Jordan/.test(e.text)));
});

test('the Board explains when buyer emails are missing', async () => {
  const t = setup(), auth = await t.login('vmi'), week = weekOf();
  await t.vmi('assign', {week, rows: [{store: 'No Email A - Fictional'}, {store: 'No Email B - Fictional'}]}, auth);
  const r = (await t.vmi('groups?w=' + week, undefined, auth)).body;
  assert.equal(r.groups.length, 0); assert.equal(r.orders, 2); assert.equal(r.noEmail, 2);
});

test('Included Stores in the contact tab beats name guessing', async () => {
  const csv = `Store Name,Included Stores,Email Notes,Response Fields,cc fields\nHappy Crop Shoppe,The Happy Crop Shoppe - Cashmere; The Happy Crop Shoppe - Wenatchee,Lee,lee@crop.example,\nFloyd's - All,Floyd's - Burlington; Dank's Warehouse - Tacoma,Sam,sam@floyds.example,`;
  const {contacts} = parseContactsCsv(csv);
  assert.deepEqual(contacts[0].includes, ['The Happy Crop Shoppe - Cashmere', 'The Happy Crop Shoppe - Wenatchee']);
  assert.equal(matchContact('The Happy Crop Shoppe - Wenatchee', contacts).name, 'Happy Crop Shoppe');
  assert.equal(matchContact("Dank's Warehouse - Tacoma", contacts).how, 'listed');
});

test('clear a PO, and finalize a week so nobody works it by accident', async () => {
  const t = setup(), auth = await t.login('vmi'), lead = await t.login('lead'), week = weekOf();
  await t.vmi('assign', {week, rows: [{store: 'Test Upload - Fictional'}, {store: 'Waiting - Fictional'}]}, auth);
  let [a, w] = (await t.vmi('week?w=' + week, undefined, auth)).body.orders.sort((x, y) => x.store.localeCompare(y.store));
  a = (await t.vmi(`order/${a.id}/po`, {updated: a.updated, fileName: 'dummy.pdf', pdf: fakePO(LINES).toString('base64')}, auth)).body.order; assert.equal(a.stage, 'built');
  a = (await t.vmi(`order/${a.id}/clearpo`, {updated: a.updated}, auth)).body.order; assert.equal(a.stage, 'build'); assert.equal(a.po, null);
  assert.equal((await t.vmi(`order/${a.id}/clearpo`, {updated: a.updated}, auth)).status, 400);
  w = (await t.vmi(`order/${w.id}/po`, {updated: w.updated, fileName: 'po.pdf', pdf: fakePO(LINES).toString('base64')}, auth)).body.order;
  const sent = await t.vmi(`order/${w.id}/send`, {manual: true}, auth); const tok = sent.body.link.split('#')[1];
  // finalize: unanswered orders cancelled, then everything is read-only
  const fin = await t.vmi('week/finalize', {week, cancelUnanswered: true}, auth); assert.equal(fin.status, 200); assert.equal(fin.body.final.cancelled, 1);
  assert.ok((await t.vmi('week?w=' + week, undefined, auth)).body.final);
  assert.equal((await t.vmi('assign', {week, rows: [{store: 'Late Add - Fictional'}]}, auth)).status, 409);
  a = (await t.vmi('order/' + a.id, undefined, auth)).body.order;
  assert.equal((await t.vmi(`order/${a.id}/edit`, {updated: a.updated, note: 'x'}, auth)).status, 409);
  assert.equal((await t.vmi(`order/${a.id}/comment`, {text: 'Still fine to comment'}, auth)).status, 200);
  assert.equal((await t.vmi('buyer/comment', {text: 'hi'}, null, {'x-vmi-link': tok})).status, 409, 'buyers can no longer change a finalized week');
  assert.equal((await t.vmi('week/reopen', {week}, auth)).status, 403, 'specialists cannot reopen');
  assert.equal((await t.vmi('week/reopen', {week}, lead)).status, 200);
  assert.equal((await t.vmi(`order/${a.id}/edit`, {updated: a.updated, note: 'x'}, auth)).status, 200);
});

test('cancelled orders with a Cultivera PO wait to be cancelled in Cultivera', async () => {
  const t = setup(), auth = await t.login('vmi'), ful = await t.login('fulfillment'), mk = await t.login('marketing'), week = weekOf();
  await t.vmi('assign', {week, rows: [{store: 'Built Then Cancelled - Fictional'}, {store: 'Never Built - Fictional'}]}, auth);
  let [b, n] = (await t.vmi('week?w=' + week, undefined, auth)).body.orders.sort((x, y) => x.store.localeCompare(y.store));
  b = (await t.vmi(`order/${b.id}/po`, {updated: b.updated, fileName: 'po.pdf', pdf: fakePO(LINES).toString('base64')}, auth)).body.order;
  b = (await t.vmi(`order/${b.id}/status`, {updated: b.updated, to: 'cancelled', code: 'no-budget'}, auth)).body.order;
  n = (await t.vmi(`order/${n.id}/status`, {updated: n.updated, to: 'cancelled', code: 'no-need'}, auth)).body.order;
  let list = (await t.vmi('cultivera/cancels', undefined, auth)).body.orders;
  assert.deepEqual(list.map(o => o.store), ['Built Then Cancelled - Fictional'], 'only orders that reached Cultivera');
  assert.equal((await t.vmi(`order/${n.id}/cultcancel`, {updated: n.updated}, auth)).status, 400);
  assert.equal((await t.vmi(`order/${b.id}/cultcancel`, {updated: b.updated}, mk)).status, 403);
  await t.vmi('week/finalize', {week}, auth);
  const r = await t.vmi(`order/${b.id}/cultcancel`, {updated: b.updated}, ful); assert.equal(r.status, 200, 'works after the week is finalized, by fulfillment too');
  assert.ok(r.body.order.cultCancelled);
  assert.equal((await t.vmi('cultivera/cancels', undefined, auth)).body.orders.length, 0);
});

test('a store that changes its mind after a Cultivera cancel', async () => {
  const t = setup(), auth = await t.login('vmi'), week = weekOf();
  await t.vmi('assign', {week, rows: [{store: 'Changed Mind - Fictional'}]}, auth);
  let o = (await t.vmi('week?w=' + week, undefined, auth)).body.orders[0];
  o = (await t.vmi(`order/${o.id}/po`, {updated: o.updated, fileName: 'po.pdf', pdf: fakePO(LINES).toString('base64')}, auth)).body.order;
  await t.vmi(`order/${o.id}/send`, {manual: true}, auth);
  o = (await t.vmi('order/' + o.id, undefined, auth)).body.order;
  o = (await t.vmi(`order/${o.id}/status`, {updated: o.updated, to: 'cancelled', code: 'no-response'}, auth)).body.order;
  o = (await t.vmi(`order/${o.id}/cultcancel`, {updated: o.updated}, auth)).body.order;
  o = (await t.vmi(`order/${o.id}/status`, {updated: o.updated, to: 'reopen'}, auth)).body.order;
  assert.equal(o.stage, 'sent'); assert.equal(o.cultCancelled, null); assert.ok(o.reinstate, 'the team is told to reinstate it in Cultivera');
  o = (await t.vmi(`order/${o.id}/reinstated`, {updated: o.updated}, auth)).body.order; assert.equal(o.reinstate, null);
});

test('email test mode sends only to the test address and never to a store', async () => {
  const {mailMode, applyTestMode, buildMessage} = await import('../vmi/mail.mjs');
  const live = {RETURNS_MODE: 'live'};
  assert.equal(mailMode(live), 'off', 'off until an Admin chooses');
  assert.equal(mailMode({...live, VMI_EMAIL_ENABLED: 'true'}), 'live', 'the old Cloudflare switch still works');
  assert.equal(mailMode({...live, VMI_MAIL_STATE: {mode: 'test'}}), 'test');
  assert.equal(mailMode({...live, VMI_EMAIL_ENABLED: 'false', VMI_MAIL_STATE: {mode: 'live'}}), 'off', 'the Cloudflare off switch wins');
  assert.equal(mailMode({RETURNS_MODE: 'preview', VMI_MAIL_STATE: {mode: 'live'}}), 'off', 'preview never emails');
  const env = {...live, VMI_MAIL_STATE: {mode: 'test', testTo: 'marcus@sungrown.com'}};
  const m = applyTestMode(env, {to: ['buyer@store.example'], cc: ['rep@sungrown.com'], subject: 'Proposal', text: 'Hi', html: '<p>Hi</p>', messageId: 'a'.repeat(32)});
  assert.deepEqual(m.to, ['marcus@sungrown.com']); assert.deepEqual(m.cc, []); assert.match(m.subject, /^\[TEST\] /);
  assert.match(m.text, /buyer@store\.example; Cc rep@sungrown\.com/); assert.match(m.html, /TEST MODE/);
  const raw = buildMessage(env, m);
  assert.ok(!/buyer@store\.example/.test(raw.split('\r\n\r\n')[0]), 'the store is not in any header');
  assert.throws(() => applyTestMode({...live, VMI_MAIL_STATE: {mode: 'test'}}, m), /test address/);
  assert.equal(applyTestMode({...live, VMI_MAIL_STATE: {mode: 'live'}}, {to: ['b@x.com']}).to[0], 'b@x.com');
});
