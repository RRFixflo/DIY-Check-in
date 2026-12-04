'use strict';
// Getting pages into Google (the owner: "do it for me automatically going forward"). Google offers no way for software
// to press "Request indexing" for ordinary pages (its Indexing API is only for job adverts and live streams), so the
// engine does everything around it that is allowed:
//  - every day it asks Search Console (URL Inspection) whether each important page is indexed and when Google last
//    crawled it: pages never checked first, then unindexed ones, indexed ones again once a week (≤ GROWTH_INSPECT_MAX a
//    day, default 120);
//  - pages not indexed are sent to IndexNow again (Bing, which ChatGPT and Copilot search), at most once a week each;
//  - the sitemap is sent to Google again once a week (needs Full permission for the service account);
//  - popular() gives the site the unindexed pages with the most search demand, to link from its most-crawled pages;
//  - the owner gets an alert when pages make it into Google, and /admin/growth lists today's 10 most wanted pages with
//    a link straight to Search Console's Request indexing screen, for anyone who wants to speed things up by hand.
const U = require('./util');

const DAY = 864e5;
const indexed = p => /^PASS$/.test(p.verdict || '') || /indexed/i.test(p.state || '') && !/not indexed/i.test(p.state || '');

async function run(cfg, gsc, store, log){
  const S = cfg.site, base = (typeof S.base === 'function' ? S.base() : S.base) || 'https://' + S.host;
  const want = (await cfg.priorityPages(gsc).catch(e => { log('indexing: page list failed: ' + e.message); return []; })) || [];
  const D = store.get(), now = Date.now(), pages = D.pages || {};
  want.forEach((w, i) => { const p = pages[w.path] = pages[w.path] || {}; p.demand = w.demand || 0; p.why = w.why || ''; p.title = w.title || p.title || ''; p.rank = i; p.wanted = now; });
  Object.keys(pages).forEach(k => { if (now - (pages[k].wanted || 0) > 30 * DAY) delete pages[k]; });
  const max = Number(process.env.GROWTH_INSPECT_MAX || 120);
  const due = Object.entries(pages).filter(([, p]) => !p.checkedAt || (!indexed(p) && now - Date.parse(p.checkedAt) > 20 * 3600e3) || (indexed(p) && now - Date.parse(p.checkedAt) > 7 * DAY))
    .sort(([, a], [, b]) => (!!a.checkedAt - !!b.checkedAt) || (b.demand || 0) - (a.demand || 0) || (a.rank || 0) - (b.rank || 0)).slice(0, max);
  const newly = []; let checked = 0, fails = 0;
  for (const [path, p] of due) {
    try {
      const r = await gsc.inspect(base + path); checked++;
      const was = indexed(p); Object.assign(p, r, { checkedAt: new Date().toISOString() });
      if (indexed(p) && !was) { p.indexedAt = p.checkedAt; if (p.everChecked) newly.push(path); }
      p.everChecked = true;
    } catch (e) { if (++fails >= 3) { log('indexing: stopped after 3 failures (' + e.message + ')'); break; } }
    await U.sleep(Number(process.env.GROWTH_INSPECT_GAP_MS || 400));
  }
  // IndexNow again for pages Google hasn't got, at most once a week each.
  const ping = Object.entries(pages).filter(([, p]) => p.checkedAt && !indexed(p) && now - Date.parse(p.pingedAt || 0) > 7 * DAY).map(([k]) => k).slice(0, 500);
  if (ping.length && cfg.indexNow) { try { await cfg.indexNow(ping); ping.forEach(k => { pages[k].pingedAt = new Date().toISOString(); }); } catch (e) { log('indexing: IndexNow failed: ' + e.message); } }
  // The sitemap to Google again, once a week.
  if (now - Date.parse(D.sitemapAt || 0) > 7 * DAY) {
    D.sitemapAt = new Date().toISOString();
    try { await gsc.submitSitemap(S.sitemap || base + '/sitemap.xml'); D.sitemapNote = 'sent ' + U.fmt(D.sitemapAt); }
    catch (e) { D.sitemapNote = /permission/i.test(e.message) ? 'not sent: give the growth-engine user Full permission in Search Console (Settings → Users and permissions) to let it resubmit the sitemap' : 'not sent: ' + e.message; }
  }
  D.pages = pages; D.at = new Date().toISOString(); store.set(D);
  const all = Object.values(pages).filter(p => p.checkedAt), yes = all.filter(indexed).length;
  log('indexing: checked ' + checked + ' page' + (checked === 1 ? '' : 's') + '; ' + yes + ' of ' + all.length + ' important pages are in Google' + (ping.length ? '; ' + ping.length + ' sent to IndexNow again' : '') + (newly.length ? '; newly indexed: ' + newly.join(', ') : ''));
  if (newly.length && cfg.notify) cfg.notify({ title: S.name + ': ' + newly.length + ' page' + (newly.length === 1 ? '' : 's') + ' now in Google', message: newly.slice(0, 10).map(p => base + p).join('\n'), click: base + '/admin/growth#indexing' });
  return { checked, indexed: yes, of: all.length, newly: newly.length };
}

// Pages not in Google yet, most wanted first (for the site to link from its busiest pages).
function popular(store, n){
  const pages = (store.get().pages) || {};
  return Object.entries(pages).filter(([, p]) => p.checkedAt && !indexed(p)).sort(([, a], [, b]) => (b.demand || 0) - (a.demand || 0) || (a.rank || 0) - (b.rank || 0)).slice(0, n || 12).map(([path, p]) => ({ path, title: p.title, demand: p.demand }));
}
module.exports = { run, popular, indexed };
