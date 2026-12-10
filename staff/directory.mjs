// Sungrown staff directory: who can sign in, which teams they are on and their level.
// Three sources, in order of strength:
//   1. The Users page (D1 table staff_users), managed by Admins at /admin/users/.
//   2. The RETURNS_STAFF secret: the bootstrap and emergency list. Anyone listed there as
//      lead keeps Admin even if the Users page says otherwise, so nobody can lock everyone out.
//   3. Any verified Google account on the Sungrown domain (STAFF_DOMAIN, default sungrown.com)
//      can sign in as View only, and then shows up on the Users page for an Admin to promote.
// Permissions in the apps are still checked with the older role names, derived here from teams + level.

export const DEMO_STAFF = {
  'owner@demo.example': {name: 'Alex · Returns owner', role: 'owner'},
  'finance@demo.example': {name: 'Morgan · Finance', role: 'finance'},
  'rep@demo.example': {name: 'Sam · Sales rep', role: 'rep'},
  'lead@demo.example': {name: 'Taylor · Leadership', role: 'lead'},
  'vmi@demo.example': {name: 'Jordan · VMI specialist', role: 'vmi'},
  'marketing@demo.example': {name: 'Riley · Marketing', role: 'marketing'},
  'fulfillment@demo.example': {name: 'Casey · Fulfillment', role: 'fulfillment'},
};

export const TEAMS = [
  ['sales', 'Sales Team'], ['marketing', 'Marketing Team'], ['fulfillment', 'Fulfillment Team'],
  ['returns', 'Returns Team'], ['vmi', 'VMI Specialist'], ['finance', 'Finance'],
];
export const LEVELS = [['view', 'View only'], ['member', 'Member'], ['manager', 'Manager / Director'], ['admin', 'Admin']];
const TEAM_KEYS = TEAMS.map(t => t[0]), LEVEL_KEYS = LEVELS.map(l => l[0]);

// What each team may do in the apps (older role names that the permission checks use).
const TEAM_ROLES = {sales: ['rep'], marketing: ['marketing'], fulfillment: ['fulfillment'], returns: ['owner'], vmi: ['vmi'], finance: ['finance']};
// The reverse, for turning a RETURNS_STAFF entry into teams + level.
const ROLE_TEAM = {rep: 'sales', marketing: 'marketing', fulfillment: 'fulfillment', owner: 'returns', vmi: 'vmi', finance: 'finance'};

export const rolesOf = member => Array.isArray(member.roles) ? member.roles : [member.role];

export function rolesFor({teams = [], level = 'member'}) {
  if (level === 'view') return ['view'];
  const roles = new Set();
  for (const t of teams) for (const r of TEAM_ROLES[t] || []) roles.add(r);
  if (level === 'manager') roles.add('manager');
  if (level === 'admin') roles.add('lead');
  if (!roles.size) roles.add('view');
  return [...roles];
}

export function fromLegacy(m) {
  const roles = rolesOf(m).filter(Boolean);
  const teams = [...new Set(roles.map(r => ROLE_TEAM[r]).filter(Boolean))];
  const level = roles.includes('lead') ? 'admin' : roles.includes('manager') ? 'manager' : teams.length ? 'member' : 'view';
  return {teams, level};
}

export function cleanUser(input) {
  const teams = [...new Set((Array.isArray(input.teams) ? input.teams : []).filter(t => TEAM_KEYS.includes(t)))];
  const level = LEVEL_KEYS.includes(input.level) ? input.level : 'member';
  return {teams, level};
}

export const staffDomain = env => String(env.STAFF_DOMAIN ?? 'sungrown.com').trim().toLowerCase();
export const onDomain = (env, mail) => { const d = staffDomain(env); return !!d && String(mail).toLowerCase().endsWith('@' + d); };
export const bootstrapList = env => {
  const raw = env.RETURNS_MODE === 'preview' ? DEMO_STAFF : JSON.parse(env.RETURNS_STAFF || '{}');
  return Object.fromEntries(Object.entries(raw).map(([e, m]) => [e.toLowerCase(), m]));
};

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS staff_users(email TEXT PRIMARY KEY, data TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, updated TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS staff_user_events(id TEXT PRIMARY KEY, email TEXT NOT NULL, who TEXT NOT NULL, action TEXT NOT NULL, at TEXT NOT NULL, data TEXT)',
  'CREATE INDEX IF NOT EXISTS staff_user_events_email ON staff_user_events(email, at)',
];
const ready = new WeakSet();
export async function ensureUsers(env) {
  if (!env.RETURNS_DB || ready.has(env.RETURNS_DB)) return;
  await env.RETURNS_DB.batch(SCHEMA.map(s => env.RETURNS_DB.prepare(s)));
  ready.add(env.RETURNS_DB);
}

// Everyone with an entry (active or turned off), keyed by lowercase email.
export async function directory(env) {
  const list = bootstrapList(env), out = {};
  for (const [email, m] of Object.entries(list)) {
    out[email] = {name: m.name || email, ...fromLegacy(m), roles: rolesOf(m).filter(Boolean), source: 'list', active: true, protected: rolesOf(m).includes('lead')};
  }
  if (!env.RETURNS_DB) return out;
  await ensureUsers(env);
  const {results} = await env.RETURNS_DB.prepare('SELECT email,data,active FROM staff_users').all();
  for (const r of results) {
    const d = JSON.parse(r.data), boot = out[r.email];
    const entry = {name: d.name || boot?.name || r.email, ...cleanUser(d), source: boot ? 'list+users' : 'users', active: !!r.active, protected: !!boot?.protected};
    entry.roles = rolesFor(entry);
    if (entry.protected) { entry.active = true; if (!entry.roles.includes('lead')) entry.roles = [...entry.roles.filter(x => x !== 'view'), 'lead']; entry.level = 'admin'; }
    out[r.email] = entry;
  }
  return out;
}

// Active members only, keyed by email (what the apps use for people pickers).
export async function staffDirectory(env) {
  const all = await directory(env);
  return Object.fromEntries(Object.entries(all).filter(([, m]) => m.active));
}

// One person for a signed-in session, or null. Domain accounts with no entry are View only.
export async function memberOf(env, mail) {
  if (!mail) return null;
  mail = String(mail).toLowerCase();
  const m = (await directory(env))[mail];
  if (m) return m.active ? m : null;
  if (env.RETURNS_MODE !== 'preview' && onDomain(env, mail)) return {name: mail, teams: [], level: 'view', roles: ['view'], source: 'domain', active: true};
  return null;
}
