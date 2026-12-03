'use strict';
// Link outreach (step 5): find articles that list or compare services like the site's (for the searches in
// growth.config.js outreachQueries) and recommend competitors but not the site, find a public way to contact the
// author, and draft a short, honest pitch. Nothing is sent: each prospect waits on /admin/growth for the owner to send
// (their own email app), mark as sent, replied, added or skip. No paid links are ever offered (that breaks Google's
// rules); the pitch offers something useful instead (the free template, an example report, data, a fair comparison).
const U = require('./util');
const { ask, WEB_SEARCH, WEB_FETCH } = require('./ai');

async function find(cfg, ai, query, skipHosts){
  const S = cfg.site;
  const system = `You research link-building prospects for ${S.name} (${S.host}). ${S.audience}
Find up to 5 published web articles that someone searching "${query}" would read: list articles, round-ups, comparisons or guides by independent publishers (blogs, magazines, local news, associations) that recommend or compare services like ${S.name}.
Leave out: the websites of the services themselves, forums, marketplaces, social networks, and these sites: ${[S.host].concat(skipHosts || []).slice(0, 80).join(', ')}.
Open each candidate with web fetch to confirm what it says. Keep it only if it does NOT already mention ${S.name} or ${S.host}.
For each, find the author's name and a public way to contact them or the publisher: an email address printed on the site, a contact page URL, or an author profile page. Never guess or construct an email address.
Reply with only JSON: {"prospects":[{"url":"","title":"","publisher":"","author":"","contact":"","contactType":"email|page|none","mentions":["services the article recommends"],"angle":"one sentence: why ${S.name} fits this article"}]}`;
  const r = await ask(ai, { system, user: 'Search: ' + query, effort: 'medium', maxTokens: 16000, tools: [WEB_SEARCH(5), WEB_FETCH(6)] });
  const list = r.json && Array.isArray(r.json.prospects) ? r.json.prospects : [];
  return list.filter(p => p && /^https?:\/\//.test(p.url || '')).map(p => ({
    url: String(p.url).slice(0, 500), title: String(p.title || '').slice(0, 200), publisher: String(p.publisher || '').slice(0, 120), author: String(p.author || '').slice(0, 120),
    contact: String(p.contact || '').slice(0, 300), contactType: ['email', 'page'].includes(p.contactType) ? p.contactType : 'none',
    mentions: (Array.isArray(p.mentions) ? p.mentions : []).map(String).slice(0, 8), angle: String(p.angle || '').slice(0, 300) }));
}

// Our own check of the live page: still there, and still doesn't mention the site (the model could be wrong).
async function verify(cfg, p){
  try {
    const r = await fetch(p.url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; growth-engine outreach check)' }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
    if (!r.ok) return { ok: false, why: 'HTTP ' + r.status };
    const t = (await r.text()).slice(0, 2e6);
    if ((cfg.site.brand && cfg.site.brand.test(t)) || t.toLowerCase().includes(cfg.site.host.replace(/^www\./, ''))) return { ok: false, why: 'already mentions the site' };
    return { ok: true };
  } catch (e) { return { ok: true, unchecked: e.message }; }   // some sites refuse robots; the model already opened it
}

async function pitch(cfg, ai, p){
  const S = cfg.site;
  const system = `You write one short outreach email for ${S.name} (${S.host}) to the author of an article. ${S.audience}
Facts you may use (no others): ${S.facts}
Rules: under 140 words; friendly, specific to their article, no flattery; say who we are in one line; suggest how ${S.name} could help their readers (one concrete addition to the article); offer something useful (${(S.pitchOffers || ['a free example']).join(', ')}); never offer payment, a link swap or anything in return for a link; never claim to be the best; British English; sign off as "${S.pitchFrom || S.name}". Output only JSON {"subject":"","body":""}.`;
  const r = await ask(ai, { system, user: `Article: ${p.title}\nURL: ${p.url}\nPublisher: ${p.publisher}\nAuthor: ${p.author || 'unknown'}\nIt recommends: ${p.mentions.join(', ') || 'unknown'}\nWhy we fit: ${p.angle}`, effort: 'low', maxTokens: 4000 });
  const o = r.json || {};
  return { subject: String(o.subject || '').slice(0, 150), body: String(o.body || '').slice(0, 2000) };
}
module.exports = { find, verify, pitch };
