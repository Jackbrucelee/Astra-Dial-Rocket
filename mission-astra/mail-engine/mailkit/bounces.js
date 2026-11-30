'use strict';
/**
 * Bounce and spam-complaint handling.
 *  - classify():      is an SMTP / DSN error the ADDRESS's fault (hard), temporary (soft), or OUR sender being blocked (blocked)?
 *                     Only hard bounces and complaints are auto-removed. "blocked" never removes anyone, otherwise one
 *                     blacklisting of your server would wipe out your whole mail list.
 *  - parseInbound():  reads a bounce (DSN, RFC 3464) or a spam-complaint report (ARF, RFC 5965) from raw mail text.
 *  - processInbox():  reads those mails from your mailbox over IMAP (needs `npm i imapflow`).
 *  - processRaw():    same for raw text / .eml files (no IMAP needed).
 * Safety: an inbound report is only trusted when it carries OUR X-Mailkit-Id of a mail we really sent to that address,
 * so a forged bounce cannot remove random people from your list.
 */

const STATUS_RE = /\b([245])\.(\d{1,3})\.(\d{1,3})\b/;
const HARD_TEXT = /user unknown|unknown user|no such user|invalid (mailbox|recipient|address)|does not exist|doesn.?t exist|mailbox not found|recipient (address )?rejected|address rejected|undeliverable|no mailbox|account (has been )?(disabled|deleted)/i;
const BLOCK_TEXT = /spam|blocked|blacklist|blocklist|reputation|policy|rate.?limit|too many|throttl|not authenticated|dmarc|spf|dkim|relay|unsolicited|abuse/i;
const FULL_TEXT = /mailbox (is )?full|over quota|quota exceeded|insufficient storage/i;

/** -> { kind: 'ok'|'hard'|'soft'|'blocked'|'other', status } */
function classify({ code, status, text = '' } = {}) {
  const m = STATUS_RE.exec(status || '') || STATUS_RE.exec(text), sub = m ? `${m[1]}.${m[2]}.${m[3]}` : '';
  const cls = m ? +m[1] : code ? Math.floor(code / 100) : 0, mid = m ? +m[2] : 0;
  if (cls === 2) return { kind: 'ok', status: sub };
  if (cls === 4) return { kind: mid === 7 ? 'blocked' : 'soft', status: sub };
  if (cls !== 5) return { kind: 'other', status: sub };
  if (mid === 1 || sub === '5.2.1' || sub === '5.4.1') return { kind: 'hard', status: sub };   // 5.1.x unknown address, 5.4.1 Office365 "recipient not found"
  if (mid === 7) return { kind: 'blocked', status: sub };                                       // policy / authentication / reputation
  if (mid === 3) return { kind: 'other', status: sub };                                         // message too big etc.: not the address's fault
  if (sub === '5.2.2' || FULL_TEXT.test(text)) return { kind: 'soft', status: sub };            // mailbox full
  if (HARD_TEXT.test(text)) return { kind: 'hard', status: sub };
  if (BLOCK_TEXT.test(text)) return { kind: 'blocked', status: sub };
  return { kind: 'hard', status: sub };                                                          // other permanent (5xx) failure
}

/** Classify an error thrown by nodemailer during sendMail. */
function fromSmtpError(err) {
  if (!err) return { kind: 'other' };
  if (err.code === 'EAUTH' || (err.code && !err.responseCode && !/^E(ENVELOPE|MESSAGE)$/.test(err.code))) return { kind: 'other' }; // login / network problems say nothing about the address
  return classify({ code: err.responseCode, text: String(err.response || err.message || '') });
}

const unfold = raw => String(raw).replace(/\r\n/g, '\n').replace(/\n[ \t]+/g, ' ');

