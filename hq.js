'use strict';
// hq.js — portfolio command-centre feed. A small, read-only, counts-only summary
// (visitors, traffic, revenue, leads, SEO status, last Instagram post) for the owner's
// cross-project dashboard. Key-gated by HQ_KEY. No names, emails or phone numbers.
const fs = require('fs'), path = require('path'), crypto = require('crypto');

function mount(app, ctx) {
  const REPORTS_DIR = ctx.REPORTS_DIR;
  const ADIR = path.join(REPORTS_DIR, 'analytics');
  const londonDay = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
  const readDay = k => readJson(path.join(ADIR, k + '.json')) || {};
  const last7 = () => { const a = []; for (let i = 0; i < 7; i++) a.push(readDay(londonDay(Date.now() - i * 864e5))); return a; };
  const prettyRef = h => { h = String(h || ''); if (!h || h === 'direct') return 'Direct'; return h.replace(/^www\./, ''); };
  // Count enquiries still to action (status 'new') — follow-ups for the command centre. Handles both {list:[]} and plain-array files.
  const enqNew = file => { const d = readJson(path.join(REPORTS_DIR, file)); const list = Array.isArray(d) ? d : (d && Array.isArray(d.list) ? d.list : []); return list.filter(x => x && (x.status === 'new' || x.status === undefined)).length; };

  function seoStatus() {
    try {
      let guides = 0; try { guides = fs.readdirSync(path.join(REPORTS_DIR, 'seo-auto', 'guides')).filter(f => f.endsWith('.json')).length; } catch (e) {}
      const t = readJson(path.join(REPORTS_DIR, 'seo-auto', 'titles.json')) || {};
      const pages = t.pages || t;
      let live = 0; if (pages && typeof pages === 'object') Object.keys(pages).forEach(k => { const v = pages[k]; if (v && (v.status === 'live' || (v.title && !v.status))) live++; });
      if (!guides && !live) return null;
      return { line1: guides + ' auto-written guide' + (guides === 1 ? '' : 's') + ' live', line2: live ? live + ' page title' + (live === 1 ? '' : 's') + ' tuned from search data' : 'Titles tuned weekly from Search Console', url: '/admin#seoauto' };
    } catch (e) { return null; }
  }
  function lastInsta() {
    try {
      const q = readJson(path.join(REPORTS_DIR, 'marketing', 'queue.json'));
      const items = q && Array.isArray(q.items) ? q.items : [];
      const posted = items.filter(x => x && x.status === 'posted' && x.postedAt).sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
      if (!posted.length) return null;
      const m = posted[0];
      const at = new Date(m.postedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' });
      return { at: at, text: String(m.hook || m.caption || '').slice(0, 140), url: null };
    } catch (e) { return null; }
  }

  app.get('/api/hq', (req, res) => {
    const key = process.env.HQ_KEY || '', given = String(req.get('x-hq-key') || req.query.key || '');
    if (!key || given.length !== key.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key))) return res.status(403).json({ ok: false, error: 'forbidden' });
    res.set('Cache-Control', 'no-store');
    const days = last7(), today = days[0];
    const sum = f => days.reduce((a, d) => a + (f(d) || 0), 0);
    const ev = (d, name) => ((d.events || {})[name] || {}).t || 0;
    const views7 = sum(d => d.views), uniq7 = sum(d => d.visitors);
    const revenue7 = sum(d => d.revenue), sold7 = sum(d => (d.purchases || {}).n);
    const refs = {}; days.forEach(d => Object.entries(d.referrers || {}).forEach(([h, n]) => refs[h] = (refs[h] || 0) + n));
    const topRef = Object.entries(refs).sort((a, b) => b[1] - a[1])[0];
    const paths = {}; days.forEach(d => Object.entries(d.paths || {}).forEach(([p, o]) => paths[p] = (paths[p] || 0) + ((o && o.views) || 0)));
    const topPath = Object.entries(paths).sort((a, b) => b[1] - a[1])[0];
    const dev = { phone: 0, tablet: 0, desktop: 0 }; days.forEach(d => ['phone', 'tablet', 'desktop'].forEach(k => dev[k] += (d.devices || {})[k] || 0));
    const devTotal = dev.phone + dev.tablet + dev.desktop, phonePct = devTotal ? Math.round(dev.phone / devTotal * 100) : null;
    const prLeads7 = sum(d => ev(d, 'property_report_lead')), prToday = ev(today, 'property_report_lead');
    const msgs7 = sum(d => ev(d, 'contact_message'));
    const srcName = topRef ? prettyRef(topRef[0]) : '';
    const agentEnq = enqNew('agent-enquiries.json'), clerkEnq = enqNew('clerk-enquiries.json'), certBk = enqNew('bookings.json');
    const enqWaiting = agentEnq + clerkEnq + certBk;
    res.json({
      ok: true, name: 'DIY Inventory', tag: 'Property reports',
      visitors: { today: today.visitors || 0, d7: uniq7 },
      traffic: { views7d: views7, source: srcName, page: topPath ? topPath[0] : '', phonePct: phonePct },
      money: { value: '£' + revenue7.toLocaleString('en-GB'), label: 'Revenue · 7 days', sub: sold7 + ' report' + (sold7 === 1 ? '' : 's') + ' sold', num: revenue7 },
      leads: { today: prToday, d7: prLeads7, waiting: prLeads7 + msgs7 + enqWaiting, top: srcName },
      seo: seoStatus(),
      instagram: lastInsta(),
      todo: [
        { label: 'Agent & landlord enquiries — follow up', count: agentEnq, url: '/admin#agentleads' },
        { label: 'Inventory company enquiries — follow up', count: clerkEnq, url: '/admin#clerkleads' },
        { label: 'Certificate bookings — follow up', count: certBk, url: '/admin#bookings' },
        { label: 'Property report leads (7d)', count: prLeads7, url: '/admin#prleads' },
        { label: 'Website messages (7d)', count: msgs7, url: '/admin#messages' }
      ],
      updated: new Date().toISOString()
    });
  });
}

module.exports = { mount };
