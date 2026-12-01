// Cloudflare Turnstile on the public website's POST forms, dormant until both TURNSTILE_SITE_KEY and
// TURNSTILE_SECRET_KEY are set. Without them nothing on the site changes.
//
// With them:
//   - page(html, path): renderPage() passes every page through it. Each <form method="post"> whose action is a
//     protected path gets a widget before its last button (rendered explicitly, "compact" when the box is
//     narrower than 300 px so it never pushes a phone layout sideways), and the page loads Turnstile's script.
//   - middleware(clientIp): mounted before the routes. A POST to a protected path must carry a valid
//     cf-turnstile-response (checked with Cloudflare's siteverify); otherwise the visitor is sent back to the
//     page they came from with ?ts=retry, which shows a friendly notice, and the small script puts back what
//     they had typed (kept in this tab's sessionStorage on submit; never passwords).
// Not used on the app's API (/api/*), /admin, /sign/, /api/leads (server to server) or /inspect/.
const express = require('express');

const SITE = () => String(process.env.TURNSTILE_SITE_KEY || '').trim();
const SECRET = () => String(process.env.TURNSTILE_SECRET_KEY || '').trim();
const on = () => !!(SITE() && SECRET());
const API = () => String(process.env.TURNSTILE_API_BASE || 'https://challenges.cloudflare.com').replace(/\/+$/, '');   // a mock, for tests only

// The public forms: contact, certificate booking, property report, agents (enquiry and packs), inventory companies,
// buy, get my report, landlord sign-up / sign-in / reset, feedback, and the agent dashboard's lost-link form.
const PROTECT = [/^\/contact$/, /^\/certificates(\/[a-z0-9-]+)?$/, /^\/property-report$/, /^\/agents$/, /^\/inventory-companies$/, /^\/buy$/, /^\/my-report$/,
  /^\/account\/(sign-up|sign-in|reset)$/, /^\/feedback$/, /^\/agent\/lost$/];
