// Self check-in report server.
// Serves the single-file client in public/ and a small API:
//   GET  /api/status          what the server can do (AI assessment, address lookup)
//   GET  /api/address/:pc     every address at a UK postcode (paid PAF provider; see address.js)
//   POST /api/assess          rate one photo of a checklist item (assessed and discarded)
//   POST /api/reports         receive a copy of a finished report PDF (see reports.js)
//   /admin                    the owner's private list of submitted reports (ADMIN_PASSWORD)
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const compression = require('compression');
const Anthropic = require('@anthropic-ai/sdk');
const reports = require('./reports');
// Dollar prices for US customers (cards are still charged £29.99 in pounds): fx.js.
const fx = require('./fx'); fx.start(reports.REPORTS_DIR);
const certs = require('./certs');
const address = require('./address');
const analytics = require('./analytics');
const payments = require('./payments');
const purchases = require('./purchases');

const PORT = process.env.PORT || 3000;
const ANTHROPIC_API_KEY = (process.env.ANTHROPIC_API_KEY || '').trim();
const ANTHROPIC_MODEL = (process.env.ANTHROPIC_MODEL || '').trim() || 'claude-opus-5-5';
// Current models take an effort level (low is plenty for one photo); the Opus/Fable/Sonnet 5.5 line also
// takes the server-side fallback, so a declined photo is retried on another model in the same call.
const AI_EFFORT = /^claude-(opus|sonnet|fable|haiku)-5/.test(ANTHROPIC_MODEL);
const AI_FALLBACK = /^claude-(opus-5|fable-5|sonnet-5-5)/.test(ANTHROPIC_MODEL);
// Writing (weekly guides, growth articles) can use a different model from the routine photo work (the owner, 15 Dec 2026:
// routine jobs on Haiku to save credit). GROWTH_MODEL, else ANTHROPIC_MODEL.
const WRITER_MODEL = (process.env.GROWTH_MODEL || '').trim() || ANTHROPIC_MODEL;
const extraFor = m => ({ ...(/^claude-(opus|sonnet|fable|haiku)-5/.test(m) ? { output_config: { effort: 'low' } } : {}), ...(/^claude-(opus-5|fable-5|sonnet-5-5)/.test(m) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}) });

const anthropic = ANTHROPIC_API_KEY ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null;

const app = express();
app.disable('x-powered-by');
// Smaller pages load faster (Core Web Vitals); PDFs and photos are already compressed.
app.use(compression({ filter: (req, res) => !/^\/(p|ip)\//.test(req.path) && compression.filter(req, res) }));
app.use(express.json({ limit: '15mb' }));

// Baseline security headers on every response. Per-route handlers can still tighten these (the admin and
// account pages set Referrer-Policy: no-referrer / same-origin and X-Frame-Options: DENY afterwards, which win).
// No Content-Security-Policy: the single-file app, the website pages and jsPDF loaded from cdnjs all rely on
// inline scripts and styles, which a strict CSP would break — so it is deliberately left off.
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');       // don't let a browser guess a type and run an upload as HTML/JS
  res.set('X-Frame-Options', 'SAMEORIGIN');            // can't be framed by another site (clickjacking)
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');   // keep visitors on HTTPS
  next();
});

app.get(['/health', '/healthz'], (req, res) => res.json({ ok: true }));
// One address for search engines: with PUBLIC_URL set (e.g. https://diyinventory.co.uk), the www. form of it
// (or the bare form, if PUBLIC_URL is the www. one) redirects there permanently.
{
  let pub = ''; try { pub = new URL((process.env.PUBLIC_URL || '').trim()).host.toLowerCase(); } catch (e) {}
  const twin = pub ? (pub.startsWith('www.') ? pub.slice(4) : 'www.' + pub) : '';
  if (twin) app.use((req, res, next) => String(req.headers.host || '').toLowerCase() === twin ? res.redirect(301, 'https://' + pub + req.originalUrl) : next());
}
// Visit and funnel counts for /admin/analytics (no cookies, no IP addresses kept): analytics.js.
analytics.mount(app, { REPORTS_DIR: reports.REPORTS_DIR, isOwner: reports.isOwner, codeAccess: reports.codeAccess, isPurchase: purchases.isToken, clientIp: reports.clientIp, limiter: reports.limiter, PUBLIC_BASE: process.env.PUBLIC_URL || '' });
// Read-only, counts-only summary feed for the owner's portfolio command centre (HQ_KEY-gated): hq.js.
require('./hq').mount(app, { REPORTS_DIR: reports.REPORTS_DIR });
app.use(require('./bugwatch').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, notify: reports.notifyOwner, addAdminSection: reports.addAdminSection, isOwner: reports.isOwner }));
// Cloudflare Turnstile on the public website's POST forms, only once TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are set: turnstile.js.
const turnstile = require('./turnstile');
app.use(turnstile.middleware(reports.clientIp));
app.get('/favicon.ico', (req, res) => res.type('png').sendFile(path.join(__dirname, 'public', 'icons', 'favicon-32.png')));
// Phones look for these at the root when a page doesn't name its icon.
app.get(['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png'], (req, res) => res.type('png').sendFile(path.join(__dirname, 'public', 'icons', 'apple-touch-icon.png')));

/* ----------------------------- /api/status ----------------------------- */
app.get('/api/status', (req, res) => {
  res.json({
    ai: !!anthropic,
    model: anthropic ? ANTHROPIC_MODEL : '',
    reason: anthropic ? '' : 'ANTHROPIC_API_KEY is not set on the server',
    address: address.configured(),
    usd: fx.usd(29.99)   // what £29.99 is in dollars today, shown to US customers (the card is charged in pounds)
  });
});

/* ----------------------------- /api/address ----------------------------- */
// Postcode → addresses, for the app's setup form and the certificates form. Open to everyone (the app is
// free to start); rate-limited per IP. See address.js.
address.mount(app, { limiter: reports.limiter, clientIp: reports.clientIp });

/* ----------------------------- /api/assess ----------------------------- */
const CONDITIONS = ['new', 'good', 'fair', 'poor'];
// Must match DEFECT_OPTIONS in public/index.html.
const DEFECTS = ['Scuffs', 'Scratches', 'Marks', 'Stains', 'Chips', 'Cracks', 'Holes', 'Dents', 'Fading', 'Worn', 'Loose', 'Broken', 'Missing parts', 'Damp / mould', 'Limescale', 'Rust'];
const CLEANLINESS = ['clean', 'needs', 'dirty'];

const ASSESS_SYSTEM = [
  'You assess photographs taken by a tenant, landlord or agent for a residential property inventory, check-in, check-out or inspection report. The property can be anywhere in the world.',
  'You are told which checklist item and room the photo is meant to show.',
  'Reply with a single JSON object and nothing else, with exactly these keys:',
  '  "matches": false ONLY if the photo quality makes it unusable: too dark, badly blurred, or covered by a finger or glare so nothing can be made out; otherwise true. Never set it false because of the angle, the framing, or because it seems to show a different item: the person knows their property.',
  '  "note": if matches is false, one short sentence saying what is wrong with the picture quality and how to retake it (e.g. "Too dark: turn a light on and retake"), otherwise an empty string,',
  '  "condition": one of "new", "good", "fair", "poor",',
  '  "observation": one factual sentence describing the visible condition (marks, scuffs, stains, damage, wear), written for an inventory clerk,',
  '  "description": a short inventory description of the item itself: colour, material, type and visible features, comma separated, at most 12 words (e.g. "White painted timber door, chrome lever handle, door stop"),',
  '  "defects": an array of the defects clearly visible, using only these words: ' + DEFECTS.map(d => JSON.stringify(d)).join(', ') + '; use ["None"] if none are visible,',
  '  "cleanliness": "clean", "needs" (dust, smears or light dirt) or "dirty" (clearly dirty, grease, grime).',
  'Condition scale: new = unused, no marks; good = clean with only minimal wear; fair = noticeable wear, marks or minor damage; poor = significant damage, staining or disrepair.',
  'Describe only what is visible. Ignore the date and time stamp burned into the corner of the photo.'
].join('\n');

// A check-out (or inspection) started from an earlier report: the earlier photo of the same item is sent too, and
// the AI says what changed. Signs, not proof: the report says so, and the people involved decide.
const CHANGE_KINDS = ['none', 'damage', 'wear', 'cleaning', 'missing', 'better', 'unclear'];
const SEVERITY = ['none', 'minor', 'moderate', 'major'];
const COMPARE_SYSTEM = ASSESS_SYSTEM + '\n' + [
  'You are ALSO given an earlier photograph of the same item, from the earlier report (usually the check-in). The FIRST image is the earlier photo, the SECOND image is the new photo. Assess condition, description, defects and cleanliness from the NEW (second) photo only.',
  'Then compare the two photos and add one more key, "change", an object with exactly these keys:',
  '  "status": "same" (no visible difference), "worse", "better", or "unclear" (different angle, lighting or framing makes a fair comparison impossible),',
  '  "kind": the main kind of change, one of "none", "damage" (new marks, chips, cracks, holes, stains, breakage), "wear" (gradual wear from normal use: light scuffs, fading, worn carpet in walkways), "cleaning" (dirtier than before), "missing" (the item or part of it is no longer there), "better", "unclear",',
  '  "severity": "none", "minor", "moderate" or "major",',
  '  "summary": one factual sentence for the report saying exactly what is different and where (e.g. "New 3 cm chip on the worktop edge to the left of the sink; not visible at the check-in"), or "No visible change" ,',
  '  "new_defects": an array of the defects visible now that were NOT visible before, using only the defect words listed above; [] if none.',
  'Be careful and fair: only report a difference you can actually see in both photos. Differences in light, angle, zoom or photo quality are not changes. Do not judge who is responsible or what anything costs.'
].join('\n');

