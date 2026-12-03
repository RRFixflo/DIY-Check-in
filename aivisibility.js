'use strict';
// AI-visibility tracker for DIY Inventory (the owner, from the Distribb review: "do it all for all our projects").
// DIY leans hard on AI search (llms.txt, AI crawlers welcomed by name). This measures whether that pays off: for a
// set of buyer questions, it asks the AI search engines and records whether diyinventory.co.uk is CITED (our site in
// the sources), only MENTIONED by name, or ABSENT — and which competitors show up instead.
//
// Engines run only when their key is set (nothing here affects the public site or costs anything without a key):
//   - Claude   web_search        (ANTHROPIC_API_KEY — already set for the AI photo checks)
//   - Gemini   Google grounding  (GEMINI_API_KEY — dormant until set)
//   - Perplexity / OpenAI         (PERPLEXITY_API_KEY / OPENAI_API_KEY — dormant until set)
//
// Owner only (reports.isOwner), shown on /admin as its own section. Stored in REPORTS_DIR/ai-visibility.json.
// A gentle weekly check runs by itself (AI_VISIBILITY_AUTO=off to stop it); "Check now" is always there.

const fs = require('fs');
const path = require('path');
const express = require('express');

const MAX_PROMPTS = 20;
const PER_CALL_PAUSE = 500;

const DEFAULT_PROMPTS = [
  'How can I do my own property inventory report?',
  'best app to do your own check-in inventory in the UK',
  'Do I need an inventory clerk or can I do the inventory myself?',
  'how to make a check-in inventory for my rental property',
  'cheapest way to do a property inventory in the UK',
  'app to do a check-out report with dated photos',
  'how do I prove the condition of a property for my deposit?',
  'property inventory app for landlords',
  'how to do a mid-term / interim inspection myself',
  'how much does a property inventory cost'
];

// Not a competing product: portals, directories, government, general reference. A cited host that isn't ours and
// isn't one of these is a competitor worth knowing about.
const GENERIC = new Set(['rightmove.co.uk', 'zoopla.co.uk', 'onthemarket.com', 'gov.uk', 'wikipedia.org', 'google.com',
  'bing.com', 'reddit.com', 'quora.com', 'youtube.com', 'facebook.com', 'instagram.com', 'linkedin.com', 'x.com',
  'twitter.com', 'trustpilot.com', 'yell.com', 'which.co.uk', 'citizensadvice.org.uk', 'shelter.org.uk',
  'moneysavingexpert.com', 'propertymark.co.uk', 'tenancydepositscheme.com', 'depositprotection.com', 'mydeposits.co.uk']);