/** raw mail text -> [{ type:'bounce'|'complaint'|'unsubscribe', id, email, status, detail, ref, verdict }] */
function parseInbound(raw) {
  const t = unfold(raw);
  const id = (t.match(/^X-Mailkit-Id:\s*([a-f0-9]{24})/mi) || [])[1] || null;
  const ref = (t.match(/^Message-ID:\s*<?([^>\s]+)>?/mi) || [])[1] || null; // first Message-ID = the report's own
  const fb = t.match(/^Feedback-Type:\s*([\w-]+)/mi);
  if (fb) {
    const kind = fb[1].toLowerCase(), email = ((t.match(/^(?:Original-Rcpt-To|Removal-Recipient):\s*<?([^\s>]+)/mi) || [])[1] || '').toLowerCase();
    if (['abuse', 'fraud', 'virus', 'other'].includes(kind)) return [{ type: 'complaint', id, email, detail: `Spam report (ARF ${kind})`, ref }];
    if (kind === 'opt-out') return [{ type: 'unsubscribe', id, email, detail: 'Opt-out report', ref }];
    return [];
  }
  if (!/^Final-Recipient:/mi.test(t)) return [];
  const out = [];
  for (const block of t.split(/\n\s*\n/)) {
    const fr = block.match(/^Final-Recipient:\s*[\w-]+;\s*<?([^\s>;]+)/mi);
    if (!fr) continue;
    const action = ((block.match(/^Action:\s*(\w+)/mi) || [])[1] || 'failed').toLowerCase();
    if (action !== 'failed') continue; // "delayed" / "delivered" / "relayed" are not bounces
    const status = (block.match(/^Status:\s*(\d\.\d{1,3}\.\d{1,3})/mi) || [])[1] || '';
    const diag = ((block.match(/^Diagnostic-Code:\s*(?:[\w-]+;)?\s*(.+)$/mi) || [])[1] || '').trim();
    out.push({ type: 'bounce', id, email: fr[1].toLowerCase(), status, detail: diag.slice(0, 300), ref, verdict: classify({ status, text: diag }) });
  }
  return out;
}

/** Apply parsed reports to the mailer (suppression + events). Returns a summary. */
async function processRaw(mailer, raw, { seenRefs } = {}) {
  const sum = { bounces: 0, complaints: 0, unsubscribes: 0, ignored: 0, duplicate: 0 };
  const items = parseInbound(raw);
  if (!items.length) { sum.ignored++; return sum }
  const seen = seenRefs || new Set((await mailer.store.events()).filter(e => e.ref).map(e => `${e.ref}|${e.email}`));
  for (const it of items) {
    const msg = it.id ? await mailer.store.getMessage(it.id) : null;
    const known = msg && (!it.email || mailer.addressOf(msg.to) === it.email || items.length === 1);
    if (!known) { sum.ignored++; continue }             // not ours / forged: never act on it
    const email = mailer.addressOf(msg.to), key = `${it.ref}|${email}`;
    if (it.ref && seen.has(key)) { sum.duplicate++; continue }
    if (it.ref) seen.add(key);
    const meta = { id: msg.id, ref: it.ref, detail: it.detail, campaign: msg.campaign };
    if (it.type === 'complaint') { await mailer.recordComplaint(email, meta); sum.complaints++ }
    else if (it.type === 'unsubscribe') { await mailer.recordUnsubscribe(email, meta); sum.unsubscribes++ }
    else { await mailer.recordBounce(email, { ...meta, kind: it.verdict.kind, status: it.verdict.status }); sum.bounces++ }
  }
  return sum;
}

/** Read bounce / complaint mails from the mailbox over IMAP (read-only: nothing is moved or deleted). */
async function processInbox(mailer, imap, { days = 7 } = {}) {
  let ImapFlow;
  try { ({ ImapFlow } = require('imapflow')) } catch { throw new Error('Reading bounces needs IMAP support: run  npm i imapflow') }
  if (!imap?.host) throw new Error('IMAP host unknown. Set IMAP_HOST (and IMAP_PORT) in .env');
  const c = new ImapFlow({ host: imap.host, port: imap.port || 993, secure: true, auth: { user: imap.user, pass: imap.pass }, logger: false });
  const total = { scanned: 0, bounces: 0, complaints: 0, unsubscribes: 0, ignored: 0, duplicate: 0 };
  const seen = new Set((await mailer.store.events()).filter(e => e.ref).map(e => `${e.ref}|${e.email}`));
  await c.connect();
  const lock = await c.getMailboxLock('INBOX');
  try {
    const since = new Date(Date.now() - days * 864e5);
    const uids = await c.search({ since, or: [{ from: 'mailer-daemon' }, { from: 'postmaster' }, { subject: 'undeliverable' }, { subject: 'delivery status' }, { subject: 'returned mail' }, { subject: 'failure notice' }, { subject: 'delivery failure' }, { subject: 'abuse' }, { body: 'X-Mailkit-Id' }] }, { uid: true });
    for (const uid of uids || []) {
      const msg = await c.fetchOne(String(uid), { source: true }, { uid: true });
      if (!msg?.source || msg.source.length > 3e6) continue;
      total.scanned++;
      const s = await processRaw(mailer, msg.source.toString('utf8'), { seenRefs: seen });
      for (const k of Object.keys(s)) total[k] += s[k];
    }
  } finally { lock.release(); await c.logout().catch(() => {}) }
  return total;
}

module.exports = { classify, fromSmtpError, parseInbound, processRaw, processInbox };