// Photos of the keys handed over (the owner: "for pictures of keys, analyse it yourself"): count every key, fob, card
// and remote and describe them for the report's keys line. Only what is visible; a guess is said to be one.
const KEYS_SYSTEM = [
  'You look at a photograph of keys being handed over at the start or end of a residential tenancy, for an inventory report.',
  'Reply with a single JSON object and nothing else, with exactly these keys:',
  '  "is_keys": true if the photo shows keys, fobs, access cards or remotes, false otherwise,',
  '  "note": if is_keys is false, or the keys overlap so they cannot be counted, one short sentence telling the person what to retake (e.g. "Spread the keys out so each one can be counted"), otherwise an empty string,',
  '  "total": the total number of separate keys, fobs, cards and remotes you can count (an integer),',
  '  "items": an array of { "type": short name such as "Yale-type cylinder key", "mortice key", "window key", "post box key", "communal door fob", "access card", "garage remote", "count": integer, "detail": colour, tag or label text if visible, else "" },',
  '  "description": one line for the report listing them, at most 20 words, e.g. "2 × Yale-type cylinder keys, 1 × mortice key, 1 × blue communal fob on a ring with a paper tag",',
  '  "uncertain": a short phrase if any count or type is a guess, else "".',
  'Count carefully: keys on one ring are separate keys; a key ring itself is not a key. Do not guess which door a key opens unless a tag or label says so. Ignore the date and time stamp burned into the corner of the photo.'
].join('\n');

function parseDataUrl(dataUrl){
  const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  return m ? { mediaType: m[1], data: m[2] } : null;
}

function extractJson(text){
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch (e) { return null; }
}

// Photos filed under the wrong item, put right (the owner: "you should automatically move the photos in the right
// place"): the photos of one room with its checklist; for each, the item it mainly shows, or General views for a wide
// shot of the room, and how sure. The app only moves the ones marked high, shows them and can undo.
const SORT_SYSTEM = [
  'You sort photographs taken for a residential property inventory into the checklist item each one shows.',
  'You are given one room, its checklist items, and numbered photos taken in that room.',
  'For each photo, choose the ONE checklist item it mainly shows, written exactly as in the list, or "General views" when it is a wide shot of the whole room or several things with no main subject.',
  'Confidence: "high" only when the main subject is unmistakable (e.g. clearly a floor, clearly a ceiling light, clearly a wardrobe); "medium" when it could reasonably be filed under another item too; "low" when unsure.',
  'Ignore the date and time stamp burned into the corner. Do not guess from the order of the photos.',
  'Reply with a single JSON object and nothing else: {"photos":[{"n":1,"item":"Flooring","confidence":"high"}]} with one entry per photo, in order.'
].join('\n');
async function sortPhotos(req, res){
  const b = req.body || {}, items = (Array.isArray(b.items) ? b.items : []).map(x => String(x || '').slice(0, 80)).filter(Boolean).slice(0, 60);
  const photos = (Array.isArray(b.photos) ? b.photos : []).slice(0, 8).map(p => ({ id: String(p && p.id || '').slice(0, 40), img: parseDataUrl(p && p.image) })).filter(p => p.id && p.img);
  if (!items.length || !photos.length) return res.status(400).json({ error: 'Expected the room’s items and photos.' });
  try {
    const content = [{ type: 'text', text: `Room: ${String(b.room || 'Unknown').slice(0, 80)}\nChecklist items:\n${items.map(i => '- ' + i).join('\n')}\n- General views` }];
    photos.forEach((p, i) => content.push({ type: 'text', text: 'Photo ' + (i + 1) + ':' }, { type: 'image', source: { type: 'base64', media_type: p.img.mediaType, data: p.img.data } }));
    const response = await anthropic.beta.messages.create({
      model: ANTHROPIC_MODEL, max_tokens: 16000,
      ...(AI_EFFORT ? { output_config: { effort: 'low' } } : {}),
      ...(AI_FALLBACK ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
      system: SORT_SYSTEM, messages: [{ role: 'user', content }]
    });
    if (response.stop_reason === 'refusal') return res.status(422).json({ error: 'The photos could not be sorted.' });
    const out = extractJson(response.content.filter(x => x.type === 'text').map(x => x.text).join(''));
    if (!out || !Array.isArray(out.photos)) return res.status(502).json({ error: 'The answer could not be read.' });
    const ok = new Set(items.concat(['General views']));
    res.json({ photos: out.photos.map(x => ({ n: parseInt(x && x.n, 10), item: String(x && x.item || ''), confidence: ['high', 'medium', 'low'].includes(x && x.confidence) ? x.confidence : 'low' }))
      .filter(x => x.n >= 1 && x.n <= photos.length && ok.has(x.item)).map(x => ({ id: photos[x.n - 1].id, item: x.item, confidence: x.confidence })) });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return res.status(429).json({ error: 'Too many photos at once. Try again in a moment.' });
    console.error('sort photos failed', err && err.status, err && err.message);
    res.status(502).json({ error: 'Sorting service error.' });
  }
}
app.post('/api/assess', async (req, res) => {
  if (!anthropic) return res.status(503).json({ error: 'Condition assessment is not configured on this server.' });
  if ((req.body || {}).kind === 'sort') return sortPhotos(req, res);

  const { label, room, image, earlier, kind } = req.body || {};
  const img = parseDataUrl(image);
  if (!img) return res.status(400).json({ error: 'Expected an image data URL.' });
  if (kind === 'keys') {
    try {
      const response = await anthropic.beta.messages.create({
        model: ANTHROPIC_MODEL, max_tokens: 16000,
        ...(AI_EFFORT ? { output_config: { effort: 'low' } } : {}),
        ...(AI_FALLBACK ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
        system: KEYS_SYSTEM,
        messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } }, { type: 'text', text: 'Count and describe the keys in this photo.' }] }]
      });
      if (response.stop_reason === 'refusal') return res.status(422).json({ error: 'The photo could not be assessed.' });
      const out = extractJson(response.content.filter(b => b.type === 'text').map(b => b.text).join(''));
      if (!out) return res.status(502).json({ error: 'The assessment could not be read.' });
      const items = Array.isArray(out.items) ? out.items.slice(0, 20).map(x => ({ type: String(x && x.type || '').slice(0, 60), count: Math.max(0, Math.min(99, parseInt(x && x.count, 10) || 0)), detail: String(x && x.detail || '').slice(0, 80) })).filter(x => x.type && x.count) : [];
      return res.json({ keys: {
        isKeys: out.is_keys !== false,
        note: typeof out.note === 'string' ? out.note.slice(0, 200) : '',
        total: Math.max(0, Math.min(999, parseInt(out.total, 10) || items.reduce((a, x) => a + x.count, 0))),
        items,
        description: typeof out.description === 'string' ? out.description.slice(0, 200) : '',
        uncertain: typeof out.uncertain === 'string' ? out.uncertain.slice(0, 120) : ''
      } });
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError) return res.status(429).json({ error: 'Too many photos at once. Try again in a moment.' });
      console.error('assess keys failed', err && err.status, err && err.message);
      return res.status(502).json({ error: 'Assessment service error.' });
    }
  }
  // The earlier photo of the same item (check-out vs check-in), read from the earlier report's own files.
  let then = null;
  if (earlier && /^[a-f0-9]{32}$/i.test(String(earlier.key || '')) && /^\d{1,4}$/.test(String(earlier.n || ''))) {
    const f = reports.photoFile(String(earlier.key).toLowerCase(), String(earlier.n));
    if (f) try { const b = fs.readFileSync(f); if (b.length < 4.5 * 1024 * 1024) then = b.toString('base64'); } catch (e) {}
  }

  try {
    const response = await anthropic.beta.messages.create({
      model: ANTHROPIC_MODEL,
      max_tokens: 16000,
      ...(AI_EFFORT ? { output_config: { effort: 'low' } } : {}),
      ...(AI_FALLBACK ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
      system: then ? COMPARE_SYSTEM : ASSESS_SYSTEM,
      messages: [{
        role: 'user',
        content: [
          ...(then ? [{ type: 'text', text: 'Earlier photo (from the earlier report' + (earlier.condition ? ', recorded then as ' + String(earlier.condition).slice(0, 10) : '') + '):' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: then } }, { type: 'text', text: 'New photo:' }] : []),
          { type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } },
          { type: 'text', text: `Room: ${String(room || 'Unknown').slice(0, 80)}\nChecklist item: ${String(label || 'Unknown').slice(0, 120)}` }
        ]
      }]
    });

    if (response.stop_reason === 'refusal') return res.status(422).json({ error: 'The photo could not be assessed.' });

    const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const out = extractJson(text);
    if (!out) return res.status(502).json({ error: 'The assessment could not be read.' });

    res.json({
      matches: out.matches !== false,
      note: typeof out.note === 'string' ? out.note.slice(0, 300) : '',
      condition: CONDITIONS.includes(out.condition) ? out.condition : '',
      observation: typeof out.observation === 'string' ? out.observation.slice(0, 500) : '',
      description: typeof out.description === 'string' ? out.description.slice(0, 200) : '',
      defects: Array.isArray(out.defects) ? out.defects.filter(d => d === 'None' || DEFECTS.includes(d)) : [],
      cleanliness: CLEANLINESS.includes(out.cleanliness) ? out.cleanliness : '',
      ...(then ? { change: (c => ({
        status: ['same', 'worse', 'better', 'unclear'].includes(c.status) ? c.status : 'unclear',
        kind: CHANGE_KINDS.includes(c.kind) ? c.kind : 'unclear',
        severity: SEVERITY.includes(c.severity) ? c.severity : 'none',
        summary: typeof c.summary === 'string' ? c.summary.slice(0, 300) : '',
        newDefects: Array.isArray(c.new_defects) ? c.new_defects.filter(d => DEFECTS.includes(d)) : []
      }))(out.change && typeof out.change === 'object' ? out.change : {}) } : {})
    });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return res.status(429).json({ error: 'Too many photos at once. Try again in a moment.' });
    if (err instanceof Anthropic.AuthenticationError) {
      console.error('assess: ANTHROPIC_API_KEY was rejected');
      return res.status(503).json({ error: 'Condition assessment is misconfigured on the server.' });
    }
    if (err instanceof Anthropic.APIError) {
      console.error('assess: API error', err.status, err.message);
      return res.status(502).json({ error: 'Assessment service error.' });
    }
    console.error('assess failed', err);
    res.status(500).json({ error: 'Assessment failed.' });
  }
});

