#!/usr/bin/env node
'use strict';
/** node mailkit/cli.js <command>   (use  node --env-file=.env mailkit/cli.js ...  or the npm scripts) */
const fs = require('fs');
const { createMailerFromEnv, SCHEMA_SQL, lint, checkDomain } = require('./index');
const { makeUsers } = require('./users');
const A = require('./auth');

const HELP = `mailkit commands
  test <to>                    check login and send one plain test mail
  serve                        tracking + unsubscribe + analytics dashboard server
  create-admin <email> [name]  first admin: prints a one-time "set your password" link
  reset-password <email>       prints a one-time link (lock-out recovery)
  users                        list dashboard users
  stats [campaign]             summary in the terminal
  bounces [--days N] [--eml file ...]   read bounce / spam-report mails (IMAP, or saved .eml files) and update the suppression list
  suppress list | add <email> [note] | remove <email>
  doctor [domain] [--selector=NAME]     spam-readiness check: SPF, DKIM, DMARC, tracking host, limits
  lint <file.html> [subject]   content check for spam-filter triggers
  schema                       SQL for Supabase storage (TRACK_STORE=supabase)`;

(async () => {
  const [cmd, ...args] = process.argv.slice(2), log = (...a) => console.log(new Date().toISOString(), ...a);
  const flag = n => { const i = args.findIndex(a => a === n || a.startsWith(n + '=')); return i < 0 ? undefined : args[i].includes('=') ? args[i].split('=')[1] : args[i + 1] };
  if (!cmd || cmd === 'help') return console.log(HELP);
  if (cmd === 'schema') return console.log(SCHEMA_SQL);
  if (cmd === 'lint') {
    if (!args[0]) throw new Error('Usage: lint <file.html> [subject]');
    const w = lint({ subject: args[1] || '', html: fs.readFileSync(args[0], 'utf8'), bulk: true });
    return console.log(w.length ? w.map(x => `${x.level.toUpperCase().padEnd(5)} ${x.msg}`).join('\n') : 'No problems found.');
  }
  const env = process.env, mailer = createMailerFromEnv(env, { appName: env.APP_NAME || 'Mailer' });
  const port = Number(env.TRACK_PORT || 8787), dashUrl = env.DASHBOARD_URL || env.TRACK_BASE_URL || `http://localhost:${port}`;
  const users = () => makeUsers({ store: mailer.store, mailer, appName: env.APP_NAME || 'Mailer', dashboardUrl: dashUrl });
  const root = { email: 'cli', perms: new Set(A.ALL) };

  if (cmd === 'test') {
    if (!args[0]) throw new Error('Usage: test you@x.com');
    await mailer.verify();
    await mailer.send({ to: args[0], subject: 'Mail test', text: 'Mail settings work.', campaign: 'smtp-test', track: false, transactional: true });
    return log(`Test mail sent to ${args[0]} via ${mailer.provider} (${mailer.host})`);
  }
  if (cmd === 'serve') {
    mailer.serve({ port, apiToken: env.DASHBOARD_TOKEN || '', dashboardUrl: dashUrl, trustProxy: ['true', '1'].includes(String(env.TRUST_PROXY).toLowerCase()) });
    const n = (await users().list()).length;
    log(`Server on :${port}. Dashboard: ${dashUrl}/login`);
    if (!n) log('No dashboard users yet. Run:  node mailkit/cli.js create-admin you@company.com');
    if (!/^https:/i.test(dashUrl)) log('WARNING: not https. Put this behind an HTTPS proxy before real use (cookies and links need it).');
    return;
  }
  if (cmd === 'create-admin') {
    if (!args[0]) throw new Error('Usage: create-admin you@company.com [Name]');
    const r = await users().create(root, { email: args[0], name: args.slice(1).join(' '), role: 'admin' }, { mail: false });
    return console.log(`Admin ${r.user.email} created.\nOpen this link once (valid 72 h) and choose your own password:\n${r.link}`);
  }
  if (cmd === 'reset-password') {
    const u = await users().get(args[0]); if (!u) throw new Error('No such user');
    const r = await users().sendLink(u, u.pwHash ? 'reset' : 'invite', { mail: false });
    return console.log(`One-time link (valid ${u.pwHash ? '1 hour' : '72 hours'}):\n${r.link}`);
  }
  if (cmd === 'users') { for (const u of await users().list()) console.log(`${u.email.padEnd(34)} ${u.role.padEnd(10)} ${u.status}`); return }
  if (cmd === 'stats') {
    const s = await mailer.stats({ campaign: args[0] }), { recipients, topLinks, bounces, complaints, unsubscribes, ...rest } = s;
    console.log(JSON.stringify({ ...rest, suppressed: (await mailer.suppressions()).length }, null, 2)); return;
  }
  if (cmd === 'suppress') {
    const [sub, email, ...note] = args;
    if (sub === 'add') { await mailer.suppress(email, 'manual', { detail: note.join(' '), by: 'cli' }); return log('suppressed', email) }
    if (sub === 'remove') { await mailer.unsuppress(email); return log('restored', email) }
    for (const s of await mailer.suppressions()) console.log(`${s.email.padEnd(36)} ${s.reason.padEnd(18)} ${s.at.slice(0, 10)} ${s.detail}`);
    return;
  }
  if (cmd === 'bounces') {
    const eml = args.indexOf('--eml');
    if (eml > -1) {
      const t = { bounces: 0, complaints: 0, unsubscribes: 0, ignored: 0, duplicate: 0 };
      for (const f of args.slice(eml + 1)) { const s = await mailer.processRaw(fs.readFileSync(f, 'utf8')); for (const k of Object.keys(t)) t[k] += s[k] }
      return log('processed', JSON.stringify(t));
    }
    return log('bounce scan', JSON.stringify(await mailer.processBounces({ days: Number(flag('--days') || 7) })));
  }
  if (cmd === 'doctor') {
    const domain = args.find(a => !a.startsWith('--')) || String(env.SMTP_USER || '').split('@')[1] || '';
    const sel = flag('--selector'), rows = await checkDomain(domain, sel ? { selectors: [sel] } : {});
    const base = env.TRACK_BASE_URL || '';
    if (!base) rows.push({ check: 'Tracking host', status: 'info', detail: 'TRACK_BASE_URL not set: no open/click tracking and no unsubscribe link/header. Add one before bulk sending.' });
    else if (!/^https:/i.test(base)) rows.push({ check: 'Tracking host', status: 'fail', detail: 'Use https:// for TRACK_BASE_URL (http links in mail are flagged).' });
    else if (/localhost|127\.0\.0\.1|^https?:\/\/\d|ngrok|trycloudflare|loca\.lt/i.test(base)) rows.push({ check: 'Tracking host', status: 'warn', detail: 'Temporary/IP tracking hosts hurt reputation. Use your own subdomain, e.g. mail-track.yourcompany.com.' });
    else rows.push({ check: 'Tracking host', status: 'ok', detail: base });
    rows.push({ check: 'Unsubscribe', status: base && env.MAIL_UNSUBSCRIBE !== 'false' ? 'ok' : 'warn', detail: base ? 'List-Unsubscribe + one-click header and footer link are added automatically.' : 'Needs TRACK_BASE_URL.' });
    let imap = 'ok'; try { require.resolve('imapflow') } catch { imap = 'warn' }
    rows.push({ check: 'Bounce reading', status: imap, detail: imap === 'ok' ? `IMAP ${mailer.imap.host || '(set IMAP_HOST)'}` : 'imapflow not installed: run  npm i imapflow  so bounced addresses are removed automatically.' });
    for (const r of rows) console.log(`${r.status.toUpperCase().padEnd(5)} ${r.check.padEnd(14)} ${r.detail}`);
    return console.log('\nNo checker can promise inbox placement. Also: send only to people who expect your mail, keep the list clean (bounces are removed automatically), and ramp volume up slowly.');
  }
  console.log(HELP);
})().catch(e => { console.error(new Date().toISOString(), 'Error:', e.message); process.exit(1) });
