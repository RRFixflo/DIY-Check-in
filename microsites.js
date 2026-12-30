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
// Buy-worthiness rating per domain (content/microsite-ratings.json: "<area>|<svc>" -> {tier,idx,avail,domain}),
// so the owner sees which domains to buy first right here, next to each site.
let RATINGS = {}; try { RATINGS = JSON.parse(fs.readFileSync(path.join(__dirname, 'content', 'microsite-ratings.json'), 'utf8')); } catch (e) {}
const TIER = { A: ['Buy 1st', '#1d7a3f', '#e9f6ee'], B: ['Strong', '#1f5bb5', '#e9f0fb'], C: ['Consider', '#9a6a10', '#fbf2e3'], D: ['Low', '#5c6775', '#eef1f5'] };
const rateTag = (area, svc) => {
  const r = RATINGS[area + '|' + svc]; if (!r || !TIER[r.tier]) return '';
  const t = TIER[r.tier];
  const tip = `Buy-worthiness ${r.tier} · search demand ${r.idx}/100 · available to buy (~£8–12/yr)` + (r.avail === 'alt' ? ` · exact domain taken, buy ${r.domain}` : '');
  return `<span class="tag" style="background:${t[2]};color:${t[1]};font-weight:700" title="${esc(tip)}">${t[0]} · ${r.idx}</span>`;
};
// Full buy-worthiness scorecard (content/microsite-buyworth.json), shown on the admin page itself so the owner never needs an external link.
let BUYWORTH = []; try { BUYWORTH = JSON.parse(fs.readFileSync(path.join(__dirname, 'content', 'microsite-buyworth.json'), 'utf8')); } catch (e) {}
// Standalone sites (e.g. the damp & mould ones) that have a self-contained preview HTML in DIR (images inlined).
let PREVIEWS = []; try { PREVIEWS = JSON.parse(fs.readFileSync(path.join(__dirname, 'microsites', 'damp-previews.json'), 'utf8')); } catch (e) {}
// A one-click registrar search to actually register a domain (the owner buys it; this can't purchase for them). Namecheap deep-links the name.
const buyUrl = (domain) => 'https://www.namecheap.com/domains/registration/results/?domain=' + encodeURIComponent(domain);
const buyLink = (domain) => `<a href="${esc(buyUrl(domain))}" target="_blank" rel="noopener" style="font-weight:600">Buy ↗</a>`;
function buyworthSection() {
  if (!BUYWORTH.length) return '';
  const TL = { A: ['Buy first', '#1d7a3f', '#e9f6ee'], B: ['Strong', '#1f5bb5', '#e9f0fb'], C: ['Consider', '#9a6a10', '#fbf2e3'], D: ['Low / later', '#5c6775', '#eef1f5'] };
  const SH = { 'Gas Safety': 'gas', 'EICR': 'eicr', 'EPC': 'epc' };
  const cnt = { A: 0, B: 0, C: 0, D: 0 }; BUYWORTH.forEach((r) => { cnt[r.tier] = (cnt[r.tier] || 0) + 1; });
  const data = BUYWORTH.map((r) => ({ rank: r.rank, domain: r.domain, loc: r.area + ' · ' + r.svc, svc: SH[r.svc] || '', idx: r.idx, tier: r.tier, avail: String(r.status).indexOf('alt') >= 0 ? 'alt' : 'yes', buy: buyUrl(r.domain), reasons: r.reasons || [] }));
  return `<h2 style="margin:30px 0 4px;font-size:20px" id="scorecard">Which domains to buy — buy-worthiness scorecard</h2>
<p style="font-size:14px;color:#55606e;margin:0 0 10px">All 99 rated on search demand and each borough's rental market. <b>Every one is available</b> to register as a standard .co.uk (~£8–12/yr; none premium), so the decision is demand. <b>Buy ↗</b> opens a registrar to register it. Exact-match domains barely move Google rankings now — they mainly help memorability and matching your ads.</p>
<div id="bw">
<div class="bwtiles"><span style="color:#1d7a3f"><b>${cnt.A}</b> Buy first</span><span style="color:#1f5bb5"><b>${cnt.B}</b> Strong</span><span style="color:#9a6a10"><b>${cnt.C}</b> Consider</span><span style="color:#5c6775"><b>${cnt.D}</b> Low</span><span><b>99/99</b> available</span></div>
<div class="bwchips"><button class="bwc on" data-f="all">All 99</button><button class="bwc" data-f="A">Buy first</button><button class="bwc" data-f="B">Strong</button><button class="bwc" data-f="C">Consider</button><button class="bwc" data-f="D">Low</button><button class="bwc" data-f="gas">Gas</button><button class="bwc" data-f="eicr">EICR</button><button class="bwc" data-f="epc">EPC</button><span class="bwcount" id="bwcount"></span></div>
<table class="bwtab"><thead><tr><th data-k="rank">#</th><th data-k="domain">Domain</th><th data-k="loc">Area · Cert</th><th data-k="tier">Rating</th><th data-k="idx">Demand</th><th>Buy</th><th>Why</th></tr></thead><tbody id="bwbody"></tbody></table>
</div>
<style>
#bw .bwtiles{display:flex;flex-wrap:wrap;gap:16px;margin:0 0 10px;font-size:14px}#bw .bwtiles b{font-size:19px;display:block}
#bw .bwchips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 10px}
#bw .bwc{border:1px solid #dfe3e8;background:#fff;border-radius:999px;padding:5px 12px;font:600 13px system-ui;cursor:pointer;color:#14202e}#bw .bwc.on{background:#1B2A4A;color:#fff;border-color:#1B2A4A}
#bw .bwcount{color:#55606e;font-size:13px;margin-left:auto}
#bw table.bwtab{width:100%;border-collapse:collapse;font-size:13.5px}
#bw .bwtab th{background:#1B2A4A;color:#fff;text-align:left;padding:7px 8px;font-size:11.5px;text-transform:uppercase;letter-spacing:.03em;cursor:pointer;position:sticky;top:0}
#bw .bwtab td{padding:7px 8px;border-bottom:1px solid #eef1f5;vertical-align:top}
#bw .bwtag{display:inline-block;font:700 11px system-ui;padding:1px 8px;border-radius:999px;white-space:nowrap}
#bw .bwbar{display:inline-block;height:7px;border-radius:4px;background:#1B2A4A;vertical-align:middle;margin-left:6px}
#bw .bwwhy{color:#55606e;font-size:12px}#bw .bwav{color:#1d7a3f;font-weight:700;font-size:11.5px}#bw .bwav.alt{color:#b23b2e}
</style>
<script>(function(){var D=${JSON.stringify(data)},T=${JSON.stringify(TL)},f='all',sk='rank',asc=true;
var body=document.getElementById('bwbody'),cnt=document.getElementById('bwcount');
function pass(r){if(f==='all')return true;if(T[f])return r.tier===f;return r.svc===f;}
function row(r){var t=T[r.tier],alt=r.avail==='alt';
return '<tr><td>'+r.rank+'</td><td><b>'+r.domain+'</b></td><td>'+r.loc+'</td>'+
'<td><span class="bwtag" style="color:'+t[1]+';background:'+t[2]+'">'+t[0]+'</span></td>'+
'<td style="font-weight:700;color:'+t[1]+';white-space:nowrap">'+r.idx+'<span class="bwbar" style="width:'+(r.idx*0.4)+'px"></span></td>'+
'<td><a href="'+r.buy+'" target="_blank" rel="noopener" style="font-weight:600">Buy ↗</a>'+(alt?'<div class="bwav alt">use this name</div>':'')+'</td>'+
'<td class="bwwhy">'+r.reasons.join(' · ')+'</td></tr>';}
function render(){var rows=D.filter(pass);rows.sort(function(a,b){var x=a[sk],y=b[sk];if(typeof x==='string'){x=x.toLowerCase();y=y.toLowerCase();}return(x<y?-1:x>y?1:0)*(asc?1:-1);});
body.innerHTML=rows.map(row).join('');cnt.textContent=rows.length+' domains';}
document.querySelectorAll('#bw .bwc').forEach(function(c){c.onclick=function(){document.querySelectorAll('#bw .bwc').forEach(function(x){x.classList.remove('on')});c.classList.add('on');f=c.getAttribute('data-f');render();};});
document.querySelectorAll('#bw .bwtab th[data-k]').forEach(function(h){h.onclick=function(){var k=h.getAttribute('data-k');if(sk===k)asc=!asc;else{sk=k;asc=(k==='rank'||k==='domain'||k==='loc');}render();};});
render();})();</script>`;
}