/* ----------------------------- paid access ----------------------------- */
// Free to start, pay at the end. A report is bought on our own page, /buy (purchases.js: card payment through
// payments.js), which gives a personal link (?access=RPT-…) good for one report. The token is kept in a cookie
// so the link only needs opening once. The owner's access code works too (reports.js). DIY_PAYWALL=off turns this off.
// Links sold before /buy existed were issued by another system; they are still checked there (LEGACY_ACCESS_URL),
// silently, so nobody who bought one is locked out. Nothing else is sent there.
const LEGACY_ACCESS_URL = (process.env.LEGACY_ACCESS_URL || process.env.FIXFLOW_URL || 'https://www.residentialrealtors.co.uk').trim().replace(/\/+$/, '');
const PAYWALL = (process.env.DIY_PAYWALL || 'on').trim().toLowerCase() !== 'off';
const BUY_URL = '/buy';
const accessCache = new Map();
const freeAssess = (() => {
  const perIp = new Map(), DAY = 24 * 3600 * 1000, MAX_IP = 300, MAX_ALL = Math.max(0, parseInt(process.env.AI_FREE_DAILY, 10) || 3000);
  let all = { start: Date.now(), n: 0 };
  return { allow(req){
    const now = Date.now(), ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if (now - all.start > DAY) all = { start: now, n: 0 };
    let h = perIp.get(ip); if (!h || now - h.start > DAY) { h = { start: now, n: 0 }; perIp.set(ip, h); if (perIp.size > 20000) perIp.clear(); }
    if (h.n >= MAX_IP || all.n >= MAX_ALL) return false;
    h.n++; all.n++; return true;
  } };
})();
// The access code is short, so wrong tries are limited: 10 per IP per 15 minutes.
const codeTries = (() => {
  const hits = new Map(), ip = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const fresh = h => h && Date.now() - h.start < 15 * 60 * 1000;
  return {
    blocked: req => { const h = hits.get(ip(req)); return fresh(h) && h.n >= 10; },
    wrong: req => { const k = ip(req), h = hits.get(k); if (fresh(h)) h.n++; else { hits.set(k, { start: Date.now(), n: 1 }); if (hits.size > 5000) hits.clear(); } },
  };
})();
const TOKEN_RE = /^[\w-]{12,40}$/;
const cookieToken = req => { const m = /(?:^|;\s*)diy_access=([\w-]{12,40})/.exec(req.headers.cookie || ''); return m ? m[1] : ''; };
async function checkAccess(token){
  if (!TOKEN_RE.test(token || '')) return { valid: false, reason: 'none' };
  const own = reports.codeAccess(token);   // an access code from the owner's /admin page
  if (own) return own;
  const bought = purchases.access(token);  // a report bought on /buy
  if (bought) return bought;
  if (/^(DIY|FREE)-[A-Z0-9]{4}-[A-Z0-9]{4}$|^SHARED-/i.test(token)) return { valid: false, reason: 'unknown' };   // a deleted or mistyped access code
  const c = accessCache.get(token);
  if (c && Date.now() - c.at < 5 * 60 * 1000) return c.r;
  try {
    const res = await fetch(LEGACY_ACCESS_URL + '/api/public/diy-access/' + encodeURIComponent(token), { signal: AbortSignal.timeout(8000) });
    const d = await res.json();
    const r = { valid: !!d.valid, reason: d.valid ? '' : (d.reason || 'unknown') };
    accessCache.set(token, { at: Date.now(), r }); if (accessCache.size > 5000) accessCache.clear();
    return r;
  } catch (e) {
    console.error('access check failed:', e.message);
    return c ? c.r : { valid: true, reason: '' };   // the old system unreachable: don't lock out someone with a link
  }
}
// An old link has been used for a report: the old system is told, so it can't be used for another one.
function markLegacyUsed(token){
  accessCache.delete(token);
  fetch(LEGACY_ACCESS_URL + '/api/public/diy-access/' + encodeURIComponent(token) + '/used', { method: 'POST', signal: AbortSignal.timeout(8000) }).catch(e => console.error('mark used failed:', e.message));
}
/* ------------------------------- website ------------------------------- */
// The public website: views/layout.html (header, menu, footer) around a page from views/pages/, styled
// by public/site.css. The home page is what everyone without access sees at "/" (the app is there for
// people with access); the other pages are open to everyone. A link or code that didn't work, or a sent
// message, adds a notice at the top.
const VIEWS = path.join(__dirname, 'views');
const LAYOUT = fs.readFileSync(path.join(VIEWS, 'layout.html'), 'utf8');
const CSS_V = crypto.createHash('sha1').update(fs.readFileSync(path.join(__dirname, 'public', 'site.css'))).update(fs.readFileSync(path.join(__dirname, 'public', 'site.js'))).digest('hex').slice(0, 10);
const DESC = 'Property inventories, check-in and check-out reports and inspections on your phone, with the PDF report ready instantly. Dated photos, tenant sign-off, side-by-side comparison. Free to start, £29.99 per report.';
const SITE = {
  home: { path: '/', title: 'DIY Inventory · Property inventories and inspections', og: 'DIY Inventory', desc: DESC },
  how: { path: '/how-it-works', file: 'how-it-works', title: 'How it works · DIY Inventory', desc: 'How to do check-ins, inspections and check-outs on your phone with DIY Inventory, step by step.' },
  pricing: { path: '/pricing', file: 'pricing', title: 'Pricing · DIY Inventory', desc: 'One report for £29.99: a check-in, check-out or inspection, done on your phone, with a professional PDF report.' },
  faq: { path: '/faq', file: 'faq', title: 'FAQ · DIY Inventory', desc: 'Answers to common questions about doing your own inventory report with DIY Inventory.' },
  contact: { path: '/contact', file: 'contact', title: 'Contact · DIY Inventory', desc: 'Get in touch with DIY Inventory.' },
  privacy: { path: '/privacy', file: 'privacy', title: 'Privacy · DIY Inventory', desc: 'What DIY Inventory keeps about you and why.' },
};
for (const [key, pg] of Object.entries(SITE)) pg.body = fs.readFileSync(path.join(VIEWS, 'pages', (pg.file || key) + '.html'), 'utf8');
const aiText = t => anthropic ? t.replace(/<!--NOAI-->[\s\S]*?<!--\/NOAI-->/g, '').replace(/<!--\/?AI-->/g, '') : t.replace(/<!--AI-->[\s\S]*?<!--\/AI-->/g, '').replace(/<!--\/?NOAI-->/g, '');
SITE.faq.jsonld = () => faqLd(aiText(SITE.faq.body));
SITE.home.jsonld = base => [{ '@type': 'SoftwareApplication', name: 'DIY Inventory', url: base + '/', applicationCategory: 'BusinessApplication', operatingSystem: 'Any (works in the phone’s web browser)',
  description: DESC, offers: { '@type': 'Offer', price: '29.99', priceCurrency: 'GBP', availability: 'https://schema.org/InStock', url: base + '/buy', description: 'One report: £29.99, paid when the finished report is downloaded. Free to start.' }, publisher: { '@id': base + '/#org' } }].concat(faqLd(aiText(SITE.home.body)));
const siteBase = req => { const host = String(req.headers.host || ''); return (/^(localhost|127\.|\[::1\])/.test(host) ? 'http://' : 'https://') + host; };
const escHtml = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// The site's public address: PUBLIC_URL (e.g. your own domain), else Railway's, else this request's host.
const PUBLIC_BASE = (process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : '')).trim().replace(/\/+$/, '');
const canonicalBase = req => PUBLIC_BASE || siteBase(req);

