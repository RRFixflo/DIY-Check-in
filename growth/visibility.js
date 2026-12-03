'use strict';
// AI visibility (step 4): does an AI assistant mention or cite the site when someone asks it a buyer's question?
// Each week every question in growth.config.js (aiPrompts) is put to:
//  - Claude with web search (always, with ANTHROPIC_API_KEY);
//  - Perplexity (PERPLEXITY_API_KEY; model PERPLEXITY_MODEL, default "sonar");
//  - ChatGPT through OpenAI's Responses API with its web search tool (OPENAI_API_KEY; model OPENAI_MODEL, default
//    "gpt-5-mini"). These two are written from their public API docs and only tested against a mock: a failure is
//    logged and shown on the page, and never stops the other engines.
// A result is "mentioned" when the answer names the site (cfg.site.brand) or cites one of its addresses, and records
// the sites the answer cited instead, so the page can show who is being recommended.
const U = require('./util');
const { ask, WEB_SEARCH } = require('./ai');

function judge(cfg, text, urls){
  const S = cfg.site, hosts = [S.host].concat(S.otherHosts || []).map(h => h.replace(/^www\./, '').toLowerCase());
  const ours = u => hosts.includes(U.hostOf(u));
  const named = !!(S.brand && S.brand.test(text || ''));
  const cites = (urls || []).filter(ours);
  const others = {}; (urls || []).filter(u => !ours(u)).forEach(u => { const h = U.hostOf(u); if (h) others[h] = (others[h] || 0) + 1; });
  return { mentioned: named || cites.length > 0, named, cited: cites.length > 0, sites: Object.keys(others).slice(0, 10) };
}

const ENGINES = {
  claude: { name: 'Claude (web search)', on: ai => !!ai,
    run: async (cfg, ai, q) => { const r = await ask(ai, { system: 'You are a helpful assistant answering a member of the public in the United Kingdom. Search the web, then answer briefly and recommend specific services or websites where that helps, citing your sources.', user: q, effort: 'low', maxTokens: 8000, tools: [WEB_SEARCH(3)] });
      return { text: r.text, urls: r.cited.length ? r.cited : r.found }; } },
  perplexity: { name: 'Perplexity', on: () => !!process.env.PERPLEXITY_API_KEY,
    run: async (cfg, ai, q) => {
      const r = await fetch((process.env.PERPLEXITY_API_BASE || 'https://api.perplexity.ai') + '/chat/completions', { method: 'POST', signal: AbortSignal.timeout(60000),
        headers: { Authorization: 'Bearer ' + process.env.PERPLEXITY_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.PERPLEXITY_MODEL || 'sonar', messages: [{ role: 'user', content: q }] }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('Perplexity HTTP ' + r.status + ' ' + ((j.error && j.error.message) || ''));
      const urls = (j.citations || []).concat((j.search_results || []).map(x => x && x.url)).filter(Boolean);
      return { text: ((j.choices || [])[0] || {}).message ? j.choices[0].message.content : '', urls }; } },
  chatgpt: { name: 'ChatGPT (web search)', on: () => !!process.env.OPENAI_API_KEY,
    run: async (cfg, ai, q) => {
      const r = await fetch((process.env.OPENAI_API_BASE || 'https://api.openai.com') + '/v1/responses', { method: 'POST', signal: AbortSignal.timeout(90000),
        headers: { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.OPENAI_MODEL || 'gpt-5-mini', tools: [{ type: 'web_search' }], input: q }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('OpenAI HTTP ' + r.status + ' ' + ((j.error && j.error.message) || ''));
      let text = j.output_text || '', urls = [];
      (j.output || []).forEach(o => (o.content || []).forEach(c => { if (c.type === 'output_text') { if (!j.output_text) text += c.text || ''; (c.annotations || []).forEach(a => { if (a.url) urls.push(a.url); }); } }));
      return { text, urls }; } }
};

async function run(cfg, ai, log){
  const out = { at: new Date().toISOString(), engines: {} };
  for (const [k, E] of Object.entries(ENGINES)) {
    if (!E.on(ai)) continue;
    const rows = []; let fails = 0;
    for (const q of cfg.site.aiPrompts || []) {
      try { const a = await E.run(cfg, ai, q); rows.push(Object.assign({ q, excerpt: String(a.text || '').slice(0, 600) }, judge(cfg, a.text, a.urls))); }
      catch (e) { fails++; rows.push({ q, error: e.message.slice(0, 200) }); if (fails >= 3 && fails === rows.length) { log(E.name + ': stopped after 3 failures (' + e.message + ')'); break; } }
    }
    const ok = rows.filter(r => !r.error), score = ok.length ? Math.round(100 * ok.filter(r => r.mentioned).length / ok.length) : null;
    const share = {}; ok.forEach(r => r.sites.forEach(s => { share[s] = (share[s] || 0) + 1; }));
    out.engines[k] = { name: E.name, score, rows, top: Object.entries(share).sort((a, b) => b[1] - a[1]).slice(0, 8) };
    log('AI visibility, ' + E.name + ': mentioned in ' + (score == null ? '—' : score + '%') + ' of ' + ok.length + ' answers');
  }
  return out;
}
module.exports = { run, judge, ENGINES };
