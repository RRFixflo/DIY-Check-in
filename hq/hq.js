'use strict';
/*
 * Command Centre — one place for every project's views, sales, visits and to-dos.
 * mount(app, opts) puts it on any Express app (opts.base, e.g. '/hq'); server.js runs it on its own.
 *   opts.isOwner(req)  sign-in comes from the host site (no password of its own)
 *   opts.signIn        where to send someone who isn't signed in
 *   opts.links         [{ href, label }] extra buttons in the header
 *   opts.feeds         { diy, local, rentwick, fixflow } feed URLs to use instead of the defaults
 * It stores nothing. On each refresh it asks every project for a small, read-only,
 * counts-only summary (its /api/hq feed, protected by HQ_KEY) and shows them together.
 * No names, emails or phone numbers ever pass through here.
 */
const express = require('express');
const crypto = require('crypto');

module.exports = function mount(app, opts) {
opts = opts || {};
const B = String(opts.base || '').replace(/\/$/, '');
const r = express.Router();
const PASSWORD = process.env.ADMIN_PASSWORD || '';
const HQ_KEY = process.env.HQ_KEY || '';

/* ---- the projects ---------------------------------------------------------
 * Feed and admin URLs have sensible defaults and can be overridden per env var.
 * Only the feed URL + HQ_KEY need setting in Railway; the rest is public info. */
const PROJECTS = [
  {
    key: 'rentwick', name: 'Rentwick', tag: 'Guaranteed rent',
    feed: (opts.feeds && opts.feeds.rentwick) || process.env.RENTWICK_FEED || 'https://rentwick.co.uk/api/hq',
    admin: process.env.RENTWICK_ADMIN || 'https://rentwick.co.uk/admin',
    site: 'https://rentwick.co.uk'
  },
  {
    key: 'diy', name: 'DIY Inventory', tag: 'Property reports',
    feed: (opts.feeds && opts.feeds.diy) || process.env.DIY_FEED || 'https://diyinventory.co.uk/api/hq',
    admin: process.env.DIY_ADMIN || 'https://diyinventory.co.uk/admin',
    site: 'https://diyinventory.co.uk'
  },
  {
    key: 'local', name: 'Local Agents', tag: 'Agent comparison',
    feed: (opts.feeds && opts.feeds.local) || process.env.LOCAL_FEED || 'https://localestateagents.co.uk/api/hq',
    admin: process.env.LOCAL_ADMIN || 'https://localestateagents.co.uk/admin',
    site: 'https://localestateagents.co.uk'
  },
  {
    key: 'fixflow', name: 'Residential Realtors', tag: 'Letting & estate agent',
    feed: (opts.feeds && opts.feeds.fixflow) || process.env.FIXFLOW_FEED || 'https://www.residentialrealtors.co.uk/api/hq',
    admin: process.env.FIXFLOW_ADMIN || 'https://www.residentialrealtors.co.uk/admin',
    site: 'https://www.residentialrealtors.co.uk'
  }
].filter(function (p) { return (process.env[p.key.toUpperCase() + '_OFF'] || '') !== '1'; });

/* ---- security headers ----------------------------------------------------- */
r.use(function (req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

function clientIp(req) {
  return (req.headers['cf-connecting-ip'] ||
    String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    (req.socket && req.socket.remoteAddress) || '').trim();
}

/* ---- auth (signed cookie, no storage) ------------------------------------- */
const SECRET = crypto.createHash('sha256').update(PASSWORD + '|command-centre').digest();
function sign(exp) {
  const body = Buffer.from(JSON.stringify({ exp: exp })).toString('base64url');
  const mac = crypto.createHmac('sha256', SECRET).update(body).digest('hex');
  return body + '.' + mac;
}
function valid(tok) {
  if (!tok || tok.indexOf('.') === -1) return false;
  const parts = tok.split('.'); const body = parts[0], mac = parts[1];
  const want = crypto.createHmac('sha256', SECRET).update(body).digest('hex');
  try {
    if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return false;
    const o = JSON.parse(Buffer.from(body, 'base64url').toString());
    return o.exp > Date.now();
  } catch (e) { return false; }
}
function cookies(req) {
  const out = {}; String(req.headers.cookie || '').split(';').forEach(function (p) {
    const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  }); return out;
}
function signedIn(req) { if (opts.isOwner) return !!opts.isOwner(req); return PASSWORD && valid(cookies(req).hq_admin); }

const tries = new Map();
function rateLimited(ip) {
  const now = Date.now(), rec = tries.get(ip) || { n: 0, t: now };
  if (now - rec.t > 15 * 60000) { rec.n = 0; rec.t = now; }
  rec.n++; tries.set(ip, rec);
  if (tries.size > 5000) { for (const k of tries.keys()) { tries.delete(k); if (tries.size < 2500) break; } }
  return rec.n > 10;
}

/* ---- the feed cache ------------------------------------------------------- */
const cache = { at: 0, data: null, inflight: null };
const last = {}; // last good per project, for stale-on-error

async function fetchOne(p) {
  const url = p.feed + (p.feed.indexOf('?') === -1 ? '?' : '&') + 'key=' + encodeURIComponent(HQ_KEY);
  try {
    const r = await fetch(url, {
      headers: { 'X-HQ-Key': HQ_KEY, 'User-Agent': 'command-centre' },
      signal: AbortSignal.timeout(9000)
    });
    if (r.status === 401 || r.status === 403) return mark(p, { state: 'auth', note: 'Key not accepted yet' });
    if (!r.ok) return mark(p, { state: 'down', note: 'HTTP ' + r.status });
    const j = await r.json();
    if (!j || j.ok === false) return mark(p, { state: 'down', note: (j && j.error) || 'No data' });
    const clean = normalise(p, j);
    last[p.key] = { data: clean, at: Date.now() };
    return clean;
  } catch (e) {
    const msg = /timeout|abort/i.test(e.message) ? 'No response' : 'Not reachable';
    return mark(p, { state: 'down', note: msg });
  }
}
function mark(p, extra) {
  const prev = last[p.key];
  const base = { key: p.key, name: p.name, tag: p.tag, admin: p.admin, site: p.site };
  if (prev) return Object.assign({}, prev.data, { state: extra.state, note: extra.note, stale: true, staleAt: prev.at });
  return Object.assign(base, { visitors: null, traffic: null, money: null, leads: null, seo: null, instagram: null, waiting: null, todo: [], state: extra.state, note: extra.note });
}
function num(v) { return typeof v === 'number' && isFinite(v) ? v : (parseInt(v, 10) || 0); }
function str(v, n) { return String(v == null ? '' : v).slice(0, n || 60); }
function normalise(p, j) {
  const v = j.visitors || {};
  const todo = Array.isArray(j.todo) ? j.todo.slice(0, 12).map(function (t) {
    return { label: str(t.label, 80), count: num(t.count), url: safeUrl(t.url, p) };
  }).filter(function (t) { return t.label; }) : [];
  const tr = j.traffic, ld = j.leads, seo = j.seo, ig = j.instagram;
  return {
    key: p.key, name: j.name || p.name, tag: j.tag || p.tag, admin: p.admin, site: p.site,
    state: 'ok',
    visitors: { today: num(v.today), d7: num(v.d7 != null ? v.d7 : v.week) },
    traffic: tr ? { views7d: num(tr.views7d), source: str(tr.source, 40), page: str(tr.page, 60), phonePct: tr.phonePct == null ? null : num(tr.phonePct) } : null,
    money: j.money ? { label: str(j.money.label, 40) || 'Sales (7d)', value: str(j.money.value, 24), sub: str(j.money.sub, 50), num: num(j.money.num) } : null,
    leads: ld ? { today: num(ld.today), d7: num(ld.d7), waiting: num(ld.waiting), top: str(ld.top, 40) } : null,
    seo: seo ? { line1: str(seo.line1, 70), line2: str(seo.line2, 70), url: safeUrl(seo.url, p) } : null,
    instagram: ig ? { at: str(ig.at, 30), text: str(ig.text, 140), url: /^https:\/\//i.test(String(ig.url || '')) ? String(ig.url).slice(0, 300) : null } : null,
    waiting: j.waiting ? { label: str(j.waiting.label, 40) || 'Waiting', count: num(j.waiting.count), url: safeUrl(j.waiting.url, p) } : null,
    todo: todo,
    search: cleanSearch(j.search),
    updated: j.updated || new Date().toISOString()
  };
}
// A project's own search figures (Residential Realtors reads Search Console and Bing itself): counts only.
function cleanSearch(x) {
  if (!x || typeof x !== 'object') return null;
  const g = x.google, b = x.bing, n = v => (v == null || v === '' || !isFinite(+v)) ? null : +v;
  const pr = y => y ? { clicks: n(y.clicks), impr: n(y.impr), pos: n(y.pos) } : null;
  return {
    google: g && g.on ? { on: true, clicks: n(g.clicks), impr: n(g.impr), pos: n(g.pos), prev: pr(g.prev), close: n(g.close), page1: n(g.page1), terms: n(g.terms),
      top: (Array.isArray(g.top) ? g.top : []).slice(0, 6).map(t => ({ q: str(t.q, 80), pos: n(t.pos), clicks: n(t.clicks), impr: n(t.impr), was: n(t.was) })) } : null,
    bing: b && b.on ? { on: true, clicks: n(b.clicks), impr: n(b.impr), pos: n(b.pos) } : null
  };
}
function safeUrl(u, p) {
  u = String(u || '');
  if (/^https:\/\//i.test(u)) { try { if (new URL(u).host === new URL(p.site).host) return u; } catch (e) {} }
  if (u && u[0] === '/') return p.site + u;
  return p.admin;
}

async function snapshot() {
  const now = Date.now();
  if (cache.data && now - cache.at < 60000) return cache.data;
  if (cache.inflight) return cache.inflight;
  cache.inflight = Promise.all(PROJECTS.map(fetchOne)).then(async function (rows) {
    const totals = { today: 0, d7: 0, waiting: 0, todo: 0, moneyNum: 0 };
    rows.forEach(function (r) {
      if (r.visitors) { totals.today += r.visitors.today; totals.d7 += r.visitors.d7; }
      totals.waiting += r.leads ? r.leads.waiting : (r.waiting ? r.waiting.count : 0);
      (r.todo || []).forEach(function (t) { totals.todo += t.count; });
      if (r.money && r.money.num) totals.moneyNum += r.money.num;
    });
    const tiam = await fetchTiam();
    if (tiam) rows.push(tiam);
    const data = { rows: rows, totals: totals, at: new Date().toISOString() };
    cache.data = data; cache.at = Date.now(); cache.inflight = null;
    return data;
  }).catch(function (e) { cache.inflight = null; throw e; });
  return cache.inflight;
}

// TIAM London — the owner's coffee shop (Instagram + Uber Eats; no website).
// Shows the latest Instagram post when a token is set, else quick links.
async function fetchTiam() {
  const igRaw = process.env.TIAM_IG_URL || '', ue = process.env.TIAM_UBEREATS_URL || '';
  const igUrl = /^https:\/\//i.test(igRaw) ? igRaw : (igRaw ? 'https://www.instagram.com/' + igRaw.replace(/^@/, '').replace(/\/$/, '') + '/' : '');
  const card = { key: 'tiam', name: 'TIAM London', tag: 'Coffee shop', external: true, state: 'ok',
    links: { ig: igUrl, ubereats: /^https:\/\//i.test(ue) ? ue : '' }, instagram: null, note: '' };
  const token = process.env.TIAM_IG_TOKEN || '', uid = process.env.TIAM_IG_USER_ID || '';
  if (token) {
    try {
      const base = uid ? 'https://graph.facebook.com/v21.0/' + encodeURIComponent(uid) + '/media' : 'https://graph.instagram.com/me/media';
      const r = await fetch(base + '?fields=caption,permalink,timestamp&limit=1&access_token=' + encodeURIComponent(token), { signal: AbortSignal.timeout(9000) });
      const j = await r.json(); const m = j && j.data && j.data[0];
      if (m) card.instagram = { at: m.timestamp ? new Date(m.timestamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '', text: str(m.caption, 140), url: m.permalink || igUrl };
      else card.note = (j && j.error && j.error.message) ? 'Instagram: ' + str(j.error.message, 60) : 'Instagram connected — no posts found';
    } catch (e) { card.note = 'Couldn’t read Instagram just now'; }
  } else if (igUrl || card.links.ubereats) {
    card.note = 'Latest post shows here once Instagram is connected';
  } else {
    card.note = 'Add TIAM London’s Instagram & Uber Eats to track it here';
  }
  return card;
}

/* ---- search & AI rankings (ranks.js) ------------------------------------- */
const ranks = require('./ranks')({ dataDir: opts.dataDir, ai: opts.ai, notify: opts.notify });
const feedSearch = function () { return snapshot().then(function (d) { const m = {}; (d.rows || []).forEach(function (x) { if (x.search) m[x.key] = x.search; }); return m; }).catch(function () { return {}; }); };
ranks.schedule(PROJECTS, feedSearch);
function sameOrigin(req) { const o = req.get('origin') || req.get('referer') || ''; try { return new URL(o).host === req.get('host'); } catch (e) { return false; } }

/* ---- routes --------------------------------------------------------------- */
r.get('/healthz', function (req, res) { res.json({ ok: true }); });
r.get('/health', function (req, res) { res.json({ ok: true }); });

r.post('/login', function (req, res) {
  const ip = clientIp(req);
  if (!PASSWORD) return res.status(503).send(page(setupHtml(), 'Set up'));
  if (rateLimited(ip)) return res.status(429).send(page('<div class="box"><h1>Too many tries</h1><p>Wait a few minutes and try again.</p></div>', 'Locked'));
  const given = crypto.createHash('sha256').update(String(req.body.password || '')).digest();
  const want = crypto.createHash('sha256').update(PASSWORD).digest();
  if (given.length === want.length && crypto.timingSafeEqual(given, want)) {
    const tok = sign(Date.now() + 30 * 86400000);
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', 'hq_admin=' + tok + '; HttpOnly; SameSite=Lax; Path=' + (B || '/') + '; Max-Age=' + (30 * 86400) + secure);
    return res.redirect(B + '/');
  }
  res.status(401).send(page(loginHtml('That password didn\'t match.'), 'Sign in'));
});

r.post('/logout', function (req, res) {
  res.setHeader('Set-Cookie', 'hq_admin=; HttpOnly; Path=' + (B || '/') + '; Max-Age=0');
  res.redirect(B + '/');
});

r.get('/api/data', async function (req, res) {
  if (!signedIn(req)) return res.status(401).json({ ok: false, error: 'sign in' });
  try { res.json(Object.assign({ ok: true }, await snapshot())); }
  catch (e) { res.status(500).json({ ok: false, error: 'refresh failed' }); }
});

r.get('/api/ranks', function (req, res) {
  if (!signedIn(req)) return res.status(401).json({ ok: false, error: 'sign in' });
  res.json(Object.assign({ ok: true, approved: aRead().filter(function (x) { return x.status !== 'cancelled'; }), projects: PROJECTS.map(function (p) { return { key: p.key, name: p.name }; }) }, ranks.latest()));
});
/* ---- approved suggestions: the owner presses "Go ahead" on a "To get onto page 1" step; a scheduled Claude Code
 * session reads the approved ones (X-HQ-Key = HQ_KEY), makes the change in that project's repo, puts it live and
 * marks it done here. Kept in <dataDir>/hq-approved.json. */
const fs = require('fs'), path = require('path');
const AFILE = path.join(opts.dataDir || process.cwd(), 'hq-approved.json');
const aRead = function () { try { return JSON.parse(fs.readFileSync(AFILE, 'utf8')); } catch (e) { return []; } };
const aWrite = function (l) { try { fs.writeFileSync(AFILE + '.tmp', JSON.stringify(l.slice(-300))); fs.renameSync(AFILE + '.tmp', AFILE); } catch (e) { console.log('Command centre: could not save approvals: ' + e.message); } };
// HQ_KEY (the projects' feeds) or HQ_CLAUDE_KEY (Claude's own key for doing the approved steps).
const keyOk = function (req) { const k = String(req.get('x-hq-key') || '');
  return [HQ_KEY, process.env.HQ_CLAUDE_KEY || ''].some(function (want) { return want && k.length === want.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(want)); }); };
const jsonBody = express.json({ limit: '20kb' });
const clip = function (v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n); };
r.get('/api/ranks/approved', function (req, res) {
  if (!signedIn(req) && !keyOk(req)) return res.status(401).json({ ok: false, error: 'sign in' });
  const l = aRead(); res.json({ ok: true, items: req.query.status ? l.filter(function (x) { return x.status === req.query.status; }) : l });
});
r.post('/api/ranks/approve', jsonBody, function (req, res) {
  if (!signedIn(req)) return res.status(401).json({ ok: false, error: 'sign in' });
  if (!sameOrigin(req)) return res.status(403).json({ ok: false, error: 'origin' });
  const b = req.body || {}, p = PROJECTS.filter(function (x) { return x.key === b.project; })[0], what = clip(b.do, 300);
  if (!p || !what) return res.status(400).json({ ok: false, error: 'missing' });
  const l = aRead(), same = l.filter(function (x) { return x.project === p.key && x.do === what && x.status !== 'cancelled'; })[0];
  if (b.cancel) { if (same && same.status === 'approved') { same.status = 'cancelled'; same.at2 = new Date().toISOString(); aWrite(l); } return res.json({ ok: true }); }
  if (same) return res.json({ ok: true, item: same });
  const it = { id: crypto.randomBytes(5).toString('hex'), project: p.key, name: p.name, do: what, why: clip(b.why, 300), status: 'approved', at: new Date().toISOString() };
  l.push(it); aWrite(l);
  if (opts.notify) try { opts.notify('✅ SEO step approved — ' + p.name, what); } catch (e) {}
  res.json({ ok: true, item: it });
});
r.post('/api/ranks/approved/:id', jsonBody, function (req, res) {
  if (!keyOk(req)) return res.status(401).json({ ok: false, error: 'key' });
  const l = aRead(), it = l.filter(function (x) { return x.id === req.params.id; })[0];
  if (!it) return res.status(404).json({ ok: false, error: 'not found' });
  const st = String((req.body || {}).status || '');
  if (['doing', 'done', 'not possible', 'approved'].indexOf(st) === -1) return res.status(400).json({ ok: false, error: 'status' });
  it.status = st; it.note = clip((req.body || {}).note, 500); it.link = clip((req.body || {}).link, 300); it.at2 = new Date().toISOString(); aWrite(l);
  if (st === 'done' && opts.notify) try { opts.notify('✅ SEO step done — ' + it.name, it.do + (it.note ? '\n' + it.note : '')); } catch (e) {}
  res.json({ ok: true, item: it });
});
r.post('/api/ranks/run', function (req, res) {
  if (!signedIn(req)) return res.status(401).json({ ok: false, error: 'sign in' });
  if (!sameOrigin(req)) return res.status(403).json({ ok: false, error: 'origin' });
  feedSearch().then(function (f) { ranks.start(PROJECTS, f); });
  res.json({ ok: true, running: true });
});

r.get('/', function (req, res) {
  if (opts.isOwner) { if (!signedIn(req)) return res.redirect(opts.signIn || '/admin'); }
  else { if (!PASSWORD) return res.status(503).send(page(setupHtml(), 'Set up')); if (!signedIn(req)) return res.send(page(loginHtml(''), 'Sign in')); }
  res.send(page(dashHtml(), 'Command centre'));
});

r.use(function (req, res) { res.status(404).send(page('<div class="box"><h1>Not found</h1><p><a href="' + B + '/">Go to the dashboard</a></p></div>', 'Not found')); });
r.use(function (err, req, res, next) { console.error(err && err.message); res.status(500).send(page('<div class="box"><h1>Something went wrong</h1></div>', 'Error')); });

/* ---- views ---------------------------------------------------------------- */
function page(body, title) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex, nofollow"><meta name="color-scheme" content="dark light">' +
    '<title>' + esc(title) + ' · Command Centre</title><style>' + CSS + '</style></head><body>' + body + '</body></html>';
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

function loginHtml(err) {
  return '<div class="box"><div class="mark">◆</div><h1>Command Centre</h1>' +
    '<p class="sub">Your projects, in one place.</p>' +
    (err ? '<p class="err">' + esc(err) + '</p>' : '') +
    '<form method="post" action="' + B + '/login"><input type="password" name="password" placeholder="Password" autofocus autocomplete="current-password">' +
    '<button type="submit">Sign in</button></form></div>';
}
function setupHtml() {
  return '<div class="box"><div class="mark">◆</div><h1>Almost there</h1>' +
    '<p class="sub">Set <code>ADMIN_PASSWORD</code> (and <code>HQ_KEY</code>) in Railway, then reload.</p></div>';
}
function dashHtml() {
  return '<header class="top"><div class="brand"><span class="dot"></span> Command Centre</div>' +
    '<div class="actions">' + (opts.links || []).map(function (l) { return '<a class="hl" href="' + esc(l.href) + '">' + esc(l.label) + '</a>'; }).join('') + '<button id="refresh" title="Refresh">↻</button>' + (opts.isOwner ? '' : '<form method="post" action="' + B + '/logout" style="display:inline"><button class="ghost">Sign out</button></form>') + '</div></header>' +
    '<main id="app"><div class="loading">Loading your projects…</div></main>' +
    '<section id="rk" class="rk"></section>' +
    '<footer id="foot"></footer><script>var BASE=' + JSON.stringify(B) + ';' + JS + '</script>';
}

const CSS = `
:root{--bg:#0d1526;--card:#131d33;--line:#243150;--ink:#eaf0fb;--mut:#90a0c0;--acc:#5b8cff;--good:#39d98a;--warn:#ffb020;--bad:#ff5d5d;--pill:#1b2742}
*{box-sizing:border-box}html,body{margin:0}body{background:var(--bg);color:var(--ink);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;padding-bottom:40px}
a{color:var(--acc);text-decoration:none}a:hover{text-decoration:underline}code{background:var(--pill);padding:2px 6px;border-radius:6px;font-size:.85em}
.box{max-width:380px;margin:12vh auto;padding:28px;background:var(--card);border:1px solid var(--line);border-radius:18px;text-align:center}
.box .mark{font-size:30px;color:var(--acc)}.box h1{margin:.3em 0 .1em;font-size:22px}.box .sub{color:var(--mut);margin:.2em 0 1.2em}.box .err{color:var(--bad);font-size:14px}
.box input{width:100%;padding:13px 14px;margin:0 0 10px;background:#0c1322;border:1px solid var(--line);border-radius:12px;color:var(--ink);font-size:16px}
.box button{width:100%;padding:13px;background:var(--acc);color:#fff;border:0;border-radius:12px;font-size:16px;font-weight:600;cursor:pointer}
.top{position:sticky;top:0;z-index:5;display:flex;align-items:center;justify-content:space-between;padding:14px 16px;background:rgba(13,21,38,.9);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.brand{font-weight:700;letter-spacing:.2px}.brand .dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--good);margin-right:7px;vertical-align:middle}
.actions{display:flex;gap:8px;align-items:center}.actions .hl{color:var(--ink);background:var(--pill);border:1px solid var(--line);border-radius:10px;padding:8px 12px;font-size:15px}.actions button{background:var(--pill);color:var(--ink);border:1px solid var(--line);border-radius:10px;padding:8px 12px;font-size:15px;cursor:pointer}.actions .ghost{color:var(--mut)}
main{max-width:1100px;margin:0 auto;padding:16px}
.loading{color:var(--mut);text-align:center;padding:40px}
.totals{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin:4px 0 18px}
.tot{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px}
.tot .n{font-size:23px;font-weight:700;line-height:1.1}.tot .n.good{color:var(--good)}.tot .l{color:var(--mut);font-size:11px;margin-top:4px;text-transform:uppercase;letter-spacing:.3px}
.tot.flag .n{color:var(--warn)}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:14px}
.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px;display:flex;flex-direction:column;gap:11px}
.card h2{margin:0;font-size:17px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}.card .tag{color:var(--mut);font-size:12px;font-weight:400}
.sdot{width:9px;height:9px;border-radius:50%;flex:0 0 auto}.sdot.ok{background:var(--good)}.sdot.down{background:var(--bad)}.sdot.auth{background:var(--warn)}.sdot.stale{background:var(--warn)}
.stat{display:flex;gap:14px}.stat .s{flex:1}.stat .s .n{font-size:22px;font-weight:700}.stat .s .l{color:var(--mut);font-size:12px}
.sec{display:flex;gap:9px;font-size:14px;align-items:flex-start;line-height:1.45}.sec .ic{flex:0 0 auto;opacity:.95}.sec .mut{color:var(--mut);font-size:13px;margin-top:1px}
.money{background:var(--pill);border-radius:12px;padding:10px 12px}.money .v{font-size:18px;font-weight:700;color:var(--good)}.money .l{color:var(--mut);font-size:12px}
.todos{display:flex;flex-direction:column;gap:7px}
.todo{display:flex;align-items:center;justify-content:space-between;gap:10px;background:#0f1930;border:1px solid var(--line);border-radius:10px;padding:9px 11px;font-size:14px}
.todo .c{background:var(--bad);color:#fff;border-radius:20px;padding:1px 9px;font-weight:700;font-size:13px;min-width:24px;text-align:center}
.todo.zero .c{background:var(--pill);color:var(--mut)}
.allgood{color:var(--good);font-size:14px}.note{color:var(--mut);font-size:13px}.note.bad{color:var(--bad)}
.links{display:flex;gap:14px;margin-top:2px;font-size:14px;flex-wrap:wrap}
.card.tiam{border-color:#5a4632}.card.tiam h2 .tag{color:#d9a066}
.rk{max-width:1100px;margin:6px auto 0;padding:0 16px}
.rk-h{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:8px 0 12px}.rk-h h2{margin:0;font-size:19px}.rk-h .sub{color:var(--mut);font-size:13px}
.rk-h button{background:var(--pill);color:var(--ink);border:1px solid var(--line);border-radius:10px;padding:8px 12px;font-size:14px;cursor:pointer}
.rk-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.rk-big{font-size:17px;font-weight:700;margin:4px 0 6px}.rk-big b{color:#34d399}.rk-lead{font-size:14px;line-height:1.45;margin-bottom:10px}.rk-plan{background:rgba(52,211,153,.10);border:1px solid rgba(52,211,153,.35);color:inherit;border-radius:10px;padding:10px 12px}.rk-ph{font-weight:700;font-size:14px;margin-bottom:6px}.rk-plan ol{margin:0;padding-left:20px}.rk-plan li{margin:0 0 8px;line-height:1.4;font-size:14px}.rk-plan li span{display:block;opacity:.75;font-size:13px}.rk-more{margin-top:12px}.rk-go{display:inline-block;margin-top:6px;background:#059669;color:#fff;border:0;border-radius:8px;padding:8px 12px;font-weight:600;font-size:13px;font-family:inherit;cursor:pointer;min-height:36px}.rk-go:disabled{opacity:.6}.rk-st{margin-top:6px;font-size:13px;font-weight:600}.rk-st.s-done{color:#34d399}.rk-st.s-not-possible{color:#f87171}.rk-st a{color:inherit}.rk-undo{background:none;border:1px solid currentColor;color:inherit;border-radius:6px;padding:2px 8px;font:inherit;cursor:pointer;margin-left:4px}.rk-apn{font-size:12px;opacity:.75;margin-top:4px}.rk-more summary{cursor:pointer;font-weight:600;color:#34d399;padding:6px 0}
.rk-c{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px;min-width:0}
.rk-c h3{margin:0 0 10px;font-size:16px}.rk-c h4{margin:14px 0 6px;font-size:13px;color:var(--mut);text-transform:uppercase;letter-spacing:.3px;font-weight:600}
.rk-kpi{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.rk-k{background:var(--pill);border-radius:12px;padding:9px 10px;min-width:0}
.rk-k .n{font-size:20px;font-weight:700;line-height:1.15}.rk-k .l{color:var(--mut);font-size:11px;text-transform:uppercase;letter-spacing:.3px}.up{color:var(--good);font-size:12px;font-weight:600}.dn{color:var(--bad);font-size:12px;font-weight:600}
.rk-row{display:flex;justify-content:space-between;gap:10px;font-size:14px;padding:5px 0;border-bottom:1px solid var(--line)}.rk-row:last-child{border-bottom:0}.rk-row .q{min-width:0;overflow-wrap:anywhere}.rk-row .p{flex:0 0 auto;color:var(--mut);white-space:nowrap}
.rk-ai{display:flex;gap:7px;flex-wrap:wrap}.rk-chip{background:var(--pill);border:1px solid var(--line);border-radius:20px;padding:4px 10px;font-size:13px}.rk-chip.good{border-color:var(--good);color:var(--good)}.rk-chip.bad{border-color:var(--bad);color:var(--bad)}
.rk-riv{font-size:14px;padding:6px 0;border-bottom:1px solid var(--line);overflow-wrap:anywhere}.rk-riv:last-child{border-bottom:0}.rk-riv b{color:var(--warn)}
.rk-note{color:var(--mut);font-size:13px;overflow-wrap:anywhere}
@media(max-width:640px){.rk-row{flex-direction:column;gap:1px}.rk-row .p{white-space:normal}.rk-grid{grid-template-columns:1fr}.rk-kpi{grid-template-columns:repeat(3,minmax(0,1fr))}.rk-k .n{font-size:17px}}
#foot{max-width:1100px;margin:16px auto 0;padding:0 16px;color:var(--mut);font-size:12px;text-align:center}
@media(max-width:860px){.totals{grid-template-columns:repeat(3,1fr)}}
@media(max-width:640px){.totals{grid-template-columns:repeat(2,1fr)}.grid{grid-template-columns:1fr}.box{margin:8vh auto}}
`;

const JS = `
var app=document.getElementById("app");
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c];});}
function sec(icon,html){return '<div class="sec"><span class="ic">'+icon+'</span><div>'+html+'</div></div>';}
function money(m){if(!m||!m.value)return "";return '<div class="money"><div class="v">'+esc(m.value)+'</div><div class="l">'+esc(m.label)+(m.sub?' · '+esc(m.sub):'')+'</div></div>';}
function traffic(r){if(!r.traffic)return "";var t=r.traffic,b=[t.views7d+' views (7d)'];if(t.source)b.push(esc(t.source));if(t.phonePct!=null)b.push(t.phonePct+'% phone');return sec('👁',b.join(' · ')+(t.page?'<div class="mut">Top page: '+esc(t.page)+'</div>':''));}
function leads(r){if(!r.leads)return "";var l=r.leads,b=[l.today+' today',l.d7+' this week'];if(l.top)b.push('from '+esc(l.top));return sec('🎯',b.join(' · '));}
function seo(r){if(!r.seo)return "";var s=r.seo;return sec('🔍','<a href="'+esc(s.url)+'" target="_blank" rel="noopener">'+esc(s.line1)+'</a>'+(s.line2?'<div class="mut">'+esc(s.line2)+'</div>':''));}
function insta(r){if(!r.instagram)return "";var g=r.instagram,body=(g.at?'<b>'+esc(g.at)+'</b> · ':'')+esc(g.text||'(no caption)');if(g.url)body='<a href="'+esc(g.url)+'" target="_blank" rel="noopener">'+body+'</a>';return sec('📸',body);}
function todos(r){var t=r.todo||[];if(!t.length)return '<div class="allgood">✓ Nothing waiting</div>';return '<div class="todos">'+t.map(function(x){return '<a class="todo'+(x.count?"":" zero")+'" href="'+esc(x.url)+'" target="_blank" rel="noopener"><span>'+esc(x.label)+'</span><span class="c">'+x.count+'</span></a>';}).join("")+'</div>';}
function links(r){return '<div class="links"><a href="'+esc(r.admin)+'" target="_blank" rel="noopener">Open admin →</a><a href="'+esc(r.site)+'" target="_blank" rel="noopener">Visit site</a></div>';}
function tiamCard(x){
var head='<h2><span class="sdot '+(x.instagram?"ok":"auth")+'"></span>'+esc(x.name)+' <span class="tag">'+esc(x.tag)+'</span></h2>';
var ig=x.instagram?insta(x):'<div class="note">'+esc(x.note||"")+'</div>';
var lk=[];if(x.links&&x.links.ig)lk.push('<a href="'+esc(x.links.ig)+'" target="_blank" rel="noopener">Instagram →</a>');if(x.links&&x.links.ubereats)lk.push('<a href="'+esc(x.links.ubereats)+'" target="_blank" rel="noopener">Uber Eats →</a>');
return '<div class="card tiam">'+head+ig+(lk.length?'<div class="links">'+lk.join("")+'</div>':"")+'</div>';
}
function card(r){
if(r.external)return tiamCard(r);
var v=r.visitors||{today:0,d7:0};
var state=r.stale?"stale":r.state;
var head='<h2><span class="sdot '+state+'"></span>'+esc(r.name)+' <span class="tag">'+esc(r.tag)+'</span></h2>';
var third=r.leads?('<div class="s"><div class="n">'+r.leads.waiting+'</div><div class="l">to action</div></div>'):(r.waiting?('<div class="s"><div class="n">'+r.waiting.count+'</div><div class="l">'+esc(r.waiting.label)+'</div></div>'):'');
var stat='<div class="stat"><div class="s"><div class="n">'+v.today+'</div><div class="l">visitors today</div></div><div class="s"><div class="n">'+v.d7+'</div><div class="l">last 7 days</div></div>'+third+'</div>';
var body=(r.state!=="ok"&&!r.stale)?'<div class="note bad">'+esc(r.note||"Not reachable")+'</div>':(traffic(r)+money(r.money)+leads(r)+seo(r)+insta(r)+todos(r));
var staleNote=r.stale?'<div class="note">Showing last known figures · '+esc(r.note||"")+'</div>':"";
return '<div class="card">'+head+stat+body+staleNote+links(r)+'</div>';
}
function fmtMoney(n){return '£'+Math.round(n||0).toLocaleString('en-GB');}
function render(d){
var t=d.totals||{};
var tot='<div class="totals">'+
'<div class="tot"><div class="n">'+(t.today||0)+'</div><div class="l">Visitors today</div></div>'+
'<div class="tot"><div class="n">'+(t.d7||0)+'</div><div class="l">Last 7 days</div></div>'+
'<div class="tot"><div class="n good">'+fmtMoney(t.moneyNum)+'</div><div class="l">Money in · 7 days</div></div>'+
'<div class="tot'+(t.waiting?" flag":"")+'"><div class="n">'+(t.waiting||0)+'</div><div class="l">Leads to action</div></div>'+
'<div class="tot'+(t.todo?" flag":"")+'"><div class="n">'+(t.todo||0)+'</div><div class="l">Things to do</div></div>'+
'</div>';
var grid='<div class="grid">'+(d.rows||[]).map(card).join("")+'</div>';
app.innerHTML=tot+grid;
document.getElementById("foot").textContent="Updated "+new Date(d.at).toLocaleTimeString()+" · refreshes every minute";
}
function load(){fetch(BASE+"/api/data",{headers:{"Accept":"application/json"}}).then(function(r){if(r.status===401){location.reload();return null;}return r.json();}).then(function(d){if(d&&d.ok)render(d);else if(d)app.innerHTML='<div class="loading">Couldn\\'t refresh. <a href="#" onclick="load();return false">Try again</a></div>';}).catch(function(){app.innerHTML='<div class="loading">Offline — will retry.</div>';});}
document.getElementById("refresh").onclick=function(){load();};
var rkEl=document.getElementById("rk"),rkPoll=null;
function arrow(now,was,lowerBetter){if(now==null||was==null||now===was)return "";var better=lowerBetter?now<was:now>was,d=Math.abs(Math.round((now-was)*10)/10);return ' <span class="'+(better?"up":"dn")+'">'+(better?"▲":"▼")+' '+d+'</span>';}
var rkApproved=[];
function rkAp(k,t){for(var i=0;i<rkApproved.length;i++)if(rkApproved[i].project===k&&rkApproved[i].do===t)return rkApproved[i];return null;}
function rkApBtn(k,x,a){var d=' data-k="'+esc(k)+'" data-do="'+esc(x.do)+'" data-why="'+esc(x.why||'')+'"';
if(!a)return '<button class="rk-go"'+d+'>✅ Go ahead</button>';
var st={approved:'⏳ Approved — waiting to be done',doing:'🛠 Being done now',done:'✓ Done',"not possible":'✕ Couldn’t be done'}[a.status]||a.status;
return '<div class="rk-st s-'+esc(String(a.status).replace(/ /g,'-'))+'">'+st+(a.note?' · '+esc(a.note):'')+(a.link?' · <a href="'+esc(a.link)+'" target="_blank" rel="noopener">see it</a>':'')+(a.status==='approved'?' <button class="rk-undo"'+d+'>Undo</button>':'')+'</div>';}
function rkCard(key,name,p,b){
if(!p)return '<div class="rk-c"><h3>'+esc(name)+'</h3><div class="rk-note">Not checked yet.</div></div>';
var g=p.google||{},gb=(b&&b.google)||{},pl=p.plan||{},pg=g.on&&g.pos?Math.max(1,Math.ceil(g.pos/10)):null;
var h='<div class="rk-c"><h3>'+esc(name)+'</h3>';
h+='<div class="rk-big">'+(pg?(pg===1?'✅ On average you’re on <b>page 1</b> of Google':'On average you’re on <b>page '+pg+'</b> of Google'):'Google: not connected')+'</div>';
if(pl.headline)h+='<div class="rk-lead">'+esc(pl.headline)+'</div>';
if(pl.steps&&pl.steps.length){h+='<div class="rk-plan"><div class="rk-ph">🎯 To get onto page 1</div><ol>'+pl.steps.map(function(x){var a=rkAp(key,x.do);return '<li><b>'+esc(x.do)+'</b>'+(x.why?'<span>'+esc(x.why)+'</span>':'')+rkApBtn(key,x,a)+'</li>';}).join('')+'</ol><div class="rk-apn">Press ✅ Go ahead and Claude makes the change on the website for you, usually within a day. You’ll get a message when it’s done.</div></div>';}
else h+='<div class="rk-note">The to-do list appears after the next check.</div>';
var nr=(g.near||[]);if(nr.length)h+='<div class="rk-ph" style="margin-top:10px">🔜 Closest to page 1</div>'+nr.map(function(t){return '<div class="rk-row"><span class="q">'+esc(t.q)+'</span><span class="p">page '+Math.ceil(t.pos/10)+' (#'+Math.round(t.pos)+')</span></div>';}).join('');
h+='<details class="rk-more"><summary>More detail</summary>';
h+='<h4>🔍 Google — last 28 days</h4>';
if(g.on){var pv=g.prev||{};h+='<div class="rk-kpi"><div class="rk-k"><div class="n">'+(g.pos==null?'—':g.pos)+arrow(g.pos,pv.pos,true)+'</div><div class="l">Avg position</div></div><div class="rk-k"><div class="n">'+(g.clicks||0)+arrow(g.clicks,pv.clicks,false)+'</div><div class="l">Clicks</div></div><div class="rk-k"><div class="n">'+(g.impr||0)+'</div><div class="l">Times shown</div></div></div>';
h+='<div class="rk-note" style="margin-top:6px">'+(g.page1||0)+' searches on page 1 · '+(g.close||0)+' close to the top (positions 4–20)</div>';
(g.top||[]).forEach(function(t){h+='<div class="rk-row"><span class="q">'+esc(t.q)+'</span><span class="p">#'+t.pos+(t.was!=null?arrow(t.pos,t.was,true):'')+' · '+(t.clicks||0)+' clicks</span></div>';});}
else h+='<div class="rk-note">'+esc(g.why||'Not connected')+'</div>';
if(p.bing&&p.bing.on)h+='<h4>Bing</h4><div class="rk-note">'+(p.bing.clicks||0)+' clicks · shown '+(p.bing.impr||0)+' times'+(p.bing.pos?' · avg position '+p.bing.pos:'')+'</div>';
h+='<h4>🤖 AI assistants — do they recommend us?</h4>';
var ai=p.ai||{},ks=Object.keys(ai);
if(ks.length){h+='<div class="rk-ai">'+ks.map(function(k){var a=ai[k],was=b&&b.ai&&b.ai[k]?b.ai[k].score:null;if(a.score==null)return '<span class="rk-chip">'+esc(a.name)+': couldn’t check</span>';return '<span class="rk-chip '+(a.score>0?'good':'bad')+'">'+esc(a.name)+': '+a.yes+' of '+a.asked+arrow(a.score,was,false)+'</span>';}).join('')+'</div>';
var named={};ks.forEach(function(k){(ai[k].named||[]).forEach(function(n){named[n]=(named[n]||0)+1;});});var nl=Object.keys(named).sort(function(a,b){return named[b]-named[a];}).slice(0,6);
if(nl.length)h+='<div class="rk-note" style="margin-top:6px">They point people to: '+nl.map(esc).join(', ')+'</div>';}
else h+='<div class="rk-note">No AI assistants connected.</div>';
h+='<h4>🏁 Competitors showing above us</h4>';var rv=p.rivals||{};
if(rv.error||rv.why)h+='<div class="rk-note">'+esc(rv.error||rv.why)+'</div>';
(rv.rivals||[]).forEach(function(x){h+='<div class="rk-riv"><b>'+esc(x.site)+'</b> — '+esc(x.doing)+'</div>';});
(rv.terms||[]).forEach(function(t){h+='<div class="rk-row"><span class="q">'+esc(t.term)+'</span><span class="p">'+(t.ours?'we’re #'+t.ours:'not in top 5')+(t.top&&t.top[0]?' · #1 '+esc(t.top[0]):'')+'</span></div>';});
return h+'</details></div>';}
function rkDraw(d){var now=d.now,b=d.before;rkApproved=d.approved||[];
var when=now?new Date(now.at).toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'}):'not yet';
var h='<div class="rk-h"><div><h2>📈 Search &amp; AI rankings</h2><div class="sub">Checked '+esc(when)+' · checked again every Monday'+(d.running?' · <b>checking now — takes a few minutes</b>':'')+'</div></div><button id="rkRun"'+(d.running?' disabled':'')+'>'+(d.running?'Checking…':'↻ Check now')+'</button></div>';
h+='<div class="rk-grid">'+(d.projects||[]).map(function(p){return rkCard(p.key,p.name,now&&now.projects[p.key],b&&b.projects[p.key]);}).join('')+'</div>';
h+='<div class="rk-note" style="margin-top:8px">Google figures come from Search Console. Competitors are from a web search for each site’s main searches — close to Google’s order, not exact. AI checks ask each assistant a few customer questions.</div>';
rkEl.innerHTML=h;var bt=document.getElementById("rkRun");if(bt)bt.onclick=function(){bt.disabled=true;bt.textContent="Checking…";fetch(BASE+"/api/ranks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(function(){rkLoad();});};
rkEl.querySelectorAll('.rk-go,.rk-undo').forEach(function(btn){btn.onclick=function(){var undo=btn.className==='rk-undo';btn.disabled=true;btn.textContent=undo?'…':'Saving…';fetch(BASE+'/api/ranks/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({project:btn.getAttribute('data-k'),do:btn.getAttribute('data-do'),why:btn.getAttribute('data-why'),cancel:undo})}).then(function(){rkLoad();});};});
clearTimeout(rkPoll);if(d.running)rkPoll=setTimeout(rkLoad,20000);}
function rkLoad(){fetch(BASE+"/api/ranks").then(function(r){return r.ok?r.json():null;}).then(function(d){if(d&&d.ok)rkDraw(d);}).catch(function(){});}
rkLoad();
load();setInterval(load,60000);
document.addEventListener("visibilitychange",function(){if(!document.hidden)load();});
`;


app.use(B || '/', r);
return { snapshot: snapshot };
};
