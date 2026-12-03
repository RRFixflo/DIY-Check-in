'use strict';
// Keyword research (step 1 of the engine): what people already search for, from two free sources.
//  - Google's autocomplete (the suggestions under the search box) for each of the site's seed phrases, with question
//    and intent words around them. Free and keyless; at most ~200 lookups a run, a quarter of a second apart.
//  - Google Search Console, when it is connected: the searches the site already shows up for, with impressions and
//    position (the best ideas: Google already thinks the site is relevant).
// Each idea is scored, checked against the pages the site already has (covered = a page with nearly the same words in
// its title), and kept in keywords.json for the calendar planner.
const U = require('./util');

const PRE = ['how', 'what', 'can', 'do i need', 'who'], POST = ['', 'cost', 'uk', 'checklist', 'rules', 'vs', 'for', 'template', 'meaning', 'example'];

async function suggest(q){
  const base = process.env.GROWTH_SUGGEST_BASE || 'https://suggestqueries.google.com';
  const r = await fetch(base + '/complete/search?client=firefox&hl=en-GB&gl=gb&q=' + encodeURIComponent(q), { headers: { 'User-Agent': 'Mozilla/5.0 (growth engine; keyword research)' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('autocomplete HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer()), j = U.json(buf.toString('utf8').replace(/�/g, ''));
  return Array.isArray(j) && Array.isArray(j[1]) ? j[1].map(String) : [];
}

// cfg.site: seeds, include (RegExp: a keyword must match), exclude (RegExp). existing: [{ path, title }].
async function research(cfg, gsc, existing, log){
  const S = cfg.site, found = new Map(), limit = Number(process.env.GROWTH_SUGGEST_MAX || 200);
  const add = (kw, pts, src, extra) => {
    kw = String(kw || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (kw.length < 8 || kw.split(' ').length < 2 || kw.split(' ').length > 10) return;
    if (S.include && !S.include.test(kw)) return;
    if (S.exclude && S.exclude.test(kw)) return;
    const k = found.get(kw) || { kw, score: 0, sources: [] };
    k.score += pts; if (!k.sources.includes(src)) k.sources.push(src); if (extra) Object.assign(k, extra);
    found.set(kw, k);
  };
  let calls = 0, fails = 0;
  outer: for (const seed of S.seeds || []) {
    const qs = [seed, ...POST.filter(Boolean).map(p => seed + ' ' + p), ...PRE.map(p => p + ' ' + seed)];
    for (const q of qs) {
      if (calls >= limit) break outer;
      calls++;
      try { (await suggest(q)).forEach((s, i) => add(s, 10 - i, 'autocomplete')); } catch (e) { if (++fails > 8) { log('autocomplete stopped after ' + fails + ' failures: ' + e.message); break outer; } }
      await U.sleep(Number(process.env.GROWTH_SUGGEST_GAP_MS || 250));
    }
  }
  let gscRows = 0;
  if (gsc && gsc.on()) {
    try {
      const rows = await gsc.rows(U.daysAgo(30), U.daysAgo(2)), byQ = new Map();
      rows.forEach(x => { const q = byQ.get(x.query) || { impr: 0, clicks: 0, posW: 0, page: x.page, best: 0 }; q.impr += x.impr; q.clicks += x.clicks; q.posW += x.pos * x.impr; if (x.impr > q.best) { q.best = x.impr; q.page = x.page; } byQ.set(x.query, q); });
      byQ.forEach((q, kw) => { const pos = q.impr ? Math.round(10 * q.posW / q.impr) / 10 : null; gscRows++;
        // Shown often but not on page one: the clearest gaps.
        add(kw, Math.min(60, Math.round(q.impr / 3)) + (pos > 10 ? 15 : pos > 4 ? 8 : 0), 'search console', { gsc: { impr: q.impr, clicks: q.clicks, pos, page: gsc.pathOf(q.page) } }); });
    } catch (e) { log('Search Console: ' + e.message); }
  }
  const items = [...found.values()].map(k => {
    if (/^(how|what|why|when|can|do|does|is|should|who)\b/.test(k.kw)) k.score += 4;
    if (k.sources.length > 1) k.score += 10;
    const near = existing.map(p => ({ p, j: U.jaccard(k.kw, p.title) })).sort((a, b) => b.j - a.j)[0];
    if (near && near.j >= 0.6) k.covered = near.p.path;
    return k;
  }).sort((a, b) => b.score - a.score).slice(0, 500);
  return { at: new Date().toISOString(), calls, gscRows, items };
}
module.exports = { research, suggest };