const isProtected = p => { p = String(p || '').split(/[?#]/)[0].replace(/\/+$/, '') || '/'; return PROTECT.some(re => re.test(p)); };
const NOTICE = 'Please complete the quick security check above the button and send again. What you typed is still there.';

const CSS = '<style>.ts-box{margin:4px 0 12px;max-width:100%;min-height:65px}.ts-box iframe{max-width:100%}.ts-msg{color:#B42318;font-size:14px;margin:0 0 10px}</style>';
// Explicit rendering, so the size can follow the box (300 px normal, else compact), and the form waits for the token.
const SCRIPT = () => `<script>(function(){var K=${JSON.stringify(SITE())};
function forms(){return [].slice.call(document.querySelectorAll('form[data-ts]'));}
function key(f){return 'diy-ts:'+location.pathname+'|'+f.getAttribute('action');}
function draw(){if(!window.turnstile)return;[].forEach.call(document.querySelectorAll('.ts-box:not([data-done])'),function(b){b.setAttribute('data-done','1');var w=b.parentNode?b.parentNode.clientWidth:0;try{turnstile.render(b,{sitekey:K,theme:'light',size:w&&w<300?'compact':'normal'});}catch(e){}});}
window.diyTurnstile=function(){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',draw);else draw();};
function ready(){var retry=/[?&]ts=retry/.test(location.search);forms().forEach(function(f){
  f.addEventListener('submit',function(e){var t=f.querySelector('[name="cf-turnstile-response"]');if(!t||!t.value){e.preventDefault();var m=f.querySelector('.ts-msg');if(!m){m=document.createElement('p');m.className='ts-msg';m.setAttribute('role','alert');var b=f.querySelector('.ts-box');b.parentNode.insertBefore(m,b);}m.textContent='Please wait a moment for the security check to finish, then send again.';return;}
    try{var d={};[].forEach.call(f.elements,function(el){if(!el.name||/^(password|hidden|file|submit|button)$/.test(el.type)||el.name==='website'||el.name==='lea_hp_7'||el.name==='cf-turnstile-response')return;if(el.type==='checkbox'||el.type==='radio'){if(el.checked)(d[el.name]=d[el.name]||[]).push(el.value);}else d[el.name]=el.value;});sessionStorage.setItem(key(f),JSON.stringify(d));}catch(x){}});
  if(!retry)return;var d=null;try{d=JSON.parse(sessionStorage.getItem(key(f))||'null');sessionStorage.removeItem(key(f));}catch(x){}if(!d)return;
  [].forEach.call(f.elements,function(el){if(!el.name||!(el.name in d)||/^(password|hidden|file)$/.test(el.type))return;var v=d[el.name];if(el.type==='checkbox'||el.type==='radio')el.checked=Array.isArray(v)&&v.indexOf(el.value)>=0;else if(typeof v==='string')el.value=v;});
  try{f.scrollIntoView({block:'center'});}catch(x){}});}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready);else ready();})();</script>`;

// Adds the widget to every protected POST form on a rendered page, and Turnstile's script to its <head>.
function page(html, pagePath){
  if (!on()) return html;
  let n = 0;
  const out = html.replace(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi, (all, attrs, inner) => {
    if (!/\bmethod\s*=\s*["']?post/i.test(attrs)) return all;
    const am = /\baction\s*=\s*["']([^"']*)["']/i.exec(attrs);
    let act = am ? am[1] : pagePath;
    if (!act || act.startsWith('#') || act.startsWith('?')) act = pagePath;
    try { act = new URL(act, 'http://x' + (pagePath || '/')).pathname; } catch (e) { return all; }
    if (!isProtected(act) || /cf-turnstile|ts-box/.test(inner)) return all;
    n++;
    const box = '<div class="ts-box"></div>';
    const i = inner.lastIndexOf('<button');
    return '<form data-ts' + attrs + '>' + (i >= 0 ? inner.slice(0, i) + box + inner.slice(i) : inner + box) + '</form>';
  });
  if (!n) return out;
  return out.replace('</head>', () => CSS + SCRIPT() + '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=diyTurnstile" async defer></script>\n</head>');
}

// Checks one token with Cloudflare. A missing token is refused at once; if Cloudflare itself can't be reached the
// form goes through (logged), so an outage there never locks people out.
async function verify(token, ip){
  token = String(token || '');
  if (!token || token.length > 4096) return { ok: false, reason: 'missing' };
  try {
    const body = new URLSearchParams({ secret: SECRET(), response: token }); if (ip) body.set('remoteip', ip);
    const r = await fetch(API() + '/turnstile/v0/siteverify', { method: 'POST', body, signal: AbortSignal.timeout(8000) });
    const d = await r.json().catch(() => ({}));
    if (d.success) return { ok: true };
    return { ok: false, reason: (d['error-codes'] || []).join(',') || 'HTTP ' + r.status };
  } catch (e) { console.error('turnstile: siteverify unreachable, letting the form through:', e.message); return { ok: true, reason: 'unreachable' }; }
}

function middleware(clientIp){
  const parse = express.urlencoded({ extended: false, limit: '64kb' });
  return (req, res, next) => {
    if (req.method !== 'POST' || !on() || !isProtected(req.path)) return next();
    parse(req, res, async err => {
      if (err) return next(err);
      const r = await verify((req.body || {})['cf-turnstile-response'], clientIp ? clientIp(req) : '');
      if (r.ok) return next();
      console.log('turnstile: refused a POST to ' + req.path + ' (' + r.reason + ')');
      // Back to the page the form was on (same site only), with ?ts=retry: a notice, and the typed fields put back.
      let back = req.path;
      try { const u = new URL(String(req.get('referer') || '')); if (u.host === req.get('host')) { u.searchParams.delete('ts'); back = u.pathname + u.search; } } catch (e) {}
      res.redirect(303, back + (back.includes('?') ? '&' : '?') + 'ts=retry');
    });
  };
}

// The notice renderPage() shows on a page reached with ?ts=retry.
const retryNotice = req => on() && req && req.query && req.query.ts === 'retry' ? { text: NOTICE } : null;

module.exports = { on, page, middleware, verify, retryNotice, isProtected };
