#!/usr/bin/env node
// Layout check ("the layout bot"): opens the site's main pages and the admin at phone, tablet, laptop and desktop
// widths and reports anything a person would see as broken: the page scrolling sideways, buttons or links cut off
// by their box, table columns squeezed to a word wide, text overlapping, text too faint to read (contrast), and the
// app's inner screens (rooms, last room, keys & meters, review) filled with a sample report. Run against a local server with test data:
//   ADMIN_PASSWORD=x node tools/layout-check.js http://localhost:8080 [--admin x] [--out report.json]
// Exits 1 when it finds problems. Screenshots of each problem go to tools/layout-shots/ (not committed).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const base = (process.argv[2] || 'http://localhost:8080').replace(/\/+$/, '');
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
const adminPw = arg('--admin') || process.env.ADMIN_PASSWORD || '';
const WIDTHS = arg('--width') ? [+arg('--width')] : [360, 390, 768, 1024, 1280, 1440];
const PUBLIC = ['/', '/how-it-works', '/pricing', '/faq', '/contact', '/privacy', '/buy', '/my-report', '/agents', '/inventory-companies',
  '/landlords', '/certificates', '/property-report', '/guides', '/checklists', '/inventory-template', '/inventory-clerk', '/floor-plan', '/us', '/inventory-for-self-managing-landlords', '/feedback', '/reviews', '/app'];
// The app's inner screens (the owner, 3 Dec 2026: "Keys, meters & sign-off" was white on white on the last room):
// /app is filled with a sample report in the page itself, then each screen is checked like any page.
const APP = ['/app?bot=rooms', '/app?bot=lastroom', '/app?bot=details', '/app?bot=review'];
function seedApp(which){
  if (typeof defaultState !== 'function') return;
  const px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const s = defaultState(); s.meta.address = '12 Sample Road, London E1 1AA'; s.meta.inspectionType = 'Check-In'; s.meta.inspectorName = 'Sam Sample'; s.meta.copyEmail = 'sam@example.com';
  s.rooms = [makeRoom('Living room', 'living'), makeRoom('Bedroom 1', 'bedroom')];
  s.rooms[0].items.forEach((it, i) => { it.photos = [{ id: 'b' + i, dataUrl: px, ts: Date.now(), aiCheck: { status: 'ok' } }]; it.condition = 'good'; });
  s.view = which === 'details' ? 'details' : which === 'review' ? 'review' : 'capture';
  s.activeRoomId = (which === 'lastroom' ? s.rooms[1] : s.rooms[0]).id;
  window.state = s; try { state = s; } catch (e) {} render();
}
const ADMIN = ['/admin', '/admin#reports', '/admin#sales', '/admin#enquiries', '/admin#progress', '/admin#landlords', '/admin#access', '/admin/analytics', '/admin/growth'];
const shots = path.join(__dirname, 'layout-shots'); fs.mkdirSync(shots, { recursive: true });

