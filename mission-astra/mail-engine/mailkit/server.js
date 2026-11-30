'use strict';
/**
 * One small HTTP server (no framework, no client-side JavaScript):
 *   public:   /t/o/<id>.gif  /t/c/<id>  /u/<id>  /health
 *   sign-in:  /login  /set-password  /forgot
 *   private:  /dashboard (tabs by permission)  /export/*.csv  /api/stats  /account
 * Put it behind HTTPS (reverse proxy, Cloudflare Tunnel, Render...) before real use.
 */
const http = require('http');
const A = require('./auth');
const { makeUsers, UserError } = require('./users');
const { computeStats } = require('./analytics');

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const SEC = {
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY',
};
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ist = iso => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '-');
const b64u = s => Buffer.from(s, 'utf8').toString('base64url');
const unb64u = s => Buffer.from(s, 'base64url').toString('utf8');
const csvCell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }; // leading ' stops spreadsheet formula injection
const csv = rows => rows.map(r => r.map(csvCell).join(',')).join('\n') + '\n';

const CSS = `:root{--bg:#f6f8fa;--fg:#1b2a3a;--card:#fff;--mut:#5b6b7c;--line:#e2e8ee;--pri:#1f6f8b}@media(prefers-color-scheme:dark){:root{--bg:#10151b;--fg:#e6edf3;--card:#18202a;--mut:#9aa8b6;--line:#2a3542;--pri:#4aa3c2}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px Segoe UI,Arial,sans-serif}.wrap{max-width:1200px;margin:0 auto;padding:16px 20px 40px}
h1{font-size:20px;margin:0}h2{font-size:15px;margin:24px 0 8px}a{color:var(--pri)}.s{font-size:12px;color:var(--mut)}
.top{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px}nav{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid var(--line);margin-bottom:16px}
nav a{padding:8px 12px;text-decoration:none;color:var(--mut);border-bottom:2px solid transparent}nav a.on{color:var(--fg);border-color:var(--pri);font-weight:600}
.g{display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px}.c{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px}.n{font-size:24px;font-weight:600}.l{color:var(--mut)}
.w{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:10px;margin-bottom:8px}table{border-collapse:collapse;width:100%}th,td{padding:8px 10px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}td.nw{white-space:nowrap}
.b{display:inline-block;padding:2px 8px;border-radius:99px;font-size:12px;background:var(--line)}.clicked,.ok,.active{background:#1e8449;color:#fff}.opened{background:#1f6f8b;color:#fff}.failed,.bounced,.complained,.hard,.fail,.disabled{background:#c0392b;color:#fff}.not-opened,.soft,.warn,.invited,.blocked{background:#b9770e;color:#fff}
form.i{display:inline}button,.btn{font:inherit;padding:6px 12px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg);cursor:pointer;text-decoration:none;display:inline-block}button.p{background:var(--pri);color:#fff;border-color:var(--pri)}button.d{color:#c0392b}
input,select{font:inherit;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg);max-width:100%}label{display:block;margin:10px 0 4px;color:var(--mut)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin:8px 0}.fl{padding:10px 12px;border-radius:8px;margin:8px 0;border:1px solid var(--line);background:var(--card)}.fl.err{border-color:#c0392b;color:#c0392b}.fl.good{border-color:#1e8449}
.auth{max-width:380px;margin:12vh auto;padding:0 16px}.auth input{width:100%}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:end}`;