// Satellite SEO sites that link into DIY Inventory with their own ?utm_source=<key>&utm_medium=referral.
const SATELLITES = [
  { key: 'inventoryclerknearme', name: 'Inventory Clerk Near Me', domain: 'inventoryclerknearme.co.uk', url: '', repo: 'RRFixflo/inventoryclerknearme' },
  { key: 'dampandmouldreport', name: 'Damp & Mould Report', domain: 'dampandmouldreport.co.uk', url: '', repo: 'RRFixflo/landlord-microsites' },
  { key: 'dampreportlondon', name: 'Damp & Mould Report · London', domain: 'dampreportlondon.co.uk', url: '', repo: 'RRFixflo/landlord-microsites' },
  { key: 'dampreportcroydon', name: 'Damp & Mould Report · Croydon', domain: 'dampreportcroydon.co.uk', url: '', repo: 'RRFixflo/landlord-microsites' },
  { key: 'dampreportnewham', name: 'Damp & Mould Report · Newham', domain: 'dampreportnewham.co.uk', url: '', repo: 'RRFixflo/landlord-microsites' },
  { key: 'dampreporttowerhamlets', name: 'Damp & Mould Report · Tower Hamlets', domain: 'dampreporttowerhamlets.co.uk', url: '', repo: 'RRFixflo/landlord-microsites' },
  { key: 'dampreportlambeth', name: 'Damp & Mould Report · Lambeth', domain: 'dampreportlambeth.co.uk', url: '', repo: 'RRFixflo/landlord-microsites' },
  { key: 'dampreportbrent', name: 'Damp & Mould Report · Brent', domain: 'dampreportbrent.co.uk', url: '', repo: 'RRFixflo/landlord-microsites' },
  { key: 'dampreportealing', name: 'Damp & Mould Report · Ealing', domain: 'dampreportealing.co.uk', url: '', repo: 'RRFixflo/landlord-microsites' },
  { key: 'dampreportharingey', name: 'Damp & Mould Report · Haringey', domain: 'dampreportharingey.co.uk', url: '', repo: 'RRFixflo/landlord-microsites' },
  { key: 'dampreportlewisham', name: 'Damp & Mould Report · Lewisham', domain: 'dampreportlewisham.co.uk', url: '', repo: 'RRFixflo/landlord-microsites' }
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
<td>${PREVIEWS.includes(s.domain) ? `<a href="/admin/microsites/${esc(s.domain)}">Preview</a> · ` : ''}${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">Open ↗</a>` : ''}${s.repo ? ` · <a href="https://github.com/${esc(s.repo)}" target="_blank" rel="noopener">repo ↗</a>` : ''}</td></tr>`;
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
<style>body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#14202e;background:#f5f7fa}.wrap{max-width:1120px;margin:0 auto;padding:20px 16px}h1{margin:0 0 4px}table{width:100%;border-collapse:collapse;background:#fff;border-radius:12px;overflow:hidden;margin-bottom:8px}td,th{padding:9px 10px;border-bottom:1px solid #e3e7ec;text-align:left;vertical-align:top}th{background:#13294b;color:#fff;font-size:14px}a{color:#1d3f9e}code{font-size:13px}.tag{display:inline-block;font-size:12px;padding:1px 8px;border-radius:999px;background:#eef1f7;color:#55606e}
table.ms3{table-layout:fixed}table.ms3 th:first-child,table.ms3 td:first-child{width:118px}
.msdom{display:block;font-weight:600;word-break:break-all;line-height:1.3;margin-bottom:5px}
.msmeta{display:flex;flex-wrap:wrap;gap:5px;align-items:center}.msmeta a{white-space:nowrap;font-weight:600}
@media (max-width:640px){table.ms3{table-layout:auto}}</style></head><body><div class="wrap">
<h1>Microsites</h1><p>The small sites that bring visitors to DIY Inventory. <a href="/admin">Back to admin</a></p>
${satSection()}
<h2 style="margin:26px 0 6px;font-size:20px">Landlord certificate microsites</h2>
<p style="font-size:14px;color:#55606e;margin:0 0 8px">${L.length} sites in ${areas.length} London areas: a preview of each before its domain is bought. Booking doesn't send from a preview; live-site bookings arrive in <a href="/admin#bookings">Certificate bookings</a> and are counted here.</p>
<table class="ms3"><tr><th>Area</th><th>Gas Safety</th><th>EICR</th><th>EPC</th></tr>${areas.map((a) => `<tr><td><b>${esc(a)}</b></td>${['gas', 'eicr', 'epc'].map((s) => { const x = L.find((y) => y.area === a && y.service === s); return `<td>${x ? `<a class="msdom" href="/admin/microsites/${esc(x.domain)}">${esc(x.domain)}</a><div class="msmeta">${rateTag(a, s)}${buyLink(x.domain)}${x.layout === 'bold' ? '<span class="tag">bold</span>' : ''}${x.live ? '<span class="tag">live</span>' : ''}${bkTag(x)}</div>` : '<span style="color:#9aa3b0">–</span>'}</td>`; }).join('')}</tr>`).join('')}</table>
<p style="font-size:14px;color:#55606e">Each site has its own name, wording, colours, fonts and layout. ${esc(SVC.gas)}, ${esc(SVC.eicr)} and ${esc(SVC.epc)} bookings from live sites arrive in /admin → Certificate bookings.</p>
${buyworthSection()}</div></body></html>`);
  });

  app.get('/admin/microsites/:domain', guard, (req, res, next) => {
    const d = String(req.params.domain || '').toLowerCase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) return next();
    const x = list().find((y) => y.domain === d);
    if (!x && !PREVIEWS.includes(d)) return next();
    const file = path.join(DIR, (x ? x.domain : d) + '.html');
    if (!fs.existsSync(file)) return next();
    res.type('html').send(fs.readFileSync(file, 'utf8'));
  });
};