// Inspection link for Fixflow (or any agency tool): given an agency tenant-link token (AGT-…) and a property
// address, return the ready "midterm inspection" link the tenant opens (a mid-term / interim inspection, no
// move-in date, no managing agent). Possession of the AGT- token is the authorisation; the link is the access.
const inspLinkLimiter = reports.limiter(120, 60 * 60 * 1000);
app.get('/api/inspection-link', (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  if (!inspLinkLimiter(reports.clientIp(req))) return res.status(429).json({ ok: false, error: 'busy' });
  const token = String(req.query.token || req.query.access || '').trim();
  const address = String(req.query.address || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200);
  const agent = /^AGT-[A-Za-z0-9_-]{12,}$/.test(token) ? reports.agentByToken(token) : null;
  if (!agent) return res.status(404).json({ ok: false, error: 'unknown or invalid tenant-link token' });
  // The tenant's inspection is branded with the tenant link's name (e.g. "Residential Realtors"), so the app shows the
  // agency's name, not "DIY Inventory", and reads as an inspection.
  const brand = String(agent.brand || agent.name || '').replace(/[^\w &.'’-]/g, '').trim().slice(0, 40);
  const base = PUBLIC_BASE || siteBase(req);
  const url = base + '/?access=' + encodeURIComponent(token) + '&start=inspection' + (address ? '&address=' + encodeURIComponent(address) : '') + (brand ? '&brand=' + encodeURIComponent(brand) : '');
  res.json({ ok: true, url, type: 'Interim Inspection', start: 'inspection', brand });
});
const VERIFY = [['google-site-verification', process.env.GOOGLE_SITE_VERIFICATION], ['msvalidate.01', process.env.BING_SITE_VERIFICATION]]
  .filter(([, v]) => v && String(v).trim()).map(([n, v]) => '<meta name="' + n + '" content="' + escHtml(String(v).trim()) + '">').join('\n');
// Structured data for search engines, on every page: who we are, plus anything the page adds (pg.jsonld).
function jsonLd(pg, base){
  const org = { '@type': 'Organization', '@id': base + '/#org', name: 'DIY Inventory', url: base + '/', logo: base + '/icons/icon-512.png' };
  const site = { '@type': 'WebSite', '@id': base + '/#site', name: 'DIY Inventory', url: base + '/', publisher: { '@id': base + '/#org' }, inLanguage: 'en' };
  const extra = typeof pg.jsonld === 'function' ? pg.jsonld(base) : (pg.jsonld || []);
  return '<script type="application/ld+json">' + JSON.stringify({ '@context': 'https://schema.org', '@graph': [org, site].concat(extra) }).replace(/</g, '\\u003c') + '</script>';
}
// Questions and answers in a page's <details> blocks, as FAQPage structured data.
function faqLd(body){
  const qs = [...body.matchAll(/<details><summary>([\s\S]*?)<\/summary><p>([\s\S]*?)<\/p><\/details>/g)].map(m => ({ q: m[1].replace(/<[^>]+>/g, '').trim(), a: m[2].replace(/<[^>]+>/g, '').trim() }));
  return qs.length ? [{ '@type': 'FAQPage', mainEntity: qs.map(x => ({ '@type': 'Question', name: x.q, acceptedAnswer: { '@type': 'Answer', text: x.a } })) }] : [];
}
let seoOverride = pg => pg;   // seoauto.js: titles tuned from Search Console
let popularAreas = () => '', popularUs = () => '';   // the home page's "Popular areas" (area hubs not in Google yet, most searched first)
// Google shows about 60 characters of a title and 160 of a description: keep every page within that (SEO check, 29 Dec 2026:
// 1,000+ pages had titles of 63–91 characters). The brand goes first, then the part after a question / colon / dash, then words at the end.
function fitTitle(t){
  t = String(t || '').trim(); const MAX = 62;
  if (t.length <= MAX) return t;
  t = t.replace(/\s*·\s*DIY Inventory$/, '');
  if (t.length <= MAX) return t;
  t = t.replace(/ and /g, ' & ');
  if (t.length <= MAX) return t;
  const cut = t.search(/\?|:\s|\s[—–-]\s|\s·\s/);
  if (cut >= 30 && cut <= MAX) return t.slice(0, cut + (t[cut] === '?' ? 1 : 0)).trim();
  const w = t.slice(0, MAX + 1).replace(/\s+\S*$/, '');
  return w.replace(/[\s,;:·—–-]+$/, '');
}
function fitDesc(d){
  d = String(d || '').replace(/\s+/g, ' ').trim();
  if (d.length <= 165) return d;
  const w = d.slice(0, 158).replace(/\s+\S*$/, '').replace(/[\s,;:·—–-]+$/, '');
  return /[.!?]$/.test(w) ? w : w + '…';
}
function renderPage(pg, req, notice){
  pg = seoOverride(pg);
  pg = Object.assign({}, pg, { title: fitTitle(pg.title), desc: fitDesc(pg.desc) });
  notice = notice || turnstile.retryNotice(req);   // back from a form whose security check failed
  const key = pg.key;
  // The home page's house photo follows the visitor's country (Cloudflare's header; ?country= to preview): a British brick house
  // in the UK, Cobh's houses in Ireland, an American house in the US and Canada, a modern home in Australia / NZ, a villa in the UAE and Gulf, a neutral house elsewhere. No header (robots, local): the UK one.
  const cc = String((req.query && req.query.country) || req.headers['cf-ipcountry'] || 'GB').toUpperCase();
  const heroImg = /^(GB|UK|JE|GG|IM)$/.test(cc) ? 'uk' : cc === 'IE' ? 'ie' : /^(US|CA)$/.test(cc) ? 'us' : /^(AU|NZ)$/.test(cc) ? 'au' : /^(AE|SA|QA|KW|BH|OM)$/.test(cc) ? 'ae' : 'world';
  const fill = t => t.split('{{HERO_IMG}}').join('/img/hero-home-' + heroImg + '.webp').replace(/\{\{PRICE_(gas|eicr|epc)\}\}/g, (m, g) => certs.priceText(g)).split('{{BUY_URL}}').join(escHtml(BUY_URL)).split('{{EXAMPLE_URL}}').join('/example-report').split('{{USD}}').join(fx.usd(29.99)).split('{{POPULAR_AREAS}}').join(popularAreas()).split('{{POPULAR_US}}').join(popularUs());
  // Visitors in the US (Cloudflare's country header) are pointed to the US pages, on every page that isn't already one.
  const usVisitor = !notice && pg.lang !== 'en-US' && String(req.headers['cf-ipcountry'] || '').toUpperCase() === 'US' && !/^\/(account|buy|app)/.test(pg.path || '');
  // People in the US see the price in dollars too (“$39 (£29.99)”); the card is still charged £29.99. Not robots, so pages are indexed in pounds.
  const body = !pg.noUsd && pg.lang !== 'en-US' && fx.usVisitor(req) ? pg.body.replace(/£29\.99(?![\d])/g, fx.usd(29.99) + ' (£29.99)') : pg.body;
  let html = LAYOUT.replace('{{CONTENT}}', () => body)
    .replace('{{NOTICE}}', () => notice ? '<div class="wrap"><div class="notice' + (notice.ok ? ' ok' : '') + '" role="' + (notice.ok ? 'status' : 'alert') + '">' + escHtml(notice.text) + (notice.link ? ' <a href="' + escHtml(notice.link.href) + '"><strong>' + escHtml(notice.link.label) + ' →</strong></a>' : '') + '</div></div>'
      : usVisitor ? '<div class="wrap"><div class="notice ok" role="status">In the US? <a href="/us">Move-in and move-out inspections in all 50 states</a>, with your state’s security deposit law.</div></div>' : '')
    .replace('{{AI_NOTE}}', () => anthropic ? '<p>While you take photos, each one may be sent to an AI service to suggest the item’s condition. It isn’t kept there.</p>' : '');
  for (const k of Object.keys(SITE).concat(['guides', 'checklists', 'certificates', 'landlords', 'account', 'floorplan', 'locations', 'templates', 'report', 'agents', 'buy', 'clerks'])) html = html.split('{{ON_' + k + '}}').join(k === key ? ' on' : '');
  // AI wording only while the AI is switched on (ANTHROPIC_API_KEY), so the site never claims it otherwise.
  html = anthropic ? html.replace(/<!--NOAI-->[\s\S]*?<!--\/NOAI-->/g, '').replace(/<!--\/?AI-->/g, '') : html.replace(/<!--AI-->[\s\S]*?<!--\/AI-->/g, '').replace(/<!--\/?NOAI-->/g, '');
  const base = canonicalBase(req), inAcc = require('./landlords').signedIn(req);   // signed-in landlords see "My dashboard"
  // Functions as replacements, so a "$" in a title (e.g. a landlord's own address) is taken literally. pg.head: a page's own <head> extras.
  if (pg.lang) html = html.replace('<html lang="en-GB">', '<html lang="' + pg.lang + '">');
  return turnstile.page(fill(html).replace('{{TITLE}}', () => escHtml(pg.title)).replace('{{OG_TITLE}}', () => escHtml(pg.og || pg.title))
    .replace('{{HEAD_EXTRA}}', () => VERIFY + '\n' + jsonLd(pg, base) + (pg.head ? '\n' + pg.head : ''))
    .split('{{ACCOUNT_LINK_TEXT}}').join(inAcc ? 'My dashboard' : 'Sign in').split('{{ACCOUNT_MENU_TEXT}}').join(inAcc ? 'My landlord dashboard' : 'Sign in (landlords)')
    .split('{{DESCRIPTION}}').join(escHtml(pg.desc)).split('{{BASE}}').join(escHtml(base)).split('{{PATH}}').join(pg.path).split('{{CSS_V}}').join(CSS_V).split('{{USD}}').join(fx.usd(29.99)), pg.path);
}
function sitePage(key, req, notice){ return renderPage(Object.assign({ key }, SITE[key]), req, notice); }
function paywallPage(reason, req){
  const msg = reason === 'used' ? 'This link has already been used for a report. Looking for that report? Go to diyinventory.co.uk/my-report and type your email.' : reason === 'expired' ? 'This link has expired.' : reason === 'changed' ? 'The access code has changed. Please enter the new one.' : reason === 'tries' ? 'Too many wrong codes. Please wait 15 minutes and try again.' : reason === 'unknown' ? 'We don’t recognise that link or code.' : reason === 'removed' ? 'This link is no longer active. Please ask for a new one.' : reason === 'spent' ? 'All the prepaid reports on this link have been used. Please ask whoever sent it to top it up.' : '';
  return sitePage('home', req, msg ? { text: msg } : null);
}
for (const [key, pg] of Object.entries(SITE)) if (key !== 'home') app.get([pg.path, pg.path + '/'], (req, res) => {
  const notice = key === 'contact' && req.query.sent ? { ok: true, text: 'Thanks, your message has been sent. We’ll get back to you soon.' } : null;
  res.type('html').send(sitePage(key, req, notice));
});
// The example report: a real report made by the app, with real photographs (public/example/).
app.get(['/example-report', '/example-report.pdf'], (req, res) => {
  res.set({ 'Content-Disposition': 'inline; filename="DIY Inventory - example check-in report.pdf"', 'Cache-Control': 'public, max-age=86400' });
  res.type('pdf').sendFile(path.join(__dirname, 'public', 'example', 'example-report.pdf'));
});
// Landlord certificates (Gas Safety, EICR, EPC), booked on /certificates: certs.js.
// Location pages for search (UK cities, towns and London boroughs): locations.js.
const locMount = require('./locations').mount(app, { renderPage, escHtml, REPORTS_DIR: reports.REPORTS_DIR }), locationPaths = locMount.paths;
const certPaths = certs.mountPublic(app, { REPORTS_DIR: reports.REPORTS_DIR, renderPage, esc: escHtml, clip: reports.clip, clientIp: reports.clientIp,
  limiter: reports.limiter, notify: reports.notifyOwner, PUBLIC_BASE, track: analytics.track, deviceName: reports.deviceName }).paths;
// Free landlord area: /landlords, and accounts at /account with properties, certificates, tenancy and reminders: landlords.js.
const landlordPaths = require('./landlords').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, renderPage, clientIp: reports.clientIp, limiter: reports.limiter,
  notify: reports.notifyOwner, isOwner: reports.isOwner, addAdminSection: reports.addAdminSection, PUBLIC_BASE }).paths;