const shell = (title, inner) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body>${inner}</body></html>`;
const flashBox = f => (f ? `<div class="fl ${f.error ? 'err' : 'good'}">${esc(f.text)}${f.link ? `<div class="s" style="margin-top:6px">The mail could not be sent${f.mailError ? ` (${esc(f.mailError)})` : ''}. Give this one-time link to the user privately:</div><input readonly style="width:100%;margin-top:4px" value="${esc(f.link)}">` : ''}</div>` : '');
const badge = s => `<span class="b ${esc(String(s).replace(/ /g, '-'))}">${esc(s)}</span>`;
const table = (heads, rows, empty = 'Nothing yet') => `<div class="w"><table><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr>${rows.length ? rows.join('') : `<tr><td colspan="${heads.length}" class="s">${esc(empty)}</td></tr>`}</table></div>`;
const hidden = (csrf, o = {}) => `<input type="hidden" name="csrf" value="${esc(csrf)}">` + Object.entries(o).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
const REASON = { hard_bounce: 'Hard bounce', soft_bounce_limit: 'Repeated soft bounces', complaint: 'Marked as spam', unsubscribe: 'Unsubscribed', manual: 'Added manually' };

const TABS = [['overview', 'Overview', 'analytics.view'], ['recipients', 'Recipients', 'recipients.view'], ['bounces', 'Bounces', 'bounces.view'], ['complaints', 'Spam & unsubscribes', 'complaints.view'], ['suppression', 'Suppression list', 'suppression.view'], ['users', 'Users', 'users.view'], ['roles', 'Roles & permissions', 'users.view'], ['audit', 'Audit log', 'audit.view']];

function createServer(ctx) {
  const { store, mailer, secret, appName = 'Mail analytics', apiToken = '' } = ctx;
  const users = makeUsers({ store, mailer, appName, dashboardUrl: ctx.dashboardUrl || ctx.baseUrl });
  const secureCookie = /^https:/i.test(ctx.dashboardUrl || ctx.baseUrl || '');
  const ipOf = req => (ctx.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '') || req.socket.remoteAddress || '';
  const cookies = req => Object.fromEntries(String(req.headers.cookie || '').split(/;\s*/).filter(Boolean).map(c => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)] }));
  const readBody = req => new Promise((ok, no) => { let b = '', n = 0; req.on('data', c => { n += c.length; if (n > 1e5) { no(new Error('Request too large')); req.destroy() } else b += c }); req.on('end', () => ok(new URLSearchParams(b))); req.on('error', no) });
  const html = (res, body, status = 200, extra = {}) => res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...SEC, ...extra }).end(body);
  const redirect = (res, loc, extra = {}) => res.writeHead(303, { Location: loc, ...SEC, ...extra }).end();
  const sessCookie = v => `mk_sid=${v}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${v ? 43200 : 0}${secureCookie ? '; Secure' : ''}`;
  const record = (messageId, type, url, req) => store.addEvent({ messageId, type, url, ua: String(req.headers['user-agent'] || '').slice(0, 200), at: new Date().toISOString() }).catch(e => console.error('event not saved:', e.message));

  async function session(req) {
    const ck = cookies(req).mk_sid, s = A.readSession(secret, ck); if (!s) return null;
    const user = await users.get(s.e);
    if (!user || user.status !== 'active' || (user.sv || 1) !== s.v) return null;
    const roles = await users.roles();
    return { user, roles, perms: A.effective(user, roles), csrf: A.csrfFor(secret, ck), actor: { email: user.email, perms: A.effective(user, roles) } };
  }

  const authPage = (title, body, flash) => shell(`${appName} - ${title}`, `<div class="auth"><h1>${esc(appName)}</h1><div class="s">${esc(title)}</div>${flashBox(flash)}<div class="card">${body}</div></div>`);
  const loginForm = (email = '') => `<form method="post" action="/login"><label>Email</label><input name="email" type="email" required autocomplete="username" value="${esc(email)}"><label>Password</label><input name="password" type="password" required autocomplete="current-password"><p><button class="p">Sign in</button></p><p class="s"><a href="/forgot">Forgot password / first sign-in</a></p></form>`;
  const pwForm = token => `<form method="post" action="/set-password"><input type="hidden" name="token" value="${esc(token)}"><label>New password</label><input name="password" type="password" required minlength="12" autocomplete="new-password"><label>Repeat password</label><input name="confirm" type="password" required minlength="12" autocomplete="new-password"><p class="s">At least 12 characters, with letters and a number or symbol.</p><p><button class="p">Save password and sign in</button></p></form>`;

  // ------------------------------------------------------------------ tab renderers
  const filterStats = (st, perms) => ({ ...st, recipients: perms.has('recipients.view') ? st.recipients : [], bounces: perms.has('bounces.view') ? st.bounces : [], complaints: perms.has('complaints.view') ? st.complaints : [], unsubscribes: perms.has('complaints.view') ? st.unsubscribes : [] });
  const card = (n, label, sub = '') => `<div class="c"><div class="n">${esc(n)}</div><div class="l">${esc(label)}</div><div class="s">${esc(sub)}</div></div>`;

  const T = {
    overview: (S, st, q, sup) => {
      const bad = st.bounceRate > 2 || st.complaintRate > 0.1;
      const camps = Object.entries(st.campaigns).map(([n, c]) => `<tr><td><a href="?tab=overview&campaign=${encodeURIComponent(n)}">${esc(n)}</a></td><td>${c.sent}</td><td>${c.failed}</td><td>${c.bounced}</td><td>${c.complained}</td><td>${c.opened} (${c.openRate}%)</td><td>${c.notOpened}</td><td>${c.clicked} (${c.clickRate}%)</td></tr>`);
      const links = Object.entries(st.topLinks).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([u, n]) => `<tr><td>${esc(u)}</td><td>${n}</td></tr>`);
      return `<div class="g">${card(st.sent, 'Sent')}${card(st.delivered, 'Delivered', 'sent minus bounced')}${card(st.failed, 'Failed', 'rejected by SMTP')}${card(st.bounced, 'Bounced', st.bounceRate + '%')}${card(st.complained, 'Spam reports', st.complaintRate + '%')}${card(st.unsubscribed, 'Unsubscribed')}${card(sup, 'Suppressed', 'removed from list')}${card(st.opened, 'Opened', st.openRate + '%')}${card(st.notOpened, 'Not opened')}${card(st.clicked, 'Clicked', st.clickRate + '%')}</div>
