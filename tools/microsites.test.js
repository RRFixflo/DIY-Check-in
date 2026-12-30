'use strict';
// Test for microsites.js — the /admin/microsites page.
// Checks: the satellite SEO section renders with real referral-visit figures from analytics; booking counts
// from bookings.json tag the matching certificate microsite; the preview route still serves a site's HTML.
// Run: node tools/microsites.test.js  (from the repo root)
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const mount = require('../microsites');

let failed = 0;
const ok = (name, fn) => { try { fn(); console.log('  ok -', name); } catch (e) { failed++; console.log('  FAIL -', name, '\n      ', e.message); } };

// temp REPORTS_DIR with analytics + bookings
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diy-ms-'));
fs.mkdirSync(path.join(DIR, 'analytics'), { recursive: true });
const today = new Date().toISOString().slice(0, 10);
fs.writeFileSync(path.join(DIR, 'analytics', today + '.json'), JSON.stringify({
  utm: { 'inventoryclerknearme / referral / header': 5, 'inventoryclerknearme / referral / footer': 0, 'somethingelse / email / x': 9 },
  referrers: { 'inventoryclerknearme.co.uk': 3, 'google.com': 40 }
}));
// a certificate microsite source that exists in the real index.json, plus one older booking
fs.writeFileSync(path.join(DIR, 'bookings.json'), JSON.stringify([
  { source: 'eicrbarkingdagenham.co.uk', at: new Date().toISOString(), total: 7000 },
  { source: 'eicrbarkingdagenham.co.uk', at: new Date(Date.now() - 60 * 864e5).toISOString(), total: 7000 },
  { source: 'notlisted.example.co.uk', at: new Date().toISOString(), total: 1 },
  { at: new Date().toISOString(), total: 1 } // no source — must be ignored
]));

// fake express app that captures route handlers
const routes = {};
const app = { get(p, ...h) { routes['GET ' + p] = h; } };
mount(app, { isOwner: () => true, REPORTS_DIR: DIR });

// render the list page (call the final handler, after the guard)
function render() {
  const h = routes['GET /admin/microsites']; const fn = h[h.length - 1];
  let body = '';
  const res = { set() { return this; }, type() { return this; }, send(x) { body = x; }, redirect() { body = '__redirect__'; } };
  fn({ headers: {} }, res);
  return body;
}

ok('satellite SEO section renders', () => {
  const b = render();
  assert(b.indexOf('Satellite SEO sites') >= 0, 'no satellite heading');
  assert(b.indexOf('inventoryclerknearme') >= 0, 'satellite not listed');
  assert(b.indexOf('utm_source=inventoryclerknearme') >= 0, 'no utm hint');
});

ok('referral visits counted from analytics utm', () => {
  const b = render();
  assert(b.indexOf('<b>5</b> referral visit') >= 0, 'utm count 5 not shown');
});

ok('referrer-host arrivals counted', () => {
  const b = render();
  assert(b.indexOf('3 by referrer host') >= 0, 'referrer count 3 not shown');
});

ok('booking count tags a real listed microsite', () => {
  const b = render();
  // 2 total, 1 within 30 days, for eicrbarkingdagenham.co.uk
  assert(b.indexOf('2 bookings · 1 in 30d') >= 0, 'booking tag not shown: ' + (b.match(/\d+ bookings?[^<]*/g) || []).join(' | '));
});

ok('status shows checking until the live-check runs', () => {
  const b = render();
  assert(b.indexOf('checking…') >= 0, 'status badge missing');
});

ok('bookings without a source are ignored (no undefined tag)', () => {
  const b = render();
  assert(b.indexOf('undefined booking') < 0, 'undefined source leaked');
});

ok('preview route still serves a site HTML', () => {
  const h = routes['GET /admin/microsites/:domain']; const fn = h[h.length - 1];
  const L = require('../microsites/index.json');
  const dom = L[0].domain; let sent = '', nexted = false;
  const res = { set() { return this; }, type() { return this; }, send(x) { sent = x; }, redirect() { return this; } };
  fn({ params: { domain: dom }, headers: {} }, res, () => { nexted = true; });
  assert(!nexted, 'unexpectedly called next() for a real domain');
  assert(sent && sent.length > 20, 'no HTML served for ' + dom);
});

ok('preview route rejects a bad domain via next()', () => {
  const h = routes['GET /admin/microsites/:domain']; const fn = h[h.length - 1];
  let nexted = false, sent = '';
  const res = { set() { return this; }, type() { return this; }, send(x) { sent = x; } };
  fn({ params: { domain: '../etc/passwd' }, headers: {} }, res, () => { nexted = true; });
  assert(nexted, 'did not call next() for a bad domain');
  assert(!sent, 'served something for a bad domain');
});

try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) {}
console.log(failed ? `\n${failed} test(s) FAILED` : '\nAll microsites tests passed');
process.exit(failed ? 1 : 0);
