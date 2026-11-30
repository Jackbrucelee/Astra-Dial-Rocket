'use strict';
/**
 * mailkit: reusable "send mail + keep the list clean + see what happened" for any Node project.
 * Copy this whole `mailkit/` folder into your project and run `npm i nodemailer` (optional: `npm i imapflow` for bounce reading).
 *
 *   const { createMailerFromEnv } = require('./mailkit');
 *   const mailer = createMailerFromEnv();
 *   const r = await mailer.send({ to: 'a@b.com', subject: 'Hi', html: '<p>Hello</p>', campaign: 'welcome' });
 *   if (r.skipped) console.log('not sent:', r.reason);          // suppressed address (bounced / spam-report / unsubscribed)
 *
 * Easy setup: SMTP_USER + SMTP_PASS (app password). Gmail / Outlook / Yahoo / Zoho are detected from the address.
 * Docs: MAILKIT.md. CLI: node mailkit/cli.js help
 */
const crypto = require('crypto');
const path = require('path');
const { fileStore, supabaseStore, SCHEMA_SQL } = require('./stores');
const { computeStats } = require('./analytics');
const { classify, fromSmtpError, parseInbound, processRaw, processInbox } = require('./bounces');
const { lint, checkDomain } = require('./deliverability');

const PRESETS = {
  gmail: { host: 'smtp.gmail.com', port: 465, secure: true, imap: 'imap.gmail.com', limit: 450, help: 'Google Account > Security > 2-Step Verification (ON) > App passwords' },
  outlook: { host: 'smtp-mail.outlook.com', port: 587, secure: false, imap: 'outlook.office365.com', limit: 250, help: 'Personal Outlook/Hotmail: Security > App passwords (needs 2-step verification)' },
  office365: { host: 'smtp.office365.com', port: 587, secure: false, imap: 'outlook.office365.com', limit: 0, help: 'Work/school accounts: your admin must allow SMTP AUTH; basic-auth may be blocked in your tenant' },
  yahoo: { host: 'smtp.mail.yahoo.com', port: 465, secure: true, imap: 'imap.mail.yahoo.com', limit: 400, help: 'Yahoo Account Security > Generate app password' },
  zoho: { host: 'smtp.zoho.in', port: 465, secure: true, imap: 'imap.zoho.in', limit: 0, help: 'Zoho Accounts > Security > App passwords (use smtp.zoho.com / imap.zoho.com outside India)' },
};
const DOMAIN_TO_PROVIDER = { 'gmail.com': 'gmail', 'googlemail.com': 'gmail', 'outlook.com': 'outlook', 'hotmail.com': 'outlook', 'live.com': 'outlook', 'msn.com': 'outlook', 'yahoo.com': 'yahoo', 'yahoo.in': 'yahoo', 'ymail.com': 'yahoo', 'zoho.com': 'zoho', 'zoho.in': 'zoho' };
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const b64u = s => Buffer.from(s, 'utf8').toString('base64url');
const bool = (v, d) => (v === undefined || v === '' ? d : ['true', '1', 'yes'].includes(String(v).toLowerCase()));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const addressOf = to => (String(to).match(/<([^>]+)>/)?.[1] || String(to)).trim().toLowerCase();
const escHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const htmlToText = h => String(h).replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
  .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, u, t) => { const l = t.replace(/<[^>]+>/g, '').trim(); return l && l !== u ? `${l} (${u})` : u })
  .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|li|tr)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