// Floor plans (£9.55): /floor-plan, the drawing tool /floor-plan/create, and paying by card (SumUp or Stripe): payments.js.
// Buying a report (£29.99) on our own page, /buy, with the same card checkout: purchases.js.
const buyPaths = purchases.mount(app, { REPORTS_DIR: reports.REPORTS_DIR, renderPage, clientIp: reports.clientIp, limiter: reports.limiter, notify: reports.notifyOwner,
  track: analytics.track, canonicalBase: siteBase, PUBLIC_BASE, addAdminSection: reports.addAdminSection, addAgentCredits: reports.addAgentCredits, agentByToken: reports.agentByToken, agentDashKey: reports.agentDashKey, agentsAll: reports.agentsAll }).paths;
// For letting agents and landlords with several properties: /agents (packs, calculator, enquiry form): agents.js.
const agentPaths = require('./agents').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, renderPage, clientIp: reports.clientIp, limiter: reports.limiter, notify: reports.notifyOwner,
  isOwner: reports.isOwner, PUBLIC_BASE, addAdminSection: reports.addAdminSection }).paths;
const clerkSeo = require('./clerkseo').mount(app, { renderPage });
// A focused landing page for paid search (/inventory-app): noindex, not in the sitemap — for ads, not organic.
require('./adland').mount(app, { renderPage });
// A free interactive "what does an inventory clerk cost?" calculator (/inventory-cost-calculator): a link magnet, indexed.
const costPaths = require('./costcalc').mount(app, { renderPage }).paths;
// Search pages for bulk buyers (inventory software for letting agents, landlords' app, tenant self check-in): agentseo.js.
const agentSeo = require('./agentseo').mount(app, { renderPage });
// For landlords who let and manage their own property (no agent): /inventory-for-self-managing-landlords, selflet.js.
const selfLet = require('./selflet').mount(app, { renderPage });
// Customer feedback (/feedback, linked from the finished-report emails), the owner's approvals on /admin, and /reviews: feedback.js.
const feedback = require('./feedback').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, renderPage, clientIp: reports.clientIp, limiter: reports.limiter, notify: reports.notifyOwner,
  isOwner: reports.isOwner, deviceName: reports.deviceName, PUBLIC_BASE, addAdminSection: reports.addAdminSection });
// For inventory companies: the app in their own brand for a monthly fee (enquiries only).
const clerkPaths = require('./clerks').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, renderPage, clientIp: reports.clientIp, limiter: reports.limiter, notify: reports.notifyOwner,
  isOwner: reports.isOwner, PUBLIC_BASE, addAdminSection: reports.addAdminSection }).paths;
// The owner's inbox for every email to @diyinventory.co.uk (Cloudflare Email Routing → cloudflare/inbox-worker.js → /api/inbound-email): inbox.js.
require('./inbox').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, isOwner: reports.isOwner, notify: reports.notifyOwner, addAdminSection: reports.addAdminSection, PUBLIC_URL: PUBLIC_BASE });

// Auto-drafted, editable replies to enquiries (agent/landlord, inventory-company, certificate bookings)
// that learn from the owner's edits. Reads the enquiry files; writes only its own reply-learned/reply-sent.
require('./replydraft').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, isOwner: reports.isOwner, anthropic, ANTHROPIC_MODEL, AI_EFFORT, AI_FALLBACK, notify: reports.notifyOwner, addAdminSection: reports.addAdminSection, PUBLIC_BASE });
// "Get my report" (/my-report): anyone types their email and is emailed the link to every paid report linked to it
// (the email they gave in the app, the buyer's email, an agent link's email, copies sent). Same answer whether or not it matched.
{
  const myLimit = reports.limiter(6, 60 * 60 * 1000);
  const myPage = (req, o) => { o = o || {};
    const body = `<div class="page-head"><div class="wrap"><span class="kicker">Your report</span><h1>Get your report by email</h1><p>Type the email address you gave when you did the report (or paid for it) and we’ll email you the link to view and download it.</p></div></div>
<section class="tight"><div class="wrap" style="max-width:560px">${o.sent ? '<div class="card"><h2>Check your inbox</h2><p>If that email address is linked to a report, the link is on its way (check your junk folder too). Nothing arrived? <a href="/contact">Contact us</a> with the property address.</p></div>' : `<form class="card form" method="post" action="/my-report"><label><b>Email address</b><input name="email" type="email" required maxlength="120" autocomplete="email" inputmode="email"></label><input type="text" name="lea_hp_7" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true"><button class="btn primary">Email me my report</button></form>`}</div></section>`;
    return renderPage({ key: 'my-report', path: '/my-report', title: 'Get your report by email · DIY Inventory', desc: 'Get the link to your DIY Inventory report by email.', body, head: '<meta name="robots" content="noindex, follow">', jsonld: [] }, req, o.notice); };
  app.get(['/my-report', '/my-reports', '/get-my-report'], (req, res) => res.set('Cache-Control', 'no-store').type('html').send(myPage(req, { sent: !!req.query.sent })));
  app.post('/my-report', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
    const b = req.body || {}, email = String(b.email || '').trim().toLowerCase().slice(0, 120);
    if (b.lea_hp_7) return res.redirect(303, '/my-report?sent=1');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).type('html').send(myPage(req, { notice: { text: 'Please check the email address.' } }));
    if (!myLimit(reports.clientIp(req))) return res.status(429).type('html').send(myPage(req, { notice: { text: 'Too many tries from here. Please try again later.' } }));
    reports.emailMyReports(email, PUBLIC_BASE || siteBase(req)).catch(() => {});
    res.redirect(303, '/my-report?sent=1');
  });
}
// Each tenant link's private dashboard, /agent/<key>: agentdash.js.
require('./agentdash').mount(app, { reports, renderPage, clientIp: reports.clientIp, limiter: reports.limiter, PUBLIC_BASE, canonicalBase: siteBase });
const floorplanPaths = payments.mount(app, { REPORTS_DIR: reports.REPORTS_DIR, renderPage, isOwner: reports.isOwner, codeAccess: reports.codeAccess, clientIp: reports.clientIp,
  limiter: reports.limiter, notify: reports.notifyOwner, track: analytics.track, canonicalBase: siteBase, PUBLIC_BASE, addAdminSection: reports.addAdminSection }).paths;
// Free landlord property report (EPC, sold prices, crime, flood, council, checklist; leads for the owner): propreport.js.
const reportPaths = require('./propreport').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, renderPage, esc: escHtml, clientIp: reports.clientIp, limiter: reports.limiter,
  notify: reports.notifyOwner, addAdminSection: reports.addAdminSection, isOwner: reports.isOwner, PUBLIC_BASE, track: analytics.track }).paths;
// Damp & mould report (£99): a standalone guided report tenants/landlords make to raise damp & mould, with a Propchecks-style PDF: damp.js.
const dampPaths = require('./damp').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, renderPage, clientIp: reports.clientIp, limiter: reports.limiter,
  notify: reports.notifyOwner, addAdminSection: reports.addAdminSection, isOwner: reports.isOwner, PUBLIC_BASE, track: analytics.track }).paths;
// Mid-term inspections by a contractor, for the owner: a link from /admin, photos sorted into rooms by AI, a PDF report: inspections.js.
require('./inspections').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, isOwner: reports.isOwner, notify: reports.notifyOwner, clientIp: reports.clientIp, limiter: reports.limiter,
  addAdminSection: reports.addAdminSection, PUBLIC_BASE, ai: anthropic ? { client: anthropic, model: ANTHROPIC_MODEL, Anthropic, DEFECTS, CLEANLINESS, extractJson,
    extra: { ...(AI_EFFORT ? { output_config: { effort: 'low' } } : {}), ...(AI_FALLBACK ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}) } } : null });
// Mid-term (routine) inspections: /mid-term-inspection, /us/routine-inspection, and reminders every 3 or 6 months: midterm.js.
const midtermPaths = require('./midterm').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, renderPage, esc: escHtml, clientIp: reports.clientIp, limiter: reports.limiter,
  notify: reports.notifyOwner, PUBLIC_BASE, addAdminSection: reports.addAdminSection }).paths;
// Check-in vs check-out compared by AI (campaign pages /check-out-comparison, /us/move-out-comparison): compare.js.
const comparePaths = require('./compare').mount(app, { renderPage, esc: escHtml, aiOn: () => !!anthropic }).paths;
// Guides, room checklists (made from the app's own checklists), sitemap, robots.txt and IndexNow: seo.js.
const seoMount = require('./seo').mount(app, { ROOT: __dirname, REPORTS_DIR: reports.REPORTS_DIR, renderPage, canonicalBase, PUBLIC_BASE, escHtml,
  sitePaths: Object.values(SITE).map(pg => pg.path).concat(certPaths, landlordPaths, buyPaths, agentPaths, agentSeo.paths, selfLet.paths, clerkPaths, clerkSeo.paths, floorplanPaths, locationPaths, reportPaths, dampPaths, midtermPaths, costPaths, anthropic ? comparePaths : []), siteBodies: Object.values(SITE).map(pg => pg.body).concat(locMount.bodies),
  faqBody: () => aiText(SITE.faq.body), aiOn: () => !!anthropic, llmsExtra: base => selfLet.llms(base) });
