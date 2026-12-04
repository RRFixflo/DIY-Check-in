'use strict';
// The growth engine: one shared module for every site (the owner, Dec 2026: "reverse engineer this site so we do it all
// for all our projects", after Distribb's done-for-you SEO). The same growth/ folder is copied into each project; the
// project's growth.config.js says what the site is, what it may say and how to plug in. Everything shows on
// /admin/growth (owner only). The jobs, each also on a button:
//  1. Keyword research + content calendar: Google autocomplete and Search Console ideas (keywords.js), turned into a
//     calendar of articles by Claude, written and checked in code (writer.js) and published on their dates.
//  2. Refresh: pages on Google's page 1–2 (Search Console) get a better title/description and missing sections
//     suggested; one tap applies a title, or adds the sections to an engine article.
//  3. Internal links: linkify() adds up to 3 links per article to the site's other articles and key pages (links.js).
//  4. AI visibility: buyer questions put to Claude (and Perplexity / ChatGPT with their keys) weekly (visibility.js).
//  5. Link outreach: articles that recommend competitors but not the site, the author's contact, a drafted pitch; the
//     owner sends it (outreach.js). Nothing is sent automatically and no links are ever bought or swapped.
//  6. Social versions of every new article (repurpose.js).
// Stored in <dataDir>/growth/. GROWTH_AUTO=off stops the automatic runs (the buttons still work).
const fs = require('fs');
const path = require('path');
const express = require('express');
const U = require('./util');
const K = require('./keywords');
const W = require('./writer');
const L = require('./links');
const VIS = require('./visibility');
const OUT = require('./outreach');
const REP = require('./repurpose');
const IDX = require('./indexing');
const { ask } = require('./ai');

const DAY = 864e5;