<div class="fl ${bad ? 'err' : 'good'}">${bad ? 'Needs attention: ' : 'List health OK: '}bounce rate ${st.bounceRate}% (keep under 2%), spam-report rate ${st.complaintRate}% (keep under 0.1%).${bad ? ' Check the Bounces tab and remove bad addresses at the source.' : ''}</div>
<div class="s">Opens are approximate (image loads). Events within 10 s of sending are ignored as scanners. Spam reports only arrive from providers that send feedback loops, so a low number does not prove nobody clicked "Report spam".</div>
<h2>Campaigns</h2>${table(['Campaign', 'Sent', 'Failed', 'Bounced', 'Spam', 'Opened', 'Not opened', 'Clicked'], camps, 'No mails yet')}<h2>Top links</h2>${table(['Link', 'Clicks'], links, 'No clicks yet')}`;
    },
    recipients: (S, st, q) => {
      const needle = String(q.get('q') || '').toLowerCase();
      const rows = st.recipients.filter(r => !needle || r.to.toLowerCase().includes(needle)).slice(0, 500).map(r => `<tr><td>${esc(r.to)}</td><td>${esc(r.campaign)}</td><td>${esc(r.subject)}</td><td class="nw">${ist(r.sentAt)}</td><td>${badge(r.state)}${r.error ? `<div class="s">${esc(r.error)}</div>` : ''}</td><td>${r.opens}</td><td class="nw">${ist(r.firstOpenAt)}</td><td>${r.clicks}</td></tr>`);
      return `<form method="get" class="row"><input type="hidden" name="tab" value="recipients"><div><label>Search email</label><input name="q" value="${esc(needle)}"></div><button>Search</button>${S.perms.has('export.csv') ? `<a class="btn" href="/export/recipients.csv">Download CSV</a>` : ''}</form><h2>Recipients (latest 500)</h2>${table(['To', 'Campaign', 'Subject', 'Sent (IST)', 'Status', 'Opens', 'First open', 'Clicks'], rows, 'No mails yet')}`;
    },
    bounces: (S, st) => `<div class="s">Hard bounces (address does not exist) are removed from the mail list automatically. Soft bounces (mailbox full, temporary) are counted; 3 within 14 days also removes the address. "Blocked" means a receiver rejected US (spam policy, authentication): nobody is removed for that, fix the sender setup instead (run <code>doctor</code>).</div>${S.perms.has('export.csv') ? '<p><a class="btn" href="/export/bounces.csv">Download CSV</a></p>' : ''}${table(['Time (IST)', 'Email', 'Type', 'Reason', 'Campaign'], st.bounces.map(b => `<tr><td class="nw">${ist(b.at)}</td><td>${esc(b.email)}</td><td>${badge(b.type)}</td><td>${esc(b.detail)}</td><td>${esc(b.campaign)}</td></tr>`), 'No bounces recorded')}`,
    complaints: (S, st) => `<h2>Marked as spam</h2><div class="s">Only providers with feedback loops report this, and only to senders who registered their own domain or IP with them. Gmail never reports individual complainers, and mail sent through a Gmail/Outlook mailbox generally gets no reports, so an empty list does not prove nobody complained. Everyone listed here is removed from the mail list automatically.</div>${table(['Time (IST)', 'Email', 'Source', 'Campaign'], st.complaints.map(c => `<tr><td class="nw">${ist(c.at)}</td><td>${esc(c.email)}</td><td>${esc(c.detail)}</td><td>${esc(c.campaign)}</td></tr>`), 'No spam reports recorded')}<h2>Unsubscribed</h2>${table(['Time (IST)', 'Email', 'Campaign'], st.unsubscribes.map(c => `<tr><td class="nw">${ist(c.at)}</td><td>${esc(c.email)}</td><td>${esc(c.campaign)}</td></tr>`), 'Nobody has unsubscribed')}`,
    suppression: (S, st, q, sup, list) => {
      const can = S.perms.has('suppression.manage');
      const rows = list.sort((a, b) => (a.at < b.at ? 1 : -1)).map(s => `<tr><td>${esc(s.email)}</td><td>${badge(REASON[s.reason] || s.reason)}</td><td>${esc(s.detail || '')}</td><td class="nw">${ist(s.at)}</td><td>${esc(s.by || 'system')}</td><td>${can ? `<form class="i" method="post" action="/suppression/remove">${hidden(S.csrf, { email: s.email })}<button class="d">Restore</button></form>` : ''}</td></tr>`);
      return `<div class="s">Addresses here are skipped by every send. Restoring puts an address back on the list; if it bounces again it is removed again.</div>${S.perms.has('export.csv') ? '<p><a class="btn" href="/export/suppression.csv">Download CSV</a></p>' : ''}${table(['Email', 'Why', 'Detail', 'Since (IST)', 'By', ''], rows, 'Nobody is suppressed')}${can ? `<h2>Add an address manually</h2><form method="post" action="/suppression/add" class="row">${hidden(S.csrf)}<div><label>Email</label><input name="email" type="email" required></div><div><label>Note</label><input name="note" maxlength="120"></div><button class="p">Suppress</button></form>` : ''}`;
    },
    users: async (S, st, q, sup, list, flash) => {
      const all = await users.list(), roles = S.roles, can = S.perms.has('users.manage');
      const allowedRoles = Object.values(roles).filter(r => A.subset(A.effective({ role: r.name }, roles), S.perms));
      const roleOpts = sel => allowedRoles.map(r => `<option value="${esc(r.name)}" ${r.name === sel ? 'selected' : ''}>${esc(r.label)}</option>`).join('');
      const editing = can && q.get('edit') ? all.find(u => u.email === q.get('edit')) : null;
      const rows = all.map(u => {
        const me = u.email === S.user.email, mine = can && !me;
        const act = mine ? `<a class="btn" href="?tab=users&edit=${encodeURIComponent(u.email)}">Edit</a> <form class="i" method="post" action="/users/resend">${hidden(S.csrf, { email: u.email })}<button>${u.pwHash ? 'Send reset link' : 'Resend invite'}</button></form> <form class="i" method="post" action="/users/status">${hidden(S.csrf, { email: u.email, disabled: u.status === 'disabled' ? '0' : '1' })}<button>${u.status === 'disabled' ? 'Enable' : 'Disable'}</button></form> <a class="btn d" href="?tab=users&confirmdelete=${encodeURIComponent(u.email)}">Delete</a>` : me ? '<span class="s">(you)</span>' : '';
        return `<tr><td>${esc(u.name || '')}<div class="s">${esc(u.email)}</div></td><td>${esc(roles[u.role]?.label || u.role)}${(u.grant?.length || u.deny?.length) ? `<div class="s">+${u.grant.length} allowed, -${u.deny.length} denied</div>` : ''}</td><td>${badge(u.status)}</td><td class="nw">${ist(u.lastLogin)}</td><td>${act}</td></tr>`;
      });
      let edit = '';
      const del = can ? all.find(u => u.email === q.get('confirmdelete') && u.email !== S.user.email) : null;
      if (del) edit = `<div class="fl err"><b>Delete ${esc(del.email)}?</b> They lose access immediately. Mail history is kept.<form method="post" action="/users/delete" style="margin-top:8px">${hidden(S.csrf, { email: del.email })}<button class="d">Yes, delete</button> <a class="btn" href="?tab=users">Cancel</a></form></div>`;
      if (editing) {
        const eff = roleName => new Set(roles[roleName]?.perms || []);
        edit = `<h2>Edit ${esc(editing.email)}</h2><form method="post" action="/users/update" class="card">${hidden(S.csrf, { email: editing.email })}<label>Name</label><input name="name" value="${esc(editing.name || '')}"><label>Role</label><select name="role">${roleOpts(editing.role)}</select><p class="s">Per-user exceptions on top of the role. "Deny" always wins. Admin role ignores exceptions.</p>${table(['Permission', 'Role default', 'For this user'], A.ALL.filter(p => S.perms.has(p)).map(p => { const st = editing.grant?.includes(p) ? 'allow' : editing.deny?.includes(p) ? 'deny' : 'inherit'; return `<tr><td>${esc(A.PERMS[p])}<div class="s">${p}</div></td><td>${eff(editing.role).has(p) ? 'Yes' : 'No'}</td><td><select name="perm:${p}">${['inherit', 'allow', 'deny'].map(o => `<option ${o === st ? 'selected' : ''}>${o}</option>`).join('')}</select></td></tr>` }), '')}<p><button class="p">Save</button> <a class="btn" href="?tab=users">Cancel</a></p><p class="s">Saving signs this user out so the new access applies immediately.</p></form>`;
      }
      return `${table(['User', 'Role', 'Status', 'Last sign-in', ''], rows, 'No users')}${edit}${can ? `<h2>Invite a user</h2><form method="post" action="/users/create" class="card">${hidden(S.csrf)}<div class="row"><div><label>Email</label><input name="email" type="email" required></div><div><label>Name</label><input name="name"></div><div><label>Role</label><select name="role">${roleOpts('viewer')}</select></div><button class="p">Send invite</button></div><p class="s">The person receives a one-time link and chooses their own password. You never see or set it. Fine-tune permissions after creating (Edit).</p></form>` : ''}`;
    },
    roles: async (S, st, q, sup, list, flash) => {
      const roles = S.roles, can = S.perms.has('roles.manage'), names = Object.keys(roles), all = await users.list();
      const head = ['Permission', ...names.map(n => `${esc(roles[n].label)}<div class="s">${all.filter(u => u.role === n).length} user(s)</div>`)];
      const rows = A.ALL.map(p => `<tr><td>${esc(A.PERMS[p])}<div class="s">${p}</div></td>${names.map(n => { const on = roles[n].perms.includes(p), lock = roles[n].locked || !can || (!on && !S.perms.has(p)); return `<td><input type="checkbox" name="p:${esc(n)}:${p}" ${on ? 'checked' : ''} ${lock ? 'disabled' : ''}></td>` }).join('')}</tr>`);
      const askRole = q.get('confirmdelete'), del = can ? names.filter(n => !roles[n].builtin).map(n => n === askRole ? `<span class="fl err" style="display:inline-block">Delete role "${esc(n)}"? <form class="i" method="post" action="/roles/delete">${hidden(S.csrf, { role: n })}<button class="d">Yes, delete</button></form> <a class="btn" href="?tab=roles">Cancel</a></span>` : `<a class="btn d" href="?tab=roles&confirmdelete=${encodeURIComponent(n)}">Delete role "${esc(n)}"</a>`).join(' ') : '';
      return `<div class="s">Tick what each role may do. Admin is fixed (everything). You can only give a permission you hold yourself. People get their role's permissions plus any per-user exceptions (Users, Edit).</div><form method="post" action="/roles/save">${hidden(S.csrf)}${table(head, rows, '')}${can ? '<p><button class="p">Save permissions</button></p><p class="s">Changes apply immediately to everyone with that role.</p>' : ''}</form>${can ? `<h2>New role</h2><form method="post" action="/roles/create" class="row">${hidden(S.csrf)}<div><label>Name (letters, numbers, - _)</label><input name="name" required pattern="[a-z][a-z0-9_-]{1,31}" placeholder="support-lead"></div><button class="p">Create role</button></form><p>${del}</p>` : ''}`;
    },
    audit: async () => {
      const rows = (await store.all('audit')).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 200).map(a => `<tr><td class="nw">${ist(a.at)}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td><td>${esc(a.detail)}</td></tr>`);
      return table(['Time (IST)', 'Who', 'Action', 'Detail'], rows, 'Nothing logged');
    },
  };

  async function dashboard(S, q, flash, forceTab) {
    const allowed = TABS.filter(t => S.perms.has(t[2])), okTab = t => allowed.some(a => a[0] === t);
    const tab = forceTab && okTab(forceTab) ? forceTab : forceTab ? allowed[0]?.[0] : q.get('tab') || allowed[0]?.[0]; // after an action, never lose its message just because the actor cannot view that tab
    const def = TABS.find(t => t[0] === tab);
    if (!def || !S.perms.has(def[2])) return { status: 403, body: shell('Forbidden', `<div class="auth"><h1>No access</h1><p>Your role does not include this page.</p><p><a href="/dashboard">Back</a></p></div>`) };
    const camp = q.get('campaign') || undefined;
    const needsStats = ['overview', 'recipients', 'bounces', 'complaints'].includes(tab);
    const st = needsStats ? filterStats(computeStats(await store.messages(), await store.events(), { campaign: camp }), S.perms) : null;
    const sup = (tab === 'overview' || tab === 'suppression') ? await store.all('suppressions') : [];
    const inner = await T[tab](S, st, q, sup.length, sup, flash);
    const nav = allowed.map(([k, label]) => `<a class="${k === tab ? 'on' : ''}" href="?tab=${k}">${esc(label)}</a>`).join('');
    return { status: 200, body: shell(`${appName} analytics`, `<div class="wrap"><div class="top"><div><h1>${esc(appName)} · mail analytics${camp ? ` · ${esc(camp)}` : ''}</h1>${camp ? '<div class="s"><a href="?tab=overview">All campaigns</a></div>' : ''}</div><div class="s">${esc(S.user.name || S.user.email)} · ${esc(S.roles[S.user.role]?.label || S.user.role)} · <a href="/account">Account</a> <form class="i" method="post" action="/logout">${hidden(S.csrf)}<button>Sign out</button></form></div></div><nav>${nav}</nav>${flashBox(flash)}${inner}</div>`) };
  }
  const account = (S, flash) => shell('Account', `<div class="wrap"><div class="top"><h1>My account</h1><a href="/dashboard">Back to dashboard</a></div>${flashBox(flash)}<div class="card"><b>${esc(S.user.email)}</b><div class="s">Role: ${esc(S.roles[S.user.role]?.label || S.user.role)}</div><div class="s">Can: ${[...S.perms].map(p => esc(p)).join(', ') || 'nothing'}</div></div><h2>Change password</h2><form method="post" action="/account/password" class="card">${hidden(S.csrf)}<label>Current password</label><input type="password" name="current" required autocomplete="current-password"><label>New password</label><input type="password" name="next" required minlength="12" autocomplete="new-password"><label>Repeat new password</label><input type="password" name="confirm" required minlength="12" autocomplete="new-password"><p><button class="p">Change password</button></p><p class="s">You will be signed out everywhere after changing it.</p></form></div>`);

  // ------------------------------------------------------------------ POST actions (need a session + CSRF)
  const needs = (S, perm) => { if (!S.perms.has(perm)) throw new UserError('You do not have permission for that.') };
  const linkFlash = (r, text) => ({ text: r.mailed ? `${text} Mail sent.` : text, link: r.mailed ? '' : r.link, mailError: r.error });
  const ACTIONS = {
    '/suppression/add': async (S, b) => { needs(S, 'suppression.manage'); const e = mailer.addressOf(b.get('email')); if (!A.EMAIL_RE.test(e)) throw new UserError('Enter a valid email.'); await mailer.suppress(e, 'manual', { detail: String(b.get('note') || '').slice(0, 120), by: S.user.email }); users.audit(S.user.email, 'suppression.add', e); return { tab: 'suppression', flash: { text: `${e} suppressed.` } } },
    '/suppression/remove': async (S, b) => { needs(S, 'suppression.manage'); const e = mailer.addressOf(b.get('email')); await mailer.unsuppress(e); users.audit(S.user.email, 'suppression.restore', e); return { tab: 'suppression', flash: { text: `${e} restored to the mail list.` } } },
    '/users/create': async (S, b) => { needs(S, 'users.manage'); const r = await users.create(S.actor, { email: b.get('email'), name: b.get('name'), role: b.get('role') }); return { tab: 'users', flash: linkFlash(r, `Invitation created for ${r.user.email}.`) } },
    '/users/update': async (S, b) => { needs(S, 'users.manage'); const grant = [], deny = []; for (const p of A.ALL) { const v = b.get(`perm:${p}`); if (v === 'allow') grant.push(p); else if (v === 'deny') deny.push(p) } const u = await users.update(S.actor, b.get('email'), { role: b.get('role'), grant, deny, name: b.get('name') }); return { tab: 'users', flash: { text: `Saved ${u.email}.` } } },
    '/users/resend': async (S, b) => { needs(S, 'users.manage'); const r = await users.resend(S.actor, b.get('email')); return { tab: 'users', flash: linkFlash(r, `New link created for ${b.get('email')}.`) } },
    '/users/status': async (S, b) => { needs(S, 'users.manage'); const u = await users.setStatus(S.actor, b.get('email'), b.get('disabled') === '1'); return { tab: 'users', flash: { text: `${u.email} is now ${u.status}.` } } },
    '/users/delete': async (S, b) => { needs(S, 'users.manage'); await users.remove(S.actor, b.get('email')); return { tab: 'users', flash: { text: 'User deleted.' } } },
    '/roles/create': async (S, b) => {
      needs(S, 'roles.manage'); const name = String(b.get('name') || '').trim().toLowerCase();
      if (!A.ROLE_RE.test(name) || S.roles[name]) throw new UserError('Role name must be unique: letters, numbers, - or _, 2-32 characters.');
      await store.put('roles', name, { name, label: name, perms: [] }); users.audit(S.user.email, 'role.create', name);
      return { tab: 'roles', flash: { text: `Role "${name}" created with no permissions. Tick what it may do and save.` } };
    },
    '/roles/delete': async (S, b) => {
      needs(S, 'roles.manage'); const n = b.get('role'), r = S.roles[n];
      if (!r || r.builtin) throw new UserError('Only custom roles can be deleted.');
      if ((await users.list()).some(u => u.role === n)) throw new UserError('Some users still have this role. Move them to another role first.');
      await store.del('roles', n); users.audit(S.user.email, 'role.delete', n); return { tab: 'roles', flash: { text: `Role "${n}" deleted.` } };
    },
    '/roles/save': async (S, b) => {
      needs(S, 'roles.manage'); const changes = [];
      for (const r of Object.values(S.roles)) {
        if (r.locked) continue;
        const next = A.ALL.filter(p => b.has(`p:${r.name}:${p}`)), added = next.filter(p => !r.perms.includes(p)), removed = r.perms.filter(p => !next.includes(p));
        if (!added.length && !removed.length) continue;
        if (added.some(p => !S.perms.has(p))) throw new UserError('You can only give a role permissions that you hold yourself.');
        await store.put('roles', r.name, { name: r.name, label: r.label, perms: next }); changes.push(`${r.name} +[${added}] -[${removed}]`);
      }
      if (changes.length) users.audit(S.user.email, 'role.update', changes.join('; '));
      return { tab: 'roles', flash: { text: changes.length ? 'Permissions saved.' : 'No changes.' } };
    },
  };

  const filtered = (st, perms) => filterStats(st, perms);

  return http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://x'), p = u.pathname, isGet = req.method === 'GET' || req.method === 'HEAD', isPost = req.method === 'POST';
      if (!isGet && !isPost) return void res.writeHead(405).end();
      let m;
      // ---------- public: health, tracking, unsubscribe
      if (p === '/health') return void res.writeHead(200).end('ok');
      if ((m = p.match(/^\/t\/o\/([a-f0-9]{24})\.gif$/))) {
        if (req.method === 'GET') await record(m[1], 'open', null, req);
        return void res.writeHead(200, { 'Content-Type': 'image/gif', 'Content-Length': GIF.length, 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0' }).end(GIF);
      }
      if ((m = p.match(/^\/t\/c\/([a-f0-9]{24})$/))) {
        let url = ''; try { url = unb64u(u.searchParams.get('u') || '') } catch { /* invalid */ }
        if (!/^https?:\/\//i.test(url) || !A.safeEq(u.searchParams.get('s') || '', ctx.sign(m[1], url))) return void res.writeHead(400, { 'Content-Type': 'text/plain' }).end('Invalid link');
        if (req.method === 'GET') await record(m[1], 'click', url, req);
        return void res.writeHead(302, { Location: url, 'Cache-Control': 'no-store' }).end();
      }
      if ((m = p.match(/^\/u\/([a-f0-9]{24})$/))) {
        if (!A.safeEq(u.searchParams.get('s') || '', ctx.sign(m[1], 'unsub'))) return void html(res, authPage('Unsubscribe', '<p>This unsubscribe link is not valid.</p>'), 400);
        const qs = `?s=${encodeURIComponent(u.searchParams.get('s'))}`;
        if (isGet) return void html(res, authPage('Unsubscribe', `<p>Stop receiving these emails?</p><form method="post" action="/u/${m[1]}${qs}"><button class="p">Yes, unsubscribe me</button></form><p class="s">Opening this page alone changes nothing.</p>`));
        const msg = await store.getMessage(m[1]);
        if (msg) await mailer.recordUnsubscribe(mailer.addressOf(msg.to), { id: msg.id, campaign: msg.campaign, detail: 'Clicked unsubscribe' });
        return void html(res, authPage('Unsubscribed', '<p>You have been unsubscribed. You will not receive further emails of this kind.</p>'));
      }
      // ---------- sign-in pages
      if (isPost && req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) return void html(res, authPage('Blocked', '<p>Cross-site request blocked.</p>'), 403);
      if (p === '/login') {
        if (isGet) return void html(res, authPage('Sign in', loginForm()));
        const b = await readBody(req);
        try { const user = await users.login(b.get('email'), b.get('password'), ipOf(req)); return void redirect(res, '/dashboard', { 'Set-Cookie': sessCookie(A.makeSession(secret, user)) }) }
        catch (e) { if (!(e instanceof UserError)) throw e; return void html(res, authPage('Sign in', loginForm(b.get('email')), { error: true, text: e.message }), 401) }
      }
      if (p === '/forgot') {
        if (isGet) return void html(res, authPage('Reset or first sign-in', `<form method="post" action="/forgot"><label>Your email</label><input name="email" type="email" required><p><button class="p">Email me a link</button></p><p class="s">If an active account exists, a one-time link is sent. New users: use the invitation mail you received.</p></form>`));
        const b = await readBody(req); await users.forgot(b.get('email'));
        return void html(res, authPage('Check your mail', '<p>If that address has an account, a link is on its way.</p><p><a href="/login">Back to sign in</a></p>'));
      }
      if (p === '/set-password') {
        if (isGet) { const t = u.searchParams.get('token'), r = await users.peekToken(t); return void html(res, r ? authPage(r.token.purpose === 'invite' ? 'Welcome: choose your password' : 'Choose a new password', pwForm(t)) : authPage('Link problem', '<p>This link is invalid or has expired. Ask your admin for a new invitation, or use "Forgot password".</p>'), r ? 200 : 400) }
        const b = await readBody(req), t = b.get('token');
        try {
          if (b.get('password') !== b.get('confirm')) throw new UserError('The two passwords do not match.');
          const user = await users.setPassword(t, b.get('password'));
          return void redirect(res, '/dashboard', { 'Set-Cookie': sessCookie(A.makeSession(secret, user)) });
        } catch (e) { if (!(e instanceof UserError)) throw e; return void html(res, authPage('Choose your password', pwForm(t), { error: true, text: e.message }), 400) }
      }
      if (p === '/') return void redirect(res, '/dashboard');

      // ---------- API token (read-only, for scripts)
      const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (p === '/api/stats' && apiToken && bearer && A.safeEq(bearer, apiToken)) {
        return void res.writeHead(200, { 'Content-Type': 'application/json', ...SEC }).end(JSON.stringify(filtered(computeStats(await store.messages(), await store.events(), { campaign: u.searchParams.get('campaign') || undefined }), new Set(['analytics.view']))));
      }

      // ---------- everything below needs a signed-in user
      const S = await session(req);
      if (!S) return void (isGet ? redirect(res, '/login', { 'Set-Cookie': sessCookie('') }) : html(res, authPage('Session expired', '<p>Please <a href="/login">sign in</a> again.</p>'), 401));

      if (isGet && p === '/dashboard') { const r = await dashboard(S, u.searchParams); return void html(res, r.body, r.status) }
      if (isGet && p === '/account') return void html(res, account(S));
      if (isGet && p === '/api/stats') { if (!S.perms.has('analytics.view')) return void res.writeHead(403, SEC).end('Forbidden'); return void res.writeHead(200, { 'Content-Type': 'application/json', ...SEC }).end(JSON.stringify(filtered(computeStats(await store.messages(), await store.events(), { campaign: u.searchParams.get('campaign') || undefined }), S.perms))) }
      if (isGet && (m = p.match(/^\/export\/(recipients|bounces|suppression)\.csv$/))) {
        const need = { recipients: 'recipients.view', bounces: 'bounces.view', suppression: 'suppression.view' }[m[1]];
        if (!S.perms.has('export.csv') || !S.perms.has(need)) return void res.writeHead(403, SEC).end('Forbidden');
        const st = computeStats(await store.messages(), await store.events());
        const rows = m[1] === 'recipients' ? [['to', 'campaign', 'subject', 'sent_at', 'status', 'opens', 'clicks'], ...st.recipients.map(r => [r.to, r.campaign, r.subject, r.sentAt, r.state, r.opens, r.clicks])]
          : m[1] === 'bounces' ? [['time', 'email', 'type', 'reason', 'campaign'], ...st.bounces.map(b => [b.at, b.email, b.type, b.detail, b.campaign])]
            : [['email', 'reason', 'detail', 'since', 'by'], ...(await store.all('suppressions')).map(s => [s.email, s.reason, s.detail || '', s.at, s.by || 'system'])];
        users.audit(S.user.email, 'export', m[1]);
        return void res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${m[1]}.csv"`, ...SEC }).end(csv(rows));
      }
      if (isPost) {
        const b = await readBody(req);
        if (!A.safeEq(b.get('csrf') || '', S.csrf)) return void html(res, authPage('Blocked', '<p>Security check failed (CSRF). Reload the page and try again.</p>'), 403);
        if (p === '/logout') return void redirect(res, '/login', { 'Set-Cookie': sessCookie('') });
        if (p === '/account/password') {
          try { await users.changePassword(S.user, b.get('current'), b.get('next'), b.get('confirm')); return void html(res, authPage('Password changed', '<p>Password changed. Please <a href="/login">sign in</a> again.</p>'), 200, { 'Set-Cookie': sessCookie('') }) }
          catch (e) { if (!(e instanceof UserError)) throw e; return void html(res, account(S, { error: true, text: e.message }), 400) }
        }
        const act = ACTIONS[p];
        if (!act) return void res.writeHead(404, SEC).end('Not found');
        try { const r = await act(S, b); const d = await dashboard((await session(req)) || S, new URLSearchParams(), r.flash, r.tab); return void html(res, d.body, d.status) }
        catch (e) { if (!(e instanceof UserError)) throw e; const d = await dashboard(S, new URLSearchParams(), { error: true, text: e.message }, p.startsWith('/roles') ? 'roles' : p.startsWith('/suppression') ? 'suppression' : 'users'); return void html(res, d.body, 400) }
      }
      res.writeHead(404, SEC).end('Not found');
    } catch (e) { console.error('server error:', e.message); res.writeHead(500, { 'Content-Type': 'text/plain' }).end('Server error') }
  });
}

module.exports = { createServer, makeUsers };