const host = u => { try { return new URL(u).host.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Pure, so it is unit-testable. "cited" = our domain is in a citation (or plainly in the answer); "mentioned" = our
// brand is in the words. Gemini grounding gives a redirect URL plus the real site as the title, so we check titles too.
function analyse(domain, brand, answer, citeUrls, citeTitles) {
  domain = String(domain || '').replace(/^www\./, '').toLowerCase();
  const text = String(answer || '');
  const urls = (citeUrls || []).filter(Boolean);
  const titles = (citeTitles || []).filter(Boolean);
  const hosts = urls.map(host).filter(Boolean);
  const dRe = new RegExp('(^|\\.)' + domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
  const inTitle = titles.some(t => dRe.test(String(t).replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].toLowerCase()) || String(t).toLowerCase().includes(domain));
  const cited = hosts.some(h => dRe.test(h)) || inTitle || text.toLowerCase().includes(domain);
  const bRe = new RegExp(String(brand || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const mentioned = !!brand && bRe.test(text);
  const competitors = [...new Set(hosts.filter(h => h && !dRe.test(h) && !GENERIC.has(h) && ![...GENERIC].some(g => h.endsWith('.' + g))))].slice(0, 8);
  return { cited, mentioned, citeUrls: urls.slice(0, 10), competitors };
}
const statusOf = r => r.error ? 'error' : r.cited ? 'cited' : r.mentioned ? 'mentioned' : 'absent';

function mount(app, ctx) {
  ctx = ctx || {};
  const REPORTS_DIR = ctx.REPORTS_DIR;
  const isOwner = ctx.isOwner || (() => false);
  const esc = ctx.esc || (s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));
  const notify = ctx.notify || (() => {});
  const addAdminSection = ctx.addAdminSection;
  const DOMAIN = (ctx.domain || 'diyinventory.co.uk').replace(/^https?:\/\//, '').replace(/^www\./, '').toLowerCase();
  const BRAND = ctx.brand || 'DIY Inventory';
  const FILE = path.join(REPORTS_DIR, 'ai-visibility.json');
  const form = express.urlencoded({ extended: false, limit: '64kb' });
  const ownerOk = req => isOwner(req) && (() => { const o = String(req.get('origin') || req.get('referer') || ''); try { return !o || new URL(o).host === req.get('host'); } catch (x) { return false; } })();

  const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return {}; } };
  const write = v => { try { fs.mkdirSync(REPORTS_DIR, { recursive: true }); const t = FILE + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(v)); fs.renameSync(t, FILE); } catch (e) { console.error('ai-visibility: write failed:', e.message); } };
  const state = () => { const v = read(); if (!Array.isArray(v.prompts) || !v.prompts.length) v.prompts = DEFAULT_PROMPTS.slice(); if (!Array.isArray(v.runs)) v.runs = []; return v; };

  // ---------- engine adapters (identical approach to the Fixflow module; each skips without its key) ----------
  async function gemini(prompt) {
    const key = process.env.GEMINI_API_KEY; if (!key) return { skipped: 'no GEMINI_API_KEY' };
    const models = (process.env.GEMINI_MODELS || process.env.GEMINI_MODEL || 'gemini-2.5-flash,gemini-2.0-flash').split(',').map(s => s.trim()).filter(Boolean);
    let lastErr = 'no model answered';
    for (const model of models) {
      try {
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
          method: 'POST', signal: AbortSignal.timeout(45000),
          headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], tools: [{ google_search: {} }] })
        });
        if (!r.ok) { const t = await r.text().catch(() => ''); lastErr = 'HTTP ' + r.status; if (/not supported|google_search_retrieval/i.test(t)) lastErr = 'grounding not supported'; continue; }
        const d = await r.json();
        const cand = (d.candidates && d.candidates[0]) || {};
        const answer = (((cand.content && cand.content.parts) || []).map(p => p.text || '').join('')).trim();
        const gm = cand.groundingMetadata || cand.grounding_metadata || {};
        const chunks = gm.groundingChunks || gm.grounding_chunks || [];
        return { ok: true, answer, citeUrls: chunks.map(c => (c.web && (c.web.uri || c.web.url)) || '').filter(Boolean), citeTitles: chunks.map(c => (c.web && c.web.title) || '').filter(Boolean) };
      } catch (e) { lastErr = (e && e.name) || 'failed'; }
    }
    return { ok: false, error: lastErr };
  }

  async function claude(prompt) {
    const key = process.env.ANTHROPIC_API_KEY; if (!key) return { skipped: 'no ANTHROPIC_API_KEY' };
    const model = process.env.ANTHROPIC_MODEL || 'claude-opus-5-5';
    const toolVersions = (process.env.AIVIS_CLAUDE_WEBSEARCH || 'web_search_20260209,web_search_20250305').split(',').map(s => s.trim()).filter(Boolean);
    let lastErr = 'failed';
    for (let i = 0; i < toolVersions.length; i++) {
      try {
        const r = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST', signal: AbortSignal.timeout(90000),
          headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, max_tokens: 1024, tools: [{ type: toolVersions[i], name: 'web_search', max_uses: 5 }], messages: [{ role: 'user', content: prompt }] })
        });
        if (!r.ok) { const t = await r.text().catch(() => ''); lastErr = 'HTTP ' + r.status + ' ' + t.replace(/\s+/g, ' ').slice(0, 120); if (r.status === 400 && /web_search|tool|type/i.test(t) && i < toolVersions.length - 1) continue; return { ok: false, error: lastErr }; }
        const d = await r.json();
        let answer = ''; const urls = [], titles = [];
        for (const b of (d.content || [])) {
          if (b.type === 'text') { answer += b.text || ''; for (const c of (b.citations || [])) { if (c.url) urls.push(c.url); if (c.title) titles.push(c.title); } }
          if (b.type === 'web_search_tool_result') { for (const item of (b.content || [])) { if (item.url) urls.push(item.url); if (item.title) titles.push(item.title); } }
        }
        return { ok: true, answer: answer.trim(), citeUrls: urls, citeTitles: titles };
      } catch (e) { lastErr = (e && e.name) || e.message; }
    }
    return { ok: false, error: lastErr };
  }

  async function perplexity(prompt) {
    const key = process.env.PERPLEXITY_API_KEY; if (!key) return { skipped: 'no PERPLEXITY_API_KEY' };
    try {
      const r = await fetch('https://api.perplexity.ai/chat/completions', { method: 'POST', signal: AbortSignal.timeout(60000), headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.PERPLEXITY_MODEL || 'sonar', messages: [{ role: 'user', content: prompt }] }) });
      if (!r.ok) { const t = await r.text().catch(() => ''); return { ok: false, error: 'HTTP ' + r.status + ' ' + t.slice(0, 120) }; }
      const d = await r.json();
      return { ok: true, answer: (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '', citeUrls: (d.citations || d.search_results || []).map(c => typeof c === 'string' ? c : (c && c.url) || '').filter(Boolean), citeTitles: [] };
    } catch (e) { return { ok: false, error: (e && e.name) || e.message }; }
  }

  async function openai(prompt) {
    const key = process.env.OPENAI_API_KEY; if (!key) return { skipped: 'no OPENAI_API_KEY' };
    try {
      const r = await fetch('https://api.openai.com/v1/responses', { method: 'POST', signal: AbortSignal.timeout(90000), headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.OPENAI_MODEL || 'gpt-4o', tools: [{ type: 'web_search' }], input: prompt }) });
      if (!r.ok) { const t = await r.text().catch(() => ''); return { ok: false, error: 'HTTP ' + r.status + ' ' + t.slice(0, 120) }; }
      const d = await r.json();
      let answer = String(d.output_text || ''); const urls = [];
      for (const item of (d.output || [])) for (const c of (item.content || [])) { if (c.text && !answer) answer += c.text; for (const an of (c.annotations || [])) if (an.url) urls.push(an.url); }
      return { ok: true, answer: answer.trim(), citeUrls: urls, citeTitles: [] };
    } catch (e) { return { ok: false, error: (e && e.name) || e.message }; }
  }

  const ENGINES = [['gemini', gemini], ['claude', claude], ['perplexity', perplexity], ['openai', openai]];
  const ENGINE_LABEL = { gemini: 'Google (Gemini)', claude: 'Claude', perplexity: 'Perplexity', openai: 'ChatGPT (OpenAI)' };
  const availableEngines = () => ({ gemini: !!process.env.GEMINI_API_KEY, claude: !!process.env.ANTHROPIC_API_KEY, perplexity: !!process.env.PERPLEXITY_API_KEY, openai: !!process.env.OPENAI_API_KEY });

  let running = false;
  async function runCheck() {
    if (running) return { already: true };
    running = true;
    try {
      const st = state();
      const prompts = st.prompts.slice(0, MAX_PROMPTS);
      const results = [];
      for (const prompt of prompts) {
        for (const [name, fn] of ENGINES) {
          let res; try { res = await fn(prompt); } catch (e) { res = { ok: false, error: (e && e.message) || 'failed' }; }
          if (res.skipped) continue;
          if (!res.ok) { results.push({ prompt, engine: name, error: res.error || 'failed' }); continue; }
          const a = analyse(DOMAIN, BRAND, res.answer, res.citeUrls, res.citeTitles);
          results.push({ prompt, engine: name, cited: a.cited, mentioned: a.mentioned, citeUrls: a.citeUrls, competitors: a.competitors });
          await sleep(PER_CALL_PAUSE);
        }
      }
      const fresh = state();   // re-read in case prompts changed during the run
      fresh.runs.unshift({ at: Date.now(), domain: DOMAIN, results });
      fresh.runs = fresh.runs.slice(0, 12);
      fresh.lastRun = Date.now();
      write(fresh);
      const scored = results.filter(r => !r.error);
      console.log('ai-visibility: checked ' + prompts.length + ' questions; appeared in ' + scored.filter(r => r.cited || r.mentioned).length + ' of ' + scored.length);
      try { notify('AI-visibility check done: appeared in ' + scored.filter(r => r.cited || r.mentioned).length + ' of ' + scored.length + ' answers'); } catch (e) {}
      return { ok: true };
    } catch (e) { console.error('ai-visibility: run failed:', e.message); return { ok: false, error: e.message }; }
    finally { running = false; }
  }
  const scoreOf = run => { const s = (run && run.results || []).filter(r => !r.error); return s.length ? Math.round(s.filter(r => r.cited || r.mentioned).length / s.length * 100) : null; };

  // ---------- routes (owner only) ----------
  app.post('/admin/ai-visibility/run', form, (req, res) => {
    if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.');
    if (!running && Object.values(availableEngines()).some(Boolean)) runCheck().catch(() => {});
    res.redirect(303, '/admin#aivis');
  });
  app.post('/admin/ai-visibility/prompts', form, (req, res) => {
    if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.');
    let list = String((req.body || {}).prompts || '').split('\n').map(s => s.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim()).filter(Boolean).slice(0, MAX_PROMPTS);
    if (list.length) { const st = state(); st.prompts = list; write(st); }
    res.redirect(303, '/admin#aivis');
  });

  // ---------- admin section (synchronous: reads from disk, renders the latest run) ----------
  if (addAdminSection) addAdminSection(req => {
    const st = state();
    const eng = ['gemini', 'claude', 'perplexity', 'openai'].filter(e => availableEngines()[e]);
    const off = ['gemini', 'claude', 'perplexity', 'openai'].filter(e => !availableEngines()[e]).map(e => ENGINE_LABEL[e]);
    const run = st.runs[0];
    const pill = (txt, c) => `<span class="pill"${c ? ` style="background:${c};color:#fff"` : ''}>${txt}</span>`;
    let tiles = '', matrix = '', comps = '';
    if (run) {
      const byQ = {}; run.results.forEach(r => { (byQ[r.prompt] = byQ[r.prompt] || {})[r.engine] = r; });
      const scored = run.results.filter(r => !r.error);
      const cited = scored.filter(r => r.cited).length, ment = scored.filter(r => r.mentioned && !r.cited).length;
      const pct = scored.length ? Math.round((cited + ment) / scored.length * 100) : 0;
      const tile = (n, l, col) => `<div style="flex:1;min-width:120px;background:var(--bg);border-radius:12px;padding:10px 12px"><div style="font-size:26px;font-weight:800${col ? ';color:' + col : ''}">${n}</div><div class="sub">${l}</div></div>`;
      tiles = `<div style="display:flex;gap:10px;flex-wrap:wrap;margin:6px 0 12px">${tile(pct + '%', 'answers you appear in')}${tile(cited, 'cited (in the sources)', '#12a37a')}${tile(ment, 'mentioned only', '#c9871f')}${tile(st.prompts.length, 'questions tracked')}</div>`;
      const sym = { cited: '✔', mentioned: '◐', absent: '✕', error: '–' }, col = { cited: '#12a37a', mentioned: '#c9871f', absent: '#c0392b', error: '#8a94a6' };
      const head = `<tr><th style="text-align:left">Question</th>${eng.map(e => `<th>${esc(ENGINE_LABEL[e])}</th>`).join('')}</tr>`;
      const rows = st.prompts.map(q => `<tr><td style="text-align:left;max-width:360px">${esc(q)}</td>${eng.map(e => { const r = byQ[q] && byQ[q][e]; if (!r) return '<td style="text-align:center;color:#8a94a6">–</td>'; const s = statusOf(r); const t = r.error ? 'error: ' + r.error : (r.competitors && r.competitors.length ? 'instead: ' + r.competitors.join(', ') : ''); return `<td style="text-align:center;font-weight:700;color:${col[s]}" title="${esc(t)}">${sym[s]}</td>`; }).join('')}</tr>`).join('');
      matrix = `<div style="overflow-x:auto;margin:4px 0"><table style="width:100%;border-collapse:collapse;font-size:13.5px;min-width:480px">${head}${rows}</table></div>
        <div class="sub" style="margin-top:4px"><span style="color:#12a37a;font-weight:700">✔</span> cited &nbsp; <span style="color:#c9871f;font-weight:700">◐</span> mentioned &nbsp; <span style="color:#c0392b;font-weight:700">✕</span> absent &nbsp; <span style="color:#8a94a6;font-weight:700">–</span> not set / error &nbsp; (hover a cell for competitors)</div>`;
      const comp = {}; run.results.forEach(r => (r.competitors || []).forEach(c => { comp[c] = (comp[c] || 0) + 1; }));
      const cs = Object.keys(comp).sort((a, b) => comp[b] - comp[a]);
      if (cs.length) comps = `<p class="sub" style="margin-top:10px"><b>Competitors showing up instead</b> (in how many answers): ${cs.slice(0, 12).map(c => esc(c) + ' (' + comp[c] + ')').join(' · ')}</p>`;
    }
    const fresh = run ? '' : ' open';
    return `<details id="aivis"${fresh}><summary>🔎 AI visibility ${run ? '(' + (scoreOf(run) == null ? '0' : scoreOf(run)) + '% of answers)' : '— not checked yet'}</summary>
      <p class="sub">Do ChatGPT, Google (Gemini), Perplexity and Claude point people at <b>${esc(DOMAIN)}</b> when they ask the questions your customers ask? Each question is checked on each engine.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0">
        <form method="post" action="/admin/ai-visibility/run" style="display:inline" onsubmit="this.querySelector('button').textContent='Checking…'"><button class="btn primary"${eng.length ? '' : ' disabled'}>Check now</button></form>
        <span class="sub">${running ? 'Checking now… this takes a minute or two — reload the page to see the results.' : (st.lastRun ? 'Last checked ' + esc(new Date(st.lastRun).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })) : 'Not checked yet.')}</span>
      </div>
      <p class="sub">${eng.length ? 'Checking: <b>' + eng.map(e => esc(ENGINE_LABEL[e])).join(', ') + '</b>.' : 'No AI engine key is set.'}${off.length ? ' Not set (add the API key to switch on): ' + off.map(esc).join(', ') + '.' : ''}</p>
      ${tiles}${matrix}${comps}
      <form method="post" action="/admin/ai-visibility/prompts" style="margin-top:14px">
        <div style="font-weight:700;margin-bottom:4px">The questions checked</div>
        <p class="sub">One per line — what your customers might ask an AI assistant. Edit them for what you want to win.</p>
        <textarea name="prompts" rows="8" style="width:100%;font:inherit;padding:10px;border-radius:10px;border:0;box-shadow:inset 0 0 0 1px var(--line);background:var(--bg);color:var(--ink);resize:vertical">${esc(st.prompts.join('\n'))}</textarea>
        <div style="margin-top:8px"><button class="btn">Save questions</button></div>
      </form>
    </details>`;
  });

  // ---------- gentle weekly auto-check ----------
  if (process.env.AI_VISIBILITY_AUTO !== 'off') {
    const WEEK = 7 * 24 * 60 * 60 * 1000;
    setTimeout(() => { try { const st = state(); if (Object.values(availableEngines()).some(Boolean) && !st.lastRun) runCheck().catch(() => {}); } catch (e) {} }, 12 * 60 * 1000).unref();
    setInterval(() => { try { const st = state(); if (Object.values(availableEngines()).some(Boolean) && (!st.lastRun || Date.now() - st.lastRun > WEEK)) runCheck().catch(() => {}); } catch (e) {} }, 6 * 60 * 60 * 1000).unref();
  }

  console.log('ai-visibility: tracker ready for ' + DOMAIN + ' (engines: ' + Object.entries(availableEngines()).filter(([, v]) => v).map(([k]) => k).join(', ') + ')');
  return { runCheck, analyse, _state: state };
}

module.exports = { mount, _analyse: analyse, _statusOf: statusOf };
