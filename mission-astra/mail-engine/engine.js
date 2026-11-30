'use strict';
// Mission Astra mail engine: daily reminder digests over SMTP (ERPNext "Email Digest" style).
const { createMailerFromEnv } = require('./mailkit');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');

const env = (k, d = '') => String(process.env[k] ?? d).trim();
const need = k => { const v = env(k); if (!v) throw new Error(`Missing ${k} in .env`); return v };
const flags = new Set(process.argv.slice(2));
const flagVal = f => { const i = process.argv.indexOf(f); return i > -1 ? process.argv[i + 1] || '' : '' };
const TZ = env('TZ', 'Asia/Kolkata');
const LAUNCH = Date.parse('2027-01-01T00:00:00+05:30');
const LOG = path.join(__dirname, 'sent-log.json');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const isOpen = x => !['Completed', 'Resolved'].includes(x.status);
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function fetchState() {
  const base = need('SUPABASE_URL').replace(/\/$/, ''), key = need('SUPABASE_SERVICE_ROLE_KEY');
  const s = { tasks: [], clients: [], campaigns: [], issues: [], settings: [] };
  for (let off = 0; ; off += 500) {
    const r = await fetch(`${base}/rest/v1/mission_records?select=kind,id,owner,data&order=kind.asc,id.asc&limit=500&offset=${off}`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    if (!r.ok) throw new Error(`Supabase ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const page = await r.json();
    for (const row of page) if (s[row.kind]) s[row.kind].push({ ...row.data, id: row.id, owner: String(row.owner || '').trim().toLowerCase() });
    if (page.length < 500) break;
  }
  return s;
}

function gates(s) {
  const t = s.tasks.filter(x => x.required), c = s.clients, ack = c.filter(x => x.ack === 'Yes');
  const notified = c.filter(x => x.email === 'Delivered' || x.whatsapp === 'Delivered' || x.call === 'Connected' || x.ack === 'Yes');
  const st = s.settings.find(x => x.id === 'launch') || {};
  return [
    ['Required activities completed', t.length > 0 && t.every(x => x.status === 'Completed')],
    ['All clients notified', c.length > 0 && notified.length === c.length],
    ['Priority clients acknowledged', c.length > 0 && c.filter(x => x.priority === 'High').every(x => x.ack === 'Yes')],
    ['Overall acknowledgement >= 95%', c.length > 0 && ack.length / c.length >= 0.95],
    ['All campaign records completed', s.campaigns.length > 0 && s.campaigns.every(x => x.status === 'Completed')],
    ['No open critical issues', !s.issues.some(x => x.priority === 'Critical' && isOpen(x))],
    ['Client list verified', !!st.verified],
    ['Management approval', !!st.approved],
  ];
}

function ownerSections(s, owner, today) {
  const tasks = s.tasks.filter(t => t.owner === owner && isOpen(t));
  const clients = s.clients.filter(c => c.owner === owner);
  return {
    sections: [
      { title: 'Overdue activities', color: '#c0392b', items: tasks.filter(t => t.date < today).map(t => `${t.date} · ${t.title}${t.status === 'Blocked' ? ' (Blocked)' : ''}`) },
      { title: 'Due today', color: '#b9770e', items: tasks.filter(t => t.date === today).map(t => `${t.title} · ${t.status}`) },
      { title: 'Open issues assigned to you', color: '#c0392b', items: s.issues.filter(i => i.owner === owner && isOpen(i)).map(i => `[${i.priority}] ${i.title}`) },
      { title: 'Clients needing follow-up', color: '#1f6f8b', items: clients.filter(c => c.ack !== 'Yes' && c.followup && c.followup <= today).map(c => `${c.name} · follow-up ${c.followup}${c.priority === 'High' ? ' · HIGH PRIORITY' : ''}`) },
    ],
    footer: `${clients.filter(c => c.ack !== 'Yes').length} of your ${clients.length} clients are still awaiting acknowledgement.`,
  };
}

function managerSections(s, today) {
  const g = gates(s), days = Math.max(0, Math.ceil((LAUNCH - Date.now()) / 864e5));
  const byOwner = {};
  for (const t of s.tasks) if (isOpen(t) && t.date < today) (byOwner[t.owner || 'Unassigned'] ||= []).push(t);
  const noOwner = [...s.tasks.filter(t => isOpen(t) && !t.owner), ...s.issues.filter(i => isOpen(i) && !i.owner), ...s.clients.filter(c => !c.owner)].length;
  return {
    days, passed: g.filter(x => x[1]).length,
    sections: [
      { title: `Launch gates (${g.filter(x => x[1]).length}/${g.length} passed)`, color: '#1f6f8b', items: g.map(([n, ok]) => `${ok ? '✔' : '✘'} ${n}`) },
      { title: 'Overdue activities by owner', color: '#c0392b', items: Object.entries(byOwner).map(([o, l]) => `${o}: ${l.length}`) },
      { title: 'Open critical issues', color: '#c0392b', items: s.issues.filter(i => i.priority === 'Critical' && isOpen(i)).map(i => `${i.title} · ${i.owner || 'unassigned'}`) },
      { title: 'Needs an owner', color: '#b9770e', items: noOwner ? [`${noOwner} task(s), issue(s) or client(s) have no assigned owner`] : [] },
    ],
    footer: `${days} day(s) to go-live (01 Jan 2027, 00:00 IST). ${s.clients.length} clients tracked.`,
  };
}

function render(heading, sections, footer) {
  const live = sections.filter(x => x.items.length);
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;color:#1b2a3a;max-width:620px"><h2 style="margin:0 0 4px">🚀 ${esc(heading)}</h2>` +
    live.map(x => `<h3 style="margin:18px 0 6px;color:${x.color}">${esc(x.title)}${/\(\d+\/\d+/.test(x.title) ? '' : ` (${x.items.length})`}</h3><ul style="margin:0;padding-left:18px">${x.items.slice(0, 20).map(i => `<li style="margin:3px 0">${esc(i)}</li>`).join('')}${x.items.length > 20 ? `<li>…and ${x.items.length - 20} more</li>` : ''}</ul>`).join('') +
    `<p style="margin-top:20px;color:#5b6b7c">${esc(footer)}</p><p><a href="${esc(env('APP_URL', '#'))}">Open Mission Astra</a></p><p style="font-size:11px;color:#8a97a5">Automated reminder. No telephony or client messaging is sent by this engine.</p></div>`;
  const text = `${heading}\n` + live.map(x => `\n${x.title}\n${x.items.slice(0, 20).map(i => ` - ${i}`).join('\n')}`).join('\n') + `\n\n${footer}\n${env('APP_URL')}\n`;
  return { html, text, empty: !live.length };
}

const readLog = () => { try { const l = JSON.parse(fs.readFileSync(LOG, 'utf8')); return l.date === todayISO() ? l : { date: todayISO(), sent: [] } } catch { return { date: todayISO(), sent: [] } } };
const mailer = () => createMailerFromEnv(process.env, { appName: 'Mission Astra' });

async function runDigest({ dryRun = false, force = false } = {}) {
  const today = todayISO(), from = env('ACTIVE_FROM'), to = env('ACTIVE_TO');
  if (!force && ((from && today < from) || (to && today > to))) { log(`Outside mission window (${from}..${to}); nothing sent. Use --force to override.`); return { sent: 0, failed: 0 } }
  const s = await fetchState(), jobs = [];
  const owners = [...new Set([...s.tasks, ...s.issues, ...s.clients].map(x => x.owner).filter(Boolean))];
  for (const o of owners) { const d = ownerSections(s, o, today); jobs.push({ key: `${o}:owner`, to: o, ...d, heading: `Your Mission Astra reminders · ${today}`, subjectCounts: d.sections }) }
  const mgr = managerSections(s, today);
  for (const m of env('MANAGER_EMAILS').split(/[,\s;]+/).filter(Boolean)) jobs.push({ key: `${m.toLowerCase()}:manager`, to: m, ...mgr, heading: `Mission Astra daily summary · ${today}`, manager: true });
  const sentLog = readLog(), mx = dryRun ? null : mailer();
  if (mx) await mx.verify();
  if (mx && env('PROCESS_BOUNCES') === 'true') { // remove freshly bounced / spam-reporting addresses BEFORE sending today's mails
    try { log('bounce scan:', JSON.stringify(await mx.processBounces({ days: 7 }))) } catch (e) { log('WARN bounce scan failed:', e.message) }
  }
  if (dryRun) fs.mkdirSync(path.join(__dirname, 'previews'), { recursive: true });
  let sent = 0, failed = 0, skipped = 0;
  for (const j of jobs) {
    const body = render(j.heading, j.sections, j.footer);
    if (body.empty || (!force && sentLog.sent.includes(j.key))) { skipped++; continue }
    const subject = j.manager ? `Mission Astra · D-${j.days} · ${j.passed}/8 gates passed`
      : `Mission Astra · ${j.sections[0].items.length} overdue, ${j.sections[1].items.length} due today`;
    try {
      if (dryRun) { fs.writeFileSync(path.join(__dirname, 'previews', j.key.replace(/[^a-z0-9]+/gi, '_') + '.html'), body.html); log('[dry-run]', j.to, '|', subject) }
      else {
        const r = await mx.send({ to: j.to, subject, text: body.text, html: body.html, campaign: j.manager ? 'manager-daily' : 'owner-daily' });
        if (r.skipped) { skipped++; log(`SKIPPED ${j.to}: on the suppression list (${r.reason}).${j.manager ? ' This is a MANAGER address: fix it or restore it in the dashboard.' : ''}`); continue }
        sentLog.sent.push(j.key); fs.writeFileSync(LOG, JSON.stringify(sentLog)); log('sent', j.to, '|', subject);
      }
      sent++;
    } catch (e) { failed++; log('FAILED', j.to, e.message) }
  }
  log(`Digest done: ${sent} ${dryRun ? 'previewed' : 'sent'}, ${skipped} skipped (nothing to report / already sent / suppressed), ${failed} failed.`);
  return { sent, failed };
}

async function main() {
  if (flags.has('--test')) {
    const to = flagVal('--test') || env('MANAGER_EMAILS').split(/[,\s;]+/)[0]; if (!to) throw new Error('Usage: --test you@company.com');
    const mx = mailer(); await mx.verify();
    await mx.send({ to, subject: 'Mission Astra · SMTP test', text: 'Mail settings work. Daily reminders will be sent from this address.', campaign: 'smtp-test', track: false });
    return log('Test mail sent to', to);
  }
  if (flags.has('--once') || flags.has('--dry-run')) { const r = await runDigest({ dryRun: flags.has('--dry-run'), force: flags.has('--force') }); process.exit(r.failed ? 1 : 0) }
  const expr = env('DIGEST_CRON', '0 9 * * *');
  if (!cron.validate(expr)) throw new Error(`Invalid DIGEST_CRON: ${expr}`);
  cron.schedule(expr, () => runDigest().catch(e => log('Digest error:', e.message)), { timezone: TZ });
  if (env('PROCESS_BOUNCES') === 'true') {
    const bx = env('BOUNCE_CRON', '15 * * * *');
    cron.schedule(bx, () => mailer().processBounces({ days: 3 }).then(r => log('bounce scan:', JSON.stringify(r)), e => log('WARN bounce scan failed:', e.message)), { timezone: TZ });
  }
  log(`Mail engine running. Schedule "${expr}" (${TZ}). Ctrl+C to stop.`);
}
main().catch(e => { log('Error:', e.message); process.exit(1) });
