// Bringing Pipedrive's deals and activities into the CRM, from a CSV export or straight from the Pipedrive API.
// Both sources are turned into the same plain rows first, so the import rules live in one place (crm/core.mjs).
// Window: open deals plus deals closed or updated in the last 180 days; open activities plus activities due or
// done in the last 180 days. Everything older belongs in the BigQuery vault, not here.
import {csvRows, columns, money, isoDate} from './import.mjs';

export const DEAL_DAYS = 180, ACTIVITY_DAYS = 180;
const num = v => (String(v ?? '').match(/\d+/) || [''])[0];
const list = v => String(v ?? '').split(/[,;]+/).map(s => s.trim()).filter(Boolean);
// Pipedrive notes are HTML: keep the line breaks, drop the tags, decode the usual entities.
export const plainNote = v => String(v ?? '').replace(/<\s*(br|\/div|\/p|\/li)\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/^'(?=-)/, '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{2,}/g, '\n').trim();
const day = v => isoDate(v) || (String(v ?? '').match(/^\d{4}-\d{2}-\d{2}/) || [''])[0];

/* ---------- CSV exports (Pipedrive → Deals / Activities → Export) ---------- */
export function parseDealsCsv(text) {
  const t = csvRows(text); if (!t.length) return {rows: [], problems: ['The file is empty.']};
  const get = columns(t[0]);
  if (!get(t[0], 'Deal - ID', 'ID') && !t[0].some(h => /^(deal - )?id$/i.test(String(h).trim()))) return {rows: [], problems: ['Missing column: Deal - ID. Export deals from Pipedrive with the ID column included.']};
  const rows = t.slice(1).map(r => ({
    pdId: num(get(r, 'Deal - ID', 'ID')), title: get(r, 'Deal - Title', 'Title'), value: money(get(r, 'Deal - Value', 'Value')),
    pipelineName: get(r, 'Deal - Pipeline', 'Pipeline'), stageName: get(r, 'Deal - Stage', 'Stage'), status: get(r, 'Deal - Status', 'Status').toLowerCase(),
    ownerName: get(r, 'Deal - Owner', 'Owner'), orgPdId: num(get(r, 'Deal - Organization ID', 'Organization - ID', 'Organization ID')), orgName: get(r, 'Deal - Organization', 'Organization', 'Organization - Name'),
    personPdId: num(get(r, 'Deal - Contact person ID', 'Person - ID', 'Contact person ID')), personName: get(r, 'Deal - Contact person', 'Contact person', 'Person - Name'),
    created: day(get(r, 'Deal - Deal created', 'Deal created')), updated: day(get(r, 'Deal - Update time', 'Update time')),
    closed: day(get(r, 'Deal - Deal closed on', 'Deal closed on', 'Deal - Won time', 'Deal - Lost time', 'Won time', 'Lost time')),
    lostReason: get(r, 'Deal - Lost reason', 'Lost reason'), labels: list(get(r, 'Deal - Label', 'Label', 'Deal - Labels')),
    expectedClose: day(get(r, 'Deal - Expected close date', 'Expected close date')), dateApproved: day(get(r, 'Deal - Date Approved', 'Date Approved')),
    finalized: get(r, 'Deal - Finalized Date & Amoount', 'Deal - Finalized Date & Amount', 'Finalized Date & Amoount'),
  })).filter(r => r.pdId);
  return {rows, problems: []};
}
export function parseActivitiesCsv(text) {
  const t = csvRows(text); if (!t.length) return {rows: [], problems: ['The file is empty.']};
  const get = columns(t[0]);
  const rows = t.slice(1).map(r => ({
    pdId: num(get(r, 'Activity - ID', 'ID')), subject: get(r, 'Activity - Subject', 'Subject'), type: get(r, 'Activity - Type', 'Type'),
    done: /^(done|yes|true|1)$/i.test(get(r, 'Activity - Done', 'Done', 'Activity - Status')), due: day(get(r, 'Activity - Due date', 'Due date')),
    doneAt: day(get(r, 'Activity - Marked as done time', 'Marked as done time')), note: plainNote(get(r, 'Activity - Note', 'Note')),
    ownerName: get(r, 'Activity - Assigned to user', 'Assigned to user', 'Activity - Owner', 'Owner'), outcome: get(r, 'Activity - Outcome', 'Outcome'),
    dealPdId: num(get(r, 'Deal - ID', 'Activity - Deal ID', 'Deal ID')), orgPdId: num(get(r, 'Organization - ID', 'Activity - Organization ID', 'Organization ID')),
    personPdId: num(get(r, 'Person - ID', 'Activity - Contact person ID', 'Contact person ID')), orgName: get(r, 'Activity - Organization', 'Organization'),
    created: day(get(r, 'Activity - Add time', 'Add time')),
  })).filter(r => r.pdId);
  if (!rows.length) return {rows, problems: ['No activities found. Export activities from Pipedrive with the ID column included.']};
  return {rows, problems: []};
}