feedback.attach(seoMount);   // /reviews joins the sitemap once a comment is approved
// SEO autopilot: a weekly guide for letting agents and landlords with several properties, and titles tuned from Search Console.
const seoAuto = require('./seoauto').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, seo: seoMount, notify: reports.notifyOwner, isOwner: reports.isOwner, addAdminSection: reports.addAdminSection, PUBLIC_BASE,
  ai: anthropic ? { client: anthropic, model: WRITER_MODEL, extractJson, extra: extraFor(WRITER_MODEL) } : null });
seoOverride = seoAuto.override;
// Growth engine (growth/, shared with the other projects; settings in growth.config.js): keyword research and a content
// calendar, refresh suggestions from Search Console, automatic internal links, AI visibility, link outreach and social
// versions of each article, all on /admin/growth.
{
  const gcfg = require('./growth.config')({ PUBLIC_BASE });
  const titleOf = p => { const g = seoMount.guides().find(x => '/guides/' + x.slug === p); return g ? g.title : p.replace(/^\//, '').replace(/[-/]/g, ' '); };
  const growth = require('./growth').mount(app, Object.assign(gcfg, {
    dataDir: reports.REPORTS_DIR, port: () => PORT, isOwner: reports.isOwner, notify: reports.notifyOwner, adminHome: '/admin',
    ai: anthropic ? { client: anthropic, model: WRITER_MODEL, extra: extraFor(WRITER_MODEL) } : null,
    pages: () => seoMount.paths.filter(p => !/^\/(us|checklists\/|certificates\/|inventory-reports\/)/.test(p) || p.split('/').length < 3).map(p => ({ path: p, title: titleOf(p) })),
    guides: () => seoMount.guides(),
    publish: (g, quiet) => { seoMount.removeGuide(g.slug); seoMount.addGuide({ slug: g.slug, cat: g.cat, title: g.title, desc: g.desc, date: g.date, updated: g.updatedAt ? g.updatedAt.slice(0, 10) : undefined, body: g.body, auto: true }, quiet); },
    unpublish: slug => seoMount.removeGuide(slug),
    indexNow: paths => seoMount.pingPaths(paths),
    // The pages to keep in Google: those with search impressions first (Search Console, 90 days), then the main pages,
    // templates and tools, and every guide.
    priorityPages: async (gsc, { guides }) => {
      const out = new Map(), add = (p, demand, why) => { if (!seoMount.paths.includes(p) && !['/', '/app'].includes(p)) return; const o = out.get(p); if (o) o.demand += demand || 0; else out.set(p, { path: p, title: titleOf(p), demand: demand || 0, why }); };
      let rows = []; try { rows = await gsc.rows(new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10), new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10)); rows.forEach(x => { const p = gsc.pathOf(x.page); if (p) add(p, x.impr, 'shown in search'); }); } catch (e) { console.error('growth: search demand: ' + e.message); }
      // Area hubs: a search like "inventory clerk high wycombe" or "property inventory clapham" counts for the hub
      // whose area, main town or neighbourhood it names (Buckinghamshire, Wandsworth), even when Google showed another page.
      const H = locMount.hubs || { areas: [], towns: {} }, names = [];
      H.areas.forEach(a => { [a.name, a.official, a.slug.replace(/-/g, ' ')].forEach(n => names.push([n, a, 0])); (H.towns[a.slug] || []).forEach(n => names.push([n, a, 1])); });
      names.forEach(x => { x[0] = String(x[0] || '').toLowerCase().replace(/^the /, ''); }); names.sort((x, y) => y[0].length - x[0].length || x[2] - y[2]);
      rows.forEach(x => {
        const q = ' ' + String(x.query || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ') + ' ';
        if (!/inventor|check ?in|check ?out|clerk|inspection/.test(q) || /gas|eicr|epc|electric/.test(q)) return;
        const hit = names.find(([n]) => q.includes(' ' + n + ' ')); if (hit) add(H.url(hit[1]), x.impr, 'searched');
      });
      ['/', '/how-it-works', '/pricing', '/faq', '/example-report', '/buy', '/agents', '/landlords', '/guides', '/checklists', '/inventory-template', '/check-out-report-template', '/inspection-report-template', '/inventory-clerk', '/inventory-cost-calculator', '/mid-term-inspection', '/certificates', '/property-report', '/inventory-companies', '/inventory-for-self-managing-landlords', '/inventory-software-for-letting-agents', '/inventory-app-for-landlords', '/tenant-self-check-in', '/us', '/inventory-reports'].forEach(p => add(p, 0, 'main page'));
      seoMount.guides().forEach(g => add('/guides/' + g.slug, 0, 'guide'));
      H.areas.forEach(a => add(H.url(a), 0, 'area page'));
      // US: state and city pages; a search naming a US city or state ("sacramento property condition report",
      // "move in inspection california") counts for that page.
      const US = locMount.usCities || [], ST = locMount.usStates || [];
      rows.forEach(x => { const q = ' ' + String(x.query || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ') + ' ';
        if (!/move ?in|move ?out|walk ?through|inspection|condition report|security deposit|checklist|inventor/.test(q)) return;
        const c = US.find(u => q.includes(' ' + u.name.toLowerCase() + ' ')); if (c) return add(c.path, x.impr, 'searched');
        const st = ST.find(u => q.includes(' ' + u.name.toLowerCase() + ' ')); if (st) add(st.path, x.impr, 'searched'); });
      ['/us', '/us/move-in-checklist'].concat(ST.map(u => u.path)).forEach(p => add(p, 0, 'US page'));
      US.forEach(u => add(u.path, 0, 'US city page'));
      certPaths.filter(p => p !== '/certificates').forEach(p => add(p, 0, 'borough certificates'));
      return [...out.values()].sort((x, y) => y.demand - x.demand).slice(0, 900);
    },
    layout: (req, o) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escHtml(o.title)} · DIY Inventory</title><link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;600;800&display=swap" rel="stylesheet"><style>body{margin:0;background:#F5F7FA;font-family:Geist,Inter,system-ui,sans-serif;padding:20px 16px 60px}</style></head><body>${o.html}</body></html>`
  }));
  seoMount.setLinkify(growth.linkify);
  // Home page: 12 area hubs. The ones Google hasn't indexed yet with the most searches first, then a daily turn round
  // the rest, so over a few weeks every hub is linked from the most-crawled page.
  // /us: 12 US city pages the same way (not in Google yet and searched first, then a daily turn round the rest).
  popularUs = () => {
    const US = locMount.usCities || []; if (!US.length) return '';
    const by = {}; US.forEach(u => { by[u.path] = u; });
    const pick = []; try { growth.popular(60).forEach(p => { if (by[p.path] && pick.length < 6 && !pick.includes(by[p.path])) pick.push(by[p.path]); }); } catch (e) {}
    const day = Math.floor(Date.now() / 864e5), all = US.slice().sort((x, y) => x.path.localeCompare(y.path));
    for (let i = 0; pick.length < 12 && i < all.length; i++) { const u = all[(day * 7 + i) % all.length]; if (!pick.includes(u)) pick.push(u); }
    return `<section style="padding-top:0"><div class="wrap"><div class="sec-head"><span class="kicker">Cities</span><h2>Move-in inspections in your city</h2><p>Local rents, neighborhoods and rules for renters, city by city.</p></div><p style="text-align:center;line-height:2.4">${pick.map(u => `<a class="btn ghost sm" style="margin:0 4px" href="${u.path}">${escHtml(u.name.replace(/^the /, ''))}${u.state ? ', ' + escHtml(u.state.toUpperCase()) : ''}</a>`).join('')}</p><p style="text-align:center;margin-top:10px"><a class="btn ghost" href="/inventory-reports#us">All US cities</a></p></div></section>`;
  };
  popularAreas = () => {
    const H = locMount.hubs; if (!H || !H.areas.length) return '';
    const by = {}; H.areas.forEach(a => { by[H.url(a)] = a; });
    const pick = []; try { growth.popular(40).forEach(p => { if (by[p.path] && pick.length < 6 && !pick.includes(by[p.path])) pick.push(by[p.path]); }); } catch (e) {}
    const day = Math.floor(Date.now() / 864e5), all = H.areas.slice().sort((x, y) => x.slug.localeCompare(y.slug));
    for (let i = 0; pick.length < 12 && i < all.length; i++) { const a = all[(day * 7 + i) % all.length]; if (!pick.includes(a)) pick.push(a); }
    return `<section id="areas" style="padding-top:0"><div class="wrap"><div class="sec-head"><span class="kicker">Near you</span><h2>Inventories in your area</h2><p>Local rents, licensing and what to check at a check-in, council by council.</p></div><p style="text-align:center;line-height:2.4">${pick.map(a => `<a class="btn ghost sm" style="margin:0 4px" href="${H.url(a)}">${escHtml(a.name.replace(/^the /, ''))}${(H.towns[a.slug] || [])[0] ? ' · ' + escHtml(H.towns[a.slug][0]) : ''}</a>`).join('')}</p><p style="text-align:center;margin-top:10px"><a class="btn ghost" href="/inventory-reports">All areas</a></p></div></section>`;
  };
  const prevOverride = seoOverride;
  seoOverride = pg => { pg = prevOverride(pg); const t = pg && pg.path ? growth.override(pg.path) : null; return t ? Object.assign({}, pg, t) : pg; };
  reports.addAdminSection(() => `<details class="codes" id="growth"><summary>🌱 Growth engine</summary><p class="sub" style="margin-top:10px">Keyword research and the content calendar, pages to refresh, AI visibility, link outreach and social versions of each article.</p><p><a class="btn" href="/admin/growth">Open the growth engine →</a></p></details>`);
}
// AI content factory: writes social posts and short-video scripts into a review queue on /admin (the owner posts
// them; it never posts by itself). marketing.js.
require('./marketing').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, isOwner: reports.isOwner, notify: reports.notifyOwner, addAdminSection: reports.addAdminSection, PUBLIC_BASE, esc: escHtml, aiEnabled: !!anthropic,
  ai: anthropic ? { client: anthropic, model: ANTHROPIC_MODEL, extractJson, extra: { ...(AI_EFFORT ? { output_config: { effort: 'low' } } : {}), ...(AI_FALLBACK ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}) } } : null });

