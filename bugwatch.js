'use strict';
// Bug watchdog (the owner: "these should be checked regularly, the bugs"). A tiny middleware that watches every
// response and records the ones that look like real bugs — server errors (5xx) and forms posting to a dead/broken
// URL (e.g. a submit action that resolved to /undefined, which is how a lost-lead bug shows up). It alerts the owner
// on ntfy straight away for a server error (deduped), sends one daily summary if anything happened, and lists recent
// anomalies on /admin → "🐞 Bug watch". Zero ongoing cost: it runs inside the app, no external service, no AI.
//
// mount(app, { REPORTS_DIR, notify, addAdminSection, isOwner }) — call it BEFORE the routes so res 'finish' sees all.
const fs = require('fs');
const path = require('path');

// Paths that are noise, never bugs: assets, health checks, the analytics/那 beacons.
const IGNORE = /\.(css|js|mjs|map|png|jpe?g|svg|ico|webp|gif|woff2?|ttf|xml|txt|json|pdf|webmanifest)$/i;
const IGNORE_PATH = /^\/(healthz?|favicon|robots\.txt|apple-touch-icon|icons?\/|p\/|ip\/|img\/|social\/|damp\/|api\/(event|here|hq))/i;
// A path that can only be a bug: a URL segment that is a stringified undefined/null/NaN/object, or a null byte.
const BROKEN = /\/(undefined|null|NaN|\[object%20Object\]|\[object Object\])(\/|$|\?)|%00/i;

function mount(app, ctx) {
  const dir = ctx.REPORTS_DIR || '.';
  const notify = typeof ctx.notify === 'function' ? ctx.notify : () => {};
  const file = path.join(dir, 'bugwatch.json');
  let st = { events: [], sigAlert: {}, lastDailyDay: '', startedAt: Date.now() };
  try { st = Object.assign(st, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) {}

  let dirty = false;
  const save = () => { dirty = true; };
  setInterval(() => {
    if (!dirty) return; dirty = false;
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(st)); fs.renameSync(file + '.tmp', file); } catch (e) {}
  }, 15000).unref();

  const add = (kind, method, p, status, ua) => {
    st.events.unshift({ at: Date.now(), kind, method, path: String(p).slice(0, 200), status, ua: String(ua || '').slice(0, 80) });
    if (st.events.length > 500) st.events.length = 500;
    save();
  };

  const mw = (req, res, next) => {
    const p = req.path || req.url || '';
    if (IGNORE.test(p) || IGNORE_PATH.test(p)) return next();
    res.on('finish', () => {
      try {
        const status = res.statusCode, method = (req.method || 'GET').toUpperCase(), ua = req.headers['user-agent'] || '';
        const broken = BROKEN.test(req.originalUrl || p);
        const serverError = status >= 500;
        const deadPost = method === 'POST' && (status === 404 || status === 405);
        if (!serverError && !broken && !deadPost) return;
        const kind = serverError ? 'server_error' : (broken ? 'broken_url' : 'dead_post');
        add(kind, method, req.originalUrl || p, status, ua);
        // Immediate alert only for a genuine server error (something broke). Form→dead-URL and broken-URL hits are
        // usually bot scans, so they go in the once-a-day summary instead of waking the owner.
        if (!serverError) return;
        const sig = method + ' ' + p.replace(/[0-9a-f]{8,}/gi, ':id');
        const now = Date.now();
        if (st.sigAlert[sig] && now - st.sigAlert[sig] < 2 * 3600 * 1000) return; // dedupe 2h
        st.sigAlert[sig] = now; save();
        notify({ title: '🐞 Server error on the site', message: `${method} ${String(req.originalUrl || p).slice(0, 120)} → ${status}`, tags: 'bug' });
      } catch (e) {}
    });
    next();
  };

  // Daily summary: once a day, after 08:00 London, if anything happened in the last 24h.
  const dailyTick = () => {
    try {
      const nowL = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/London' }));
      if (nowL.getHours() < 8) return;
      const day = nowL.toISOString().slice(0, 10);
      if (st.lastDailyDay === day) return;
      const since = Date.now() - 24 * 3600 * 1000;
      const recent = st.events.filter((e) => e.at >= since);
      st.lastDailyDay = day; save();
      if (!recent.length) return;
      const se = recent.filter((e) => e.kind === 'server_error').length;
      const dp = recent.filter((e) => e.kind === 'dead_post').length;
      const bu = recent.filter((e) => e.kind === 'broken_url').length;
      const parts = [];
      if (se) parts.push(se + ' server error' + (se === 1 ? '' : 's'));
      if (dp) parts.push(dp + ' form→dead-URL');
      if (bu) parts.push(bu + ' broken-URL hit' + (bu === 1 ? '' : 's'));
      if (!parts.length) return;
      notify({ title: '🐞 Bug watch · last 24h', message: parts.join(', ') + '. See /admin → Bug watch.', tags: 'bug' });
    } catch (e) {}
  };
  setInterval(dailyTick, 30 * 60 * 1000).unref();
  setTimeout(dailyTick, 90 * 1000).unref();

  // The /admin section HTML (used by addAdminSection on sites that have it, and attached to the middleware so
  // sites with a custom admin can drop it into their own page via a small route).
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sectionHtml = () => {
    const since24 = Date.now() - 24 * 3600 * 1000, since7 = Date.now() - 7 * 24 * 3600 * 1000;
    const in24 = st.events.filter((e) => e.at >= since24), in7 = st.events.filter((e) => e.at >= since7);
    const se24 = in24.filter((e) => e.kind === 'server_error').length;
    const open = se24 > 0;
    const row = (e) => `<tr><td>${esc(new Date(e.at).toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</td><td>${e.kind === 'server_error' ? '🔴 server error' : e.kind === 'dead_post' ? '🟠 form → dead URL' : '🟡 broken URL'}</td><td><code>${esc(e.method)} ${esc(e.path)}</code> → ${e.status}</td></tr>`;
    const recent = in7.slice(0, 40);
    return `<details id="bugwatch"${open ? ' open' : ''}><summary>🐞 Bug watch${se24 ? ' · ' + se24 + ' server error' + (se24 === 1 ? '' : 's') + ' in 24h' : in7.length ? ' · ' + in7.length + ' in 7d' : ' · all clear'}</summary>
<p style="color:#55606e;font-size:14px;margin:6px 0">Watches every response for real bugs: server errors (5xx) and forms posting to a dead or broken URL (how a lost-lead bug shows up). You get an ntfy alert the moment a server error happens, and one summary a day if anything did. Bot scans to made-up URLs are logged but not alerted.</p>
<p style="margin:6px 0"><b>Last 24h:</b> ${se24} server error${se24 === 1 ? '' : 's'} · <b>7 days:</b> ${in7.length} event${in7.length === 1 ? '' : 's'}${in7.length ? '' : ' — nothing to report'}</p>
${recent.length ? `<table><tr><th>When</th><th>Type</th><th>Request</th></tr>${recent.map(row).join('')}</table>` : '<p style="color:#1a7a40">✓ No bugs recorded in the last 7 days.</p>'}</details>`;
  };
  if (typeof ctx.addAdminSection === 'function') ctx.addAdminSection(sectionHtml);

  mw.adminHtml = sectionHtml;
  mw.counts = () => { const s = Date.now() - 24 * 3600 * 1000; const r = st.events.filter((e) => e.at >= s); return { errors24h: r.filter((e) => e.kind === 'server_error').length, events24h: r.length }; };
  return mw;
}

module.exports = { mount };