/* ---------- Pipedrive API (needs PIPEDRIVE_API_TOKEN; company domain from PIPEDRIVE_DOMAIN, default sungrown) ---------- */
async function pd(env, path, params = {}) {
  const u = new URL(`https://${env.PIPEDRIVE_DOMAIN || 'sungrown'}.pipedrive.com${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
  const r = await (env.PIPEDRIVE_FETCH || fetch)(u, {headers: {'x-api-token': env.PIPEDRIVE_API_TOKEN, accept: 'application/json'}});
  if (!r.ok) throw Object.assign(new Error(`Pipedrive said ${r.status} for ${path}. Check the API token.`), {status: 502});
  return r.json();
}
async function all(env, path, params) {
  const out = []; let cursor = '';
  for (let i = 0; i < 200; i++) {
    const j = await pd(env, path, {limit: 500, ...params, cursor});
    out.push(...(j.data || [])); cursor = j.additional_data?.next_cursor; if (!cursor) break;
  }
  return out;
}
const isoMinus = (days, now = new Date()) => new Date(now.getTime() - days * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
export async function pullPipedrive(env, kind) {
  if (!env.PIPEDRIVE_API_TOKEN) throw Object.assign(new Error('Pipedrive isn\'t connected yet. Add PIPEDRIVE_API_TOKEN, or upload a CSV export.'), {status: 409});
  const users = new Map(((await pd(env, '/api/v1/users')).data || []).map(u => [String(u.id), u.name]));
  if (kind === 'deals') {
    const fields = (await pd(env, '/api/v1/dealFields', {limit: 500})).data || [];
    const labels = new Map((fields.find(f => f.key === 'label')?.options || []).map(o => [String(o.id), o.label]));
    const custom = name => fields.find(f => f.name === name)?.key;
    const approvedKey = custom('Date Approved'), finalKey = custom('Finalized Date & Amoount') || custom('Finalized Date & Amount');
    const finalOpts = new Map((fields.find(f => f.key === finalKey)?.options || []).map(o => [String(o.id), o.label]));
    const seen = new Map();
    for (const d of [...await all(env, '/api/v2/deals', {status: 'open'}), ...await all(env, '/api/v2/deals', {updated_since: isoMinus(DEAL_DAYS)})]) seen.set(d.id, d);
    const rows = [...seen.values()].map(d => ({
      pdId: String(d.id), title: d.title || '', value: Number(d.value) || 0, pipelineId: String(d.pipeline_id || ''), stageId: String(d.stage_id || ''), status: d.status || 'open',
      ownerName: users.get(String(d.owner_id)) || '', ownerId: String(d.owner_id || ''), orgPdId: String(d.org_id || ''), personPdId: String(d.person_id || ''),
      created: day(d.add_time), updated: day(d.update_time), closed: day(d.close_time || d.won_time || d.lost_time), lostReason: d.lost_reason || '',
      labels: (d.label_ids || []).map(id => labels.get(String(id))).filter(Boolean), expectedClose: day(d.expected_close_date),
      dateApproved: day(d.custom_fields?.[approvedKey]), finalized: finalOpts.get(String(d.custom_fields?.[finalKey] ?? '')) || '',
    }));
    return {rows, problems: []};
  }
  const seen = new Map();
  for (const a of [...await all(env, '/api/v2/activities', {done: false}), ...await all(env, '/api/v2/activities', {updated_since: isoMinus(ACTIVITY_DAYS)})]) seen.set(a.id, a);
  const rows = [...seen.values()].map(a => ({
    pdId: String(a.id), subject: a.subject || '', type: a.type || '', done: !!a.done, due: day(a.due_date), doneAt: day(a.marked_as_done_time), note: plainNote(a.note),
    ownerName: users.get(String(a.owner_id)) || '', ownerId: String(a.owner_id || ''), dealPdId: String(a.deal_id || ''), orgPdId: String(a.org_id || ''), personPdId: String(a.person_id || ''),
    outcome: '', created: day(a.add_time),
  }));
  return {rows, problems: []};
}
