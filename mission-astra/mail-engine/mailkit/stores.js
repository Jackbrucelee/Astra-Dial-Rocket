'use strict';
/**
 * Storage for mailkit. Both stores expose the same async API:
 *   addMessage / addEvent / messages / getMessage / events       (mail log + tracking events)
 *   all(coll) / get(coll,key) / put(coll,key,data) / del(coll,key)  (suppressions, users, roles, tokens, audit)
 * You can pass your own object with the same methods as `store`.
 */
const fs = require('fs');
const path = require('path');
const COLL_RE = /^[a-z_]{1,32}$/;

/** Default: append-only JSONL files in a private folder. Safe for several processes (sender + web server). */
function fileStore(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const F = n => path.join(dir, n);
  const read = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean) } catch { return [] } };
  const append = (f, o) => fs.appendFileSync(f, JSON.stringify(o) + '\n', { mode: 0o600 });
  const kv = c => { if (!COLL_RE.test(c)) throw new Error('bad collection name'); return F(`kv-${c}.jsonl`) };
  const fold = c => { const m = new Map(); for (const r of read(kv(c))) r.del ? m.delete(r.k) : m.set(r.k, r.d); return m };
  return {
    kind: 'file',
    async addMessage(m) { append(F('mail-messages.jsonl'), m) },
    async addEvent(e) { append(F('mail-events.jsonl'), e) },
    async messages() { return read(F('mail-messages.jsonl')) },
    async getMessage(id) { return read(F('mail-messages.jsonl')).find(m => m.id === id) || null },
    async events() { return read(F('mail-events.jsonl')) },
    async all(c) { return [...fold(c).values()] },
    async get(c, k) { return fold(c).get(k) || null },
    async put(c, k, d) { append(kv(c), { k, d }) },
    async del(c, k) { append(kv(c), { k, del: true }) },
  };
}

/** Supabase (service-role key, server side only). Run `node mailkit/cli.js schema` once. Needed for GitHub Actions (no disk). */
function supabaseStore({ url, key }) {
  const base = String(url).replace(/\/$/, ''), h = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const req = async (method, p, body, extra = {}) => {
    const r = await fetch(`${base}/rest/v1/${p}`, { method, headers: { ...h, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new Error(`Supabase ${method} ${p.split('?')[0]} ${r.status}: ${(await r.text()).slice(0, 160)}${r.status === 404 ? '  (tables missing? run: npm run schema, paste the SQL in Supabase once)' : ''}`);
    return r;
  };
  const pages = async p => {
    const rows = [];
    for (let off = 0; ; off += 1000) {
      const page = await (await req('GET', `${p}${p.includes('?') ? '&' : '?'}limit=1000&offset=${off}`)).json();
      rows.push(...page); if (page.length < 1000) break;
    }
    return rows;
  };
  const q = encodeURIComponent, min = { Prefer: 'return=minimal' };
  const toMsg = r => ({ id: r.id, to: r.to_email, subject: r.subject, campaign: r.campaign, sentAt: r.sent_at, status: r.status, error: r.error });
  return {
    kind: 'supabase',
    addMessage: m => req('POST', 'mail_messages', { id: m.id, to_email: m.to, subject: m.subject, campaign: m.campaign, sent_at: m.sentAt, status: m.status, error: m.error || null }, min),
    addEvent: e => req('POST', 'mail_events', { message_id: e.messageId || null, type: e.type, url: e.url || null, ua: e.ua || null, email: e.email || null, detail: e.detail || null, ref: e.ref || null, at: e.at }, min),
    async messages() { return (await pages('mail_messages?select=*&order=sent_at.asc')).map(toMsg) },
    async getMessage(id) { const r = await (await req('GET', `mail_messages?select=*&id=eq.${q(id)}&limit=1`)).json(); return r[0] ? toMsg(r[0]) : null },
    async events() { return (await pages('mail_events?select=*&order=at.asc')).map(r => ({ messageId: r.message_id, type: r.type, url: r.url, ua: r.ua, email: r.email, detail: r.detail, ref: r.ref, at: r.at })) },
    async all(c) { return (await pages(`mail_kv?select=data&coll=eq.${q(c)}&order=key.asc`)).map(r => r.data) },
    async get(c, k) { const r = await (await req('GET', `mail_kv?select=data&coll=eq.${q(c)}&key=eq.${q(k)}&limit=1`)).json(); return r[0]?.data || null },
    put: (c, k, d) => req('POST', 'mail_kv?on_conflict=coll,key', { coll: c, key: k, data: d }, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
    del: (c, k) => req('DELETE', `mail_kv?coll=eq.${q(c)}&key=eq.${q(k)}`),
  };
}

const SCHEMA_SQL = `-- Run once in the Supabase SQL editor. RLS is ON with no policies: only the service-role key can read/write.
create table if not exists mail_messages (
  id text primary key, to_email text not null, subject text, campaign text default 'default',
  sent_at timestamptz not null default now(), status text not null, error text);
create table if not exists mail_events (
  id bigserial primary key, message_id text, type text not null, email text, url text, ua text, detail text, ref text,
  at timestamptz not null default now());
create index if not exists mail_events_msg on mail_events(message_id);
create index if not exists mail_events_type on mail_events(type);
-- suppressions, users, roles, invite/reset tokens and the audit log live here
create table if not exists mail_kv (
  coll text not null, key text not null, data jsonb not null, updated_at timestamptz not null default now(),
  primary key (coll, key));
alter table mail_messages enable row level security;
alter table mail_events enable row level security;
alter table mail_kv enable row level security;`;

module.exports = { fileStore, supabaseStore, SCHEMA_SQL };
