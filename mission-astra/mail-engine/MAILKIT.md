# mailkit/: reusable mail, list clean-up and analytics (any project)

Copy the whole `mailkit/` folder into any Node project, then `npm i nodemailer` (and `npm i imapflow` for bounce reading). `engine.js` only holds the Mission Astra rules (who gets what); everything else is in `mailkit/`.

```js
const { createMailerFromEnv } = require('./mailkit');
const mailer = createMailerFromEnv();                 // SMTP_USER, SMTP_PASS, TRACK_* ...
await mailer.verify();                                // login check, sends nothing
const r = await mailer.send({ to, subject, html, campaign: 'welcome' });
if (r.skipped) console.log('not sent:', r.reason);   // hard_bounce | complaint | unsubscribe | manual | soft_bounce_limit
const stats = await mailer.stats({ campaign: 'welcome' });
const { ok, suppressed } = await mailer.filterRecipients(myOwnList);   // for lists you keep elsewhere
```

## 1. Two-line mail setup
`SMTP_USER=you@gmail.com` and `SMTP_PASS=<app password>`. Gmail, Outlook/Hotmail, Yahoo and Zoho are detected from the address, spaces in a Gmail app password are removed, a wrong login says "use an app password". Custom domain: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`. Office 365 work accounts may have SMTP basic auth switched off by the tenant admin.

## 2. Keeping mail out of spam
No tool can promise inbox placement. This is what is automatic and what only you can do.

| Automatic | Your part (DNS / habits) |
|---|---|
| Plain-text version added to every HTML mail | Send from a domain you own, not a free mailbox, for anything bulk |
| `List-Unsubscribe` + one-click header and footer link (needs `TRACK_BASE_URL`) | SPF, DKIM, DMARC records: run `npm run doctor` |
| Gentle sending speed (`MAIL_PER_MINUTE`, default 30) and daily cap (Gmail 450/day default) | Tracking host on your own https subdomain, not an IP/ngrok |
| Bounced, spam-reporting and unsubscribed addresses are never mailed again | Send only to people who expect the mail; start small and ramp up |
| Header-injection protection, signed links | Run `lint` on templates: `node mailkit/cli.js lint mail.html "Subject"` |

Tracking pixels and rewritten links add a little spam risk. Set `TRACK_OPENS=false` / `TRACK_CLICKS=false`, or `track:false` per mail, if deliverability matters more than analytics.

## 3. Bounces, spam reports and the suppression list ("mail list auto-clean")
Every address that should not be mailed lands on one **suppression list**; `send()` skips it automatically, and `filterRecipients()` does the same for your own lists.

| Event | Detected how | Result |
|---|---|---|
| Hard bounce (address does not exist, 5.1.x, 5.4.1) | SMTP error at send time, or the bounce mail that arrives later | removed at once |
| Soft bounce (mailbox full, temporary) | same | counted; 3 in 14 days removes |
| "Blocked" (5.7.x: the receiver refused US) | same | recorded, **nobody removed** (otherwise one blacklisting would empty your list) |
| Spam report ("Report spam") | feedback-loop report (ARF) | removed at once |
| Unsubscribe | one-click header or footer link | removed at once |
| Manual | dashboard / `suppress add` | removed |

**Gmail and most providers accept a mail to a wrong address and report the failure later as a bounce mail in your inbox**, so you need the bounce reader: `npm i imapflow`, set `PROCESS_BOUNCES=true` (the engine scans before every digest and, with `npm start`, hourly), or run `npm run bounces`. It reads your mailbox read-only over IMAP with the same app password. A saved `.eml` can be processed with `npm run bounces -- --eml file.eml`.
A report is only trusted if it carries the `X-Mailkit-Id` of a mail you really sent to that address, so a forged bounce cannot remove random people.

**Honest limits on spam reports:** Gmail never tells senders who clicked "Report spam". Other providers (for example Yahoo) offer feedback loops, but you must register your own sending domain or IP with each of them, and that is not possible when you send through a Gmail/Outlook mailbox with an app password. So with an app-password setup expect few or no spam reports, and a low number does not prove nobody reported you. The unsubscribe link is the best protection: people who would otherwise report you unsubscribe instead. If you later move to your own domain or a sending service, point its feedback-loop address at the mailbox that `IMAP_*` reads and `bounces` will pick the reports up. Bounces after SMTP acceptance are only seen if the bounce mail reaches that same mailbox.

Restoring an address (dashboard, **Suppression list**) puts it back; if it bounces again it is removed again.

## 4. Analytics dashboard
`npm run serve`, then open `DASHBOARD_URL/login`. Tabs: Overview (sent, delivered, failed, bounced, spam reports, unsubscribed, suppressed, opened, not opened, clicked, list-health warning at >2% bounces or >0.1% spam reports), Recipients, Bounces, Spam & unsubscribes, Suppression list (with Restore and manual add), Users, Roles & permissions, Audit log, CSV exports. Terminal: `npm run stats`.
Opens are approximate (image loads; Apple Mail Privacy Protection and scanners pre-load images, blocked images never report). Events within 10 s of sending are ignored as scanners. Clicks are more reliable than opens.
Tracked links go through your server: if it is down those links fail. Use `track:false` for mails that must always work.

## 5. Users, passwords, roles and permissions
**Nobody ever sets or sees another person's password.** An admin enters email + role, the person gets a one-time link (72 h, single use) and chooses their own password (12+ characters). "Resend invite" / "Send reset link" make a new link; "Forgot password" works the same for everyone and never reveals which emails exist.

First admin: `npm run create-admin -- you@company.com`, open the printed link once. Lost access: `npm run reset-password -- you@company.com`.

| Permission | Allows |
|---|---|
| analytics.view | overview totals and rates |
| recipients.view | recipient-level list |
| bounces.view / complaints.view | bounce list / spam reports and unsubscribes |
| suppression.view / suppression.manage | see / add and restore |
| export.csv | CSV downloads (also needs the matching view permission) |
| users.view / users.manage | see / invite, edit, disable, delete users |
| roles.manage | create roles, change role permissions |
| audit.view | audit log |

Built-in roles: **Admin** (everything, fixed), **Manager** (all views, suppression, exports), **Viewer** (overview only). Admins can edit Manager/Viewer, create custom roles, and give single users extra **Allow** or **Deny** exceptions ("Deny" always wins). Permission checks run on the server for every request; hidden buttons are not the protection.

Safeguards: you can only give permissions you hold yourself; you cannot edit someone with more access than you, or yourself; the last active admin cannot be demoted, disabled or deleted; editing, disabling or a password change signs the user out at once; 5 wrong passwords per address and IP block sign-in for 15 minutes; every sign-in, invite, role change, restore and export is in the audit log.
Technical: passwords are scrypt-hashed; sessions are signed HttpOnly SameSite=Strict cookies (12 h); forms carry CSRF tokens; strict Content-Security-Policy and no client-side JavaScript; CSV exports neutralise spreadsheet formulas. **Serve it over https only** (reverse proxy, Cloudflare Tunnel, Render...), and set `TRUST_PROXY=true` only behind your own proxy.

## 6. Storage
`TRACK_STORE=file` (default): private files in `data/` (back them up). `TRACK_STORE=supabase`: run `npm run schema` once and paste the SQL in Supabase (needed for GitHub Actions, which has no disk). Row-level security is on with no policies, so only the service-role key can read it; keep that key in `.env` or GitHub secrets only.
Your own store: pass `store` with `addMessage/addEvent/messages/getMessage/events/all/get/put/del`.

## 7. Commands
`test <to>`, `serve`, `create-admin`, `reset-password`, `users`, `stats`, `bounces`, `suppress list|add|remove`, `doctor [domain]`, `lint <file>`, `schema`. Run `node mailkit/cli.js help`.
