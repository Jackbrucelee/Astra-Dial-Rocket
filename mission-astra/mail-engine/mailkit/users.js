'use strict';
/**
 * Dashboard users. Nobody (not even an admin) ever types or sees another person's password:
 * an admin creates the user (email + role), the user gets a one-time link by mail and sets their own password.
 */
const crypto = require('crypto');
const A = require('./auth');

class UserError extends Error { }
const norm = e => String(e || '').trim().toLowerCase();
const clean = list => [...new Set([].concat(list || []).filter(p => A.PERMS[p]))];
const INVITE_H = 72, RESET_H = 1;

function makeUsers({ store, mailer, appName = 'Mail analytics', dashboardUrl = '' }) {
  const attempts = new Map();
  const audit = (actor, action, detail = '') => store.put('audit', `${new Date().toISOString()}_${crypto.randomBytes(3).toString('hex')}`, { at: new Date().toISOString(), actor, action, detail }).catch(e => console.error('audit log failed:', e.message));
  const api = {
    UserError, audit,
    get: e => store.get('users', norm(e)),
    list: async () => (await store.all('users')).sort((a, b) => a.email.localeCompare(b.email)),
    roles: () => A.loadRoles(store),

    /** Admin-side guards. actor = { email, perms:Set } */
    async _guardTarget(actor, target, next, roles) {
      if (actor.email === target.email) throw new UserError('You cannot change your own role, permissions or status. Ask another admin.');
      const tp = A.effective(target, roles);
      if (!A.subset(tp, actor.perms)) throw new UserError('You cannot modify a user who has more access than you.');
      if (next && !A.subset(A.effective(next, roles), actor.perms)) throw new UserError('You can only give permissions that you hold yourself.');
      const losesAdmin = target.role === 'admin' && target.status === 'active' && (!next || next.role !== 'admin' || next.status !== 'active');
      if (losesAdmin) {
        const others = (await api.list()).filter(u => u.role === 'admin' && u.status === 'active' && u.email !== target.email);
        if (!others.length) throw new UserError('This is the last active admin. Create or activate another admin first.');
      }
    },

    async create(actor, { email, name, role, grant, deny }, { mail = true } = {}) {
      email = norm(email);
      if (!A.EMAIL_RE.test(email)) throw new UserError('Enter a valid email address.');
      if (await api.get(email)) throw new UserError('A user with this email already exists.');
      const roles = await api.roles();
      if (!roles[role]) throw new UserError('Choose a valid role.');
      const u = { email, name: String(name || '').trim().slice(0, 80), role, grant: clean(grant), deny: clean(deny), status: 'invited', pwHash: null, sv: 1, createdAt: new Date().toISOString(), createdBy: actor.email, lastLogin: null };
      if (!A.subset(A.effective(u, roles), actor.perms)) throw new UserError('You can only give permissions that you hold yourself.');
      await store.put('users', email, u);
      audit(actor.email, 'user.create', `${email} as ${role}`);
      return { user: u, ...(await api.sendLink(u, 'invite', { mail })) };
    },

    async update(actor, email, { role, grant, deny, name }) {
      const target = await api.get(email); if (!target) throw new UserError('User not found.');
      const roles = await api.roles();
      if (!roles[role]) throw new UserError('Choose a valid role.');
      const next = { ...target, role, grant: clean(grant), deny: clean(deny), name: String(name ?? target.name ?? '').trim().slice(0, 80), sv: (target.sv || 1) + 1 };
      await api._guardTarget(actor, target, next, roles);
      await store.put('users', target.email, next); // sv bump signs the user out so new permissions apply at once
      audit(actor.email, 'user.update', `${target.email}: role ${target.role}->${role}, allow [${next.grant}] deny [${next.deny}]`);
      return next;
    },

    async setStatus(actor, email, disabled) {
      const target = await api.get(email); if (!target) throw new UserError('User not found.');
      const next = { ...target, status: disabled ? 'disabled' : target.pwHash ? 'active' : 'invited', sv: (target.sv || 1) + 1 };
      await api._guardTarget(actor, target, next, await api.roles());
      await store.put('users', target.email, next);
      audit(actor.email, disabled ? 'user.disable' : 'user.enable', target.email);
      return next;
    },

    async remove(actor, email) {
      const target = await api.get(email); if (!target) throw new UserError('User not found.');
      await api._guardTarget(actor, target, null, await api.roles());
      await store.del('users', target.email);
      audit(actor.email, 'user.delete', target.email);
    },

    /** Creates a one-time link and mails it. When the mail cannot be sent, the link is returned so the admin can pass it on. */
    async sendLink(user, purpose, { mail = true } = {}) {
      if (!dashboardUrl) throw new UserError('Set DASHBOARD_URL (or TRACK_BASE_URL) so invite links know your address.');
      const token = A.newToken(), h = A.hashToken(token), hours = purpose === 'invite' ? INVITE_H : RESET_H;
      for (const t of await store.all('tokens')) if (t.email === user.email) await store.del('tokens', t.h); // older links stop working
      await store.put('tokens', h, { h, email: user.email, purpose, exp: Date.now() + hours * 3600e3 });
      const link = `${dashboardUrl.replace(/\/$/, '')}/set-password?token=${token}`;
      if (!mail) return { link, mailed: false };
      const intro = purpose === 'invite' ? `You have been invited to the ${appName} dashboard.` : `A password reset was requested for your ${appName} account.`;
      const text = `${intro}\n\nSet your own password here (link valid for ${hours} hours, one use):\n${link}\n\nIf you did not expect this, ignore this mail.\n`;
      const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:520px"><p>${intro.replace(/&/g, '&amp;')}</p><p><a href="${link}" style="background:#1f6f8b;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Set my password</a></p><p style="color:#5b6b7c;font-size:13px">Link valid for ${hours} hours and works once. If the button does not work, paste this into your browser:<br>${link}</p><p style="color:#8a97a5;font-size:12px">If you did not expect this, ignore this mail.</p></div>`;
      try {
        const r = await mailer.send({ to: user.email, subject: purpose === 'invite' ? `Your ${appName} dashboard invitation` : `Reset your ${appName} password`, text, html, campaign: 'system', track: false, transactional: true });
        return r.skipped ? { link, mailed: false, error: `Mail skipped (${r.reason})` } : { link, mailed: true };
      } catch (e) { return { link, mailed: false, error: e.message } }
    },
    async resend(actor, email) {
      const u = await api.get(email); if (!u) throw new UserError('User not found.');
      if (u.status === 'disabled') throw new UserError('Enable the user first.');
      audit(actor.email, u.pwHash ? 'user.reset-link' : 'user.invite-resend', u.email);
      return api.sendLink(u, u.pwHash ? 'reset' : 'invite');
    },
    /** public "forgot password": always behaves the same so nobody can probe which emails exist */
    async forgot(email) {
      const u = await api.get(email);
      if (u && u.status === 'active') { audit(u.email, 'user.forgot', ''); await api.sendLink(u, 'reset').catch(() => {}) }
    },

    async peekToken(token) {
      if (!token) return null;
      const t = await store.get('tokens', A.hashToken(token));
      if (!t || t.exp < Date.now()) return null;
      const user = await api.get(t.email);
      return user && user.status !== 'disabled' ? { token: t, user } : null;
    },
    async setPassword(token, pw) {
      const r = await api.peekToken(token);
      if (!r) throw new UserError('This link is invalid or has expired. Ask your admin to send a new one.');
      const bad = A.validatePassword(pw, r.user.email); if (bad) throw new UserError(bad);
      const u = { ...r.user, pwHash: await A.hashPassword(pw), status: 'active', sv: (r.user.sv || 1) + 1, lastLogin: new Date().toISOString() };
      await store.put('users', u.email, u);
      for (const t of await store.all('tokens')) if (t.email === u.email) await store.del('tokens', t.h);
      audit(u.email, r.token.purpose === 'invite' ? 'user.activate' : 'user.password-reset', '');
      return u;
    },
    async changePassword(user, current, next, confirm) {
      if (next !== confirm) throw new UserError('The two new passwords do not match.');
      if (!(await A.verifyPassword(current, user.pwHash))) throw new UserError('Current password is wrong.');
      const bad = A.validatePassword(next, user.email); if (bad) throw new UserError(bad);
      const u = { ...user, pwHash: await A.hashPassword(next), sv: (user.sv || 1) + 1 };
      await store.put('users', u.email, u); audit(u.email, 'user.password-change', '');
      return u;
    },

    /** throws UserError with one generic message so the form never reveals which part was wrong */
    async login(email, pw, ip) {
      const keys = [`ip:${ip}|${norm(email)}`, `em:${norm(email)}`], limit = [5, 10], now = Date.now();
      if (attempts.size > 5000) attempts.clear();
      const rec = keys.map(k => { const a = attempts.get(k); return a && now - a.t < 15 * 60e3 ? a : { n: 0, t: now } });
      if (rec.some((a, i) => a.n >= limit[i])) throw new UserError('Too many attempts. Try again in 15 minutes.');
      const u = await api.get(email);
      const ok = await A.verifyPassword(String(pw || ''), u?.pwHash || await A.dummyHash());
      if (!u || !u.pwHash || !ok || u.status !== 'active') {
        rec.forEach((a, i) => { a.n++; attempts.set(keys[i], a) });
        audit(norm(email) || '-', 'login.fail', ip);
        throw new UserError('Wrong email or password.');
      }
      keys.forEach(k => attempts.delete(k));
      const next = { ...u, lastLogin: new Date().toISOString() };
      await store.put('users', u.email, next); audit(u.email, 'login', ip);
      return next;
    },
  };
  return api;
}

module.exports = { makeUsers, UserError, norm, clean };
