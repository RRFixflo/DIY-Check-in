'use strict';
// Previews of the landlord certificate microsites (the landlord-microsites repo), for the owner only, before their
// domains are bought (the owner: "give me links"). /admin/microsites lists them; /admin/microsites/<domain> shows one.
// Made by `node src/preview.mjs <this repo>/microsites` in landlord-microsites: never edit the copies here.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'microsites');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SVC = { gas: 'Gas Safety', eicr: 'EICR', epc: 'EPC' };

module.exports = function mount(app, { isOwner }) {
  const guard = (req, res, next) => {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!isOwner(req)) return res.redirect('/admin');
    next();
  };
  const list = () => { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8')); } catch (e) { return []; } };

  app.get('/admin/microsites', guard, (req, res) => {
    const L = list(), areas = [...new Set(L.map((x) => x.area))];
    res.type('html').send(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Microsites</title>
<style>body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#14202e;background:#f5f7fa}.wrap{max-width:1000px;margin:0 auto;padding:20px 16px}h1{margin:0 0 4px}table{width:100%;border-collapse:collapse;background:#fff;border-radius:12px;overflow:hidden}td,th{padding:9px 10px;border-bottom:1px solid #e3e7ec;text-align:left;vertical-align:top}th{background:#13294b;color:#fff;font-size:14px}a{color:#1d3f9e}.tag{display:inline-block;font-size:12px;padding:1px 8px;border-radius:999px;background:#eef1f7;color:#55606e;margin-left:6px}@media (max-width:640px){td:nth-child(4),th:nth-child(4){display:none}}</style></head><body><div class="wrap">
<h1>Landlord certificate microsites</h1><p>${L.length} sites in ${areas.length} London areas: a preview of each before its domain is bought. Booking doesn't send from a preview. <a href="/admin">Back to admin</a></p>
<table><tr><th>Area</th><th>Gas Safety</th><th>EICR</th><th>EPC</th></tr>${areas.map((a) => `<tr><td><b>${esc(a)}</b></td>${['gas', 'eicr', 'epc'].map((s) => { const x = L.find((y) => y.area === a && y.service === s); return `<td>${x ? `<a href="/admin/microsites/${esc(x.domain)}">${esc(x.domain)}</a>${x.layout === 'bold' ? '<span class="tag">bold</span>' : ''}${x.live ? '<span class="tag">live</span>' : ''}` : '–'}</td>`; }).join('')}</tr>`).join('')}</table>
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