// Runs in the page: returns the problems a person would notice.
function inspect(){
  const out = [], W = document.documentElement.clientWidth, vis = el => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 && r.height > 0; };
  const name = el => { const t = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40); return el.tagName.toLowerCase() + (el.name ? '[name=' + el.name + ']' : '') + (el.type && el.tagName === 'INPUT' ? '[type=' + el.type + ']' : '') + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '') + (t ? ' "' + t + '"' : ''); };
  if (document.documentElement.scrollWidth > W + 2) out.push({ kind: 'page scrolls sideways', detail: document.documentElement.scrollWidth + 'px wide in a ' + W + 'px window' });
  // Controls cut off by a box that hides overflow (or by the window).
  document.querySelectorAll('a.btn, button, .btn, input:not([type=hidden]), select, textarea, summary').forEach(el => {
    if (!vis(el) || el.closest('[hidden], [aria-hidden="true"], .hp') || (el.closest('details:not([open])') && !el.closest('summary')) || el.tabIndex < 0) return;   // robot traps (honeypots) are hidden on purpose
    const r = el.getBoundingClientRect();
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p); if (!/(hidden|clip)/.test(s.overflowX + s.overflow)) continue;
      if (/(auto|scroll)/.test(s.overflowX)) break;   // a scrolling box is fine
      const q = p.getBoundingClientRect();
      if (r.right > q.right + 2 || r.left < q.left - 2) { out.push({ kind: 'cut off', detail: name(el) + ' inside ' + name(p) }); }
      break;
    }
    const inScroller = (() => { for (let p = el.parentElement; p; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowX)) return true; return false; })();   // a row you swipe sideways (room tabs)
    if (r.right > W + 2 && !inScroller && !el.closest('[style*="-9999"]')) out.push({ kind: 'off screen', detail: name(el) });
  });
  // A box that hides overflow while real content (text, links, buttons, cells) sticks out of it: that part can't be seen
  // (the /admin Reports table, 16 Nov). Decorative layers (background glows, empty shapes) are clipped on purpose and ignored.
  document.querySelectorAll('body *').forEach(el => { const st = getComputedStyle(el); if (!/(hidden|clip)/.test(st.overflowX) || /(auto|scroll)/.test(st.overflowX) || !vis(el) || el.closest('.hp, [aria-hidden="true"]')) return;
    if (el.scrollWidth <= el.clientWidth + 4) return;
    const box = el.getBoundingClientRect(); let bad = null;
    for (const d of el.querySelectorAll('a, button, input, select, textarea, td, th, p, li, h1, h2, h3, b, strong, span, label')) {
      if (bad) break; if (!vis(d) || !(d.innerText || d.value || '').trim() || d.closest('details:not([open]) > :not(summary)')) continue;
      const r = d.getBoundingClientRect(); if (r.right > box.right + 4 && r.left < box.right - 1 + 9999) bad = d; }
    if (bad && !/(marquee|track|ticker|carousel)/i.test(el.className + ' ' + (bad.parentElement ? bad.parentElement.className : ''))) out.push({ kind: 'content cut off', detail: name(bad) + ' runs past the edge of ' + name(el) }); });
  // Text you can't read: a button, link or label whose text is too close in colour to what's behind it (white text on
  // a white button, 3 Dec 2026). Colours are blended with any see-through layers and faded parents (opacity); a
  // background that is a picture or a gradient is skipped (it can't be measured as one colour).
  const rgb = c => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; const v = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1]; };
  const lum = c => { const f = x => { x /= 255; return x <= .03928 ? x / 12.92 : Math.pow((x + .055) / 1.055, 2.4); }; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]); };
  const over = (a, b) => [0, 1, 2].map(i => a[i] * a[3] + b[i] * (1 - a[3])).concat([1]);
  const backOf = el => { const layers = []; for (let p = el; p; p = p.parentElement) { const st = getComputedStyle(p); if (st.backgroundImage && st.backgroundImage !== 'none') return null; const c = rgb(st.backgroundColor); if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } }
    let bg = [255, 255, 255, 1]; for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg); return bg; };
  document.querySelectorAll('button, a.btn, .btn, summary, label, nav a').forEach(el => {
    if (!vis(el) || el.closest('[aria-hidden="true"], .hp, details:not([open]) > :not(summary)') || el.tabIndex < 0) return;
    const t = (el.innerText || '').trim(); if (t.length < 2) return;
    const st = getComputedStyle(el), fg = rgb(st.color), bg = backOf(el); if (!fg || !bg) return;
    let op = 1; for (let p = el; p; p = p.parentElement) op *= parseFloat(getComputedStyle(p).opacity) || 1;
    const text = over([fg[0], fg[1], fg[2], fg[3] * op], bg), a = lum(text), b = lum(bg), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    if (ratio < 2.5) out.push({ kind: 'text hard to read', detail: name(el) + ' (contrast ' + ratio.toFixed(1) + ':1)' });
  });
  // Table cells squeezed so text breaks a word per line.
  document.querySelectorAll('td, th').forEach(td => {
    if (!vis(td)) return; const r = td.getBoundingClientRect(), t = (td.innerText || '').trim();
    if (t.length > 12 && r.width < 70 && r.height > 120) out.push({ kind: 'squeezed column', detail: Math.round(r.width) + 'px wide, ' + Math.round(r.height) + 'px tall: "' + t.slice(0, 30) + '"' });
  });
  // Buttons overlapping each other.
  const shut = el => { const d = el.closest('details:not([open])'); return !!d && !el.closest('summary'); };   // inside a closed drop-down: not on screen
  const pinned = el => { for (let p = el; p; p = p.parentElement) if (/fixed|sticky/.test(getComputedStyle(p).position)) return true; return false; };   // a bar pinned to the screen passes over content as you scroll: that's fine
  const bs = [...document.querySelectorAll('a.btn, button.btn')].filter(b => vis(b) && !pinned(b) && !shut(b)).slice(0, 300).map(b => [b, b.getBoundingClientRect()]);
  for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) { const a = bs[i][1], b = bs[j][1];
    if (bs[i][0].contains(bs[j][0]) || bs[j][0].contains(bs[i][0])) continue;
    const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left), oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (ox > 6 && oy > 6) { const cx = Math.max(a.left, b.left) + ox / 2, cy = Math.max(a.top, b.top) + oy / 2; if (cy < 0 || cy > innerHeight) { window.scrollTo(0, cy + scrollY - innerHeight / 2); } }
    if (ox > 6 && oy > 6 && (() => { const A = bs[i][0].getBoundingClientRect(), B = bs[j][0].getBoundingClientRect(), x = Math.max(A.left, B.left) + ox / 2, y = Math.max(A.top, B.top) + oy / 2, hit = document.elementFromPoint(x, y); return hit && (bs[i][0].contains(hit) || bs[j][0].contains(hit)); })()) out.push({ kind: 'overlapping buttons', detail: name(bs[i][0]) + ' and ' + name(bs[j][0]) }); }
  // Text or form fields hidden under another box (13 Dec 2026, on the sister site Rentwick: a sticky photo and summary
  // panel sat on top of a form's question and postcode box). Each heading, question, label, field and button is scrolled
  // to the middle, top and bottom of the window in turn and the page is asked what is on top at a few points inside it;
  // it's reported only when another box (not the element, its children, parents or own label) covers it in every
  // position, so a bar or button pinned to the screen that you can scroll past isn't counted.
  document.documentElement.style.scrollBehavior = 'auto';
  const coverOf = el => { const r = el.getBoundingClientRect(); if (r.width < 4 || r.height < 4) return null;
    for (const [x, y] of [[r.left + r.width / 2, r.top + r.height / 2], [r.left + Math.min(12, r.width / 4), r.top + r.height / 2], [r.right - Math.min(12, r.width / 4), r.top + r.height / 2]]) {
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
      const hit = document.elementFromPoint(x, y); if (!hit || el.contains(hit) || hit.contains(el)) continue;
      const lab = el.closest('label'); if (lab && lab.contains(hit)) continue;
      if (el.labels && [...el.labels].some(l => l.contains(hit))) continue;
      return hit; }
    return null; };
  const cands = [...document.querySelectorAll('h1, h2, h3, legend, label, input:not([type=hidden]):not([type=radio]):not([type=checkbox]), select, textarea, button, a.btn, .btn')]
    .filter(el => vis(el) && !el.closest('[hidden], [aria-hidden="true"], .hp, details:not([open]) > :not(summary)') && el.tabIndex >= 0 && !/-9999/.test(el.getAttribute('style') || '') && !(el.parentElement && /-9999/.test(el.parentElement.getAttribute('style') || ''))).slice(0, 220);
  for (const el of cands) {
    let hid = null;
    for (const at of ['center', 'start', 'end']) { el.scrollIntoView({ block: at, inline: 'nearest' }); if (at === 'start') window.scrollBy(0, -120); if (at === 'end') window.scrollBy(0, 120); hid = coverOf(el); if (!hid) break; }
    if (hid) out.push({ kind: 'hidden under something', detail: name(el) + ' is covered by ' + name(hid) });
  }
  window.scrollTo(0, 0);
  const seen = new Set(); return out.filter(x => { const k = x.kind + x.detail; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 25);
}