function mount(app, cfg){
  const S = cfg.site, ai = cfg.ai || null, esc = U.esc;
  const DIR = path.join(cfg.dataDir, 'growth'), GD = path.join(DIR, 'guides');
  fs.mkdirSync(GD, { recursive: true });
  const F = n => path.join(DIR, n + '.json');
  const gsc = require('./gsc').create(() => S.host.replace(/^www\./, ''));
  const off = () => /^(off|0|false|no)$/i.test(String(process.env.GROWTH_AUTO || ''));
  const base = () => (typeof S.base === 'function' ? S.base() : S.base) || 'https://' + S.host;

  /* --------------------------------- state --------------------------------- */
  const state = () => U.readJ(F('state'), { jobs: {}, log: [], settings: {} });
  const setState = fn => { const s = state(); fn(s); s.log = (s.log || []).slice(-120); U.writeJ(F('state'), s); return s; };
  const log = text => { console.log('growth: ' + text); setState(s => s.log.push({ at: new Date().toISOString(), text: String(text).slice(0, 400) })); };
  const settings = () => Object.assign({ perWeek: S.perWeek || 2, auto: true }, state().settings || {});
  const calendar = () => U.readJ(F('calendar'), []);
  const saveCal = c => U.writeJ(F('calendar'), c.slice(-400));
  const guides = () => fs.readdirSync(GD).filter(f => f.endsWith('.json')).map(f => U.readJ(path.join(GD, f), null)).filter(Boolean).sort((a, b) => String(a.publishedAt).localeCompare(String(b.publishedAt)));
  const saveGuide = g => U.writeJ(path.join(GD, g.slug + '.json'), g);
  const titles = () => U.readJ(F('titles'), {});

  // Everything the writer and the checks need to know about the site right now.
  function context(){
    const own = guides().filter(g => !g.hidden);
    const pages = (cfg.pages() || []).concat((S.extraPaths || []).map(p => ({ path: p, title: '' })), own.map(g => ({ path: '/guides/' + g.slug, title: g.title })));
    const seen = new Set(); const uniq = pages.filter(p => p && p.path && !seen.has(p.path) && seen.add(p.path));
    return { pages: uniq, paths: uniq.map(p => p.path), guides: (cfg.guides() || []).concat(own) };
  }

  // Engine articles go live again after a restart.
  guides().filter(g => !g.hidden).forEach(g => { try { cfg.publish(g, true); } catch (e) { console.error('growth: publish ' + g.slug + ': ' + e.message); } });

  /* ----------------------------- 3. internal links ----------------------------- */
  let tcache = null;
  function targets(){
    if (tcache && Date.now() - tcache.at < 60000) return tcache.list;
    const list = guides().filter(g => !g.hidden).map(g => ({ path: '/guides/' + g.slug, phrases: L.phrasesOf(g.keyword || g.title) }))
      .concat((S.linkTargets || []).map(t => ({ path: t.path, phrases: t.phrases })));
    tcache = { at: Date.now(), list }; return list;
  }
  const linkify = (html, self) => { try { return L.linkify(html, self, targets(), S.maxAutoLinks || 3); } catch (e) { return html; } };

  /* ------------------------------ 2. title override ------------------------------ */
  let ocache = null;
  function override(p){
    if (!ocache || Date.now() - ocache.at > 60000) ocache = { at: Date.now(), t: titles() };
    const t = ocache.t[p]; return t && t.title ? { title: t.title, desc: t.desc } : null;
  }

  /* ------------------------- 1. keyword research + calendar ------------------------- */
  async function jobKeywords(){
    const ctx = context();
    const r = await K.research(cfg, gsc, ctx.pages.filter(p => p.title), log);
    const used = new Set(calendar().map(e => e.keyword));
    r.items.forEach(k => { if (used.has(k.kw)) k.used = true; });
    U.writeJ(F('keywords'), r);
    log('keyword research: ' + r.items.length + ' ideas (' + r.calls + ' autocomplete lookups' + (gsc.on() ? ', ' + r.gscRows + ' Search Console searches' : '') + ')');
    return { ideas: r.items.length };
  }

  function nextDates(n, after){
    const days = S.publishDays || [2, 4], perWeek = settings().perWeek, out = [];
    const want = days.slice(0, Math.max(1, Math.min(7, perWeek)));
    if (perWeek > days.length) for (let d = 1; want.length < perWeek && d <= 7; d++) if (!want.includes(d % 7)) want.push(d % 7);
    let t = Math.max(Date.now() + DAY, after ? Date.parse(after) + DAY : 0);
    while (out.length < n) { const d = new Date(t); if (want.includes(d.getUTCDay())) out.push(d.toISOString().slice(0, 10)); t += DAY; }
    return out;
  }

  async function jobPlan(force){
    const st = settings(), cal = calendar(), upcoming = cal.filter(e => e.status === 'planned').length, need = Math.max(0, st.perWeek * 4 - upcoming);
    if (!need && !force) return { planned: 0 };
    if (!ai) return { planned: 0, why: 'AI is off' };
    const all = U.readJ(F('keywords'), { items: [] }).items.filter(k => !k.used && !cal.some(e => e.keyword === k.kw));
    // Fresh ideas first; ideas a page may already answer only when fresh ones run short (flagged, so the planner can
    // choose a clearly different angle or leave them).
    let kw = all.filter(k => !k.covered).slice(0, 80); if (kw.length < 20) kw = kw.concat(all.filter(k => k.covered).slice(0, 40));
    if (!kw.length) { log('calendar: no new keyword ideas to plan from (run keyword research)'); return { planned: 0, why: 'no ideas' }; }
    const ctx = context(), n = Math.max(1, need || st.perWeek), cats = cfg.cats.map(c => c[0] + ' (' + c[1] + ')').join(', ');
    const system = `You plan the next articles for ${S.name} (${S.host}). ${S.audience}
What the site offers: ${S.facts}
Pick the ${n} best ideas from the searches given: ones the site can answer well and that bring people likely to use it. Prefer searches from Search Console (the site already shows for them) and ones with several sources. Never pick two ideas that one article would answer; never pick one an existing article already answers (mayBeAnsweredBy names a page that may already answer it: pick it only for a clearly different question).
Reply with only JSON: {"plan":[{"keyword":"the search, exactly as given","slug":"short-url-words","title":"working title, 30–70 characters","brief":"two sentences: who it is for and what it must cover","cat":"one of: ${cfg.cats.map(c => c[0]).join(', ')}"}]}
Categories: ${cats}.
Existing articles: ${ctx.guides.slice(-120).map(g => g.title).join('; ')}`;
    const r = await ask(ai, { system, user: JSON.stringify(kw.map(k => ({ search: k.kw, score: k.score, sources: k.sources, searchConsole: k.gsc || undefined, mayBeAnsweredBy: k.covered || undefined }))), effort: 'low', maxTokens: 8000 });
    const plan = r.json && Array.isArray(r.json.plan) ? r.json.plan : [];
    const slugs = new Set(ctx.guides.map(g => g.slug).concat(cal.map(e => e.slug)));
    const ok = plan.filter(p => p && kw.some(k => k.kw === p.keyword)).map(p => ({ keyword: p.keyword, slug: U.slugify(p.slug || p.title), title: String(p.title || '').slice(0, 90), brief: String(p.brief || '').slice(0, 400), cat: cfg.cats.some(c => c[0] === p.cat) ? p.cat : cfg.cats[0][0] }))
      .filter(p => p.slug.length >= 3 && !slugs.has(p.slug) && slugs.add(p.slug)).slice(0, n);
    const last = cal.filter(e => e.status === 'planned').map(e => e.date).sort().pop();
    const dates = nextDates(ok.length, last);
    ok.forEach((p, i) => cal.push(Object.assign(p, { id: U.id(), date: dates[i], status: 'planned', addedAt: new Date().toISOString(), source: (kw.find(k => k.kw === p.keyword) || {}).sources })));
    saveCal(cal);
    const K2 = U.readJ(F('keywords'), null); if (K2) { K2.items.forEach(k => { if (ok.some(p => p.keyword === k.kw)) k.used = true; }); U.writeJ(F('keywords'), K2); }
    log('calendar: planned ' + ok.length + ' article' + (ok.length === 1 ? '' : 's') + (ok.length ? ' (' + ok.map(p => p.title).join('; ') + ')' : ''));
    return { planned: ok.length };
  }

  async function publishEntry(e){
    const ctx = context();
    e.status = 'writing'; e.tries = (e.tries || 0) + 1; updateEntry(e);
    const { out, why } = await W.writeChecked(cfg, ai, e, ctx, log);
    if (why.length) { e.status = 'failed'; e.why = why.slice(0, 6).join('; '); updateEntry(e); log(e.slug + ': not published — ' + e.why); return { ok: false, why: e.why }; }
    const g = { slug: e.slug, cat: e.cat, keyword: e.keyword, title: out.title.trim(), desc: out.desc.trim(), body: out.body.trim(), date: new Date().toISOString().slice(0, 10), publishedAt: new Date().toISOString(), calendarId: e.id, model: ai.model };
    saveGuide(g); cfg.publish(g, false); tcache = null;
    e.status = 'published'; e.publishedAt = g.publishedAt; e.title = g.title; delete e.why; updateEntry(e);
    const url = base() + '/guides/' + g.slug;
    log('published ' + url + ' — ' + g.title);
    if (cfg.notify) cfg.notify({ title: S.name + ': new article', message: g.title + '\n' + url, click: url });
    REP.make(cfg, ai, g, url).then(r => { const R = U.readJ(F('social'), []); R.push(Object.assign({ slug: g.slug, title: g.title, url, at: new Date().toISOString() }, r)); U.writeJ(F('social'), R.slice(-200)); log('social versions written for ' + g.slug); })
      .catch(err => log('social versions for ' + g.slug + ': ' + err.message));
    return { ok: true, slug: g.slug };
  }
  function updateEntry(e){ const c = calendar(), i = c.findIndex(x => x.id === e.id); if (i >= 0) { c[i] = e; saveCal(c); } }

  async function jobPublish(){
    if (!ai) return { ok: false, why: 'AI is off' };
    const st = settings(), today = U.londonDay();
    if (!st.auto || U.londonHour() < 9) return { ok: false, why: st.auto ? 'before 9am' : 'automatic publishing is off' };
    if (guides().some(g => U.londonDay(Date.parse(g.publishedAt)) === today)) return { ok: false, why: 'one already published today' };
    const e = calendar().filter(x => x.status === 'planned' && x.date <= today).sort((a, b) => a.date.localeCompare(b.date))[0];
    return e ? publishEntry(e) : { ok: false, why: 'nothing due' };
  }

  /* ---------------------------------- 2. refresh ---------------------------------- */
  async function livePage(p){
    const r = await fetch('http://127.0.0.1:' + cfg.port() + p, { headers: { 'User-Agent': 'growth-engine (internal)', Host: S.host }, signal: AbortSignal.timeout(15000) });
    const h = await r.text(), dec = t => String(t || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    return { status: r.status, title: dec((/<title>([\s\S]*?)<\/title>/.exec(h) || [])[1]).trim(), desc: dec((/<meta name="description" content="([^"]*)"/.exec(h) || [])[1]),
      h2: [...h.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map(m => U.textOf(m[1])).slice(0, 30), text: U.textOf(h.replace(/<(header|footer|nav)[\s\S]*?<\/\1>/g, ' ')).slice(0, 6000) };
  }
  async function jobRefresh(){
    if (!gsc.on()) return { ok: false, why: 'Search Console is not connected' };
    if (!ai) return { ok: false, why: 'AI is off' };
    const rows = await gsc.rows(U.daysAgo(30), U.daysAgo(2)), by = {};
    rows.forEach(x => { const p = gsc.pathOf(x.page); if (p) (by[p] = by[p] || []).push(x); });
    const old = U.readJ(F('refresh'), { items: [] }), skip = new Set(old.items.filter(i => i.status !== 'new' && Date.now() - Date.parse(i.at) < 60 * DAY).map(i => i.path));
    const cands = Object.entries(by).map(([p, r]) => { const impr = r.reduce((a, x) => a + x.impr, 0); return { p, r, impr, clicks: r.reduce((a, x) => a + x.clicks, 0), pos: impr ? Math.round(10 * r.reduce((a, x) => a + x.pos * x.impr, 0) / impr) / 10 : 99 }; })
      .filter(c => c.impr >= 20 && c.pos >= 4 && c.pos <= 20 && !skip.has(c.p)).sort((a, b) => b.impr - a.impr).slice(0, 6);
    const items = old.items.filter(i => i.status !== 'new' || cands.every(c => c.p !== i.path));
    for (const c of cands) {
      const live = await livePage(c.p).catch(() => null); if (!live || live.status !== 200) continue;
      const qs = c.r.slice().sort((a, b) => b.impr - a.impr).slice(0, 12).map(x => ({ q: x.query, impr: x.impr, pos: Math.round(x.pos * 10) / 10 }));
      const system = `You improve one page of ${S.name} (${S.host}) for Google. ${S.audience}
Reply with only JSON: {"title":"25–62 characters, matching what the searches want","desc":"110–160 characters","sections":[{"heading":"an h2 the page is missing that the searches ask about","why":"one line"}],"note":"one or two lines of advice"}.
Keep the page's meaning; use only facts from the page text. Up to 3 sections, none that repeat the page's existing headings.
${(S.writerRules || []).map(r => '- ' + r).join('\n')}`;
      try {
        const r = await ask(ai, { system, user: `Page: ${c.p}\nTitle: ${live.title}\nDescription: ${live.desc}\nHeadings: ${live.h2.join(' | ')}\nSearches it shows for (impressions, position): ${qs.map(x => `${x.q} (${x.impr}, ${x.pos})`).join('; ')}\nPage text:\n${live.text}`, effort: 'low', maxTokens: 6000 });
        const o = r.json || {}, t = String(o.title || '').trim(), d = String(o.desc || '').trim();
        const bad = t.length < 25 || t.length > 62 || d.length < 100 || d.length > 165 || (cfg.rules.banned || []).some(([re]) => re.test(t + ' ' + d)) || W.figureCheck(cfg, t + ' ' + d).length;
        items.push({ id: U.id(), path: c.p, at: new Date().toISOString(), impr: c.impr, clicks: c.clicks, pos: c.pos, queries: qs, current: { title: live.title, desc: live.desc },
          suggest: { title: bad ? '' : t, desc: bad ? '' : d, sections: (Array.isArray(o.sections) ? o.sections : []).slice(0, 3).map(x => ({ heading: String(x.heading || '').slice(0, 120), why: String(x.why || '').slice(0, 200) })), note: String(o.note || '').slice(0, 400) },
          own: guides().some(g => '/guides/' + g.slug === c.p), status: 'new' });
      } catch (e) { log('refresh ' + c.p + ': ' + e.message); }
    }
    U.writeJ(F('refresh'), { at: new Date().toISOString(), items: items.slice(-60) });
    log('refresh: ' + cands.length + ' page' + (cands.length === 1 ? '' : 's') + ' on Google’s page 1–2 looked at');
    return { pages: cands.length };
  }
  async function addSections(item){
    const g = guides().find(x => '/guides/' + x.slug === item.path); if (!g) throw new Error('not an engine article');
    const ctx = context();
    const system = `You add sections to an article on ${S.name} (${S.host}). ${S.audience}
Facts you may use (no others): ${S.facts}
${(S.writerRules || []).map(r => '- ' + r).join('\n')}
Write one <h2> section for each heading given, 80–200 words each, in the article's style, using only p, h2, h3, ul, ol, li, strong, em, a (href only, to these pages: ${ctx.paths.slice(0, 80).join(', ')}). Reply with only JSON {"html":"..."}.`;
    const r = await ask(ai, { system, user: 'Headings: ' + item.suggest.sections.map(s => s.heading).join(' | ') + '\n\nArticle:\n' + g.body.slice(0, 20000), effort: 'medium', maxTokens: 8000 });
    const html = String((r.json || {}).html || '').trim();
    const body = g.body.replace('<h2>Questions</h2>', html + '\n<h2>Questions</h2>');
    const why = W.check(cfg, { title: g.title, desc: g.desc, body }, Object.assign({}, ctx, { guides: ctx.guides.filter(x => x.slug !== g.slug) }));
    if (!html || why.length) throw new Error('the new sections didn’t pass the checks: ' + why.slice(0, 3).join('; '));
    g.body = body; g.updatedAt = new Date().toISOString(); g.date = g.updatedAt.slice(0, 10); saveGuide(g); cfg.publish(g, false);
  }

  /* --------------------------------- 4 / 5. AI and outreach --------------------------------- */
  async function jobVisibility(){
    if (!ai && !process.env.PERPLEXITY_API_KEY && !process.env.OPENAI_API_KEY) return { ok: false, why: 'no AI keys' };
    const r = await VIS.run(cfg, ai, log), V = U.readJ(F('visibility'), { runs: [] });
    V.runs.push(r); V.runs = V.runs.slice(-26); U.writeJ(F('visibility'), V);
    return { engines: Object.keys(r.engines).length };
  }
  async function jobOutreach(){
    if (!ai) return { ok: false, why: 'AI is off' };
    const qs = S.outreachQueries || []; if (!qs.length) return { ok: false, why: 'no outreach searches set' };
    const O = U.readJ(F('outreach'), { items: [], next: 0 }), have = new Set(O.items.map(p => p.url));
    let added = 0;
    for (let k = 0; k < Math.min(2, qs.length); k++) {
      const q = qs[(O.next || 0) % qs.length]; O.next = (O.next || 0) + 1;
      try {
        const found = await OUT.find(cfg, ai, q, [...new Set(O.items.map(p => U.hostOf(p.url)))]);
        for (const p of found) {
          if (have.has(p.url) || added >= 6) continue;
          const v = await OUT.verify(cfg, p); if (!v.ok) continue;
          const draft = await OUT.pitch(cfg, ai, p).catch(() => ({ subject: '', body: '' }));
          O.items.push(Object.assign(p, { id: U.id(), query: q, at: new Date().toISOString(), status: 'new', draft })); have.add(p.url); added++;
        }
      } catch (e) { log('outreach "' + q + '": ' + e.message); }
    }
    O.items = O.items.slice(-300); U.writeJ(F('outreach'), O);
    log('outreach: ' + added + ' new prospect' + (added === 1 ? '' : 's'));
    if (added && cfg.notify) cfg.notify({ title: S.name + ': outreach', message: added + ' new article' + (added === 1 ? '' : 's') + ' to pitch, with drafted emails', click: base() + '/admin/growth#outreach' });
    return { added };
  }

  /* ---------------------------------- scheduler ---------------------------------- */
  const idxStore = { get: () => U.readJ(F('indexing'), { pages: {} }), set: v => U.writeJ(F('indexing'), v) };
  async function jobIndexing(){
    if (!gsc.on()) return { ok: false, why: 'Search Console is not connected' };
    if (!cfg.priorityPages) return { ok: false, why: 'the site lists no pages to watch' };
    return IDX.run(Object.assign({}, cfg, { priorityPages: g => Promise.resolve(cfg.priorityPages(g, { guides: guides().filter(x => !x.hidden) })) }), gsc, idxStore, log);
  }
  const JOBS = { indexing: [jobIndexing, 1], keywords: [jobKeywords, 7], plan: [jobPlan, 1], publish: [jobPublish, 0], refresh: [jobRefresh, 7], visibility: [jobVisibility, 7], outreach: [jobOutreach, 7] };
  let busy = null;
  async function runJob(name, force){
    if (busy) return { ok: false, why: 'busy with ' + busy };
    busy = name;
    try { const r = await JOBS[name][0](force); setState(s => { s.jobs[name] = { at: new Date().toISOString(), result: r }; }); return r; }
    catch (e) { log(name + ' failed: ' + e.message); setState(s => { s.jobs[name] = { at: new Date().toISOString(), error: e.message }; }); return { ok: false, why: e.message }; }
    finally { busy = null; }
  }
  async function tick(){
    if (off()) return;
    const s = state();
    for (const [name, [, days]] of Object.entries(JOBS)) {
      const j = s.jobs[name] || {}, last = Date.parse(j.at || 0);
      // A run that failed, or did nothing because something wasn't set up yet (no AI key, Search Console not
      // connected or not yet given access), tries again after an hour instead of waiting its full week.
      const setup = j.error || (j.result && /AI is off|not connected|no AI keys|permission/i.test(String(j.result.why || '')));
      if (days && Date.now() - last < (setup ? 1 / 24 : days) * DAY) continue;
      if (name === 'plan' && !U.readJ(F('keywords'), null)) continue;
      if ((name === 'refresh' || name === 'indexing') && !gsc.on()) continue;
      await runJob(name);
    }
  }
  const startDelay = Number(process.env.GROWTH_START_DELAY_MS || 6 * 60000);
  setTimeout(() => { tick().catch(() => {}); setInterval(() => tick().catch(() => {}), Number(process.env.GROWTH_TICK_MS || 20 * 60000)).unref(); }, startDelay).unref();

  /* ------------------------------------ admin ------------------------------------ */
  const owner = req => cfg.isOwner(req);
  const same = req => { const o = String(req.get('origin') || req.get('referer') || ''); try { return !o || new URL(o).host === req.get('host'); } catch (e) { return false; } };
  const form = express.urlencoded({ extended: false, limit: '16kb' });
  const back = (res, hash, m) => res.redirect(303, '/admin/growth' + (m ? '?m=' + encodeURIComponent(m) : '') + (hash ? '#' + hash : ''));

  app.post('/admin/growth/run', form, (req, res) => {
    if (!owner(req) || !same(req)) return res.status(403).type('text/plain').send('Sign in on /admin first.');
    const name = String(req.body.job || ''); if (!JOBS[name]) return back(res);
    if (busy) return back(res, name, 'Busy with ' + busy + ': try again in a minute.');
    runJob(name, true).catch(() => {});
    back(res, name === 'plan' || name === 'publish' ? 'calendar' : name, 'Started. Refresh this page in a minute or two.');
  });
  app.post('/admin/growth/settings', form, (req, res) => {
    if (!owner(req) || !same(req)) return res.status(403).type('text/plain').send('Sign in on /admin first.');
    const pw = Math.max(0, Math.min(7, parseInt(req.body.perWeek, 10) || 0));
    setState(s => { s.settings = Object.assign({}, s.settings, { perWeek: pw, auto: req.body.auto === '1' }); });
    back(res, 'calendar', 'Saved.');
  });
  app.post('/admin/growth/cal/:id', form, (req, res) => {
    if (!owner(req) || !same(req)) return res.status(403).type('text/plain').send('Sign in on /admin first.');
    const c = calendar(), e = c.find(x => x.id === req.params.id), a = String(req.body.do || '');
    if (!e) return back(res, 'calendar');
    if (a === 'write') { if (busy) return back(res, 'calendar', 'Busy with ' + busy + ': try again in a minute.'); busy = 'writing'; publishEntry(e).catch(err => log(err.message)).finally(() => { busy = null; }); return back(res, 'calendar', 'Writing “' + e.title + '”. Refresh in a minute or two.'); }
    if (a === 'skip') e.status = 'skipped';
    if (a === 'restore') { e.status = 'planned'; delete e.why; }
    if (a === 'delete' && e.status !== 'published') c.splice(c.indexOf(e), 1);
    if (a === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date || '')) e.date = req.body.date;
    if (a === 'hide' || a === 'show') { const g = guides().find(x => x.slug === e.slug); if (g) { g.hidden = a === 'hide'; saveGuide(g); if (g.hidden) cfg.unpublish(g.slug); else cfg.publish(g, false); tcache = null; } }
    saveCal(c); back(res, 'calendar');
  });
  app.post('/admin/growth/kw', form, (req, res) => {
    if (!owner(req) || !same(req)) return res.status(403).type('text/plain').send('Sign in on /admin first.');
    const kw = String(req.body.kw || '').trim().toLowerCase().slice(0, 120); if (!kw) return back(res, 'keywords');
    const c = calendar(), slugs = new Set(context().guides.map(g => g.slug).concat(c.map(e => e.slug)));
    let slug = U.slugify(kw); for (let i = 2; slugs.has(slug); i++) slug = U.slugify(kw) + '-' + i;
    const last = c.filter(e => e.status === 'planned').map(e => e.date).sort().pop();
    c.push({ id: U.id(), keyword: kw, slug, title: kw.charAt(0).toUpperCase() + kw.slice(1), brief: String(req.body.brief || '').slice(0, 400), cat: cfg.cats.some(x => x[0] === req.body.cat) ? req.body.cat : cfg.cats[0][0], date: nextDates(1, last)[0], status: 'planned', addedAt: new Date().toISOString(), source: ['you'] });
    saveCal(c);
    const K2 = U.readJ(F('keywords'), null); if (K2) { K2.items.forEach(k => { if (k.kw === kw) k.used = true; }); U.writeJ(F('keywords'), K2); }
    back(res, 'calendar', 'Added to the calendar.');
  });
  app.post('/admin/growth/refresh/:id', form, async (req, res) => {
    if (!owner(req) || !same(req)) return res.status(403).type('text/plain').send('Sign in on /admin first.');
    const R = U.readJ(F('refresh'), { items: [] }), it = R.items.find(x => x.id === req.params.id), a = String(req.body.do || '');
    if (!it) return back(res, 'refresh');
    let m = '';
    if (a === 'title' && it.suggest.title) { const T = titles(); T[it.path] = { title: it.suggest.title, desc: it.suggest.desc, at: new Date().toISOString(), was: it.current }; U.writeJ(F('titles'), T); ocache = null; it.status = 'title used'; m = 'New title is live on ' + it.path + '.'; }
    if (a === 'untitle') { const T = titles(); delete T[it.path]; U.writeJ(F('titles'), T); ocache = null; it.status = 'new'; m = 'Old title back.'; }
    if (a === 'sections') { try { await addSections(it); it.status = 'sections added'; m = 'Sections added to ' + it.path + '.'; } catch (e) { m = e.message; } }
    if (a === 'dismiss') it.status = 'dismissed';
    U.writeJ(F('refresh'), R); back(res, 'refresh', m);
  });
  app.post('/admin/growth/out/:id', form, (req, res) => {
    if (!owner(req) || !same(req)) return res.status(403).type('text/plain').send('Sign in on /admin first.');
    const O = U.readJ(F('outreach'), { items: [] }), p = O.items.find(x => x.id === req.params.id), st = String(req.body.status || '');
    if (p && ['new', 'sent', 'replied', 'added', 'skip'].includes(st)) { p.status = st; p.statusAt = new Date().toISOString(); U.writeJ(F('outreach'), O); }
    back(res, 'outreach');
  });
  app.get('/admin/growth/status.json', (req, res) => {
    if (!owner(req)) return res.status(403).json({ ok: false });
    res.set('Cache-Control', 'no-store').json({ state: state(), settings: settings(), calendar: calendar(), guides: guides().map(g => ({ slug: g.slug, title: g.title, hidden: !!g.hidden })), busy });
  });
  app.get('/admin/growth', (req, res) => {
    if (!owner(req)) return res.redirect(303, cfg.adminHome || '/admin');
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    res.type('html').send(cfg.layout(req, { title: 'Growth engine', html: require('./admin').page({ cfg, req, indexing: idxStore.get(), state: state(), settings: settings(), calendar: calendar(), guides: guides(), keywords: U.readJ(F('keywords'), null), refresh: U.readJ(F('refresh'), null), visibility: U.readJ(F('visibility'), { runs: [] }), outreach: U.readJ(F('outreach'), { items: [] }), social: U.readJ(F('social'), []), titles: titles(), gsc, ai, busy, base: base(), off: off() }) }));
  });

  return { linkify, override, guides, runJob, tick, context, popular: n => IDX.popular(idxStore, n) };
}

module.exports = { mount };