function createMailer(o = {}) {
  const user = String(o.user || '').trim();
  const provider = o.provider || (o.host ? 'custom' : DOMAIN_TO_PROVIDER[user.split('@')[1]?.toLowerCase()] || '');
  const preset = PRESETS[provider] || {};
  const cfg = { host: o.host || preset.host, port: Number(o.port || preset.port || 587), secure: o.secure ?? preset.secure ?? false };
  const configError = cfg.host || o.transport ? '' : 'Mail provider unknown. Set MAIL_PROVIDER (gmail|outlook|office365|yahoo|zoho) or SMTP_HOST / SMTP_PORT / SMTP_SECURE.';
  const pass = provider === 'gmail' ? String(o.pass || '').replace(/\s+/g, '') : String(o.pass || ''); // Gmail shows app passwords with spaces
  const from = o.from || `"${o.appName || 'Mailer'}" <${user}>`;
  const baseUrl = String(o.baseUrl || '').replace(/\/$/, ''), secret = String(o.secret || '');
  if (baseUrl && !secret) throw new Error('TRACK_BASE_URL is set but TRACK_SECRET is empty. Set any long random string.');
  const trackOpens = !!baseUrl && o.opens !== false, trackClicks = !!baseUrl && o.clicks !== false, unsubOn = !!baseUrl && o.unsubscribe !== false;
  const store = o.store || fileStore(o.dataDir || path.join(process.cwd(), 'data'));
  const dailyLimit = o.dailyLimit ?? preset.limit ?? 0, gap = o.perMinute === 0 ? 0 : Math.ceil(60000 / (o.perMinute || 30));
  const imap = { host: o.imapHost || preset.imap, port: Number(o.imapPort || 993), user, pass };
  let tx = o.transport || null, nextAt = 0, sentToday = null, supCache = null, supAt = 0;
  const sign = (id, what) => crypto.createHmac('sha256', secret).update(`${id}|${what}`).digest('hex').slice(0, 24);
  const transport = () => { if (configError) throw new Error(configError); return tx ||= require('nodemailer').createTransport({ ...cfg, auth: user ? { user, pass } : undefined }) };

  const friendly = e => {
    if (e && (e.code === 'EAUTH' || /535|Invalid login|Username and Password/i.test(e.message || ''))) { const err = new Error(`SMTP login failed for ${user}. Use an APP PASSWORD, not your normal password. ${preset.help || ''} (${e.message})`); err.code = 'EAUTH'; return err }
    if (e && ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'ESOCKET'].includes(e.code)) { const err = new Error(`Cannot reach SMTP server ${cfg.host}:${cfg.port} (${e.code}). Check host/port/secure and your network.`); err.code = e.code; return err }
    return e;
  };

  // ---------------- suppression list (the "mail list clean-up")
  const supMap = async fresh => { if (!supCache || fresh || Date.now() - supAt > 30000) { supCache = new Map((await store.all('suppressions')).map(s => [s.email, s])); supAt = Date.now() } return supCache };
  const self = {
    provider: provider || 'custom', host: cfg.host, tracking: trackOpens || trackClicks, store, secret, sign, addressOf, imap, lint, checkDomain, parseInbound,
    async isSuppressed(email) { return (await supMap()).get(addressOf(email)) || null },
    async suppressions() { return [...(await supMap(true)).values()] },
    /** Adds an address to the suppression list (it will be skipped by every send). Idempotent. */
    async suppress(email, reason, { detail = '', by = '', id = '', campaign = '' } = {}) {
      const e = addressOf(email); if (!EMAIL_RE.test(e)) throw new Error(`Not a valid address: ${email}`);
      const map = await supMap(); if (map.has(e)) return map.get(e);
      const rec = { email: e, reason, detail: String(detail).slice(0, 300), at: new Date().toISOString(), by, messageId: id, campaign };
      await store.put('suppressions', e, rec); map.set(e, rec); return rec;
    },
    async unsuppress(email) { const e = addressOf(email); await store.del('suppressions', e); (await supMap()).delete(e) },
    /** For your own mailing lists: splits addresses into ok / suppressed. */
    async filterRecipients(list) { const map = await supMap(true), ok = [], suppressed = []; for (const x of list) (map.has(addressOf(x)) ? suppressed : ok).push(x); return { ok, suppressed } },

    // ---------------- recording what happened (used by send errors, the bounce reader, the unsubscribe link)
    async recordBounce(email, { id = '', ref = '', detail = '', kind = 'hard', status = '', campaign = '' } = {}) {
      const e = addressOf(email), at = new Date().toISOString(), d = (status && !String(detail).includes(status) ? `${status} ${detail}` : String(detail)).trim(); // show the status code once
      if (kind === 'hard') { await store.addEvent({ messageId: id, type: 'bounce', email: e, detail: d, ref, at }); await self.suppress(e, 'hard_bounce', { detail: d, id, campaign }) }
      else if (kind === 'soft') {
        await store.addEvent({ messageId: id, type: 'soft_bounce', email: e, detail: d, ref, at });
        const since = Date.now() - 14 * 864e5, n = (await store.events()).filter(x => x.type === 'soft_bounce' && x.email === e && Date.parse(x.at) >= since).length;
        if (n >= 3) await self.suppress(e, 'soft_bounce_limit', { detail: `${n} soft bounces in 14 days. Last: ${d}`, id, campaign });
      } else if (kind === 'blocked') await store.addEvent({ messageId: id, type: 'blocked', email: e, detail: d, ref, at }); // our sender was refused: never remove the recipient for that
    },
    async recordComplaint(email, { id = '', ref = '', detail = 'Marked as spam', campaign = '' } = {}) { const e = addressOf(email); await store.addEvent({ messageId: id, type: 'complaint', email: e, detail, ref, at: new Date().toISOString() }); await self.suppress(e, 'complaint', { detail, id, campaign }) },
    async recordUnsubscribe(email, { id = '', ref = '', detail = 'Unsubscribed', campaign = '' } = {}) { const e = addressOf(email); await store.addEvent({ messageId: id, type: 'unsubscribe', email: e, detail, ref, at: new Date().toISOString() }); await self.suppress(e, 'unsubscribe', { detail, id, campaign }) },

    /** Reads bounce / spam-report mails from the mailbox (IMAP) and updates the suppression list. */
    processBounces: opts => processInbox(self, imap, opts),
    /** Same for raw mail text (e.g. a saved .eml). */
    processRaw: raw => processRaw(self, raw),

    /** Checks host, port and login without sending anything. */
    async verify() { try { await transport().verify(); return true } catch (e) { throw friendly(e) } },

    /**
     * Sends ONE mail (one recipient per call: each person gets their own tracking id).
     * Returns { id, messageId } or { skipped:true, reason } for suppressed addresses. Throws on SMTP failure.
     * transactional:true = password/invite style mail: no unsubscribe footer, still blocked for bounced/spam-reporting addresses.
     */
    async send({ to, subject, html, text, campaign = 'default', track = true, transactional = false, replyTo, attachments }) {
      if (!to || !EMAIL_RE.test(addressOf(to))) throw new Error(`send(): invalid recipient "${to}"`);
      if (/[\r\n]/.test(`${to}${subject}`)) throw new Error('send(): line breaks are not allowed in recipient or subject');
      const addr = addressOf(to), sup = await self.isSuppressed(addr);
      if (sup && !(transactional && ['unsubscribe', 'manual'].includes(sup.reason))) return { skipped: true, reason: sup.reason, email: addr };
      if (dailyLimit) {
        if (sentToday === null) { const d0 = new Date(); d0.setHours(0, 0, 0, 0); sentToday = (await store.messages()).filter(m => m.status === 'sent' && Date.parse(m.sentAt) >= d0.getTime()).length }
        if (sentToday >= dailyLimit) throw Object.assign(new Error(`Daily limit reached (${dailyLimit} mails/day for ${provider}). Sending more risks the account being blocked. Raise MAIL_DAILY_LIMIT only if your provider allows it.`), { code: 'ELIMIT' });
      }
      const id = crypto.randomBytes(12).toString('hex'), sentAt = new Date().toISOString();
      let body = html, plain = text || (html ? htmlToText(html) : '');
      const headers = { 'X-Mailkit-Id': id };
      if (html && track) {
        if (trackClicks) body = body.replace(/(<a\b[^>]*?\bhref\s*=\s*)(["'])(https?:\/\/[^"']+)\2/gi, (_, pre, q, url) => { const real = url.replace(/&amp;/g, '&'); return `${pre}${q}${baseUrl}/t/c/${id}?u=${b64u(real)}&amp;s=${sign(id, real)}${q}` });
        if (trackOpens) { const px = `<img src="${baseUrl}/t/o/${id}.gif" width="1" height="1" alt="" style="display:none;border:0">`; body = /<\/body>/i.test(body) ? body.replace(/<\/body>/i, `${px}</body>`) : body + px }
      }
      if (unsubOn && !transactional) {
        const link = `${baseUrl}/u/${id}?s=${sign(id, 'unsub')}`;
        headers['List-Unsubscribe'] = `<${link}>`; headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click'; // RFC 8058: Gmail/Yahoo "Unsubscribe" button
        if (body) { const f = `<p style="font-size:11px;color:#8a97a5;margin-top:16px">Don't want these emails? <a href="${link}">Unsubscribe</a></p>`; body = /<\/body>/i.test(body) ? body.replace(/<\/body>/i, `${f}</body>`) : body + f }
        plain += `\n\nUnsubscribe: ${link}\n`;
      }
      if (gap) { const wait = Math.max(0, nextAt - Date.now()); nextAt = Math.max(Date.now(), nextAt) + gap; if (wait) await sleep(wait) } // gentle sending rate protects your reputation
      try {
        const info = await transport().sendMail({ from, to, subject, text: plain || undefined, html: body, replyTo: replyTo || o.replyTo, attachments, headers });
        if (sentToday !== null) sentToday++;
        // the mail is already out: a logging failure must never be reported as a send failure (it would cause a duplicate on retry)
        try { await store.addMessage({ id, to: String(to), subject, campaign, sentAt, status: 'sent' }) } catch (le) { console.error(`mail sent to ${to} but analytics log failed: ${le.message}`) }
        return { id, messageId: info?.messageId, accepted: info?.accepted };
      } catch (e) {
        const err = friendly(e), v = fromSmtpError(e);
        try {
          await store.addMessage({ id, to: String(to), subject, campaign, sentAt, status: 'failed', error: String(err.message).slice(0, 300) });
          if (v.kind === 'hard' || v.kind === 'soft' || v.kind === 'blocked') await self.recordBounce(addr, { id, kind: v.kind, status: v.status, detail: String(e.response || e.message).slice(0, 250), campaign });
        } catch { /* logging must not hide the real error */ }
        err.bounce = v.kind; throw err;
      }
    },
    async stats(filter) { return computeStats(await store.messages(), await store.events(), filter) },
    /** Starts the tracking + unsubscribe + dashboard server. Needs TRACK_SECRET (16+ chars). */
    serve({ port = 8787, apiToken = '', dashboardUrl = '', trustProxy = false } = {}) {
      if (secret.length < 16) throw new Error('serve(): TRACK_SECRET must be at least 16 characters (it signs sessions and links).');
      return require('./server').createServer({ store, mailer: self, secret, sign, appName: o.appName, baseUrl, dashboardUrl: dashboardUrl || baseUrl, apiToken, trustProxy }).listen(port);
    },
  };
  return self;
}

function createMailerFromEnv(e = process.env, extra = {}) {
  const g = k => String(e[k] ?? '').trim();
  const sbUrl = g('SUPABASE_URL'), sbKey = g('SUPABASE_SERVICE_ROLE_KEY'), storeKind = g('TRACK_STORE') || 'file';
  if (storeKind === 'supabase' && (!sbUrl || !sbKey)) throw new Error('TRACK_STORE=supabase needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
  return createMailer({
    provider: g('MAIL_PROVIDER') || undefined, host: g('SMTP_HOST') || undefined, port: g('SMTP_PORT') || undefined,
    secure: g('SMTP_SECURE') === '' ? undefined : bool(g('SMTP_SECURE'), false),
    user: g('SMTP_USER'), pass: e.SMTP_PASS, from: g('MAIL_FROM') || undefined, appName: g('APP_NAME') || 'Mailer',
    baseUrl: g('TRACK_BASE_URL'), secret: g('TRACK_SECRET'), opens: bool(g('TRACK_OPENS'), true), clicks: bool(g('TRACK_CLICKS'), true), unsubscribe: bool(g('MAIL_UNSUBSCRIBE'), true),
    dailyLimit: g('MAIL_DAILY_LIMIT') === '' ? undefined : Number(g('MAIL_DAILY_LIMIT')), perMinute: g('MAIL_PER_MINUTE') === '' ? undefined : Number(g('MAIL_PER_MINUTE')),
    imapHost: g('IMAP_HOST') || undefined, imapPort: g('IMAP_PORT') || undefined,
    dataDir: g('TRACK_DIR') || path.join(process.cwd(), 'data'),
    store: storeKind === 'supabase' ? supabaseStore({ url: sbUrl, key: sbKey }) : undefined,
    ...extra,
  });
}

module.exports = { createMailer, createMailerFromEnv, fileStore, supabaseStore, computeStats, classify, parseInbound, lint, checkDomain, htmlToText, SCHEMA_SQL, PRESETS };
