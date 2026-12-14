// Reads a Cultivera "PURCHASE ORDER" PDF into structured lines.
// Cultivera writes plain text with Tj/TJ operators inside Flate-compressed content
// streams, so no PDF library is needed. Runs in Cloudflare Workers, Node 22+ and browsers.

const MONEY = /^\(?\$[\d,]+\.\d{2}\)?$/;
const NUM = /^\d+(?:\.\d+)?$/;
const money = s => {const n = Number(String(s).replace(/[$,()\s]/g, '')); return /^\(/.test(String(s).trim()) ? -n : n;};
const latin1 = bytes => {let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return s;};

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return latin1(new Uint8Array(await new Response(stream).arrayBuffer()));
}

const unescape = s => s.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (m, c) =>
  ({n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\'}[c] ?? String.fromCharCode(parseInt(c, 8))));

// Newer Cultivera PDFs ("crystal-render") draw text one glyph at a time with Identity-H fonts:
// hex glyph codes that only make sense through each font's ToUnicode map. Those are read per
// text block (BT…ET), which is one cell of the PO. Older PDFs used plain (text) strings.
function cmapOf(text) {
  const map = new Map();
  const hex = h => h.replace(/\s/g, '');
  const chars = cps => { let s = ''; for (let i = 0; i + 4 <= cps.length; i += 4) s += String.fromCharCode(parseInt(cps.slice(i, i + 4), 16)); return s; };
  for (const sec of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const m of sec[1].matchAll(/<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]+)>/g)) map.set(parseInt(hex(m[1]), 16), chars(hex(m[2])));
  for (const sec of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    for (const m of sec[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F\s]+>|\[[^\]]*\])/g)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
      if (m[3].startsWith('[')) [...m[3].matchAll(/<([0-9a-fA-F\s]+)>/g)].forEach((x, i) => map.set(lo + i, chars(hex(x[1]))));
      else { const base = hex(m[3].slice(1, -1)); const first = parseInt(base.slice(-4), 16), head = base.slice(0, -4);
        for (let c = lo; c <= hi && c - lo < 65536; c++) map.set(c, chars(head + (first + c - lo).toString(16).padStart(4, '0'))); }
    }
  return map;
}

