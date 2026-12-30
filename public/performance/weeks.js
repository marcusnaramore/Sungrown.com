// Quarters and weeks for Performance. Used by the page and the server, so both always agree.
// Weeks run Monday to Sunday and are named by ISO week number. A week that crosses two quarters is
// split into two parts, and each quarter's totals count only its own days. Every part is known by its first date.
const D = iso => new Date(iso + 'T12:00:00Z');
const S = d => d.toISOString().slice(0, 10);
export const addDays = (iso, n) => { const d = D(iso); d.setUTCDate(d.getUTCDate() + n); return S(d); };
export const daysBetween = (a, b) => Math.round((D(b) - D(a)) / 864e5);
export const mondayOf = iso => addDays(iso, -((D(iso).getUTCDay() + 6) % 7));
export const isoWeek = iso => { const th = addDays(mondayOf(iso), 3); return 1 + Math.floor(daysBetween(th.slice(0, 4) + '-01-01', th) / 7); };
export const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(D(s)) && S(D(s)) === s;

export const isQuarter = q => /^20\d\dQ[1-4]$/.test(q || '');
export const quarterOf = iso => iso.slice(0, 4) + 'Q' + Math.ceil(+iso.slice(5, 7) / 3);
export function bounds(q) { const y = +q.slice(0, 4), n = +q[5]; const from = `${y}-${String(n * 3 - 2).padStart(2, '0')}-01`; const next = n === 4 ? `${y + 1}-01-01` : `${y}-${String(n * 3 + 1).padStart(2, '0')}-01`; return {from, to: addDays(next, -1), days: daysBetween(from, next)}; }
export const shiftQuarter = (q, n) => { const i = +q.slice(0, 4) * 4 + (+q[5] - 1) + n; return Math.floor(i / 4) + 'Q' + (i % 4 + 1); };
export const quarterName = q => q.slice(4) + ' ' + q.slice(0, 4);

// The part of a week a date belongs to: its Monday, or the first of the quarter if the quarter starts mid-week.
export const segOf = iso => { const m = mondayOf(iso), f = bounds(quarterOf(iso)).from; return m < f ? f : m; };
// Last day of the part that starts on `from`.
export const segEnd = from => { const s = addDays(mondayOf(from), 6), e = bounds(quarterOf(from)).to; return s > e ? e : s; };

// Weeks that touch a quarter, oldest first: {wk, from, to, segs: [{from, to, own}]}. own = the part inside this quarter.
export function weeksOf(q) {
  const b = bounds(q), out = [];
  for (let m = mondayOf(b.from); m <= b.to; m = addDays(m, 7)) {
    const end = addDays(m, 6), segs = [];
    for (let f = m; f <= end; f = addDays(segEnd(f), 1)) segs.push({from: f, to: segEnd(f), own: quarterOf(f) === q});
    out.push({wk: isoWeek(m), from: m, to: end, segs});
  }
  return out;
}
// The last Sunday whose week is completely over, given today and how far the data runs.
export const lastSunday = iso => addDays(mondayOf(iso), -1);

// How a number stands against its goal, judged on the whole percentage people see: 100+ on track, 90 to 99 close, below that off track.
export const standing = p => { const n = Math.round(p * 100); return n >= 100 ? 'on' : n >= 90 ? 'close' : 'off'; };
export const STANDING = {on: 'On track', close: 'Close', off: 'Off track'};

// The other staff tools, for the Tools menu. Each tool still checks what you may do there.
export const toolsFor = me => [['/crm/', 'CRM'], ['/qbr/', 'QBRs'], ['/vmi/team/', 'VMI'], ['/support/team/', 'Customer service'], ['/academy/', 'Academy'], ...(me.admin ? [['/admin/users/', 'Users']] : [])];
