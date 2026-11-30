'use strict';
/** Deliverability helpers. No tool can guarantee inbox placement; these catch the common causes of spam-foldering. */
const dns = require('dns').promises;

const FREE = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'yahoo.in', 'ymail.com', 'zoho.com', 'zoho.in']);
const SPAM_WORDS = /\b(free money|winner|you(?:'| a)re selected|100% free|act now|click here|limited time|guaranteed|no obligation|earn \$|cash bonus|lottery|urgent action)\b/i;
const SHORTENERS = /https?:\/\/(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|cutt\.ly|rb\.gy)\//i;

/** Content check -> [{ level:'warn'|'info', msg }] */
function lint({ subject = '', html = '', text = '', hasUnsubscribe = false, bulk = false } = {}) {
  const out = [], add = (level, msg) => out.push({ level, msg });
  const plain = text || String(html).replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ');
  if (!subject.trim()) add('warn', 'Empty subject line.');
  if (subject.length > 78) add('info', 'Subject is longer than 78 characters and will be cut off.');
  const letters = subject.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 8 && letters === letters.toUpperCase()) add('warn', 'Subject is ALL CAPS.');
  if ((subject.match(/!/g) || []).length > 1) add('warn', 'Several exclamation marks in the subject.');
  if (SPAM_WORDS.test(`${subject} ${plain}`)) add('warn', 'Contains typical spam phrases (e.g. "free money", "act now", "click here").');
  if (html && !text) add('info', 'No plain-text version supplied (mailkit adds one automatically).');
  const links = [...String(html).matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
  if (links.length > 10) add('warn', `${links.length} links: many links look like bulk mail.`);
  if (SHORTENERS.test(html)) add('warn', 'URL shortener used (bit.ly, tinyurl...). Shorteners are widely blocked: use the full link.');
  if (/https?:\/\/\d{1,3}(\.\d{1,3}){3}/.test(html)) add('warn', 'Link points to a raw IP address. Use a domain name.');
  if (/href=["']http:\/\//i.test(html)) add('info', 'Some links use http:// instead of https://.');
  for (const [, href, label] of links) {
    const shown = label.replace(/<[^>]+>/g, '').trim(), m = shown.match(/^(?:https?:\/\/)?([a-z0-9.-]+\.[a-z]{2,})(?:\/|$)/i);
    try { if (m && new URL(href).hostname.replace(/^www\./, '') !== m[1].toLowerCase().replace(/^www\./, '')) add('warn', `Link text shows ${m[1]} but goes to ${new URL(href).hostname}: looks like phishing to filters.`) } catch { /* relative link */ }
  }
  if (Buffer.byteLength(html || '') > 100 * 1024) add('warn', 'HTML is over 100 KB: Gmail clips long mails.');
  if (/<img\b/i.test(html) && plain.replace(/\s+/g, '').length < 50) add('warn', 'Almost no text next to images (image-only mail is often flagged).');
  if (bulk && !hasUnsubscribe) add('warn', 'Bulk mail without an unsubscribe link.');
  return out;
}

const txt = async (r, name) => { try { return (await r.resolveTxt(name)).map(a => a.join('')) } catch { return [] } };

/** DNS check of the sending domain -> [{ check, status:'ok'|'warn'|'fail'|'info', detail }] */
async function checkDomain(domain, { resolver = dns, selectors = ['google', 'selector1', 'selector2', 'default', 'k1', 's1', 'zoho', 'mail'] } = {}) {
  const d = String(domain || '').toLowerCase().trim(), out = [], add = (check, status, detail) => out.push({ check, status, detail });
  if (!d) { add('Domain', 'fail', 'No domain given. Use: doctor yourcompany.com'); return out }
  if (FREE.has(d)) {
    add('Domain', 'info', `${d} is a free mailbox provider. Its SPF/DKIM are managed by the provider, you cannot change DNS. Reputation is shared and daily limits are low (about 500/day on Gmail). For company mail use a domain you own.`);
    return out;
  }
  const spf = (await txt(resolver, d)).filter(t => /^v=spf1\b/i.test(t));
  if (!spf.length) add('SPF', 'fail', 'No SPF record. Add one that includes your mail provider.');
  else if (spf.length > 1) add('SPF', 'fail', 'More than one SPF record: receivers treat this as an error. Merge them into one.');
  else {
    const s = spf[0], lookups = (s.match(/\b(include:|a\b|mx\b|ptr\b|exists:|redirect=)/gi) || []).length;
    if (/\+all\b|\s\?all\b/.test(s)) add('SPF', 'fail', `SPF ends in an open rule (${s.match(/[+?]all/)[0]}): anyone can send as you.`);
    else if (!/[-~]all\b/.test(s)) add('SPF', 'warn', 'SPF has no "-all" or "~all" ending.');
    else add('SPF', 'ok', s.length > 80 ? s.slice(0, 80) + '...' : s);
    if (lookups > 10) add('SPF lookups', 'warn', `About ${lookups} DNS lookups; the limit is 10, beyond that SPF fails.`);
  }
  let dkim = '';
  for (const sel of selectors) { const r = await txt(resolver, `${sel}._domainkey.${d}`); if (r.some(t => /v=DKIM1|p=/.test(t))) { dkim = sel; break } }
  dkim ? add('DKIM', 'ok', `Key found for selector "${dkim}".`) : add('DKIM', 'warn', `No DKIM key at the common selectors (${selectors.join(', ')}). If your provider uses another selector, run: doctor ${d} --selector=NAME. Otherwise enable DKIM signing in your mail provider.`);
  const dm = (await txt(resolver, `_dmarc.${d}`)).find(t => /^v=DMARC1/i.test(t));
  if (!dm) add('DMARC', 'fail', 'No DMARC record. Gmail and Yahoo expect one for bulk senders. Start with: v=DMARC1; p=none; rua=mailto:you@' + d);
  else { const p = (dm.match(/\bp=(\w+)/i) || [])[1]; add('DMARC', /none/i.test(p) ? 'warn' : 'ok', /none/i.test(p) ? 'Policy is p=none (monitor only). Fine to start; move to quarantine once reports look clean.' : `Policy p=${p}.`) }
  let mx = []; try { mx = await resolver.resolveMx(d) } catch { /* none */ }
  mx.length ? add('MX', 'ok', `${mx.length} mail server(s).`) : add('MX', 'warn', 'No MX record: replies and bounce mails cannot reach this domain.');
  return out;
}

module.exports = { lint, checkDomain, FREE };