/** Every text string in drawing order. */
export async function pdfStrings(bytes) {
  const raw = latin1(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  if (!raw.startsWith('%PDF')) throw Error('That file is not a PDF.');
  // 1. every stream, decoded, by object number
  const streams = [], byNum = new Map();
  const re = /(?<!end)stream\r?\n/g; let m;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length, end = raw.indexOf('endstream', start);
    if (end < 0) break;
    const before = raw.slice(Math.max(0, m.index - 600), m.index), at = before.lastIndexOf(' obj');
    const dict = before.slice(at), num = (before.slice(0, at).match(/(\d+)\s+\d+$/) || [])[1];
    re.lastIndex = end + 9; // past 'endstream', which itself contains 'stream'
    if (/\/Subtype\s*\/Image|FontFile|\/Type\s*\/XRef|\/Length1/.test(dict)) continue;
    let stop = end; while (stop > start && (raw[stop - 1] === '\n' || raw[stop - 1] === '\r')) stop--;
    let text;
    try { text = /FlateDecode/.test(dict) ? await inflate(Uint8Array.from(raw.slice(start, stop), c => c.charCodeAt(0))) : raw.slice(start, stop); } catch { continue; }
    streams.push(text); if (num) byNum.set(num, text);
  }
  // 2. font resource name -> ToUnicode map
  const fonts = new Map();
  for (const fd of raw.matchAll(/\/Font\s*<<([^>]*)>>/g))
    for (const [, name, ref] of fd[1].matchAll(/\/([\w.+-]+)\s+(\d+)\s+\d+\s+R/g)) {
      const obj = raw.match(new RegExp(`(?:^|\\s)${ref}\\s+0\\s+obj([\\s\\S]*?)endobj`));
      const tu = obj && obj[1].match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/);
      if (tu && byNum.has(tu[1]) && !fonts.has(name)) fonts.set(name, cmapOf(byNum.get(tu[1])));
    }
  // 3. text
  const out = [];
  const decodeHex = (h, map) => { h = h.replace(/\s/g, ''); if (h.length % 2) h += '0'; let s = '';
    if (map) { for (let i = 0; i < h.length; i += 4) s += map.get(parseInt(h.slice(i, i + 4), 16)) ?? ''; }
    else for (let i = 0; i < h.length; i += 2) s += String.fromCharCode(parseInt(h.slice(i, i + 2), 16));
    return s; };
  for (const text of streams) {
    if (!/\bBT\b/.test(text)) continue;
    if (!/<[0-9a-fA-F\s]+>\s*Tj|\[[^\]]*<[0-9a-fA-F]+>[^\]]*\]\s*TJ/.test(text)) {
      for (const t of text.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj|\[((?:\\.|[^\]])*)\]\s*TJ/g)) {
        const s = t[1] !== undefined ? t[1] : [...t[2].matchAll(/\(((?:\\.|[^\\)])*)\)/g)].map(x => x[1]).join('');
        out.push(unescape(s));
      }
      continue;
    }
    let font = null;
    for (const block of text.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
      let s = '', y = null;
      for (const op of block[1].matchAll(/\/([\w.+-]+)\s+[\d.]+\s+Tf|([-\d.]+)\s+([-\d.]+)\s+T[dD]|<([0-9a-fA-F\s]*)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj|\[((?:\\.|[^\]])*)\]\s*TJ|T\*/g)) {
        if (op[1]) { font = fonts.get(op[1]) || null; continue; }
        if (op[2] !== undefined) { if (Math.abs(+op[3]) > 0.5 && s && !s.endsWith(' ')) s += ' '; continue; }
        if (op[0] === 'T*') { if (s && !s.endsWith(' ')) s += ' '; continue; }
        if (op[4] !== undefined) s += decodeHex(op[4], font);
        else if (op[5] !== undefined) s += unescape(op[5]);
        else s += [...op[6].matchAll(/<([0-9a-fA-F\s]*)>|\(((?:\\.|[^\\)])*)\)/g)].map(x => x[1] !== undefined ? decodeHex(x[1], font) : unescape(x[2])).join('');
      }
      s = s.replace(/\s+/g, ' ').trim();
      if (s) out.push(s);
    }
  }
  return out;
}

