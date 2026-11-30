'use strict';
/** Passwords (scrypt), permissions, roles, signed sessions, CSRF tokens. No external dependencies. */
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const PERMS = {
  'analytics.view': 'See the analytics overview (totals and rates)',
  'recipients.view': 'See the recipient-level list (who got what, opened, clicked)',
  'bounces.view': 'See the bounce list',
  'complaints.view': 'See who marked mail as spam',
  'suppression.view': 'See the suppression list (removed addresses)',
  'suppression.manage': 'Add to or restore from the suppression list',
  'export.csv': 'Download CSV exports',
  'users.view': 'See users and roles',
  'users.manage': 'Invite, edit, disable and delete users',
  'roles.manage': 'Create roles and change what each role may do',
  'audit.view': 'See the audit log',
};
const ALL = Object.keys(PERMS);
const DEFAULT_ROLES = {
  admin: { label: 'Admin', locked: true, perms: ALL },
  manager: { label: 'Manager', perms: ['analytics.view', 'recipients.view', 'bounces.view', 'complaints.view', 'suppression.view', 'suppression.manage', 'export.csv', 'users.view'] },
  viewer: { label: 'Viewer', perms: ['analytics.view'] },
};
const ROLE_RE = /^[a-z][a-z0-9_-]{1,31}$/;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y) };

// ---- passwords
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16), h = await scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString('base64')}$${h.toString('base64')}`;
}
async function verifyPassword(pw, stored) {
  try {
    const [alg, N, s, h] = String(stored).split('$'); if (alg !== 'scrypt') return false;
    const exp = Buffer.from(h, 'base64'), got = await scrypt(pw, Buffer.from(s, 'base64'), exp.length, { N: Number(N), r: 8, p: 1 });
    return crypto.timingSafeEqual(got, exp);
  } catch { return false }
}
let dummy; const dummyHash = () => dummy ||= hashPassword('not-a-real-password'); // equalises timing for unknown emails
const COMMON = ['password1234', '123456789012', 'qwertyuiop12', 'admin1234567', 'welcome12345', 'letmein12345', 'iloveyou1234'];
/** returns an error message, or '' when the password is acceptable */
function validatePassword(pw, email = '') {
  pw = String(pw || '');
  if (pw.length < 12) return 'Password must be at least 12 characters.';
  if (pw.length > 128) return 'Password must be at most 128 characters.';
  const local = String(email).split('@')[0].toLowerCase();
  if (local.length >= 4 && pw.toLowerCase().includes(local)) return 'Password must not contain your email name.';
  if (COMMON.includes(pw.toLowerCase()) || /^(.)\1+$/.test(pw)) return 'That password is too easy to guess.';
  if (!/[a-z]/i.test(pw) || !/\d|[^a-z]/i.test(pw)) return 'Use letters plus at least one number or symbol.';
  return '';
}

// ---- roles / permissions
async function loadRoles(store) {
  const roles = {};
  for (const [k, v] of Object.entries(DEFAULT_ROLES)) roles[k] = { name: k, label: v.label, perms: [...v.perms], locked: !!v.locked, builtin: true };
  for (const r of await store.all('roles')) {
    if (r.name === 'admin' || !ROLE_RE.test(r.name || '')) continue; // admin can never be edited
    roles[r.name] = { name: r.name, label: r.label || r.name, perms: (r.perms || []).filter(p => PERMS[p]), builtin: !!DEFAULT_ROLES[r.name] };
  }
  return roles;
}
/** effective permissions = role permissions + user "allow" - user "deny". Admin is always everything. */
function effective(user, roles) {
  if (user.role === 'admin') return new Set(ALL);
  const s = new Set(roles[user.role]?.perms || []);
  for (const p of user.grant || []) if (PERMS[p]) s.add(p);
  for (const p of user.deny || []) s.delete(p);
  return s;
}
const subset = (a, b) => [...a].every(p => b.has(p));

// ---- sessions, tokens, csrf
const sign = (secret, s) => crypto.createHmac('sha256', secret).update(s).digest('base64url');
function makeSession(secret, user, ttlMs = 12 * 3600e3) {
  const p = Buffer.from(JSON.stringify({ e: user.email, x: Date.now() + ttlMs, v: user.sv || 1 })).toString('base64url');
  return `${p}.${sign(secret, 'session|' + p)}`;
}
function readSession(secret, cookie) {
  const [p, sig] = String(cookie || '').split('.');
  if (!p || !sig || !safeEq(sig, sign(secret, 'session|' + p))) return null;
  try { const d = JSON.parse(Buffer.from(p, 'base64url').toString()); return d.x > Date.now() ? d : null } catch { return null }
}
const csrfFor = (secret, cookie) => sign(secret, 'csrf|' + cookie).slice(0, 32);
const newToken = () => crypto.randomBytes(32).toString('base64url');
const hashToken = t => crypto.createHash('sha256').update(String(t)).digest('hex');

module.exports = { PERMS, ALL, DEFAULT_ROLES, ROLE_RE, EMAIL_RE, safeEq, hashPassword, verifyPassword, dummyHash, validatePassword, loadRoles, effective, subset, makeSession, readSession, csrfFor, newToken, hashToken };
