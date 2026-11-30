'use strict';
const SUSPECT_MS = 10000; // opens/clicks within 10 s of sending are usually scanners or prefetchers: counted separately

/** messages + events -> totals, per-campaign numbers, recipient table, bounce / complaint / unsubscribe lists. */
function computeStats(messages, events, { campaign } = {}) {
  const msgs = messages.filter(m => !campaign || m.campaign === campaign), all = new Map(messages.map(m => [m.id, m]));
  const rec = new Map(msgs.map(m => [m.id, { ...m, opens: 0, clicks: 0, suspectOpens: 0, suspectClicks: 0, firstOpenAt: null, lastOpenAt: null, firstClickAt: null, links: {}, bounced: false, complained: false, unsubscribed: false }]));
  const lists = { bounces: [], complaints: [], unsubscribes: [] };
  for (const e of events) {
    const m = all.get(e.messageId), r = rec.get(e.messageId);
    if (campaign && (!m || m.campaign !== campaign)) continue;
    const base = { at: e.at, email: e.email || m?.to || '', detail: e.detail || '', campaign: m?.campaign || '', subject: m?.subject || '', messageId: e.messageId || '' };
    if (e.type === 'open' || e.type === 'click') {
      if (!r) continue;
      const suspect = Date.parse(e.at) - Date.parse(m.sentAt) < SUSPECT_MS;
      if (e.type === 'open') { if (suspect) { r.suspectOpens++; continue } r.opens++; r.firstOpenAt ||= e.at; r.lastOpenAt = e.at }
      else { if (suspect) { r.suspectClicks++; continue } r.clicks++; r.firstClickAt ||= e.at; r.links[e.url] = (r.links[e.url] || 0) + 1 }
    } else if (e.type === 'bounce' || e.type === 'soft_bounce' || e.type === 'blocked') {
      if (r && e.type === 'bounce') r.bounced = true;
      lists.bounces.push({ ...base, type: e.type === 'bounce' ? 'hard' : e.type === 'soft_bounce' ? 'soft' : 'blocked' });
    } else if (e.type === 'complaint') { if (r) r.complained = true; lists.complaints.push(base) }
    else if (e.type === 'unsubscribe') { if (r) r.unsubscribed = true; lists.unsubscribes.push(base) }
  }
  const recipients = [...rec.values()].map(r => ({ ...r, state: r.status === 'failed' ? 'failed' : r.bounced ? 'bounced' : r.complained ? 'complained' : r.clicks ? 'clicked' : r.opens ? 'opened' : 'not opened' }));
  const pack = list => {
    const sent = list.filter(r => r.status !== 'failed'), bounced = sent.filter(r => r.bounced), ok = sent.filter(r => !r.bounced);
    const opened = ok.filter(r => r.opens || r.clicks), clicked = ok.filter(r => r.clicks), complained = sent.filter(r => r.complained);
    const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
    return {
      total: list.length, sent: sent.length, failed: list.length - sent.length, bounced: bounced.length, delivered: ok.length,
      complained: complained.length, unsubscribed: sent.filter(r => r.unsubscribed).length,
      opened: opened.length, notOpened: ok.length - opened.length, clicked: clicked.length,
      openRate: pct(opened.length, ok.length), clickRate: pct(clicked.length, ok.length),
      bounceRate: pct(bounced.length, sent.length), complaintRate: pct(complained.length, ok.length),
    };
  };
  const campaigns = {};
  for (const name of new Set(recipients.map(r => r.campaign))) campaigns[name] = pack(recipients.filter(r => r.campaign === name));
  const topLinks = {};
  for (const r of recipients) for (const [u, n] of Object.entries(r.links)) topLinks[u] = (topLinks[u] || 0) + n;
  const byTime = (a, b) => (a.at < b.at ? 1 : -1);
  return {
    ...pack(recipients), campaigns, topLinks, recipients: recipients.sort((a, b) => (a.sentAt < b.sentAt ? 1 : -1)),
    bounces: lists.bounces.sort(byTime), complaints: lists.complaints.sort(byTime), unsubscribes: lists.unsubscribes.sort(byTime),
  };
}

module.exports = { computeStats, SUSPECT_MS };
