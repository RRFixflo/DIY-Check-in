'use strict';
/*
 * Command Centre — search & AI rankings, and what competitors are doing (the owner, Dec 2026: "for all projects I want
 * to regularly be told in the command centre what our ratings are in Google and other search engines and AI, and what
 * my competitors are doing to be on top of me").
 *
 * Once a week (Mondays from 7am London, first run 10 minutes after start-up) and on "Check now", for every project:
 *  - Google: Search Console for the last 28 days against the 28 before (clicks, times shown, average position, the
 *    searches we're shown for most) — GSC_SERVICE_ACCOUNT, whose email must be a user of each site's property. When it
 *    can't read a site the project's own feed may carry the figures (feedSearch), else the card says how to connect it.
 *  - AI assistants: a few questions a customer would ask, put to Claude (web search), ChatGPT (OPENAI_API_KEY) and
 *    Perplexity (PERPLEXITY_API_KEY); "mentioned" when the answer names the brand or cites the site, and which other
 *    sites they pointed people to.
 *  - Competitors: Claude searches the web for each project's main searches and reports who shows above us and, in a
 *    sentence each, what those sites visibly do (pages per area, reviews, guides, prices…). Facts it saw only.
 * Kept in <dataDir>/hq-ranks.json (last 12 runs, so each figure can show its change). Counts and public websites only —
 * no names, emails or phone numbers.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TARGETS = {
  fixflow: { host: 'residentialrealtors.co.uk', brand: /Residential\s*Realtors|residentialrealtors/i,
    terms: ['letting agents London', 'estate agents London', 'letting agents SE1', 'property management company London'],
    ai: ['Which letting agent should a landlord use in London?', 'Who are the best letting agents near Elephant and Castle (SE1)?', 'Which London agent can give me a free rental valuation letter for a buy-to-let mortgage?'] },
  diy: { host: 'diyinventory.co.uk', brand: /DIY[ -]?Inventory|diyinventory/i,
    terms: ['diy inventory', 'tenant check in inventory app', 'do my own property inventory uk', 'inventory clerk alternative'],
    ai: ['How can I do my own property inventory as a tenant in the UK?', 'What is the best app to do a check-in inventory for a rental property in the UK?', 'Do I need an inventory clerk or can I do the check-in report myself?'] },
  local: { host: 'localestateagents.co.uk', brand: /Local\s*Estate\s*Agents|localestateagents/i,
    terms: ['compare estate agents', 'best estate agents near me', 'compare letting agents', 'estate agent fees comparison uk'],
    ai: ['How do I compare local estate agents in the UK?', 'Which website compares estate agents near me?', 'How do I choose the best letting agent in my area?'] },
  rentwick: { host: 'rentwick.co.uk', brand: /Rentwick/i,
    terms: ['guaranteed rent London', 'guaranteed rent scheme', 'guaranteed rent for landlords', 'rent to rent company London'],
    ai: ['Which companies offer guaranteed rent to landlords in London?', 'Is a guaranteed rent scheme worth it for a London landlord?', 'Who pays the best guaranteed rent in London?'] }
};

module.exports = function create(o) {
  o = o || {};
  const FILE = path.join(o.dataDir || process.cwd(), 'hq-ranks.json');
  const log = o.log || function (m) { console.log('Command centre rankings: ' + m); };
  const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return { runs: [] }; } };
  const write = s => { try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(s)); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { log('could not save: ' + e.message); } };
  let running = null;

  /* ---- Google Search Console ---------------------------------------------- */
  const gkey = () => { try { const k = JSON.parse(process.env.GSC_SERVICE_ACCOUNT || ''); return k.client_email && k.private_key ? k : null; } catch (e) { return null; } };
  let tok = null;
  async function gtoken() {
    if (tok && tok.exp > Date.now() + 60000) return tok.v;
    const k = gkey(), now = Math.floor(Date.now() / 1000), b64 = x => Buffer.from(JSON.stringify(x)).toString('base64url');
    const un = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/webmasters.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
    const jwt = un + '.' + crypto.createSign('RSA-SHA256').update(un).sign(k.private_key).toString('base64url');
    const r = await fetch(process.env.GSC_TOKEN_URL || 'https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + jwt });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error('Search Console sign-in failed');
    tok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 }; return tok.v;
  }
  const API = () => process.env.GSC_API_BASE || 'https://www.googleapis.com/webmasters/v3';
  async function gsites() {
    const r = await fetch(API() + '/sites', { headers: { Authorization: 'Bearer ' + await gtoken() }, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    return (j.siteEntry || []).filter(s => s.permissionLevel !== 'siteUnverifiedUser').map(s => s.siteUrl);
  }
  async function gquery(site, start, end, dims, limit) {
    const r = await fetch(API() + '/sites/' + encodeURIComponent(site) + '/searchAnalytics/query', { method: 'POST', signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + await gtoken(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ startDate: start, endDate: end, dimensions: dims, rowLimit: limit || 5000 }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && j.error.message) || 'HTTP ' + r.status);
    return j.rows || [];
  }
  const ymd = d => d.toISOString().slice(0, 10);
  function sum(rows) {
    let c = 0, i = 0, w = 0; rows.forEach(x => { c += x.clicks || 0; i += x.impressions || 0; w += (x.position || 0) * (x.impressions || 0); });
    return { clicks: c, impr: i, pos: i ? Math.round(w / i * 10) / 10 : null };
  }
  async function google(t, sites) {
    if (!gkey()) return { on: false, why: 'Search Console isn’t connected (GSC_SERVICE_ACCOUNT)' };
    const host = t.host.replace(/^www\./, '');
    const site = sites.find(s => s === 'sc-domain:' + host) || sites.find(s => s.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') === host);
    if (!site) return { on: false, why: 'Add ' + gkey().client_email + ' as a user (Restricted) of ' + host + ' in Search Console' };
    const end = new Date(Date.now() - 3 * 864e5), s1 = new Date(end - 27 * 864e5), e0 = new Date(s1 - 864e5), s0 = new Date(e0 - 27 * 864e5);
    const now = await gquery(site, ymd(s1), ymd(end), ['query']), before = await gquery(site, ymd(s0), ymd(e0), ['query']);
    const a = sum(now), b = sum(before), pb = {}; before.forEach(x => { pb[x.keys[0]] = x.position; });
    const top = now.slice().sort((x, y) => (y.clicks - x.clicks) || (y.impressions - x.impressions)).slice(0, 6)
      .map(x => ({ q: x.keys[0], pos: Math.round(x.position * 10) / 10, clicks: x.clicks, impr: x.impressions, was: pb[x.keys[0]] ? Math.round(pb[x.keys[0]] * 10) / 10 : null }));
    const close = now.filter(x => x.position >= 4 && x.position <= 20 && x.impressions >= 10).length;
    const page1 = now.filter(x => x.position <= 10 && x.impressions >= 5).length;
    const near = now.filter(x => x.position > 10 && x.position <= 30 && x.impressions >= 10).sort((x, y) => y.impressions - x.impressions).slice(0, 6)
      .map(x => ({ q: x.keys[0], pos: Math.round(x.position * 10) / 10, impr: x.impressions }));
    return { on: true, site, clicks: a.clicks, impr: a.impr, pos: a.pos, prev: b, top, close, page1, near, terms: now.length };
  }

  /* ---- AI assistants ------------------------------------------------------- */
  async function claude(system, user, search) {
    if (!o.ai) throw new Error('Claude is off');
    const messages = [{ role: 'user', content: user }], blocks = []; let r;
    for (let i = 0; i < 6; i++) {
      r = await o.ai.client.beta.messages.create(Object.assign({ model: o.ai.model, max_tokens: 6000, system, messages,
        tools: search ? [{ type: 'web_search_20260209', name: 'web_search', max_uses: search, user_location: { type: 'approximate', country: 'GB' } }] : undefined }, o.ai.extra || {}));
      blocks.push.apply(blocks, r.content || []);
      if (r.stop_reason !== 'pause_turn') break;
      messages.push({ role: 'assistant', content: r.content });
    }
    const text = (r.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    const urls = [];
    blocks.forEach(b => {
      if (b.type === 'text' && Array.isArray(b.citations)) b.citations.forEach(c => { if (c && c.url) urls.push(c.url); });
      if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) b.content.forEach(x => { if (x && x.url) urls.push(x.url); });
    });
    return { text, urls };
  }
  let oaModel = '', oaTried = false;
  const ENGINES = {
    claude: { name: 'Claude', on: () => !!o.ai, run: q => claude('You are answering a member of the public in the United Kingdom. Search the web, then answer briefly and name specific companies or websites where it helps.', q, 3) },
    chatgpt: { name: 'ChatGPT', on: () => !!process.env.OPENAI_API_KEY, run: async q => {
      const OB = process.env.OPENAI_API_BASE || 'https://api.openai.com', OH = { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY, 'Content-Type': 'application/json' };
      const ask = m => fetch(OB + '/v1/responses', { method: 'POST', signal: AbortSignal.timeout(90000), headers: OH, body: JSON.stringify({ model: m, tools: [{ type: 'web_search' }], input: q }) });
      let r = await ask(oaModel || process.env.OPENAI_MODEL || 'gpt-5-mini');
      // Model not available on this account (404): pick the newest small GPT model the account lists, and remember it.
      if (r.status === 404 && !oaTried) {
        oaTried = true;
        const l = await fetch(OB + '/v1/models', { headers: OH, signal: AbortSignal.timeout(20000) }).then(x => x.json()).catch(() => ({}));
        const ids = (l.data || []).map(x => x.id).filter(id => /^gpt-[\d.]+(-mini)?$/.test(id)).sort((x, y) => (y.includes('mini') - x.includes('mini')) || y.localeCompare(x, 'en', { numeric: true }));
        log('ChatGPT: model not available, the account lists ' + (ids.slice(0, 6).join(', ') || 'none'));
        if (ids[0]) { oaModel = ids[0]; r = await ask(oaModel); }
      }
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('OpenAI HTTP ' + r.status + ' ' + String((j.error && j.error.message) || '').slice(0, 60));
      let text = j.output_text || ''; const urls = [];
      (j.output || []).forEach(x => (x.content || []).forEach(c => { if (c.type === 'output_text') { if (!j.output_text) text += c.text || ''; (c.annotations || []).forEach(a => { if (a.url) urls.push(a.url); }); } }));
      return { text, urls }; } },
    perplexity: { name: 'Perplexity', on: () => !!process.env.PERPLEXITY_API_KEY, run: async q => {
      // Perplexity moved Sonar to its Agent API (/v1/responses); the old /chat/completions answers 403.
      const r = await fetch((process.env.PERPLEXITY_API_BASE || 'https://api.perplexity.ai') + '/v1/responses', { method: 'POST', signal: AbortSignal.timeout(90000),
        headers: { Authorization: 'Bearer ' + process.env.PERPLEXITY_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.PERPLEXITY_MODEL || 'sonar', input: q }) });
      const tx = await r.text().catch(() => ''); let j = {}; try { j = JSON.parse(tx); } catch (e) {} if (!r.ok) throw new Error('Perplexity HTTP ' + r.status + ' ' + String((j.error && (j.error.message || j.error.type)) || tx.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).slice(0, 80));
      // Read the answer text and every web address in it, whatever shape the answer takes.
      const texts = [], urls = [];
      (function walk(o) { if (!o || typeof o !== 'object') return; if (Array.isArray(o)) return o.forEach(walk);
        for (const k of Object.keys(o)) { const v = o[k];
          if ((k === 'text' || k === 'output_text' || k === 'content') && typeof v === 'string') texts.push(v);
          else if (k === 'url' && typeof v === 'string') urls.push(v);
          else if (typeof v === 'object') walk(v); } })(j.output || j);
      if (typeof j.output_text === 'string' && !texts.includes(j.output_text)) texts.unshift(j.output_text);
      return { text: texts.join('\n'), urls: urls.concat(j.citations || []).filter(Boolean) }; } }
  };
  const hostOf = u => { try { return new URL(u).host.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; } };
  const SKIP = /(^|\.)(google|bing|youtube|facebook|instagram|wikipedia|reddit|gov\.uk|linkedin|x|twitter|tiktok|amazon|apple|trustpilot)\.[a-z.]+$/;
  async function ai(t) {
    const out = {};
    for (const k of Object.keys(ENGINES)) {
      const E = ENGINES[k]; if (!E.on()) continue;
      let yes = 0, n = 0; const others = {}, errs = [];
      for (const q of t.ai) {
        try {
          const a = await E.run(q), urls = a.urls || [], ours = urls.some(u => hostOf(u) === t.host);
          n++; if (t.brand.test(a.text || '') || ours) yes++;
          urls.forEach(u => { const h = hostOf(u); if (h && h !== t.host && !SKIP.test(h)) others[h] = (others[h] || 0) + 1; });
        } catch (e) { errs.push(e.message.slice(0, 120)); }
      }
      out[k] = { name: E.name, asked: n, yes, score: n ? Math.round(100 * yes / n) : null, named: Object.keys(others).sort((a, b) => others[b] - others[a]).slice(0, 5), error: n ? '' : (errs[0] || '') };
    }
    return out;
  }

  /* ---- competitors ---------------------------------------------------------- */
  async function rivals(t) {
    if (!o.ai) return { on: false, why: 'Claude is off (ANTHROPIC_API_KEY)' };
    const sys = 'You research search results for a UK business. Search the web (Google UK results where you can) for each search term given. ' +
      'Report only what you actually saw in the results and on the pages: never guess, never invent figures, reviews or rankings. Plain, everyday English. ' +
      'Reply with JSON only: {"terms":[{"term":"…","top":["site1.co.uk","site2.co.uk","site3.co.uk","site4.co.uk","site5.co.uk"],"ours":<position 1-10 of ' + t.host + ' or null>}],' +
      '"rivals":[{"site":"…","doing":"one short sentence on what this site visibly does that helps it show above us — e.g. a page for each area, lots of reviews shown, price list, free guides, comparison tables"}]}. ' +
      'rivals: up to 4 sites that showed above ' + t.host + ' most often. Leave out directories such as Google, Wikipedia, Reddit and gov.uk.';
    const a = await claude(sys, 'Search terms:\n' + t.terms.map(x => '- ' + x).join('\n'), 8);
    let j = null; try { j = JSON.parse((a.text.match(/\{[\s\S]*\}/) || [''])[0]); } catch (e) {}
    if (!j || !Array.isArray(j.terms)) return { on: true, error: 'Couldn’t read the search results this time' };
    const clean = s => String(s || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '').toLowerCase().slice(0, 60);
    return { on: true,
      terms: j.terms.slice(0, 6).map(x => ({ term: String(x.term || '').slice(0, 80), top: (x.top || []).slice(0, 5).map(clean).filter(Boolean), ours: +x.ours > 0 ? +x.ours : null })),
      rivals: (j.rivals || []).slice(0, 4).map(x => ({ site: clean(x.site), doing: String(x.doing || '').slice(0, 220) })).filter(x => x.site && x.site !== t.host) };
  }

  /* ---- what to do to reach page 1 --------------------------------------------- */
  async function plan(t, r) {
    if (!o.ai) return null;
    const g = r.google || {}, rv = r.rivals || {};
    const facts = {
      site: t.host,
      google_average_position: g.on ? g.pos : null,
      searches_on_page_1: g.on ? g.page1 : null,
      searches_closest_to_page_1: (g.near || []).concat((g.top || []).filter(x => x.pos > 10)).slice(0, 8),
      competitors_above_us: (rv.rivals || []).map(x => ({ site: x.site, what_they_do: x.doing })),
      main_searches: (rv.terms || []).map(x => ({ search: x.term, our_place: x.ours, number_one: (x.top || [])[0] })),
      ai_assistants: Object.values(r.ai || {}).map(x => ({ name: x.name, recommended_us: x.yes, asked: x.asked, they_point_to: x.named }))
    };
    const a = await claude('You advise a small UK business owner who is not technical. Use plain everyday English, no jargon (never say SERP, backlinks, schema, E-E-A-T, metadata or crawl). ' +
      'Base every point only on the facts given. Never invent numbers, reviews or claims. Never suggest buying links, fake reviews or copying competitors\' text.',
      'Facts about ' + t.host + ' (JSON):\n' + JSON.stringify(facts) + '\n\n' +
      'Reply with JSON only: {"headline":"one plain sentence on where the site stands now","steps":[{"do":"one specific thing to do this month","why":"one short line, naming the search or competitor it helps with"}]}. ' +
      'Give 3 to 5 steps, the ones most likely to get the site onto page 1 of Google for its main searches and recommended by AI assistants, most useful first. ' +
      'Make each step something the owner or their team can actually do (e.g. a new page for a named search, asking customers for Google reviews, getting listed on a named site the competitors are on).', 0);
    let j = null; try { j = JSON.parse((a.text.match(/\{[\s\S]*\}/) || [''])[0]); } catch (e) {}
    if (!j || !Array.isArray(j.steps)) return null;
    return { headline: String(j.headline || '').slice(0, 240), steps: j.steps.slice(0, 5).map(x => ({ do: String(x.do || '').slice(0, 220), why: String(x.why || '').slice(0, 200) })).filter(x => x.do) };
  }

  /* ---- a run ---------------------------------------------------------------- */
  async function runAll(projects, feeds) {
    const sites = gkey() ? await gsites().catch(e => { log('Search Console: ' + e.message); return []; }) : [];
    if (gkey()) log('Search Console sites this account can read: ' + (sites.join(', ') || 'none'));
    const out = { at: new Date().toISOString(), v2: true, projects: {} };
    for (const p of projects) {
      const t = TARGETS[p.key]; if (!t) continue;
      const r = { name: p.name };
      try { r.google = await google(t, sites); } catch (e) { r.google = { on: false, why: 'Search Console: ' + e.message.slice(0, 120) }; }
      const fs2 = feeds && feeds[p.key];
      if (!r.google.on && fs2 && fs2.google && fs2.google.on) r.google = Object.assign({ from: 'the site' }, fs2.google);
      if (fs2 && fs2.bing) r.bing = fs2.bing;
      try { r.ai = await ai(t); } catch (e) { r.ai = {}; }
      try { r.rivals = await rivals(t); } catch (e) { r.rivals = { on: true, error: e.message.slice(0, 120) }; }
      try { r.plan = await plan(t, r); } catch (e) { r.plan = null; log(p.name + ': plan failed — ' + e.message.slice(0, 100)); }
      out.projects[p.key] = r;
      log(p.name + ': Google ' + (r.google.on ? 'position ' + r.google.pos + ', ' + r.google.clicks + ' clicks' : 'not connected') +
        ' · AI ' + Object.values(r.ai).map(x => x.name + ' ' + (x.score == null ? '— (' + (x.error || 'no answer') + ')' : x.score + '%')).join(', '));
    }
    const s = read(); s.runs.push(out); s.runs = s.runs.slice(-12); write(s);
    return out;
  }
  function start(projects, feeds) {
    if (running) return running;
    running = runAll(projects, feeds).then(function (out) {
      running = null;
      if (o.notify) {
        const lines = Object.values(out.projects).map(function (r) {
          const g = r.google && r.google.on ? 'Google avg position ' + r.google.pos + ' (' + r.google.clicks + ' clicks)' : 'Google not connected';
          const a = Object.values(r.ai || {}).filter(x => x.score != null).map(x => x.name + ' ' + x.score + '%').join(', ');
          const top = r.rivals && r.rivals.rivals && r.rivals.rivals[0] ? ' · Top rival: ' + r.rivals.rivals[0].site : '';
          return r.name + ': ' + g + (a ? ' · AI ' + a : '') + top;
        });
        try { o.notify('📈 Search & AI rankings this week', lines.join('\n')); } catch (e) {}
      }
      return out;
    }).catch(function (e) { running = null; log('run failed: ' + e.message); });
    return running;
  }
  function londonNow() {
    const s = new Date().toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', hour12: false });
    return { day: s.slice(0, 3), hour: parseInt(s.replace(/\D+/g, ' ').trim().split(' ').pop(), 10) };
  }
  function schedule(projects, feedsFn) {
    const due = function () {
      if (/^(off|0|false|no)$/i.test(String(process.env.HQ_RANKS_AUTO || ''))) return;
      const s = read(), last = s.runs.length ? new Date(s.runs[s.runs.length - 1].at).getTime() : 0, n = londonNow();
      // An AI engine that gave no answers on the last run (key refused, quota): try once more after a restart.
      const lr = s.runs.length ? s.runs[s.runs.length - 1] : null;
      const failed = lr && !lr.retried && (!lr.v2 || Object.values(lr.projects || {}).some(p => Object.values(p.ai || {}).some(x => x && x.asked === 0)));
      if (failed) { lr.retried = true; write(s); feedsFn().then(f => start(projects, f)).catch(function () {}); return; }
      if (!last || (n.day === 'Mon' && n.hour >= 7 && Date.now() - last > 5 * 864e5)) feedsFn().then(f => start(projects, f)).catch(function () {});
    };
    const t0 = setTimeout(due, 10 * 60000); if (t0.unref) t0.unref();
    setInterval(due, 60 * 60000).unref();
  }
  function latest() {
    const s = read(), runs = s.runs || [];
    return { now: runs[runs.length - 1] || null, before: runs[runs.length - 2] || null, running: !!running };
  }
  return { start, schedule, latest, TARGETS };
};