/** Turns the PO's text strings into an order. Throws if it doesn't look like a Cultivera PO. */
export function parsePOStrings(strings) {
  const t = strings.map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!t.some(s => /^PURCHASE ORDER$/i.test(s))) throw Error('This PDF is not a Cultivera purchase order.');
  const orderNo = (t.find(s => /^\d{5,7}$/.test(s)) || '').trim();
  const lic = t.findIndex(s => /^License:/i.test(s));
  // older PDFs: "License: 424980" then the store; newer ones split the number into its own string
  const store = lic >= 0 ? (t.slice(lic + 1, lic + 4).find(s => !/^[\d\s#:]+$/.test(s) && !/^License/i.test(s)) || '') : '';
  const created = t[t.findIndex(s => /^Created By:$/i.test(s)) + 1] || '';
  const delivery = (() => {const i = t.findIndex(s => /^Est\. Delivery Date/i.test(s)); if (i < 0) return ''; let d = ''; for (let k = i + 1; k < i + 4 && k < t.length; k++) { if (/^\d{4}$/.test(t[k]) || /,/.test(t[k])) d += (d ? ' ' : '') + t[k]; if (/^\d{4}$/.test(t[k])) break; } return d;})();

  const lines = [];
  let i = 0, expect = 1;
  while (i < t.length) {
    if (t[i] === String(expect) && i + 1 < t.length && !NUM.test(t[i + 1]) && !MONEY.test(t[i + 1])) {
      let k = i + 1; const name = [];
      while (k < t.length && !MONEY.test(t[k])) { name.push(t[k]); k++; if (name.length > 6) break; }
      const prices = [];
      while (k < t.length && MONEY.test(t[k])) { prices.push(money(t[k])); k++; }
      if (prices.length >= 2 && k < t.length && NUM.test(t[k]) && name.length) {
        const units = Number(t[k]);
        const half = Math.floor(prices.length / 2);
        const totals = prices.length > 2 ? prices.slice(0, half) : [prices[0]];
        const units$ = prices.length > 2 ? prices.slice(half) : [prices[1]];
        const unit = Math.min(...units$), total = Math.min(...totals);
        const listUnit = Math.max(...units$);
        lines.push({n: expect, product: name.join(' ').replace(/\s+-\s+$/, '').replace(/\s+/g, ' ').trim(), units, unit, total, listUnit: listUnit !== unit ? listUnit : null});
        expect++; i = k + 1; continue;
      }
    }
    i++;
  }
  if (!lines.length) throw Error('No order lines were found in this PO.');
  const after = label => {const j = t.findIndex(s => s.toLowerCase() === label.toLowerCase()); if (j < 0) return null; for (let k = j + 1; k < Math.min(t.length, j + 4); k++) if (MONEY.test(t[k])) return money(t[k]); return null;};
  const subIdx = t.findIndex(s => /^Sub Total:$/i.test(s));
  const subtotal = subIdx > 0 && MONEY.test(t[subIdx - 1]) ? money(t[subIdx - 1]) : lines.reduce((a, l) => a + l.total, 0);
  const discount = after('Total Discount:');
  const total = after('Order Total:') ?? after('Amount Due:') ?? subtotal + (discount || 0);
  return {orderNo, store, created, delivery, lines, subtotal, discount: discount ? Math.abs(discount) : 0, total, units: lines.reduce((a, l) => a + l.units, 0)};
}

export async function parsePO(bytes) { return parsePOStrings(await pdfStrings(bytes)); }

/** Shortens a Cultivera product name to brand · line · strain for display. */
export function splitProduct(name) {
  const parts = String(name).split(/\s+-\s+/);
  const brand = parts[0] || '';
  const strain = (parts[parts.length - 1] || '').replace(/\((?:DOH|[A-Z]{1,3}|Core \d+|Comet)\)\s*/g, '').replace(/\s+\d+(?:\.\d+)?\s?(?:g|mg)$/i, '').replace(/\s+/g, ' ').trim();
  const line = parts.slice(1, -1).filter(p => !/^\d+(\.\d+)?\s*(g|mg|pk|pack)$/i.test(p)).join(' · ');
  return {brand, line, strain: strain || name};
}

const STOP = new Set(['the', 'and', 'of', 'mg', 'pk', '1g', '2g', '5g', 'edible', 'pack', '20', '100mg', 'cartridge', 'cart', 'all', 'in', 'one', 'doh', 'x']);
const words = s => new Set(String(s).toLowerCase().replace(/\((?:doh|[a-z]{1,3}|core \d+)\)/g, ' ').replace(/[^a-z0-9#]+/g, ' ').split(' ').filter(w => w.length > 1 && !STOP.has(w)));
const overlap = (a, b) => { let n = 0; for (const w of a) if (b.has(w)) n++; return n; };

/** Best recommendation line for a PO line: the strain must match, then the product line breaks ties. */
export function matchRecommendation(product, recLines) {
  const strainA = words(splitProduct(product).strain), allA = words(product);
  if (!strainA.size) return null;
  let best = null, score = 0;
  for (const r of recLines) {
    const allB = words(r.product), s = overlap(strainA, allB) / strainA.size;
    if (s < 0.6) continue;
    const total = s + overlap(allA, allB) / Math.max(allA.size, allB.size, 1) * 0.5;
    if (total > score) { score = total; best = r; }
  }
  return best;
}