// Automatic Instagram posting: posts the brand's images/carousels/Reels to the connected IG account on a
// schedule, through Instagram's official Graph API. Dormant until connected AND switched on. social.js.
require('./social').mount(app, { REPORTS_DIR: reports.REPORTS_DIR, isOwner: reports.isOwner, notify: reports.notifyOwner, addAdminSection: reports.addAdminSection, PUBLIC_BASE, esc: escHtml,
  ai: anthropic ? { client: anthropic, model: ANTHROPIC_MODEL, extra: { ...(AI_EFFORT ? { output_config: { effort: 'low' } } : {}), ...(AI_FALLBACK ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}) } } : null });

// The owner's command centre at /hq (the owner: "host the command centre in diy inventory domain"; hq/hq.js, the same
// file as the command-centre repo's): every project's visitors, sales, leads and to-dos on one page, read from each
// site's counts-only /api/hq feed (key HQ_KEY; this site's is in hq.js). Signed in = signed in to /admin. No extra server.
// Mounted after the Tiam poster below, whose pages live under /hq/tiam.

// Tiam London's Instagram (the owner's café, a separate business): daily posts and a Reel made from the café's own
// photos, run inside the command centre at /hq/tiam (hq/tiam.js, moved here from Local Estate Agents, Dec 2026).
function hqSameOrigin(req){
  const o = req.get('origin') || req.get('referer') || '';
  try { return new URL(o).host === req.get('host'); } catch (e) { return false; }
}
const tiamPage = (req, { title, html }) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>${escHtml(title)} · Command Centre</title><style>
:root{--navy:#0f2347;--ink:#16213a;--mut:#5b6884;--line:#dfe5f0}*{box-sizing:border-box}body{margin:0;background:#f4f6fb;color:var(--ink);font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
header{background:var(--navy);color:#fff;padding:14px 16px;display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}header a{color:#cfe0ff;text-decoration:none;margin-left:14px}
main{max-width:1100px;margin:0 auto;padding:18px 16px 40px}h1{font-size:24px;margin:0}h2{margin:28px 0 10px;font-size:19px}
.btn{display:inline-block;background:var(--navy);color:#fff;border:0;border-radius:999px;padding:9px 16px;font:600 14px/1.2 inherit;cursor:pointer;margin:2px 0}.btn.line{background:#fff;color:var(--navy);border:1.5px solid var(--navy)}
.lbox{background:#fff;border:1px solid var(--line);border-radius:14px;padding:12px}.lbox img{width:100%;border-radius:10px}.meta{color:var(--mut);font-size:14px}.flash{background:#e8f1ff;border:1px solid #b9d2ff;border-radius:10px;padding:10px 12px;margin-bottom:12px}
ul{padding-left:20px}a{color:#2453b8}
</style></head><body><header><b>◆ Command Centre · ${escHtml(title)}</b><nav><a href="/hq">All projects</a><a href="/admin">DIY admin</a></nav></header><main><h1>${escHtml(title)}</h1>${html}</main></body></html>`;
try {
  const tiamModel = (process.env.TIAM_MODEL || ANTHROPIC_MODEL).trim();
  const tiamTick = require('./hq/tiam').mount(app, { dataDir: reports.REPORTS_DIR, isAdmin: reports.isOwner, sameOrigin: hqSameOrigin,
    notify: (title, message) => reports.notifyOwner({ title, message, click: (PUBLIC_BASE || '') + '/hq/tiam' }),
    ai: anthropic ? { client: anthropic, model: tiamModel, extra: { ...(/^claude-(opus|sonnet|fable|haiku)-5/.test(tiamModel) ? { output_config: { effort: 'low' } } : {}), ...(/^claude-(opus-5|fable-5|sonnet-5-5)/.test(tiamModel) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}) } } : null,
    layout: tiamPage, route: '/hq/tiam', media: '/hq/tiam-media', signIn: '/admin', base: PUBLIC_BASE || 'https://diyinventory.co.uk',
    maker: path.join(__dirname, 'social-make'), fonts: path.join(__dirname, 'fonts') });
  void tiamTick;
} catch (e) { console.error('tiam poster failed to start:', e.message); }
// Previews of the landlord certificate microsites, owner only (microsites.js).
require('./microsites')(app, { isOwner: reports.isOwner, REPORTS_DIR: reports.REPORTS_DIR });
// Search & AI rankings and competitors for every project, weekly (hq/ranks.js): stored in REPORTS_DIR, owner's phone told.
const hqRankModel = (process.env.HQ_RANKS_MODEL || ANTHROPIC_MODEL).trim();
require('./hq/hq')(app, { base: '/hq', isOwner: reports.isOwner, signIn: '/admin', dataDir: reports.REPORTS_DIR,
  ai: anthropic ? { client: anthropic, model: hqRankModel, extra: { ...(/^claude-(opus|sonnet|fable|haiku)-5/.test(hqRankModel) ? { output_config: { effort: 'low' } } : {}) } } : null,
  notify: (title, message) => reports.notifyOwner({ title, message, click: (PUBLIC_BASE || '') + '/hq', email: true }),
  feeds: { diy: process.env.DIY_FEED || 'http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/hq' }, links: [{ href: '/hq/tiam', label: 'Tiam Instagram' }, { href: '/admin/microsites', label: 'Microsites' }, { href: '/admin', label: 'DIY admin' }] });

// Need help? from the app (email only: we answer by email). Goes in as a contact message (same checks, 5 per IP an
// hour, ntfy) with the report's address, the screen they're on, what's left and a link to their backup on /admin.
app.post('/api/help', express.json({ limit: '32kb' }), (req, res) => {
  const b = req.body || {}, c = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
  const key = /^[a-f0-9]{32}$/.test(String(b.draftKey || '')) ? b.draftKey : '';
  const left = Array.isArray(b.left) ? b.left.slice(0, 12).map(x => '· ' + c(x, 160)).filter(x => x.length > 2) : [];
  const ctx = [b.address ? 'Report: ' + c(b.type, 40) + ' ' + c(b.address, 200) : '', b.view ? 'On the screen: ' + c(b.view, 20) : '',
    left.length ? 'Still to do:\n' + left.join('\n') : '', key ? 'Their report in progress: ' + (PUBLIC_BASE || '') + '/admin/drafts/' + key : ''].filter(Boolean).join('\n');
  const r = reports.saveMessage(req, { name: b.name, email: b.email, topic: 'Help from the app', message: c(b.message, 2000) + (ctx ? '\n\n— — —\n' + ctx : ''), src_visit: b.visit ? JSON.stringify(b.visit) : '' });
  if (!r.ok) return res.status(r.status || 400).json({ ok: false, error: r.error });
  res.json({ ok: true });
});

app.post('/contact', express.urlencoded({ extended: false, limit: '16kb' }), (req, res) => {
  const r = reports.saveMessage(req, req.body || {});
  if (r.ok) return res.redirect(303, '/contact?sent=1');
  res.status(r.status || 400).type('html').send(sitePage('contact', req, { text: r.error }));
});

// Link previews and search engines (WhatsApp, iMessage, Facebook, Slack, Google…): their robots fetch the
// link with no access, so they always get the landing page (HTTP 200, with its title, description and
// icon), whatever link was shared. Robots never count as an access-code login.
const PREVIEW_BOT = /facebookexternalhit|facebookcatalog|WhatsApp|Twitterbot|Slackbot|TelegramBot|LinkedInBot|Discordbot|Applebot|Pinterest|redditbot|Embedly|SkypeUriPreview|Googlebot|bingbot|vkShare|Iframely/i;
app.use((req, res, next) => {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !PREVIEW_BOT.test(String(req.headers['user-agent'] || ''))) return next();
  if (req.path !== '/' && !/^\/app\/?$/.test(req.path)) return next();   // anything else is a real page or a 404
  const html = sitePage('home', req);   // every page's preview shows the logo (views/layout.html)
  res.set('Cache-Control', 'public, max-age=3600').type('html').send(html);
});

if (PAYWALL) {
  // New reports need a valid link. AI condition suggestions are part of the free start too, within limits
  // (per person per day, and for the whole site per day: AI_FREE_DAILY, default 3000 photos).
  app.use(['/api/assess', '/api/reports'], async (req, res, next) => {
    if (req.method !== 'POST' || (req.path !== '/' && req.baseUrl === '/api/reports')) return next();
    if (reports.isOwner(req)) return next(); // the owner (signed in to /admin) needs no paid link
    // An edited copy of a report already paid for replaces it in place: no new payment, nothing marked used.
    if (req.baseUrl === '/api/reports') { let m = {}; try { m = JSON.parse(decodeURIComponent(String(req.headers['x-report-meta'] || ''))); } catch (e) {} if (reports.editAllowed(m)) return next(); }
    const token = cookieToken(req), a = await checkAccess(token);
    if (!a.valid && req.baseUrl === '/api/assess') {
      if (!freeAssess.allow(req)) return res.status(429).json({ error: 'Automatic suggestions are busy right now. Choose the condition yourself.' });
      return next();
    }
    // A finished report that isn't paid for yet is still sent to the owner (stored as not paid; unlocks nothing).
    if (!a.valid && req.baseUrl === '/api/reports' && req.headers['x-report-unpaid'] === '1') return next();
    if (!a.valid) return res.status(402).json({ error: a.reason === 'used' ? 'This access link has already been used for a report.' : 'You need a paid access link to use DIY Inventory.', buy: BUY_URL });
    if (req.baseUrl === '/api/reports') res.on('finish', () => {
      let m = {}; try { m = JSON.parse(decodeURIComponent(String(req.headers['x-report-meta'] || ''))); } catch (e) {}
      // A purchase is spent by its report even when the phone's PDF replaces one made from the backup (200); marking is once only.
      if (res.statusCode === 200 && purchases.isToken(token)) { purchases.markUsed(token, m.address); return; }
      if (res.statusCode !== 201) return;
      if (reports.codeAccess(token)) { reports.useCode(token, m.address, req); return; }
      if (purchases.isToken(token)) { purchases.markUsed(token, m.address); return; }
      markLegacyUsed(token);
    });
    next();
  });
  // "/" is always the website's home page, for everyone. The app is at /app: free to start (payment is
  // asked for when the report is finished: /api/access). A paid link (/?access=TOKEN) or code sets the
  // cookie and goes on to /app.
  app.use(async (req, res, next) => {
    if (req.method !== 'GET' || /^\/(api|admin|p|icons|img|sign|report)(\/|$)/.test(req.path) || /\.(png|svg|ico|webmanifest|js|css|json|jpg|webp|pdf)$/i.test(req.path)) return next();
    const isRoot = req.path === '/';
    if (isRoot && req.query.from && !req.query.access) return res.redirect(302, '/app?from=' + encodeURIComponent(String(req.query.from).slice(0, 64)) + (req.query.start === 'inspection' ? '&start=inspection' : ''));   // "start from this report" links (and mid-term inspection links)
    // A tenant's check-in link goes straight to a check-in; an agency can add the property (&address=…) to fill it in.
    // A tenant's check-out link (&start=checkout, from the agency's moving-out email) opens a check-out the same way.
    const startK = ['checkin', 'checkout', 'inspection'].includes(req.query.start) ? req.query.start : '';
    const addrQ = startK && typeof req.query.address === 'string' && req.query.address.trim() ? '&address=' + encodeURIComponent(req.query.address.replace(/\s+/g, ' ').trim().slice(0, 200)) : '';
    const fromQ = startK && /^[a-f0-9]{32}$/i.test(String(req.query.from || '')) ? '&from=' + String(req.query.from).toLowerCase() : '';   // a mid-term link based on an earlier report
    // A branded inspection: the agency name, so the app shows it instead of "DIY Inventory". Taken from the link's own
    // &brand= when given, else looked up from the tenant-link token itself — so ANY inspection link for an agent token
    // is branded, even one without &brand=. Never brands a check-in / inventory link.
    let brandName = '';
    if (startK === 'inspection') {
      brandName = (typeof req.query.brand === 'string' && req.query.brand.trim())
        ? req.query.brand
        : ((reports.agentByToken(String(req.query.access || '').trim()) || {}).brand || '');
      brandName = String(brandName).replace(/[^\w &.'’-]/g, '').trim().slice(0, 40);
    }
    const brandQ = brandName ? '&brand=' + encodeURIComponent(brandName) : '';
    const startQ = startK ? '?start=' + startK + addrQ + fromQ + brandQ : '';
    if (reports.isOwner(req)) return isRoot ? (req.query.access ? res.redirect(302, '/app' + startQ) : res.type('html').send(sitePage('home', req))) : next(); // the owner (signed in to /admin) needs no paid link
    const isApp = /^\/app\/?$/.test(req.path);
    if (isApp && !req.query.access) return next();
    const raw = String(req.query.access || '').trim();
    if (!isRoot && !isApp && !raw) return next();   // other addresses: their own page, or a 404
    if (raw && codeTries.blocked(req)) return res.status(429).type('html').send(paywallPage('tries', req));
    const q = reports.canonicalCode(raw) || (TOKEN_RE.test(raw) ? raw : ''), token = q || cookieToken(req);
    if (raw && !q) { codeTries.wrong(req); return res.status(402).type('html').send(paywallPage('unknown', req)); }
    const a = await checkAccess(token);
    if (!(a.valid || (a.reason === 'used' && token === cookieToken(req)))) {
      if (!q && isApp) return next();
      const why = q || token ? a.reason : 'none';
      if (why === 'used' && /^RPT-/.test(token)) {
        const used = reports.reportForToken(token);
        if (used) return res.status(200).type('html').send(sitePage('home', req, { ok: true, text: 'This link has already been used for the ' + used.type.toLowerCase() + ' at ' + (used.address || 'the property') + (used.at ? ', finished on ' + new Date(used.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' }) : '') + '.', link: { href: used.link, label: 'View and download the report' } }));
      }
      return res.status(why === 'none' ? 200 : 402).type('html').send(paywallPage(why, req)); }
    if (q && reports.codeAccess(q) && q !== cookieToken(req)) reports.codeLogin(req, q);   // tell the owner on /admin
    if (q) { res.setHeader('Set-Cookie', 'diy_access=' + q + '; Path=/; Max-Age=' + 200 * 86400 + '; HttpOnly; Secure; SameSite=Lax'); return res.redirect(302, isRoot ? '/app' + startQ : req.path); }
    if (isRoot) return res.type('html').send(sitePage('home', req));
    next();
  });
}

// Free to start, pay at the end: whether this browser may download and send a finished report, and
// unlocking it with the report link from /buy (or its token, or an access code) pasted in the app.
app.get('/api/access', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!PAYWALL || reports.isOwner(req)) return res.json({ access: true, buy: BUY_URL, owner: reports.isOwner(req) });
  const a = await checkAccess(cookieToken(req));
  res.json({ access: !!a.valid, reason: a.valid ? '' : a.reason, buy: BUY_URL });
});
app.post('/api/access', async (req, res) => {
  if (!PAYWALL) return res.json({ ok: true });
  if (codeTries.blocked(req)) return res.status(429).json({ error: 'Too many wrong codes. Please wait 15 minutes and try again.' });
  let raw = String((req.body || {}).code || '').trim().slice(0, 400);
  const m = /[?&]access=([^&#\s]+)/.exec(raw);
  if (m) { try { raw = decodeURIComponent(m[1]); } catch (e) { raw = m[1]; } }
  const q = reports.canonicalCode(raw) || (TOKEN_RE.test(raw) ? raw : '');
  if (!q) { codeTries.wrong(req); return res.status(400).json({ error: 'We don’t recognise that link or code. Check it and try again.' }); }
  const a = await checkAccess(q);
  if (!a.valid) {
    if (a.reason !== 'used') codeTries.wrong(req);
    return res.status(402).json({ error: a.reason === 'used' ? 'That link has already been used for another report.' : a.reason === 'expired' ? 'That link has expired.' : a.reason === 'changed' ? 'That access code has changed.' : a.reason === 'removed' ? 'That link is no longer active.' : a.reason === 'spent' ? 'All the prepaid reports on that link have been used.' : 'We don’t recognise that link or code. Check it and try again.' });
  }
  if (reports.codeAccess(q) && q !== cookieToken(req)) reports.codeLogin(req, q);
  res.setHeader('Set-Cookie', 'diy_access=' + q + '; Path=/; Max-Age=' + 200 * 86400 + '; HttpOnly; Secure; SameSite=Lax');
  res.json({ ok: true });
});

// Rebuild a finished report into an editable copy when its online backup is gone (before reports.mount, so it
// sits in front of /admin/reports/:id/edit; it only acts when there is no backup but the stored data remains).
require('./reportedit').mount(app);
reports.mount(app);

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

/* ----------------------------- client ----------------------------- */
const PUBLIC = path.join(__dirname, 'public');
// The app's page is for people, not search results (its address, /app, is also kept out in robots.txt).
app.use(express.static(PUBLIC, { index: 'index.html', setHeaders: (res, file) => {
  if (file === path.join(PUBLIC, 'index.html')) res.set('X-Robots-Tag', 'noindex');
  else if (/\.(jpe?g|png|webp|svg|woff2?)$/i.test(file)) res.set('Cache-Control', 'public, max-age=604800');   // pictures: a week (faster repeat visits)
} }));
// The app at /app (and / when the paywall is off); any other address is a real 404, so search engines
// don't index made-up addresses as copies of the app.
const NOT_FOUND = { key: '', path: '/404', title: 'Page not found · DIY Inventory', og: 'Page not found', desc: 'This page doesn’t exist. Try our guides, free templates and checklists, or start a report.', head: '<meta name="robots" content="noindex">',
  body: `<div class="page-head"><div class="wrap"><span class="kicker">404</span><h1>We can’t find that page</h1><p>The link may be old or mistyped. These might help:</p></div></div>
  <section class="tight"><div class="wrap"><div class="card prose"><ul>
    <li><a href="/app">Start an inventory, check-in or check-out (free to start)</a></li>
    <li><a href="/guides">Guides for landlords and tenants</a></li>
    <li><a href="/inventory-template">Free inventory template (PDF and Word)</a></li>
    <li><a href="/inventory-for-tenants">Inventory for tenants: checking in step by step</a></li>
    <li><a href="/checklists">Room-by-room checklists</a></li>
    <li><a href="/property-report">Free property report for any UK postcode</a></li>
    <li><a href="/landlords">Free landlord dashboard</a></li>
    <li><a href="/pricing">Pricing</a> · <a href="/faq">FAQ</a> · <a href="/contact">Contact</a></li>
  </ul><p><a class="btn" href="/">Go to the home page</a></p></div></div></section>` };
app.use((req, res) => {
  if (req.path === '/' || /^\/app(\/|$)/.test(req.path)) { res.set('X-Robots-Tag', 'noindex'); return res.sendFile(path.join(PUBLIC, 'index.html')); }
  if ((req.method === 'GET' || req.method === 'HEAD') && req.accepts('html')) return res.status(404).type('html').send(renderPage(NOT_FOUND, req));
  res.status(404).type('text').send('Not found');
});

// Last line of defence: log any unhandled error for the Railway logs, and send the browser a plain message —
// never a stack trace (Express's default handler leaks one when NODE_ENV isn't "production").
app.use((err, req, res, next) => {
  console.error('unhandled error:', (err && err.stack) || err);
  if (res.headersSent) return next(err);
  res.status(500).type('text/plain').send('Something went wrong. Please try again.');
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Check-in report app listening on port ${PORT} (AI ${anthropic ? 'on, ' + ANTHROPIC_MODEL : 'off'}, address lookup ${address.provider() || 'off'})`);
});
