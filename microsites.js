'use strict';
// Previews of the landlord certificate microsites (the landlord-microsites repo), for the owner only, before their
// domains are bought (the owner: "give me links"). /admin/microsites lists them; /admin/microsites/<domain> shows one.
// Made by `node src/preview.mjs <this repo>/microsites` in landlord-microsites: never edit the copies here.
//
// It also tracks the satellite SEO sites that funnel visitors INTO DIY Inventory (e.g. inventoryclerknearme), with a
// live/down check and the referral visits each has driven (from this site's own analytics, last 30 days), and shows a
// live booking count beside each certificate microsite (from REPORTS_DIR/bookings.json `source`). Read-only.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'microsites');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SVC = { gas: 'Gas Safety', eicr: 'EICR', epc: 'EPC' };

// Satellite SEO sites that link into DIY Inventory with their own ?utm_source=<key>&utm_medium=referral.
const SATELLITES = [
  { key: 'inventoryclerknearme', name: 'Inventory Clerk Near Me', domain: 'inventoryclerknearme.co.uk', url: '', repo: 'RRFixflo/inventoryclerknearme' }
];
const statusCache = {}; // url -> { ok, code, at }

module.exports = function mount(app, opts) {
  opts = opts || {};
  const isOwner = opts.isOwner || (() => false);
  const REPORTS_DIR = opts.REPORTS_DIR || '';

  const guard = (req, res, next) => {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!isOwner(req)) return res.redirect('/admin');
    next();
  };
  const list = () => { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8')); } catch (e) { return []; } };

  // referral visits (30d) for a satellite, from the analytics utm + referrer tables
  const visitsFor = (sat) => {
    if (!REPORTS_DIR) return { utm: 0, ref: 0 };
    const k = String(sat.key || '').toLowerCase(), dom = String(sat.domain || '').toLowerCase();
    const adir = path.join(REPORTS_DIR, 'analytics'); const now = Date.now(); let utm = 0, ref = 0;
    for (let i = 0; i < 30; i++) {
      const d = new Date(now - i * 864e5).toISOString().slice(0, 10); let day;
      try { day = JSON.parse(fs.readFileSync(path.join(adir, d + '.json'), 'utf8')); } catch (e) { continue; }
      for (const [key, n] of Object.entries(day.utm || {})) if (String(key).split('/')[0].trim().toLowerCase() === k) utm += (+n || 0);
      for (const [host, n] of Object.entries(day.referrers || {})) { const h = String(host).toLowerCase(); if ((dom && h.indexOf(dom) >= 0) || (k && h.indexOf(k) >= 0)) ref += (+n || 0); }
    }
    return { utm, ref };
  };

  // bookings grouped by microsite source domain
  const bookingCounts = () => {
    if (!REPORTS_DIR) return {};
    let rows = []; try { rows = JSON.parse(fs.readFileSync(path.join(REPORTS_DIR, 'bookings.json'), 'utf8')) || []; } catch (e) {}
    const cut = Date.now() - 30 * 864e5, by = {};
    for (const b of rows) { const s = b && b.source && String(b.source).toLowerCase(); if (!s) continue; const g = by[s] || (by[s] = { n: 0, n30: 0 }); g.n++; if (Date.parse(b.at) >= cut) g.n30++; }
    return by;
  };

  // background live-check for the satellites (the page renders synchronously)
  async function refreshStatus() {
    if (typeof fetch !== 'function') return;
    for (const s of SATELLITES) {
      const url = s.url || (s.domain ? 'https://' + s.domain : ''); if (!url) continue;
      try { const r = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'DIYInventoryBot/1.0 (+https://diyinventory.co.uk)' }, signal: AbortSignal.timeout(7000) }); statusCache[url] = { ok: !!r.ok, code: r.status, at: Date.now() }; }
      catch (e) { statusCache[url] = { ok: false, code: 0, at: Date.now() }; }
    }
  }
  if (typeof fetch === 'function') { setTimeout(refreshStatus, 8000); setInterval(refreshStatus, 15 * 60 * 1000); }

  const satSection = () => {
    if (!SATELLITES.length) return '';
    const rows = SATELLITES.map((s) => {
      const v = visitsFor(s), url = s.url || (s.domain ? 'https://' + s.domain : ''), st = url ? statusCache[url] : null;
      const badge = !st ? '<span class="tag">checking…</span>'
        : st.ok ? '<span class="tag" style="background:#e3f6e9;color:#1a7a40">● live</span>'
        : `<span class="tag" style="background:#fdecec;color:#b42318">● ${st.code ? 'HTTP ' + st.code : 'not reachable'}</span>`;
      return `<tr><td><b>${esc(s.name)}</b>${badge}<div style="font-size:13px;color:#55606e">${esc(s.domain)} · <code>utm_source=${esc(s.key)}</code></div></td>
<td><b>${v.utm}</b> referral visit${v.utm === 1 ? '' : 's'} (30d)${v.ref ? '<div style="font-size:13px;color:#55606e">' + v.ref + ' by referrer host</div>' : ''}</td>
<td>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">Open ↗</a>` : ''}${s.repo ? ` · <a href="https://github.com/${esc(s.repo)}" target="_blank" rel="noopener">repo ↗</a>` : ''}</td></tr>`;
    }).join('');
    return `<h2 style="margin:26px 0 6px;font-size:20px">Satellite SEO sites</h2>
<p style="font-size:14px;color:#55606e;margin:0 0 8px">Small sites that funnel visitors into DIY Inventory with their own <code>utm_source</code>. The visit figures are real, from this site's analytics (last 30 days). A satellite shows “not reachable” until its domain is connected.</p>
<table><tr><th>Site</th><th>Referral visits</th><th>Links</th></tr>${rows}</table>`;
  };

  app.get('/admin/microsites', guard, (req, res) => {
    const L = list(), areas = [...new Set(L.map((x) => x.area))];
    const bc = bookingCounts();
    const bkTag = (x) => { const g = x && bc[String(x.domain).toLowerCase()]; return g ? `<span class="tag" style="background:#eaf0ff;color:#1d3f9e">${g.n} booking${g.n === 1 ? '' : 's'}${g.n30 ? ' · ' + g.n30 + ' in 30d' : ''}</span>` : ''; };
    res.type('html').send(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Microsites</title>
<style>body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#14202e;background:#f5f7fa}.wrap{max-width:1000px;margin:0 auto;padding:20px 16px}h1{margin:0 0 4px}table{width:100%;border-collapse:collapse;background:#fff;border-radius:12px;overflow:hidden;margin-bottom:8px}td,th{padding:9px 10px;border-bottom:1px solid #e3e7ec;text-align:left;vertical-align:top}th{background:#13294b;color:#fff;font-size:14px}a{color:#1d3f9e}code{font-size:13px}.tag{display:inline-block;font-size:12px;padding:1px 8px;border-radius:999px;background:#eef1f7;color:#55606e;margin-left:6px}@media (max-width:640px){td:nth-child(4),th:nth-child(4){display:none}}</style></head><body><div class="wrap">
<h1>Microsites</h1><p>The small sites that bring visitors to DIY Inventory. <a href="/admin">Back to admin</a></p>
${satSection()}
<h2 style="margin:26px 0 6px;font-size:20px">Landlord certificate microsites</h2>
<p style="font-size:14px;color:#55606e;margin:0 0 8px">${L.length} sites in ${areas.length} London areas: a preview of each before its domain is bought. Booking doesn't send from a preview; live-site bookings arrive in <a href="/admin#bookings">Certificate bookings</a> and are counted here.</p>
<table><tr><th>Area</th><th>Gas Safety</th><th>EICR</th><th>EPC</th></tr>${areas.map((a) => `<tr><td><b>${esc(a)}</b></td>${['gas', 'eicr', 'epc'].map((s) => { const x = L.find((y) => y.area === a && y.service === s); return `<td>${x ? `<a href="/admin/microsites/${esc(x.domain)}">${esc(x.domain)}</a>${x.layout === 'bold' ? '<span class="tag">bold</span>' : ''}${x.live ? '<span class="tag">live</span>' : ''}${bkTag(x)}` : '–'}</td>`; }).join('')}</tr>`).join('')}</table>
<p style="font-size:14px;color:#55606e">Each site has its own name, wording, colours, fonts and layout. ${esc(SVC.gas)}, ${esc(SVC.eicr)} and ${esc(SVC.epc)} bookings from live sites arrive in /admin → Certificate bookings.</p></div></body></html>`);
  });

  app.get('/admin/microsites/:domain', guard, (req, res, next) => {
    const d = String(req.params.domain || '').toLowerCase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) return next();
    const x = list().find((y) => y.domain === d);
    if (!x) return next();
    res.type('html').send(fs.readFileSync(path.join(DIR, x.domain + '.html'), 'utf8'));
  });
};