(async () => {
  const browser = await chromium.launch(), found = [];
  for (const w of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce', extraHTTPHeaders: { 'X-Layout-Check': '1' } });
    const page = await ctx.newPage();
    if (adminPw) await page.request.post(base + '/admin/login', { form: { password: adminPw }, headers: { Origin: base } }).catch(() => {});
    for (const p of PUBLIC.concat(APP, adminPw ? ADMIN : []).filter(x => !arg('--only') || x.includes(arg('--only')))) {   // --only /app checks just those
      try {
        const bot = (/[?&]bot=(\w+)/.exec(p) || [])[1];
        await page.goto(base + (bot ? '/app' : p), { waitUntil: 'load', timeout: 30000 });
        if (bot) { await page.waitForTimeout(800); await page.evaluate(seedApp, bot); }
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});   // pages with a Turnstile widget never go fully idle
        await page.waitForTimeout(400);
        const probs = await page.evaluate(inspect);
        if (probs.length) {
          const file = path.join(shots, (p.replace(/[^a-z0-9]+/gi, '_') || 'home') + '-' + w + '.png');
          await page.screenshot({ path: file, fullPage: true }).catch(() => {});
          found.push({ page: p, width: w, problems: probs, screenshot: path.relative(process.cwd(), file) });
        }
      } catch (e) { found.push({ page: p, width: w, problems: [{ kind: 'did not load', detail: e.message.split('\n')[0] }] }); }
    }
    await ctx.close();
  }
  await browser.close();
  const out = arg('--out'); if (out) fs.writeFileSync(out, JSON.stringify(found, null, 2));
  if (!found.length) { console.log('Layout check: no problems on ' + (PUBLIC.length + APP.length + (adminPw ? ADMIN.length : 0)) + ' pages at ' + WIDTHS.join(', ') + 'px.'); return; }
  found.forEach(f => { console.log('\n' + f.page + ' at ' + f.width + 'px' + (f.screenshot ? ' (' + f.screenshot + ')' : '')); f.problems.forEach(x => console.log('  - ' + x.kind + ': ' + x.detail)); });
  console.log('\nLayout check: ' + found.length + ' page/width combinations with problems.'); process.exitCode = 1;
})();
