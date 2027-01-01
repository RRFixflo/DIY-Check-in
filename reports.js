// Submitted reports: each finished report's PDF is sent here and kept on disk, with a small JSON
// file of details beside it. Only the owner can list, open or delete them, at /admin, with the
// password in ADMIN_PASSWORD. On Railway the files live on the attached volume so they survive deploys.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Origin = require('./origin');
const express = require('express');

const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
const VOLUME = (process.env.RAILWAY_VOLUME_MOUNT_PATH || '').trim();
const REPORTS_DIR = (process.env.REPORTS_DIR || '').trim() || (VOLUME ? path.join(VOLUME, 'reports') : path.join(__dirname, 'data', 'reports'));
const PERSISTENT = !!(process.env.REPORTS_DIR || VOLUME) || !process.env.RAILWAY_ENVIRONMENT;
const MAX_PDF = 80 * 1024 * 1024;
const ID_RE = /^[A-Za-z0-9-]{8,80}$/;
const KEY_RE = /^[a-f0-9]{32}$/;
// The example report shown on the website (public/example/, made by the PDF test harness).
const EXAMPLE_KEY = 'e8a1c0d2b4f6e8a1c0d2b4f6e8a1c0d2', EXAMPLE_DIR = path.join(__dirname, 'public', 'example', 'photos');       // a report's private photo key (random, made on the tenant's phone)
const photoDir = id => path.join(REPORTS_DIR, id + '.photos');
const shared = {};   // filled in by mount()
// Email to the owner (REPORT_TO_EMAIL) when a report is sent (via Resend, resend.com). Without
// RESEND_API_KEY and REPORT_TO_EMAIL the report is still marked as sent and waits on /admin (with the ntfy alert).
const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();
const REPORT_TO_EMAIL = (process.env.REPORT_TO_EMAIL || '').trim();
const REPORT_FROM_EMAIL = (process.env.REPORT_FROM_EMAIL || '').trim() || 'DIY Inventory <onboarding@resend.dev>';
// When this version of the software went live (the server starts on each deploy) and what changed, for /admin.
const STARTED_AT = new Date();
const DEPLOY_NOTE = String(process.env.RAILWAY_GIT_COMMIT_MESSAGE || '').split('\n')[0].trim().slice(0, 160);
const PUBLIC_URL = (process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : '')).replace(/\/+$/, '');
// Phone alert when a tenant sends a report, via the free ntfy app (ntfy.sh): subscribe to NTFY_TOPIC.
const NTFY_TOPIC = (process.env.NTFY_TOPIC || '').trim();
const NTFY_SERVER = (process.env.NTFY_SERVER || 'https://ntfy.sh').trim().replace(/\/+$/, '');
const MAX_ATTACH = 28 * 1024 * 1024; // Resend allows 40 MB per email after base64; larger PDFs go as a link to /admin

fs.mkdirSync(REPORTS_DIR, { recursive: true });

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COPY_TYPES = ['Check-In', 'Check-Out', 'Interim Inspection', 'Renewal Inspection'];
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
// The visitor's IP, for rate limiting and the privacy-preserving analytics hash. Behind Cloudflare the only
// trustworthy source is CF-Connecting-IP: a client can forge X-Forwarded-For (Cloudflare appends the real IP
// after whatever the client sends), so trusting the first XFF entry would let someone rotate it to slip past
// every per-IP limit — the admin-password and access-code brute-force limiters included. Fall back to XFF or
// the socket only when there is no Cloudflare header (local, or a direct hit on the bare Railway address).
const clientIp = req => String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

// One-off access codes (DIY-XXXX-XXXX / FREE-XXXX-XXXX) made on /admin before the shared code: each is
// good for one report. New ones are no longer made. Kept in REPORTS_DIR/access-codes.json.
const CODES_FILE = path.join(REPORTS_DIR, 'access-codes.json');
try { if (!fs.existsSync(CODES_FILE)) fs.renameSync(path.join(REPORTS_DIR, 'free-codes.json'), CODES_FILE); } catch (e) {}
function readCodes(){ try { return JSON.parse(fs.readFileSync(CODES_FILE, 'utf8')); } catch (e) { return []; } }
function writeCodes(list){ fs.writeFileSync(CODES_FILE + '.tmp', JSON.stringify(list, null, 1)); fs.renameSync(CODES_FILE + '.tmp', CODES_FILE); }
// The shared access code (2830 to start with; the owner can change it on /admin). Anyone given it can
// use the app without paying, as often as they like. Once typed, the browser keeps a cookie made from
// the code with a secret (SHARED-…), so it can't be guessed by setting the cookie, and changing the
// code ends every earlier one. Kept in REPORTS_DIR/access-code.json.
const SHARED_FILE = path.join(REPORTS_DIR, 'access-code.json');
const DEFAULT_SHARED_CODE = '2830';
const normCode = raw => String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function readShared(){
  let d = {}; try { d = JSON.parse(fs.readFileSync(SHARED_FILE, 'utf8')); } catch (e) {}
  if (!d.secret) { d = { code: DEFAULT_SHARED_CODE, uses: 0, ...d, secret: crypto.randomBytes(32).toString('hex') }; writeShared(d); }
  return d;
}
function writeShared(d){ fs.writeFileSync(SHARED_FILE + '.tmp', JSON.stringify(d, null, 1)); fs.renameSync(SHARED_FILE + '.tmp', SHARED_FILE); }
const sharedToken = d => 'SHARED-' + crypto.createHmac('sha256', d.secret).update('code:' + d.code).digest('hex').slice(0, 30);

// Agent links: a named link per estate agent (or anyone the owner chooses), /?access=AGT-…, that lets them
// use the app without paying or typing a code, for as many reports as they like, until the owner removes it.
// Made and removed on /admin; kept in REPORTS_DIR/agent-links.json with how often each has been used.
const AGENTS_FILE = path.join(REPORTS_DIR, 'agent-links.json');
const AGENT_RE = /^AGT-[\w-]{24}$/;
function readAgents(){ try { return JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf8')); } catch (e) { return []; } }
function writeAgents(list){ fs.writeFileSync(AGENTS_FILE + '.tmp', JSON.stringify(list, null, 1)); fs.renameSync(AGENTS_FILE + '.tmp', AGENTS_FILE); }
const agentFor = token => AGENT_RE.test(String(token)) ? readAgents().find(a => a.token === token) || null : null;

// A typed code in any case or spacing, with or without "DIY" ("diy 7k4m q2px", "7K4MQ2PX") → its
// stored form, or '' if it isn't one. (Codes made before were FREE-XXXX-XXXX; they still work.)
function canonicalCode(raw){
  const t = normCode(raw), shared = readShared();
  if (t && t === shared.code) return sharedToken(shared);
  const m = /^(DIY|FREE)?([A-Z0-9]{4})([A-Z0-9]{4})$/.exec(t);
  if (!m) return '';
  const codes = readCodes();
  return [(m[1] || 'DIY') + '-' + m[2] + '-' + m[3]].concat(m[1] ? [] : ['FREE-' + m[2] + '-' + m[3]]).find(k => codes.some(c => c.code === k)) || '';
}
// A prepaid link (bought as a pack on /agents) has credits; the others (made on /admin) are unlimited (credits null).
const agentLeft = a => a && a.credits != null ? Math.max(0, Number(a.credits) - (a.uses || 0)) : null;
function codeAccess(code){
  if (/^AGT-/.test(code)) { const a = agentFor(code); return !a ? { valid: false, reason: 'removed' } : agentLeft(a) === 0 ? { valid: false, reason: 'spent' } : { valid: true, reason: '' }; }
  if (/^SHARED-/.test(code)) return code === sharedToken(readShared()) ? { valid: true, reason: '' } : { valid: false, reason: 'changed' };
  const c = readCodes().find(c => c.code === code);
  if (!c) return null;
  return c.usedAt ? { valid: false, reason: 'used' } : { valid: true, reason: '' };
}
// What people did with an access code, newest last: each time someone gets in with it ('in') and each
// report made with it ('report'), with the device. Shown on /admin, where entries since the owner's
// last visit are marked New. Kept in REPORTS_DIR/access-log.json (the last 300).
const LOG_FILE = path.join(REPORTS_DIR, 'access-log.json');
function readLog(){ try { const d = JSON.parse(fs.readFileSync(LOG_FILE, 'utf8')); return { seenAt: d.seenAt || '', entries: d.entries || [] }; } catch (e) { return { seenAt: '', entries: [] }; } }
function writeLog(d){ fs.writeFileSync(LOG_FILE + '.tmp', JSON.stringify(d, null, 1)); fs.renameSync(LOG_FILE + '.tmp', LOG_FILE); }
function deviceName(ua){
  ua = String(ua || '');
  const dev = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : /Linux/.test(ua) ? 'Linux' : 'Unknown device';
  const br = /EdgA?\/|EdgiOS/.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /FxiOS|Firefox/.test(ua) ? 'Firefox' : /CriOS|Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  return br ? dev + ' · ' + br : dev;
}
function logCode(req, kind, code, address){
  try {
    const d = readLog();
    d.entries.push({ at: new Date().toISOString(), kind, code: /^SHARED-/.test(code) ? readShared().code : /^AGT-/.test(code) ? 'agent link: ' + ((agentFor(code) || {}).name || 'removed') : code, device: deviceName(req.headers['user-agent']), ...(address ? { address: clip(address, 200) } : {}) });
    if (d.entries.length > 300) d.entries = d.entries.slice(-300);
    writeLog(d);
  } catch (e) { console.error('access log failed:', e.message); }
}
// Someone has just got in with an access code (called by server.js when the code is accepted).
function codeLogin(req, code){ logCode(req, 'in', code); console.log('access code login: ' + deviceName(req.headers['user-agent'])); }

// A prepaid link is running low (2 left) or has run out: the owner gets a phone alert and the agent an email to top up.
function lowCredits(a, left){
  const base = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  notifyOwner({ title: left ? 'Agent pack running low: ' + a.name : 'Agent pack used up: ' + a.name, message: (left ? left + ' of ' + a.credits + ' reports left' : 'All ' + a.credits + ' reports used. The link now asks tenants to come back later.') + (a.email ? '\n' + a.email : ''), tags: ['office'], click: base ? base + '/admin#agents' : '' });
  const key = process.env.RESEND_API_KEY; if (!key || !a.email) return;
  const text = [(a.contact ? 'Hello ' + a.contact + ',' : 'Hello,'), '',
    left ? 'You have ' + left + ' prepaid report' + (left === 1 ? '' : 's') + ' left on your DIY Inventory tenant link (' + a.name + ').' : 'All ' + a.credits + ' prepaid reports on your DIY Inventory tenant link (' + a.name + ') have now been used. Tenants who open the link will be asked to come back later until it is topped up.', '',
    'Top up with another pack here (use this same email address and the reports are added to the same link, so nothing changes for your tenants):', (base || '') + '/agents#packs', '',
    'See every report from your link on your dashboard: ' + (base || '') + '/agent/' + agentDashKey(a.id), '',
    'Or just reply to this email and we’ll sort it out.', '', 'DIY Inventory'].join('\n');
  fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', { method: 'POST', signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.REPORT_FROM_EMAIL || 'DIY Inventory <onboarding@resend.dev>', to: [a.email], ...(process.env.REPORT_TO_EMAIL ? { reply_to: process.env.REPORT_TO_EMAIL } : {}), subject: left ? 'Your DIY Inventory reports are running low' : 'Your DIY Inventory reports have all been used', text }) })
    .then(r => { if (!r.ok) console.error('agent low-credit email failed: HTTP ' + r.status); }).catch(e => console.error('agent low-credit email failed:', e.message));
}
// A pack bought on /agents: added to the buyer's existing prepaid link (same email), else a new prepaid link.
// Returns the link record.
function addAgentCredits({ name, contact, email, credits, ref }){
  const list = readAgents(), em = String(email || '').toLowerCase();
  let a = em && list.find(x => x.credits != null && String(x.email || '').toLowerCase() === em);
  if (a) { if ((a.packs || []).some(p => p.ref === ref)) return a; a.credits = Number(a.credits) + credits; }
  else { a = { id: crypto.randomBytes(6).toString('hex'), name: clip(name || contact || em || 'Prepaid pack', 80), contact: clip(contact, 80), email: clip(em, 120), token: 'AGT-' + crypto.randomBytes(18).toString('base64url'), createdAt: new Date().toISOString(), uses: 0, credits }; list.push(a); }
  a.packs = (a.packs || []).concat([{ ref, credits, at: new Date().toISOString() }]);
  writeAgents(list); console.log('agent pack: ' + credits + ' reports for ' + a.name + ' (' + agentLeft(a) + ' left)');
  return a;
}
// Each tenant link has a private dashboard at /agent/<dashKey> (agentdash.js), made the first time it's needed.
function agentDashKey(id){
  const list = readAgents(), a = list.find(x => x.id === id); if (!a) return '';
  if (!a.dashKey) { a.dashKey = crypto.randomBytes(18).toString('base64url'); writeAgents(list); }
  return a.dashKey;
}
const agentTokenHash = t => t ? crypto.createHash('sha256').update('diy-report|' + t).digest('hex').slice(0, 20) : '';
// Every report made with a tenant link: tagged with its id, stored by a browser holding its token, or made from a backup that held it.
// The report a single-use purchase link (RPT-…) was used for: stored by a browser holding it, or made from a backup that held it.
// Opening a used link then shows that report instead of only "already been used" (the owner: a buyer couldn't find theirs).
function reportForToken(token){
  if (!token) return null;
  const th = agentTokenHash(token), ids = new Set();
  try { (shared.drafts ? shared.drafts.all() : []).forEach(({ s }) => { if (s._token === token && s._serverReportId && s._serverReportId !== 'stored') ids.add(s._serverReportId); }); } catch (e) {}
  const r = listReports().find(x => (th && x.tokenHash === th) || ids.has(x.id));
  if (!r || (r.unpaid && !r.paidAt)) return null;
  if (!r.photoKey) { r.photoKey = crypto.randomBytes(16).toString('hex'); try { fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(r, null, 2)); if (shared.keyToId) shared.keyToId.set(r.photoKey, r.id); } catch (e) {} }
  return { id: r.id, address: r.address || '', type: r.inspectionType || 'Report', at: r.finalizedAt || r.receivedAt, link: '/report/' + r.photoKey };
}
function agentReports(a){
  const th = agentTokenHash(a.token), fromBackup = new Set();
  try { (shared.drafts ? shared.drafts.all() : []).forEach(({ s }) => { if (s._token === a.token && s._serverReportId && s._serverReportId !== 'stored') fromBackup.add(s._serverReportId); }); } catch (e) {}
  return listReports().filter(r => r.agentId === a.id || (th && r.tokenHash === th) || fromBackup.has(r.id));
}
// Reports still being done with a tenant link (backed up, not stored yet).
function agentDrafts(a){
  try { return (shared.drafts ? shared.drafts.all() : []).filter(({ s }) => s._token === a.token && !s.submittedId && !s._serverReportId && !s.unpaidId); } catch (e) { return []; }
}
// The file to hand out for a report: the tenant's signed copy once there is one. null while it isn't paid for.
function reportFileOf(r){
  if (!r || (r.unpaid && !r.paidAt)) return null;
  const signed = path.join(REPORTS_DIR, r.id + '.signed.pdf'), pdf = path.join(REPORTS_DIR, r.id + '.pdf');
  return fs.existsSync(signed) ? { file: signed, signed: true } : fs.existsSync(pdf) ? { file: pdf, signed: false } : null;
}
const agentByToken = t => { const a = agentFor(t); return a ? { name: a.name, brand: a.brand || a.name, email: a.email, credits: a.credits, uses: a.uses || 0, left: agentLeft(a), token: a.token } : null; };

function useCode(code, address, req){
  if (req) logCode(req, 'report', code, address);
  if (/^SHARED-/.test(code)) {
    const d = readShared(); d.uses = (d.uses || 0) + 1; d.lastUsedAt = new Date().toISOString(); d.lastUsedFor = clip(address, 200);
    writeShared(d); console.log('access code used: ' + d.code); return;
  }
  if (/^AGT-/.test(code)) {
    const list = readAgents(), a = list.find(a => a.token === code); if (!a) return;
    a.uses = (a.uses || 0) + 1; a.lastUsedAt = new Date().toISOString(); a.lastUsedFor = clip(address, 200);
    writeAgents(list); console.log('agent link used: ' + a.name + (a.credits != null ? ' (' + agentLeft(a) + ' of ' + a.credits + ' left)' : ''));
    const left = agentLeft(a);
    if (left === 2 || left === 0) lowCredits(a, left);
    return;
  }
  const list = readCodes(), c = list.find(c => c.code === code);
  if (!c || c.usedAt) return;
  c.usedAt = new Date().toISOString(); c.usedFor = clip(address, 200);
  writeCodes(list);
  console.log('access code used: ' + code);
}

// Small fixed-window counters, per IP.
function limiter(max, windowMs){
  const hits = new Map();
  return ip => {
    const now = Date.now(), h = hits.get(ip);
    if (!h || now - h.start > windowMs){ hits.set(ip, { start: now, n: 1 }); if (hits.size > 5000) hits.clear(); return true; }
    h.n++;
    return h.n <= max;
  };
}
const uploadAllowed = limiter(20, 60 * 60 * 1000);
const loginFailures = limiter(10, 15 * 60 * 1000);

// A report's details, or null. The folder also holds settings and logs (access-code.json, agent-links.json, …):
// only a file whose own id matches its name is a report, so those are never listed, opened or deleted as one.
function readMeta(id){
  try { const m = JSON.parse(fs.readFileSync(path.join(REPORTS_DIR, id + '.json'), 'utf8')); return m && !Array.isArray(m) && m.id === id ? m : null; } catch (e) { return null; }
}
function listReports(){
  return fs.readdirSync(REPORTS_DIR).filter(f => f.endsWith('.json')).map(f => readMeta(f.slice(0, -5))).filter(Boolean)
    .sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)));
}

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
// A copy of a finished, paid report for the person who did it (the email typed on the phone, and the buyer's email
// from /buy) and for the agent whose tenant link was used (that link's email, set on /admin). Each address gets it
// once (r.copies), never before it's paid for, and never without Resend. Failures are logged and tried again on the next send.
let knownTargets = () => [];
async function deliverCopies(r, token){
  if (!r) return;
  const agent = agentFor(token);
  if (agent && !r.agentId) { r.agentId = agent.id; r.agentName = agent.name; try { fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(r, null, 2)); } catch (e) {} }
  if (!RESEND_API_KEY || (r.unpaid && !r.paidAt)) return;
  let buyer = ''; try { buyer = require('./purchases').emailFor(token); } catch (e) {}
  const wanted = [];
  [r.copyEmail, buyer].forEach(e => { e = String(e || '').trim().toLowerCase(); if (EMAIL_RE.test(e) && !wanted.some(w => w.to === e)) wanted.push({ to: e, kind: 'self' }); });
  const ae = String((agent && agent.email) || '').trim().toLowerCase();
  if (EMAIL_RE.test(ae)) { const w = wanted.find(w => w.to === ae); if (w) w.kind = 'agent'; else wanted.push({ to: ae, kind: 'agent' }); }
  // Also whoever did it or paid for it when the report wasn't linked to them (made from the backup, a code, …).
  try { knownTargets(r).forEach(k => { if (/did the report|paid for it/.test(k.who) && !wanted.some(w => w.to === k.e)) wanted.push({ to: k.e, kind: /paid for it/.test(k.who) ? 'buyer' : 'self' }); }); } catch (e) {}
  // Whoever paid, when it isn't the person who did it (a landlord buying a report for their tenant), gets "your tenant has
  // finished" with the link, and so does the landlord account the report belongs to (its dashboard lists it).
  const doer = String(r.copyEmail || '').trim().toLowerCase();
  wanted.forEach(w => { if (w.kind === 'self' && w.to === buyer && buyer !== doer) w.kind = 'buyer'; });
  try { require('./landlords').accountsForReport(r, wanted.map(w => w.to).concat(doer)).forEach(a => {
    const w = wanted.find(x => x.to === a.email); if (w) { if (w.kind !== 'agent' && a.email !== doer) w.kind = 'buyer'; w.account = true; }
    else wanted.push({ to: a.email, kind: a.email === doer ? 'self' : 'buyer', account: true }); }); } catch (e) {}
  r.copies = r.copies || {};
  for (const w of wanted) {
    if (r.copies[w.to]) continue;
    const ok = await emailCopy(r, w.to, w.kind, w.account);
    if (ok) r.copies[w.to] = new Date().toISOString();
  }
  try { fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(r, null, 2)); } catch (e) {}
}
// The PDF to attach to an email: the signed copy once there is one, else the report; a lighter copy (email-pdf.js)
// when it is over what an email can carry, so the PDF itself goes with the email, not only a link. null: too big even so.
async function pdfForEmail(r){
  const signed = path.join(REPORTS_DIR, r.id + '.signed.pdf'), file = fs.existsSync(signed) ? signed : path.join(REPORTS_DIR, r.id + '.pdf');
  try { return await require('./email-pdf').emailable(file, file.replace(/\.pdf$/, '.email.pdf'), MAX_ATTACH); }
  catch (e) { console.error('email copy of the PDF failed (' + r.id + '):', e.message); try { const b = fs.readFileSync(file); return b.length <= MAX_ATTACH ? b : null; } catch (e2) { return null; } }
}
async function emailCopy(r, to, kind, account){
  const pdf = await pdfForEmail(r), attach = !!pdf;
  const type = r.inspectionType || 'Check-in', when = r.finalizedAt ? new Date(r.finalizedAt).toLocaleString('en-GB', { timeZone: 'Europe/London', dateStyle: 'medium', timeStyle: 'short' }) : '';
  const link = PUBLIC_URL && r.photoKey ? PUBLIC_URL + '/report/' + r.photoKey : '';   // view and download online
  const sign = PUBLIC_URL && r.photoKey ? PUBLIC_URL + '/sign/' + r.photoKey : '';
  const buy = PUBLIC_URL ? PUBLIC_URL + '/buy' : '', agents = PUBLIC_URL ? PUBLIC_URL + '/agents' : '';   // repeat business
  let fb = ''; try { fb = require('./feedback').linkFor(REPORTS_DIR, r, PUBLIC_URL); } catch (e) {}   // feedback (feedback.js), not on the agent's copy
  const text = (kind === 'agent' ? [
    'A tenant has finished a ' + type.toLowerCase() + ' report using your DIY Inventory link.', '',
    'Property: ' + (r.address || '—'), 'Completed by: ' + (r.signedBy || r.inspectorName || '—'), when ? 'Finished: ' + when : '', r.rooms ? 'Contents: ' + r.rooms + ' rooms, ' + r.photos + ' photos' : '', '',
    attach ? 'The report is attached as a PDF.' : 'The report is too large to attach.', link ? 'View and download it online: ' + link : '',
    sign ? 'To have it checked and signed, send this link: ' + sign : '',
    (() => { const a = r.agentId && readAgents().find(x => x.id === r.agentId); return a && PUBLIC_URL ? '\nEvery report from your link is on your dashboard: ' + PUBLIC_URL + '/agent/' + agentDashKey(a.id) : ''; })()
  ] : kind === 'buyer' ? [
    (r.signedBy || r.inspectorName || 'Your tenant') + ' has finished the ' + type.toLowerCase() + ' report for ' + (r.address || 'your property') + '.', '',
    when ? 'Finished: ' + when : '', r.rooms ? 'Contents: ' + r.rooms + ' rooms, ' + r.photos + ' photos' : '', '',
    link ? 'View and download the report: ' + link : '', attach ? 'It is also attached as a PDF.' : '',
    sign ? 'To check and sign it, or send it to your tenant to sign: ' + sign : '', '',
    PUBLIC_URL ? (account ? 'It is also in your landlord dashboard, with the property: ' + PUBLIC_URL + '/account#reports' : 'Keep it with the property in a free landlord account (certificate reminders, rent and receipts): ' + PUBLIC_URL + '/account/sign-up') : '', '',
    buy ? 'Another property to do? Buy a report at ' + buy + ' — or, for several, a prepaid pack works out cheaper: ' + agents + '.' : '', '',
    fb ? 'How did it go? Tell us in a minute: ' + fb : '', '',
    'DIY Inventory'
  ] : [
    'Here is your ' + type.toLowerCase() + ' report for ' + (r.address || 'the property') + '.', '',
    when ? 'Finished: ' + when : '', r.rooms ? 'Contents: ' + r.rooms + ' rooms, ' + r.photos + ' photos' : '', '',
    attach ? 'The report is attached as a PDF. Keep this email: it is your copy.' : 'The report is too large to attach.', link ? 'View and download it online at any time: ' + link : '',
    sign ? 'To have it checked and signed by the other party (tenant or landlord), send them this link: ' + sign : '', '',
    buy ? 'Need another? Do your own check-in, check-out or inspection for £29.99: ' + buy : '', '',
    fb ? 'How did it go? Tell us in a minute: ' + fb : '', '',
    'DIY Inventory'
  ]).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  try {
    const res = await fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', {   // the base can point at a mock, for tests only
      method: 'POST', signal: AbortSignal.timeout(60000),
      headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: REPORT_FROM_EMAIL, to: [to], subject: (kind === 'agent' ? type + ' report: ' : kind === 'buyer' ? type + ' report finished: ' : 'Your ' + type.toLowerCase() + ' report: ') + (r.address || 'property'), text,
        attachments: attach ? [{ filename: r.fileName || (r.id + '.pdf'), content: pdf.toString('base64') }] : undefined })
    });
    if (!res.ok) { console.error('report copy email failed (' + kind + '): HTTP ' + res.status, (await res.text().catch(() => '')).slice(0, 300)); return false; }
    console.log('report copy emailed (' + kind + '): ' + r.id);
    return true;
  } catch (err) { console.error('report copy email failed (' + kind + '):', err.message); return false; }
}

async function emailReport(r){
  if (!RESEND_API_KEY || !REPORT_TO_EMAIL) return { ok: false, reason: 'not-configured' };
  const pdfPath = path.join(REPORTS_DIR, r.id + '.pdf');
  const attach = r.size <= MAX_ATTACH;
  const link = PUBLIC_URL ? PUBLIC_URL + '/admin/reports/' + r.id + '.pdf' : '';
  const text = [
    'A new ' + (r.inspectionType || 'check-in') + ' report has been sent.', '',
    'Property: ' + (r.address || '—'),
    'Reference: ' + (r.ref || '—'),
    'Completed by: ' + (r.signedBy || r.inspectorName || '—'),
    'Finished: ' + (r.finalizedAt ? new Date(r.finalizedAt).toLocaleString('en-GB', { timeZone: 'Europe/London', dateStyle: 'medium', timeStyle: 'short' }) : '—'),
    'Contents: ' + r.rooms + ' rooms, ' + r.photos + ' photos', '',
    attach ? 'The report is attached as a PDF.' : 'The report is too large to attach (' + (r.size / 1048576).toFixed(0) + ' MB).',
    link ? (attach ? 'It is also on your reports page: ' : 'Open it here: ') + link : '',
    PUBLIC_URL ? 'All reports: ' + PUBLIC_URL + '/admin' : ''
  ].filter(l => l !== null).join('\n').trim();
  try {
    const res = await fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', {
      method: 'POST', signal: AbortSignal.timeout(60000),
      headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: REPORT_FROM_EMAIL, to: [REPORT_TO_EMAIL],
        subject: (r.inspectionType || 'Check-in') + ' report: ' + (r.address || 'property') + (r.ref ? ' [' + r.ref + ']' : ''),
        text,
        attachments: attach ? [{ filename: r.fileName || (r.id + '.pdf'), content: fs.readFileSync(pdfPath).toString('base64') }] : undefined
      })
    });
    if (!res.ok){ console.error('report email failed: HTTP ' + res.status, (await res.text().catch(() => '')).slice(0, 300)); return { ok: false, reason: 'send-failed' }; }
    return { ok: true };
  } catch (err) {
    console.error('report email failed:', err.message);
    return { ok: false, reason: 'send-failed' };
  }
}

// Never delays or breaks sending the report. Carries the address and who sent it, nothing more.
function notifyPhone(r){
  if (!NTFY_TOPIC) return Promise.resolve(false);
  const body = {
    topic: NTFY_TOPIC,
    title: 'New ' + (r.inspectionType || 'check-in') + ' report',
    message: [r.address || 'No address given', 'From ' + (r.signedBy || r.inspectorName || 'the tenant') + (r.rooms ? ' · ' + r.rooms + ' rooms, ' + r.photos + ' photos' : ''), r.ref ? 'Ref ' + r.ref : ''].filter(Boolean).join('\n'),
    priority: 4,
    tags: ['house']
  };
  if (PUBLIC_URL){
    body.click = PUBLIC_URL + '/admin/reports/' + r.id + '.pdf';
    body.actions = [{ action: 'view', label: 'Open report', url: body.click }, { action: 'view', label: 'All reports', url: PUBLIC_URL + '/admin' }];
  }
  return fetch(NTFY_SERVER, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) })
    .then(res => { if (!res.ok) console.error('phone alert failed: HTTP ' + res.status); return res.ok; })
    .catch(err => { console.error('phone alert failed:', err.message); return false; });
}

// Messages from the website's contact form (/contact): kept in REPORTS_DIR/messages.json (the last 500),
// shown on /admin with the ones since the owner's last visit marked New, and a phone alert via ntfy.
const MSG_FILE = path.join(REPORTS_DIR, 'messages.json');
const messageLimit = limiter(5, 60 * 60 * 1000);
function readMessages(){ try { const d = JSON.parse(fs.readFileSync(MSG_FILE, 'utf8')); return { seenAt: d.seenAt || '', list: d.list || [] }; } catch (e) { return { seenAt: '', list: [] }; } }
function writeMessages(d){ fs.writeFileSync(MSG_FILE + '.tmp', JSON.stringify(d, null, 1)); fs.renameSync(MSG_FILE + '.tmp', MSG_FILE); }
function saveMessage(req, b){
  if (clip(b.lea_hp_7, 200)) return { ok: true };   // the hidden field only robots fill in
  const m = { name: clip(b.name, 80), email: clip(b.email, 120), phone: clip(b.phone, 30), topic: clip(b.topic, 60), message: String(b.message == null ? '' : b.message).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 3000) };
  if (!m.name || !m.message) return { ok: false, error: 'Please fill in your name and a message.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.email)) return { ok: false, error: 'Please enter a valid email address so we can reply.' };
  if (!messageLimit(clientIp(req))) return { ok: false, status: 429, error: 'Too many messages from here. Please try again in an hour.' };
  const d = readMessages();
  Object.assign(m, { id: Date.now().toString(36) + crypto.randomBytes(4).toString('hex'), at: new Date().toISOString(), device: deviceName(req.headers['user-agent']) });
  m.origin = Origin.of(req, b);
  try { require('./analytics').lead(req, 'message', m.origin); } catch (e) {}
  d.list.push(m); if (d.list.length > 500) d.list = d.list.slice(-500);
  writeMessages(d);
  console.log('message received from ' + m.email);
  notifyOwner({ title: 'New message from ' + m.name, message: (m.topic ? m.topic + '\n' : '') + (m.email ? m.email + '\n' : '') + m.message.slice(0, 300), tags: ['envelope'], click: PUBLIC_URL ? PUBLIC_URL + '/admin#messages' : '', email: true, origin: m.origin });
  return { ok: true };
}

// A phone alert to the owner (ntfy), for anything other than a new report.
function notifyOwner({ title, message, tags, click, email, origin }){
  // When a lead carries an origin, the phone alert gets a one-line source and the email gets the full "How they
  // found us" block — so every lead email shows the whole journey, like the sale email.
  const src = origin ? (() => { try { return require('./origin'); } catch (e) { return null; } })() : null;
  if (NTFY_TOPIC) {
    const pushMsg = String(message || '') + (src ? '\n📍 ' + src.line(origin) : '');
    const body = { topic: NTFY_TOPIC, title: clip(title, 120), message: pushMsg.slice(0, 1000), priority: 4, tags: tags || [] };
    if (click){ body.click = click; body.actions = [{ action: 'view', label: 'Open', url: click }]; }
    fetch(NTFY_SERVER, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) })
      .then(r => { if (!r.ok) console.error('phone alert failed: HTTP ' + r.status); }).catch(e => console.error('phone alert failed:', e.message));
  }
  // Enquiries/leads (email: true) are also emailed to the owner at REPORT_TO_EMAIL, so nothing is missed if the phone alert is.
  if (email && RESEND_API_KEY && REPORT_TO_EMAIL) {
    const text = String(message || '') + (src ? '\n\n' + src.block(origin) : '') + (click ? '\n\nOpen in admin: ' + click : '');
    fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', { method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: REPORT_FROM_EMAIL, to: [REPORT_TO_EMAIL], subject: clip(title, 120), text }) })
      .then(r => { if (!r.ok) console.error('owner enquiry email failed: HTTP ' + r.status); }).catch(e => console.error('owner enquiry email failed:', e.message));
  }
}

// Owner session: signed cookie diy_admin, good for a year on that device (until Sign out, or
// ADMIN_PASSWORD changes). Path=/ so the owner also gets into the app itself past the paywall.
const SESSION_DAYS = 365;
const signingKey = crypto.createHash('sha256').update('diy-admin-session:' + ADMIN_PASSWORD).digest();
const sign = exp => crypto.createHmac('sha256', signingKey).update('admin:' + exp).digest('hex');
const makeToken = () => { const exp = Date.now() + SESSION_DAYS * 86400000; return exp + '.' + sign(exp); };
function signedIn(req){
  if (!ADMIN_PASSWORD) return false;
  const all = String(req.headers.cookie || '').match(/(?:^|;\s*)diy_admin=[^;]+/g) || [];
  return all.some(c => {
    const [exp, mac] = decodeURIComponent(c.split('=').slice(1).join('=')).split('.');
    if (!exp || !mac || !(Number(exp) > Date.now())) return false;
    const a = Buffer.from(mac), b = Buffer.from(sign(exp));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

// Sections other modules add to the /admin page (e.g. landlord accounts, landlords.js).
const adminSections = [];
function addAdminSection(fn){ adminSections.push(fn); }

function mount(app){
  /* ---------- tenant side: send a copy of the finished report ---------- */
  // Saves one report PDF with its details. Returns [httpStatus, jsonBody].
  // opts.unpaid: a finished report sent before it was paid for, so the owner has it anyway. It is stored once and
  // upgraded in place when the paid copy arrives (that upload answers 201, so the paid link is marked used then).
  function storeReport(pdf, m, source, opts){
    opts = opts || {};
    if (!Buffer.isBuffer(pdf) || pdf.length < 1000 || pdf.slice(0, 5).toString() !== '%PDF-') return [400, { error: 'Expected the report PDF.' }];
    const meta = {
      address: clip(m.address, 200), inspectionType: clip(m.inspectionType, 40), ref: clip(m.ref, 40),
      inspectorName: clip(m.inspectorName, 120), signedBy: clip(m.signedBy, 120), createdAt: clip(m.createdAt, 40),
      finalizedAt: clip(m.finalizedAt, 40), rooms: Math.max(0, Math.min(99, parseInt(m.rooms, 10) || 0)),
      photos: Math.max(0, Math.min(9999, parseInt(m.photos, 10) || 0)), fileName: clip(m.fileName, 200).replace(/[\\/"]/g, '-'),
      photoKey: KEY_RE.test(String(m.photoKey || '')) ? String(m.photoKey) : '',
      basedOnRef: clip(m.basedOnRef, 40),
      copyEmail: EMAIL_RE.test(String(m.copyEmail || '').trim()) ? clip(String(m.copyEmail).trim().toLowerCase(), 120) : '',
      origin: m.origin && typeof m.origin === 'object' && !Array.isArray(m.origin) ? m.origin : undefined,
      tokenHash: /^[a-f0-9]{20}$/.test(String(m.tokenHash || '')) ? m.tokenHash : undefined,
      paidWith: clip(m.paidWith, 200) || undefined,
      source
    };
    // The same report is only ever stored once: by reference + finish time from the app, by file contents when uploaded.
    const basis = meta.finalizedAt ? meta.ref + '|' + meta.finalizedAt : 'file|' + crypto.createHash('sha256').update(pdf).digest('hex');
    const key = crypto.createHash('sha256').update(basis).digest('hex').slice(0, 12);
    // A report the server finished from a signed backup (drafts.js) has the backup's last-save time as its finish time; the
    // phone's own PDF, if it is finished later, has another one, so it's found by reference + photo key and replaces it in place.
    const existing = listReports().find(r => r.key === key) || (source === 'app' && meta.ref && meta.photoKey ? listReports().find(r => r.source === 'backup' && r.ref === meta.ref && r.photoKey === meta.photoKey) : null);
    // An edited copy of a finished report (photos added or removed, or its type changed on the phone): it replaces the
    // stored one in place, so its id, link, payment and copies stay the same. Only from the phone that made it (its photo key).
    if (existing && m.editedAt && clip(m.editedAt, 40) !== String(existing.editedAt || '') && !((meta.photoKey && existing.photoKey === meta.photoKey) || (opts && opts.owner)))
      console.log('report edit not applied (photo key differs): ' + existing.id);
    if (existing && m.editedAt && ((meta.photoKey && existing.photoKey === meta.photoKey) || (opts && opts.owner)) && clip(m.editedAt, 40) !== String(existing.editedAt || '')) {
      try { fs.writeFileSync(path.join(REPORTS_DIR, existing.id + '.pdf'), pdf); } catch (err) { return [500, { error: 'The report could not be saved.' }]; }
      const was = existing.inspectionType;
      ['address', 'inspectionType', 'inspectorName', 'signedBy', 'rooms', 'photos', 'fileName', 'basedOnRef'].forEach(k => { if (meta[k] !== '' && meta[k] !== undefined) existing[k] = meta[k]; });
      if (meta.copyEmail && !existing.copyEmail) existing.copyEmail = meta.copyEmail;
      Object.assign(existing, { size: pdf.length, source: 'app', editedAt: clip(m.editedAt, 40), edits: (existing.edits || 0) + 1 });
      if (existing.tenantSignedAt) existing.editedAfterSigning = true;   // the signed copy stays as the version they signed
      let status = 200;
      if (existing.unpaid && !opts.unpaid) { existing.unpaid = false; existing.paidAt = new Date().toISOString(); status = 201; }
      fs.writeFileSync(path.join(REPORTS_DIR, existing.id + '.json'), JSON.stringify(existing, null, 2));
      console.log('report edited on the phone: ' + existing.id + (was !== existing.inspectionType ? ' (' + was + ' → ' + existing.inspectionType + ')' : ''));
      notifyOwner({ title: 'Report edited: ' + (existing.address || 'a report'), message: [existing.inspectionType + (was !== existing.inspectionType ? ' (was ' + was + ')' : ''), existing.rooms + ' rooms, ' + existing.photos + ' photos', existing.ref ? 'Ref ' + existing.ref : ''].filter(Boolean).join(' · '), tags: ['pencil2'], click: PUBLIC_URL ? PUBLIC_URL + '/admin#reports' : '' });
      return [status, { id: existing.id, replaced: true }];
    }
    if (existing) {
      if (meta.copyEmail && !existing.copyEmail) existing.copyEmail = meta.copyEmail;
      if (meta.origin && !existing.origin) existing.origin = meta.origin;
      if (meta.tokenHash && !existing.tokenHash) existing.tokenHash = meta.tokenHash;
      if (meta.paidWith && !existing.paidWith) existing.paidWith = meta.paidWith;   // given on the phone after an earlier copy arrived
      // The server made this one from the backup; the phone's own PDF, when it does arrive, takes its place.
      if (existing.source === 'backup' && source === 'app') {
        try { fs.writeFileSync(path.join(REPORTS_DIR, existing.id + '.pdf'), pdf); } catch (err) { return [500, { error: 'The report could not be saved.' }]; }
        existing.size = pdf.length; existing.source = 'app'; existing.replacedBackupAt = new Date().toISOString();
        Object.assign(existing, meta, { source: 'app' });
        if (existing.unpaid && !opts.unpaid) { existing.unpaid = false; existing.paidAt = new Date().toISOString(); }
        fs.writeFileSync(path.join(REPORTS_DIR, existing.id + '.json'), JSON.stringify(existing, null, 2));
        console.log('report replaced by the phone\'s own PDF: ' + existing.id);
        return [opts.unpaid || !existing.paidAt ? 200 : 201, { id: existing.id }];
      }
      if (existing.unpaid && !opts.unpaid) {
        existing.unpaid = false; existing.paidAt = new Date().toISOString();
        try { fs.writeFileSync(path.join(REPORTS_DIR, existing.id + '.json'), JSON.stringify(existing, null, 2)); } catch (err) { return [500, { error: 'The report could not be saved.' }]; }
        console.log('report paid for: ' + existing.id);
        return [201, { id: existing.id }];
      }
      if (meta.copyEmail && existing.copyEmail === meta.copyEmail) { try { fs.writeFileSync(path.join(REPORTS_DIR, existing.id + '.json'), JSON.stringify(existing, null, 2)); } catch (e) {} }
      return [200, { id: existing.id, duplicate: true }];
    }

    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const id = `${stamp}-${key}`;
    const record = Object.assign({ id, key, size: pdf.length, receivedAt: new Date().toISOString() }, meta, opts.unpaid ? { unpaid: true } : {});
    try {
      fs.writeFileSync(path.join(REPORTS_DIR, id + '.pdf'), pdf);
      fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(record, null, 2));
    } catch (err) {
      console.error('report save failed', err);
      return [500, { error: 'The report could not be saved.' }];
    }
    console.log(`report stored (${source}${opts.unpaid ? ', not paid yet' : ''}): ${id} (${meta.ref}, ${meta.address}, ${Math.round(pdf.length / 1024)} KB)`);
    return [201, { id }];
  }
  function metaHeader(req){
    try { return JSON.parse(decodeURIComponent(String(req.headers['x-report-meta'] || '%7B%7D'))) || {}; } catch (e) { return {}; }
  }

  /* ---------- tenant side: send a copy of the finished report ---------- */
  // The app reports a finished report it couldn't send (PDF build or upload failed), so it shows in the logs.
  const problemAllowed = limiter(30, 60 * 60 * 1000);
  app.post('/api/report-problem', express.text({ type: '*/*', limit: '4kb' }), (req, res) => {
    if (!problemAllowed(clientIp(req))) return res.status(204).end();
    let d = {}; try { d = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}); } catch (e) {}
    console.error('report not sent from a phone: ' + [clip(d.stage, 20), 'ref ' + clip(d.ref, 40), 'backup ' + clip(d.key, 32), clip(d.msg, 300), d.online === false ? 'offline' : '', clip(d.ua, 160)].filter(Boolean).join(' | '));
    res.status(204).end();
  });
  // A big PDF arrives in pieces first (PUT /api/report-chunks/<upload>/<n>, 2 MB each from the app; GET lists the
  // pieces already here, so a broken upload carries on), then POST /api/reports names the upload (X-Report-Upload,
  // -Chunks, -Size) instead of carrying the file. Pieces are kept in REPORTS_DIR/chunks/<upload>/ and removed once
  // the report is stored, or after a day.
  const CHUNK_DIR = path.join(REPORTS_DIR, 'chunks'), UP_RE = /^[a-f0-9]{32}$/, CHUNK_MAX = 4 * 1024 * 1024, CHUNKS_MAX_BYTES = 1536 * 1024 * 1024;
  const chunkAllowed = limiter(3000, 60 * 60 * 1000);
  const chunkFiles = up => { try { return fs.readdirSync(path.join(CHUNK_DIR, up)).filter(f => /^\d+$/.test(f)).map(Number); } catch (e) { return []; } };
  function chunksSize(){
    let t = 0;
    try { for (const d of fs.readdirSync(CHUNK_DIR)) for (const f of fs.readdirSync(path.join(CHUNK_DIR, d))) t += fs.statSync(path.join(CHUNK_DIR, d, f)).size; } catch (e) {}
    return t;
  }
  function sweepChunks(){
    try { for (const d of fs.readdirSync(CHUNK_DIR)) { const p = path.join(CHUNK_DIR, d); if (Date.now() - fs.statSync(p).mtimeMs > 24 * 3600 * 1000) fs.rmSync(p, { recursive: true, force: true }); } } catch (e) {}
  }
  sweepChunks(); setInterval(sweepChunks, 60 * 60 * 1000).unref();
  app.get('/api/report-chunks/:up', (req, res) => {
    const up = String(req.params.up);
    if (!UP_RE.test(up)) return res.status(404).json({ error: 'Unknown upload.' });
    res.set('Cache-Control', 'no-store').json({ have: chunkFiles(up) });
  });
  app.put('/api/report-chunks/:up/:n', express.raw({ type: '*/*', limit: CHUNK_MAX }), (req, res) => {
    if (!chunkAllowed(clientIp(req))) return res.status(429).json({ error: 'Too many uploads from here. Try again later.' });
    const up = String(req.params.up), n = parseInt(req.params.n, 10);
    if (!UP_RE.test(up) || !(n >= 0 && n < Math.ceil(MAX_PDF / (1024 * 1024))) || String(n) !== req.params.n) return res.status(400).json({ error: 'Bad upload.' });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Empty upload.' });
    if (chunksSize() > CHUNKS_MAX_BYTES) { console.error('report chunks folder full'); return res.status(503).json({ error: 'Busy right now. Try again later.' }); }
    try {
      const dir = path.join(CHUNK_DIR, up); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, n + '.tmp'), req.body); fs.renameSync(path.join(dir, n + '.tmp'), path.join(dir, String(n)));
    } catch (e) { console.error('report chunk save failed', e.message); return res.status(500).json({ error: 'Could not save that part.' }); }
    res.json({ ok: true });
  });
  // The pieces put back together: [buffer] or [status, body] when something is missing.
  function assembled(req){
    const up = String(req.headers['x-report-upload'] || ''), count = parseInt(req.headers['x-report-chunks'], 10), size = parseInt(req.headers['x-report-size'], 10);
    if (!UP_RE.test(up) || !(count > 0 && count <= 200) || !(size > 0 && size <= MAX_PDF)) return [400, { error: 'Bad upload.' }];
    const have = new Set(chunkFiles(up)), missing = [];
    for (let i = 0; i < count; i++) if (!have.has(i)) missing.push(i);
    if (missing.length) return [409, { error: 'Part of the report hasn’t arrived yet. It will be sent again.', missing }];
    const buf = Buffer.concat(Array.from({ length: count }, (_, i) => fs.readFileSync(path.join(CHUNK_DIR, up, String(i)))));
    if (buf.length !== size) { fs.rmSync(path.join(CHUNK_DIR, up), { recursive: true, force: true }); return [409, { error: 'The report arrived incomplete. It will be sent again.' }]; }
    return [buf, up];
  }
  app.post('/api/reports', express.raw({ type: 'application/pdf', limit: MAX_PDF }), (req, res) => {
    if (!uploadAllowed(clientIp(req))) return res.status(429).json({ error: 'Too many reports sent from here. Try again later.' });
    const unpaid = req.headers['x-report-unpaid'] === '1';
    const meta = metaHeader(req);
    meta.origin = meta.visit && typeof meta.visit === 'object' ? Origin.of(req, {}, { visit: meta.visit }) : undefined;   // never trusted from the phone as is
    meta.tokenHash = tokenHash(accessToken(req));
    meta.paidWith = req.headers['x-report-unpaid'] === '1' ? '' : accessLabel(accessToken(req), signedIn(req));
    delete meta.visit;
    let pdf = req.body, up = '';
    if (req.headers['x-report-upload']) {
      const a = assembled(req);
      if (!Buffer.isBuffer(a[0])) return res.status(a[0]).json(a[1]);
      [pdf, up] = a;
    }
    const [status, body] = storeReport(pdf, meta, 'app', { unpaid, owner: signedIn(req) });
    if (status === 201 && meta.origin) { try { require('./analytics').lead(req, 'report', meta.origin); } catch (e) {} }
    if (up && status < 400) fs.rmSync(path.join(CHUNK_DIR, up), { recursive: true, force: true });
    res.status(unpaid && status === 201 ? 202 : status).json(body);
  });

  // A finished report is sent: the stored report is marked as sent, the owner is alerted, and it is emailed to REPORT_TO_EMAIL if set.
  // Repeats are harmless: a report already emailed is not emailed again.
  const sendAllowed = limiter(20, 60 * 60 * 1000);
  const sending = new Set();
  app.post('/api/reports/:id/send', async (req, res) => {
    const id = String(req.params.id);
    if (!sendAllowed(clientIp(req))) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
    const r = ID_RE.test(id) && readMeta(id);
    if (!r) return res.status(404).json({ error: 'Report not found.' });
    if (sending.has(id)) return res.status(409).json({ error: 'Already sending.' });
    sending.add(id);
    try {
      if (!r.sentAt) r.sentAt = new Date().toISOString();
      // One phone alert per report, straight away (even if the email below fails).
      if (NTFY_TOPIC && !r.notifiedAt){
        r.notifiedAt = new Date().toISOString();
        fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(r, null, 2));
        notifyPhone(r);
      }
      let ownerFailed = false;
      if (!r.emailedAt){
        const mail = await emailReport(r);
        if (mail.ok) r.emailedAt = new Date().toISOString();
        else if (mail.reason === 'send-failed') ownerFailed = true;
      }
      fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(r, null, 2));
      // The person's and the agent's copies go whatever happened to the owner's email.
      await deliverCopies(r, accessToken(req)).catch(e => console.error('report copies failed:', e.message));
      if (ownerFailed) return res.status(502).json({ error: "The email didn't go through." });
      console.log('report sent: ' + id + (r.emailedAt ? ' (emailed to ' + REPORT_TO_EMAIL + ')' : ' (email not set up)'));
      res.json({ ok: true, sentAt: r.sentAt, emailed: !!r.emailedAt });
    } finally { sending.delete(id); }
  });

  /* ---------- who opened each report: REPORTS_DIR/<id>.access.json (the last 500), shown on /admin ---------- */
  const ACCESS_KIND = { page: 'Viewed it online', pdf: 'Opened the PDF', download: 'Downloaded the PDF', sign_page: 'Opened the sign-off page', sign_pdf: 'Opened the PDF from the sign-off page', signed_pdf: 'Opened the signed copy',
    app_download: 'Downloaded it on the phone that made it', app_open: 'Opened it on the phone that made it', app_share: 'Shared or saved it from the phone that made it' };
  const tokenHash = t => t ? crypto.createHash('sha256').update('diy-report|' + t).digest('hex').slice(0, 20) : '';
  function whoOpened(req, r){
    if (r.tokenHash && tokenHash(accessToken(req)) === r.tokenHash) return 'The person who did the report';
    const a = agentFor(accessToken(req)); if (a) return 'Someone with ' + a.name + '’s tenant link';
    if (r.tenantSignedBy && /(^|;\s*)diy_signed=/.test(req.headers.cookie || '')) return r.tenantSignedBy + ' (who signed it)';
    return 'Someone with the link';
  }
  function logAccess(id, req, what, who){
    try {
      if (signedIn(req)) return;   // the owner's own looks aren't logged
      const ua = String(req.headers['user-agent'] || ''); if (/bot|crawl|spider|preview|facebookexternalhit|whatsapp|slackbot|telegram|discord|curl|wget|headless/i.test(ua)) return;
      const r = readMeta(id); if (!r) return;
      const file = path.join(REPORTS_DIR, id + '.access.json');
      let L = []; try { L = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
      const ref = String(req.headers.referer || ''); let from = ''; try { const h = new URL(ref).host.replace(/^www\./, ''); if (h && h !== String(req.headers.host || '').replace(/^www\./, '')) from = h; } catch (e) {}
      let place = {}; try { place = require('./analytics').placeOf(req); } catch (e) {}
      L.push({ at: new Date().toISOString(), what, who: who || whoOpened(req, r), device: deviceName(ua), place: Object.keys(place).length ? place : undefined, from: from || undefined });
      // The first time anyone other than its maker opens the report from its link: tell the owner once.
      const e = L[L.length - 1];
      if (!/^app_/.test(what) && e.who !== 'The person who did the report' && !L.slice(0, -1).some(x => !/^app_/.test(x.what) && x.who !== 'The person who did the report'))
        notifyOwner({ title: 'Report opened: ' + (r.address || 'a report'), message: [ACCESS_KIND[what] || what, e.who, e.device, [place.city, place.region, place.country].filter(Boolean).join(', '), e.from ? 'came from ' + e.from : ''].filter(Boolean).join(' · '), tags: ['eyes'], click: PUBLIC_URL ? PUBLIC_URL + '/admin/reports/' + id + '/opened' : '' });
      fs.writeFileSync(file, JSON.stringify(L.slice(-500)));
    } catch (e) { console.error('access log failed: ' + e.message); }
  }
  const readAccess = id => { try { return JSON.parse(fs.readFileSync(path.join(REPORTS_DIR, id + '.access.json'), 'utf8')); } catch (e) { return []; } };
  // The app says when its PDF was downloaded, opened or shared (the key proves it's that report's phone).
  app.post('/api/reports/:id/opened', express.text({ type: '*/*', limit: '2kb' }), (req, res) => {
    let b = {}; try { b = JSON.parse(req.body || '{}'); } catch (e) {}
    const id = String(req.params.id), r = ID_RE.test(id) && readMeta(id);
    if (r && r.photoKey && b.key === r.photoKey && ['download', 'open', 'share'].includes(b.kind)) logAccess(id, req, 'app_' + b.kind, 'The person who did the report');
    res.status(204).end();
  });

  /* ---------- the report online: /report/<key>, to view and download (paid reports only) ---------- */
  const onlineLink = r => r && r.photoKey ? (PUBLIC_URL || '') + '/report/' + r.photoKey : '';
  const signShareLink = r => r && r.photoKey ? (PUBLIC_URL || '') + '/sign/' + r.photoKey : '';   // the tenant sign-off link
  // Only hand out a sign-off link that will actually open: a paid, finished report with its room-by-room data, not yet signed.
  const signableReport = r => !!(r && r.photoKey && !notPaid(r) && !r.tenantSignedAt && fs.existsSync(path.join(photoDir(r.id), 'data.json')));
  function onlineReport(key){
    key = String(key || '').toLowerCase();
    if (!KEY_RE.test(key)) return null;
    const id = findByKey(key), r = id && readMeta(id);
    if (!r || notPaid(r) || !fs.existsSync(path.join(REPORTS_DIR, id + '.pdf'))) return null;
    const signed = path.join(REPORTS_DIR, id + '.signed.pdf');
    return { key, id, r, file: fs.existsSync(signed) ? signed : path.join(REPORTS_DIR, id + '.pdf'), signed: fs.existsSync(signed), canSign: fs.existsSync(path.join(photoDir(id), 'data.json')) };
  }
  app.get('/report/:key.pdf', (req, res) => {
    const o = onlineReport(req.params.key);
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'private, no-store' });
    if (!o) return res.status(404).type('text/plain').send('Report not found.');
    if (!/bytes=(?!0-)/.test(String(req.headers.range || ''))) logAccess(o.id, req, req.query.download ? 'download' : 'pdf');   // not each piece a PDF viewer fetches
    const name = String(o.r.fileName || 'report.pdf').replace(/\.pdf$/i, '').replace(/["\\\r\n]/g, '') + (o.signed ? ' - signed' : '') + '.pdf';
    res.type('application/pdf').set('Content-Disposition', (req.query.download ? 'attachment' : 'inline') + '; filename="' + name + '"');
    fs.createReadStream(o.file).pipe(res);
  });
  app.get('/report/:key', (req, res) => {
    const o = onlineReport(req.params.key);
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'private, no-store' });
    const shell = (title, body) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title><link rel="icon" href="/icons/icon.svg" type="image/svg+xml">
<style>
  :root{--bg:#F6F1EA;--card:#fff;--ink:#1B2A4A;--muted:#5E6B80;--line:#E6DED2;--accent:#1B2A4A;--good:#1F7A4D}
  @media(prefers-color-scheme:dark){:root{--bg:#0F1A2E;--card:#16233D;--ink:#EEF2F8;--muted:#A9B4C6;--line:#25365A;--accent:#C49A6C;--good:#5FC28E}}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
  header{padding:14px 18px;display:flex;align-items:center;gap:10px;font-weight:700}header img{border-radius:8px}
  main{max-width:980px;margin:0 auto;padding:0 16px 40px}
  .card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:22px}
  h1{font:600 clamp(24px,4vw,34px)/1.15 Georgia,'Times New Roman',serif;margin:2px 0 6px}
  .k{font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
  .facts{display:flex;flex-wrap:wrap;gap:6px 18px;color:var(--muted);font-size:14px;margin:8px 0 16px}
  .btns{display:flex;flex-wrap:wrap;gap:10px}.btn{display:inline-flex;align-items:center;justify-content:center;min-height:46px;padding:0 20px;border-radius:999px;font-weight:650;text-decoration:none;border:1px solid var(--line);color:var(--ink);background:var(--card);cursor:pointer;font-size:15px}
  .btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
  .ok{color:var(--good);font-weight:600;font-size:14px;margin-top:12px}
  .viewer{margin-top:16px;border-radius:14px;overflow:hidden;border:1px solid var(--line);background:#525659;height:80vh}
  .viewer iframe{width:100%;height:100%;border:0;display:block}
  .note{font-size:13px;color:var(--muted);margin-top:14px}
  .signbox{margin-top:18px;padding-top:16px;border-top:1px solid var(--line)}.signbox h2{font:600 20px/1.2 Georgia,serif;margin:4px 0 6px}.signbox code{word-break:break-all;font-size:12px;color:var(--muted)}
  @media(max-width:700px){.viewer{display:none}.btn{flex:1 1 100%}}
</style></head><body><header><img src="/icons/icon-192.png" alt="" width="30" height="30">DIY Inventory</header><main>${body}</main></body></html>`;
    if (!o) return res.status(404).type('html').send(shell('Report not found', '<div class="card"><h1>Report not found</h1><p>Check the link you were sent. If it still doesn’t work, ask whoever sent it for a new one.</p></div>'));
    logAccess(o.id, req, 'page');
    const r = o.r, pdf = '/report/' + o.key + '.pdf';
    const when = r.finalizedAt ? new Date(r.finalizedAt).toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const type = /check-?out/i.test(r.inspectionType || '') ? 'Check-Out' : /inspection/i.test(r.inspectionType || '') ? 'Inspection' : 'Check-In';
    res.type('html').send(shell(type + ' – ' + (r.address || 'report'), `<div class="card">
  <div class="k">${esc(type)} report</div>
  <h1>${esc(r.address || 'Property report')}</h1>
  <div class="facts">${when ? `<span>Finished ${esc(when)}</span>` : ''}${r.signedBy || r.inspectorName ? `<span>By ${esc(r.signedBy || r.inspectorName)}</span>` : ''}${r.rooms ? `<span>${r.rooms} rooms · ${r.photos} photos</span>` : ''}${r.ref ? `<span>Ref ${esc(r.ref)}</span>` : ''}</div>
  <div class="btns"><a class="btn primary" href="${pdf}?download=1">Download PDF</a><a class="btn" href="${pdf}" target="_blank" rel="noopener">Open full screen</a>${o.canSign && !r.tenantSignedAt ? `<a class="btn" href="/sign/${o.key}">Check and sign it</a>` : ''}<button class="btn" type="button" id="share">Share this link</button></div>
  ${r.tenantSignedAt ? `<div class="ok">✓ Signed by ${esc(r.tenantSignedBy || 'the tenant')}${r.tenantAgree === 'comments' ? ', with comments' : ''}: this is the signed copy.</div>` : ''}
  ${o.canSign && !r.tenantSignedAt ? `<div class="signbox">
    <div class="k">Get it signed by your tenant</div>
    <h2>Send your tenant this link to sign online</h2>
    <p class="note" style="margin:0 0 12px">They open it on their phone, check the report room by room, add any comments and sign — no app to install. Their signed page is added to this report, and you’ll see it here.</p>
    <div class="btns">
      <button class="btn primary" type="button" id="signshare">Send the sign-off link</button>
      <button class="btn" type="button" id="signwa">💬 WhatsApp</button>
      <button class="btn" type="button" id="signsms">📱 Text</button>
      <button class="btn" type="button" id="signemail">✉ Email</button>
    </div>
    <p class="note"><code>${esc(signShareLink(r) || '/sign/' + o.key)}</code></p>
  </div>` : ''}
  <div class="viewer"><iframe src="${pdf}#view=FitH" title="The report"></iframe></div>
  <p class="note">Anyone with this link can view and download the report. Photos in the PDF open full size when tapped.</p>
</div>
<script>
var SIGNU=${JSON.stringify(signShareLink(r) || ('/sign/' + o.key))};
var SIGNMSG=${JSON.stringify('Please check and sign the ' + type.toLowerCase() + ' report for ' + (r.address || 'the property') + ':\n\n')}+SIGNU;
var SIGNSUB=${JSON.stringify('Please check and sign the ' + type.toLowerCase() + ' report' + (r.address ? ' — ' + r.address : ''))};
function _g(id){return document.getElementById(id);}
var sh=_g('share');if(sh)sh.onclick=async function(){var u=location.href;try{if(navigator.share){await navigator.share({title:document.title,url:u});return;}await navigator.clipboard.writeText(u);this.textContent='Link copied';}catch(e){}};
var ss=_g('signshare');if(ss)ss.onclick=async function(){try{if(navigator.share){await navigator.share({title:'Please check and sign this report',text:SIGNMSG});return;}await navigator.clipboard.writeText(SIGNU);this.textContent='Sign-off link copied';}catch(e){}};
var sw=_g('signwa');if(sw)sw.onclick=function(){window.open('https://wa.me/?text='+encodeURIComponent(SIGNMSG),'_blank','noopener');};
var sm=_g('signsms');if(sm)sm.onclick=function(){location.href='sms:?&body='+encodeURIComponent(SIGNMSG);};
var se=_g('signemail');if(se)se.onclick=function(){location.href='mailto:?subject='+encodeURIComponent(SIGNSUB)+'&body='+encodeURIComponent(SIGNMSG);};
</script>`));
  });

  // One-off, for the owner: LOG_ONLINE_LINK=<ref>[,<ref>…] (a Railway variable) makes sure those paid reports have an
  // online link and writes it to the logs at start-up. Remove the variable afterwards.
  const wantLinks = String(process.env.LOG_ONLINE_LINK || '').split(',').map(x => x.trim()).filter(Boolean);
  if (wantLinks.length) setTimeout(() => {
    for (const ref of wantLinks) {
      const found = listReports().filter(r => r.ref === ref);
      if (!found.length) { console.log('online link for ' + ref + ': no report with that reference'); continue; }
      for (const r of found) {
        if (notPaid(r)) { console.log('online link for ' + ref + ': not paid for, so no link (' + r.id + ')'); continue; }
        if (!r.photoKey) { r.photoKey = crypto.randomBytes(16).toString('hex'); fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(r, null, 2)); }
        console.log('online link for ' + ref + ' (' + (r.address || '') + '): ' + (PUBLIC_URL || '') + '/report/' + r.photoKey);
      }
    }
  }, 3000).unref();

  /* ---------- full-size photos: the PDF shows smaller pictures that link here ---------- */
  // Uploaded after the report, a few at a time, with the report's photo key. A report sent before photo
  // links existed takes the key the first time its photos arrive.
  const photoUploads = limiter(600, 60 * 60 * 1000);
  const keyToId = new Map(); shared.keyToId = keyToId;
  // A report sent before it was paid for (stored so the owner has it): nothing of it is served by its key until it's paid.
  const notPaid = r => !!(r && r.unpaid && !r.paidAt);
  function findByKey(key){
    const hit = keyToId.get(key);
    if (hit && readMeta(hit)) return hit;
    const r = listReports().find(x => x.photoKey === key) || listReports().find(x => (x.photoKeys || []).includes(key));
    if (r) keyToId.set(key, r.id);
    return r ? r.id : null;
  }
  // Every photo key a report's PDFs link to (the owner, 2 Dec 2026: a landlord's signed check-ins, paid and sent, opened
  // every photo as "Photo not found"). Before 30 Nov the phone only chose its photo key when it finished; when its last
  // backup hadn't landed, the server made the report from the backup with a new key, and the phone's PDF (later stored,
  // signed and emailed) still linked to the old one. The links in each stored PDF are read here and any other key is
  // kept as another name for the same report (r.photoKeys), so those links open its photos. Rescanned when a PDF changes.
  const pdfLinkKeys = file => { try { return [...new Set([...fs.readFileSync(file).toString('latin1').matchAll(/\/p\/([a-f0-9]{32})\//g)].map(m => m[1]))]; } catch (e) { return []; } };
  let aliasBusy = false;
  async function keyAliasSweep(){
    if (aliasBusy) return; aliasBusy = true;
    try {
      for (const r0 of listReports()) {
        const files = ['.pdf', '.signed.pdf'].map(x => path.join(REPORTS_DIR, r0.id + x)).filter(f => fs.existsSync(f));
        const stamp = files.map(f => fs.statSync(f).mtimeMs).join(',');
        if (r0.keysScanned === stamp) continue;
        await new Promise(res => setImmediate(res));
        const r = readMeta(r0.id); if (!r) continue;
        const found = [...new Set(files.flatMap(pdfLinkKeys))].filter(k => k !== r.photoKey && k !== EXAMPLE_KEY);
        const before = (r.photoKeys || []).join(',');
        r.photoKeys = [...new Set([...(r.photoKeys || []), ...found])].slice(0, 10);
        r.keysScanned = stamp;
        fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(r, null, 2));
        for (const k of r.photoKeys) keyToId.set(k, r.id);
        if (r.photoKeys.join(',') !== before) console.log('photo links: report ' + r.id + ' (' + (r.address || '') + ') also answers to ' + r.photoKeys.length + ' earlier photo key(s) found in its PDF');
      }
    } catch (e) { console.error('photo key sweep failed:', e.message); }
    finally { aliasBusy = false; }
  }
  setTimeout(() => keyAliasSweep().catch(() => {}), 50 * 1000).unref();
  setInterval(() => keyAliasSweep().catch(() => {}), 20 * 60 * 1000).unref();
  // Online backups of reports while they're being done (drafts.js), listed on /admin.
  // A report finished on a phone whose PDF never arrived is made from its backup (drafts.js) and filed here.
  const accessToken = req => { const m = /(?:^|;\s*)diy_access=([\w-]{12,40})/.exec(req.headers.cookie || ''); return m ? m[1] : ''; };
  const hasAccess = req => { if (signedIn(req)) return true; const t = accessToken(req); if (!t) return false; const c = codeAccess(t); if (c) return !!c.valid; try { const p = require('./purchases').access(t); return !!(p && p.valid); } catch (e) { return false; } };
  const backupKey = s => crypto.createHash('sha256').update(clip((s.meta || {}).ref, 40) + '|' + clip(s.finalizedAt, 40)).digest('hex').slice(0, 12);
  // The online backup of a stored report: the server made it from that backup, the phone that sent it backed it up
  // (its id, photo key, or reference + finish time, also while it is being edited: `editOf` holds the finish time then).
  const isBackupOf = (s, r) => !!(s && r) && (s._serverReportId === r.id || s.submittedId === r.id || s.unpaidId === r.id ||
    (r.photoKey && s.photoKey === r.photoKey) ||
    ((s.finalizedAt || s.editOf) && backupKey(Object.assign({}, s, { finalizedAt: s.finalizedAt || s.editOf })) === r.key));
  // The full-size photos of a report made from the backup, served at /p/<photoKey>/<n> like the phone's own.
  function attachBackupPhotos(id, key, photos, photoFile){
    try {
      const r = readMeta(id); if (!r) return;
      if (KEY_RE.test(String(key || '')) && r.photoKey !== key) { r.photoKey = key; fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(r, null, 2)); keyToId.set(key, id); }
      const dir = photoDir(id); fs.mkdirSync(dir, { recursive: true });
      let index = {}; try { index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')); } catch (e) {}
      for (const ph of photos || []) { const f = photoFile(ph.id); if (f && fs.existsSync(f)) { fs.copyFileSync(f, path.join(dir, ph.n + '.jpg')); index[ph.n] = { title: clip(ph.title, 200), ts: clip(ph.ts, 40) }; } }
      fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
    } catch (e) { console.error('backup photos not attached: ' + e.message); }
  }
  // How a report was paid for or unlocked, in words for /admin.
  function accessLabel(token, byOwner){
    if (byOwner) return 'You (signed in to admin) · no charge';
    if (!token) return '';
    try { const d = require('./purchases').describe(token); if (d) return d; } catch (e) {}
    const a = agentFor(token); if (a) return 'Tenant link of ' + a.name + ' · no charge to the tenant';
    if (/^AGT-/.test(token)) return 'A tenant link that has since been removed';
    if (/^SHARED-/.test(token)) return 'Your access code (' + readShared().code + ') · no charge';
    if (/^(DIY|FREE)-/.test(token)) return 'One-off access code ' + token + ' · no charge';
    if (/^RPT-/.test(token)) return 'A /buy link that isn’t recorded as paid';
    return 'A paid link from the older system';
  }
  async function fromBackup(pdf, s, info){
    const m = s.meta || {}, pr = s.property || {};
    let photos = 0; (s.rooms || []).forEach(r => { (r.items || []).forEach(i => { photos += (i.photos || []).length; }); photos += (r.extraPhotos || []).length; }); photos += ((pr.exterior || {}).photos || []).length;
    const [status, body] = storeReport(pdf, Object.assign({}, m, { finalizedAt: s.finalizedAt, rooms: (s.rooms || []).length, photos, photoKey: s.photoKey || '', basedOnRef: (s.earlier && s.earlier.ref) || '',
      fileName: [m.address, m.inspectionType, m.date, m.ref].filter(Boolean).join(' - ').replace(/[\\/:*?"<>|]/g, '-') + '.pdf' }), 'backup', { unpaid: !((info && info.paid) || s._access || reportsAccessFree()) });
    if (status >= 400 || !body.id) throw new Error(body.error || 'store failed');
    // The link or code the phone had pays for this report: mark it used, as storing the phone's own PDF would have.
    if (status === 201 && s._token && !reportsAccessFree()) {
      try {
        if (codeAccess(s._token)) useCode(s._token, m.address);
        else if (require('./purchases').markUsed(s._token, m.address)) console.log('report purchase used (report made from the backup)');
      } catch (e) { console.error('marking the link used failed:', e.message); }
    }
    if (info && info.photos) attachBackupPhotos(body.id, s.photoKey, info.photos, info.photoFile);
    { const rr = readMeta(body.id); const lab = info && info.byOwner ? 'You (marked complete in admin)' : accessLabel(s._token, s._byOwner); if (rr && lab && !rr.paidWith) { rr.paidWith = lab; fs.writeFileSync(path.join(REPORTS_DIR, rr.id + '.json'), JSON.stringify(rr, null, 2)); } }
    const r = readMeta(body.id);
    if (r && !r.sentAt) {
      r.sentAt = new Date().toISOString(); r.fromBackup = true; if (info && info.missing) r.backupMissingPhotos = info.missing;
      if (NTFY_TOPIC && !r.notifiedAt) { r.notifiedAt = r.sentAt; notifyPhone(r); }
      fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(r, null, 2));
      try { const mail = await emailReport(r); if (mail.ok) { r.emailedAt = new Date().toISOString(); fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(r, null, 2)); } } catch (e) {}
      await deliverCopies(r, s._token || '').catch(e => console.error('report copies failed:', e.message));
    }
    return body.id;
  }
  const reportsAccessFree = () => /^(off|false|0|no)$/i.test(String(process.env.DIY_PAYWALL || ''));
  // Whether a backup's own stored report has been paid for. The phone can finish and store a report "not paid yet"
  // (sendUnpaidCopy), then the person pays — the paid copy upgrades the stored report in place (paidAt), but the
  // backup, which last synced before paying, still looks unpaid on its own. So the "Reports in progress" list asks
  // the stored report, not just the backup's own flags, whether it was paid. Memoised briefly: draftsHTML asks it
  // once per row, and listReports() scans the folder.
  let _paidRepAt = 0, _paidReps = [];
  const paidReports = () => { const n = Date.now(); if (n - _paidRepAt > 4000) { try { _paidReps = listReports().filter(r => !notPaid(r)); } catch (e) { _paidReps = []; } _paidRepAt = n; } return _paidReps; };
  const drafts = require('./drafts').mount(app, { REPORTS_DIR, esc, clip, clientIp, limiter, deviceName, notify: notifyOwner, requireAdmin, sameOrigin, PUBLIC_URL,
    hasAccess, accessToken, isOwnerReq: req => signedIn(req), accessLabel, fromBackup, alreadyStored: s => listReports().some(r => r.key === backupKey(s)),
    reportPaidFor: s => { try { return paidReports().some(r => isBackupOf(s, r)); } catch (e) { return false; } } });
  shared.drafts = drafts;

  // Reminding someone to finish their report (the owner asked): /admin → Reports in progress → 🔔 Remind. The email (or
  // a WhatsApp / text message the owner sends) carries /continue/<backup key>, which opens that report on any phone or
  // computer where it was left (the backup brings it back, with its photos), with the link or code they had.
  const remindLink = (req, key) => (PUBLIC_URL || (req.protocol + '://' + req.get('host'))) + '/continue/' + key;
  // The reminder's words: what's still to do, each with its own link that opens the app straight on that item
  // (left.js; /continue/<key>?go=…), then the link to carry on where they left off.
  const remindText = (s, name, link) => {
    const m = s.meta || {}, type = String(m.inspectionType || 'check-in').toLowerCase(), L = require('./left').leftItems(s);
    const shown = L.slice(0, 10), more = L.length - shown.length;
    return [name ? 'Hi ' + name.split(' ')[0] + ',' : 'Hi,', '',
      'Just a reminder that your ' + type + ' report for ' + (m.address || 'the property') + ' isn’t finished yet.',
      'Everything you’ve done so far is saved.' + (L.length ? ' ' + (L.length === 1 ? 'There’s one thing left' : 'There are ' + L.length + ' things left') + ' before you can finish it. Tap any of them to go straight to it:' : ' Tap the link below to carry on, then sign and finish it.'), '',
      ...(L.length ? [...shown.map(x => '- ' + (x.room ? x.room + ': ' : '') + x.t + (link ? '\n  ' + link + '?go=' + encodeURIComponent(x.go) : '')), ...(more > 0 ? ['- and ' + more + ' more (the app shows them all)'] : []), ''] : []),
      ...(link ? ['Or carry on where you left off:', link] : [])].join('\n');
  };
  app.get('/continue/:key', (req, res) => {
    const key = String(req.params.key).toLowerCase();
    const b = KEY_RE.test(key) && drafts.all().find(d => d.key === key);
    res.setHeader('X-Robots-Tag', 'noindex'); res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
    if (!b) return res.status(404).type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;max-width:560px;margin:40px auto;padding:0 16px;line-height:1.5"><h1 style="font-size:20px">This report can’t be found</h1><p>It may have been finished or removed. Please contact us if you need help.</p><p><a href="/">DIY Inventory</a></p></body>');
    const cookies = ['diy_draft=' + key + '; Path=/; Max-Age=' + 180 * 86400 + '; SameSite=Lax' + (req.secure || /https/.test(String(req.headers['x-forwarded-proto'] || '')) ? '; Secure' : '')];
    // The link or code they had on the other device comes with them, so they aren't asked to pay again.
    if (b.s._token && !accessToken(req) && /^[\w-]{12,40}$/.test(b.s._token)) cookies.push('diy_access=' + b.s._token + '; Path=/; Max-Age=' + 200 * 86400 + '; HttpOnly; Secure; SameSite=Lax');
    res.setHeader('Set-Cookie', cookies);
    try { const now = drafts.all().find(d => d.key === key); if (now) drafts.saveState(key, { _remindOpened: new Date().toISOString() }); } catch (e) {}
    const go = String(req.query.go || '');
    res.redirect(302, '/app?resume=' + key + (require('./left').validGo(go) ? '&go=' + encodeURIComponent(go) : ''));
  });
  // QR code for the "continue on your phone" hand-off (a report started on a computer, finished on the phone where the
  // camera is). It only ever encodes this site's own /continue/<key> link, so scanning it opens that backup where it was
  // left. No sign-in: the random key is the access, like the photo links.
  app.get('/api/qr', (req, res) => {
    const key = String(req.query.key || '').toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(key)) return res.status(400).type('text/plain').send('bad key');
    const base = (PUBLIC_URL || (req.protocol + '://' + req.get('host'))).replace(/\/$/, '');
    const url = base + '/continue/' + key;
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    try {
      require('qrcode').toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0B2A45', light: '#ffffff' } }, (err, svg) => {
        if (err || !svg) return res.status(500).type('text/plain').send('qr error');
        res.type('image/svg+xml').send(svg);
      });
    } catch (e) { res.status(500).type('text/plain').send('qr error'); }
  });
  app.get('/admin/drafts/:key/remind', requireAdmin, (req, res) => {
    const key = String(req.params.key), b = KEY_RE.test(key) && drafts.all().find(d => d.key === key);
    if (!b) return res.status(404).type('text/plain').send('Unknown backup.');
    const s = b.s, m = s.meta || {}, link = remindLink(req, key);
    let buyer = ''; try { buyer = s._token ? require('./purchases').emailFor(s._token) : ''; } catch (e) {}
    const emails = [...new Set([m.copyEmail, buyer].concat((s._reminders || []).map(x => x.to)).filter(e => EMAIL_RE.test(String(e || ''))))];
    const name = m.inspectorName || '', text = remindText(s, name, link);
    const sent = (s._reminders || []).slice().reverse().map(x => '<li>' + esc(whenTxt(x.at)) + ' · ' + esc(x.via) + (x.to ? ' to ' + esc(x.to) : '') + '</li>').join('');
    const msg = { sent: '✓ Reminder emailed.', noemail: 'Enter a valid email address.', off: 'Email isn’t switched on (RESEND_API_KEY isn’t set). Use WhatsApp, a text or Copy instead.', fail: 'The email didn’t go: ' + clip(req.query.e, 200) }[req.query.m] || '';
    res.type('html').send(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Remind to finish</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:620px;margin:0 auto;padding:24px 16px;line-height:1.5;color:#16232E;background:#F5F7FA}h1{font-size:21px;margin:0 0 4px}.card{background:#fff;border:1px solid #E3E7EC;border-radius:12px;padding:16px;margin:14px 0}label{display:block;font-weight:600;font-size:14px;margin:10px 0 4px}input,textarea{width:100%;box-sizing:border-box;font:inherit;padding:10px;border:1px solid #CDD3DA;border-radius:8px}textarea{min-height:150px}.btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.btn{display:inline-block;background:#0B2A45;color:#fff;border:0;border-radius:999px;padding:10px 16px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}.btn.alt{background:#fff;color:#0B2A45;border:1px solid #0B2A45}.chip{background:#EEF2F6;border:0;border-radius:999px;padding:4px 10px;margin:4px 4px 0 0;font:inherit;font-size:13px;cursor:pointer}.note{padding:10px 12px;border-radius:8px;background:#E8F5EE;margin:10px 0}.sub{color:#5B6670;font-size:13px}code{word-break:break-all}</style></head><body>
<p><a href="/admin#drafts">← Reports in progress</a></p>
<h1>🔔 Remind them to finish</h1><div class="sub">${esc([m.inspectionType, m.address || 'No address yet', name ? 'by ' + name : '', s._device].filter(Boolean).join(' · '))} · last saved ${esc(whenTxt(s._savedAt || Date.now()))}</div>
${msg ? `<div class="note">${esc(msg)}</div>` : ''}
<div class="card"><form method="post" action="/admin/drafts/${key}/remind">
<label for="to">Their email</label><input id="to" name="to" type="email" value="${esc(emails[0] || '')}" placeholder="name@example.com" required>
${emails.length > 1 ? '<div>' + emails.map(e => `<button type="button" class="chip" onclick="document.getElementById('to').value=this.textContent">${esc(e)}</button>`).join('') + '</div>' : ''}
<label for="msg">Message</label><textarea id="msg" name="msg">${esc(text)}</textarea>
<div class="sub">The link opens their report where they left off, on any phone or computer, with everything done so far.</div>
<div class="btns"><button class="btn">✉ Send the email</button>
<a class="btn alt" id="wa" href="https://wa.me/?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">💬 WhatsApp</a>
<a class="btn alt" id="sms" href="sms:?&body=${encodeURIComponent(text)}">📱 Text message</a>
<button type="button" class="btn alt" id="cp">📋 Copy</button></div></form></div>
<div class="card"><strong>Their link</strong><div><code>${esc(link)}</code></div>${sent ? '<div style="margin-top:10px"><strong>Reminders so far</strong><ul class="sub">' + sent + '</ul></div>' : ''}${s._remindOpened ? '<div class="sub">👁 Last opened from a reminder: ' + esc(whenTxt(s._remindOpened)) + '</div>' : ''}</div>
<script>(function(){var t=document.getElementById('msg');function upd(){var v=encodeURIComponent(t.value);document.getElementById('wa').href='https://wa.me/?text='+v;document.getElementById('sms').href='sms:?&body='+v;}t.addEventListener('input',upd);
function rec(via){try{fetch('/admin/drafts/${key}/remind',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'record='+via});}catch(e){}}
document.getElementById('wa').addEventListener('click',function(){rec('WhatsApp')});document.getElementById('sms').addEventListener('click',function(){rec('Text message')});
document.getElementById('cp').addEventListener('click',function(){var b=this;(navigator.clipboard?navigator.clipboard.writeText(t.value):Promise.reject()).then(function(){b.textContent='✓ Copied';rec('Copied');},function(){t.select();});});})();</script>
</body></html>`);
  });
  app.post('/admin/drafts/:key/remind', requireAdmin, express.urlencoded({ extended: false, limit: '20kb' }), async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Send it from the admin page.');
    const key = String(req.params.key), b = KEY_RE.test(key) && drafts.all().find(d => d.key === key);
    if (!b) return res.status(404).type('text/plain').send('Unknown backup.');
    const body = req.body || {}, add = x => drafts.saveState(key, { _reminders: (b.s._reminders || []).concat([Object.assign({ at: new Date().toISOString() }, x)]).slice(-30) });
    if (body.record) { add({ via: clip(body.record, 30) }); return res.json({ ok: true }); }
    const to = String(body.to || '').trim().toLowerCase(), back = '/admin/drafts/' + key + '/remind?m=';
    if (!EMAIL_RE.test(to)) return res.redirect(303, back + 'noemail');
    if (!RESEND_API_KEY) return res.redirect(303, back + 'off');
    const m = b.s.meta || {}, link = remindLink(req, key);
    let text = String(body.msg || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 3000) || remindText(b.s, m.inspectorName, link);
    if (!text.includes(link)) text += '\n\n' + link;
    try {
      const resp = await fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', { method: 'POST', signal: AbortSignal.timeout(20000),
        headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ from: REPORT_FROM_EMAIL, to: [to], subject: 'Reminder: finish your ' + String(m.inspectionType || 'check-in').toLowerCase() + ' report' + (m.address ? ' for ' + clip(m.address, 120) : ''), text }, REPORT_TO_EMAIL ? { reply_to: REPORT_TO_EMAIL } : {})) });
      if (!resp.ok) { const t = (await resp.text().catch(() => '')).slice(0, 300); let e = ''; try { e = JSON.parse(t).message; } catch (x) {} console.error('reminder email failed: HTTP ' + resp.status, t); return res.redirect(303, back + 'fail&e=' + encodeURIComponent(e || 'HTTP ' + resp.status)); }
    } catch (e) { return res.redirect(303, back + 'fail&e=' + encodeURIComponent(e.message)); }
    add({ via: 'Email', to });
    console.log('reminder to finish emailed: ' + key + ' → ' + to);
    res.redirect(303, back + 'sent');
  });

  // Recover near-sales automatically (the owner: get more sales): someone who started a report but drifted off without
  // finishing gets a friendly "pick up where you left off" email with their /continue/<key> link, at most twice (about a
  // day and a few days after starting), and only once they've been quiet a while so we don't nag someone mid-report.
  // Needs Resend; owner's own drafts, signed/edited ones and any the owner already reminded by hand are left alone.
  const FR_AFTER = 20 * 3600 * 1000, FR_QUIET = 3 * 3600 * 1000, FR_GAP = 2.5 * 86400000, FR_MAX = 2;
  let finishReminding = false;
  async function finishReminderSweep(){
    if (finishReminding || !RESEND_API_KEY || !REPORT_FROM_EMAIL || !PUBLIC_URL) return; finishReminding = true;
    try {
      const now = Date.now();
      const storedKeys = new Set(listReports().map(r => r.photoKey).filter(Boolean));   // reports already finished and stored on the server
      // A report for the same address is already in (paid or not, e.g. made from another of their backups): the other
      // starts are duplicates, not unfinished work. Seen 30 Nov 2026: a landlord who had started twice kept being told
      // to finish a report she and the tenant had already signed.
      const normAddr = a => String(a || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const storedAddr = new Set(listReports().map(r => normAddr(r.address)).filter(x => x.length > 6));
      for (const { key, s } of drafts.all()) {
        const m = s.meta || {};
        if (s.finalizedAt || s._byOwner || s.submittedId || s._serverReportId || s.unpaidId || s.editOf || s.ownerEdit) continue;
        if (typeof s.signatureDataUrl === 'string' && /^data:image\//.test(s.signatureDataUrl)) continue;   // signed → finishes by itself
        if (s.photoKey && storedKeys.has(s.photoKey)) continue;   // the report is already finished (and maybe signed) on the server — the phone's last backup sync never landed, so this backup still looks "in progress". Don't nag.
        if (!(s.rooms || []).length || !m.address) continue;                        // a real start: setup done, rooms present
        if (storedAddr.has(normAddr(m.address))) continue;                          // that property's report is already in
        if ((s._finishReminders || 0) >= FR_MAX) continue;
        if ((s._reminders || []).some(x => !/auto/i.test(x.via || ''))) continue;   // the owner already reminded by hand
        const created = Date.parse(s._createdAt || s._startAlerted || 0) || 0, saved = Date.parse(s._savedAt || 0) || 0;
        if (!created || now - created < FR_AFTER) continue;                         // give them time to come back on their own
        if (saved && now - saved < FR_QUIET) continue;                             // still working — leave them be
        const last = Date.parse(s._finishRemindedAt || 0) || 0;
        if (last && now - last < FR_GAP) continue;
        let buyer = ''; try { buyer = s._token ? require('./purchases').emailFor(s._token) : ''; } catch (e) {}
        const to = [m.copyEmail, buyer].map(e => String(e || '').trim().toLowerCase()).find(e => EMAIL_RE.test(e));
        if (!to) continue;
        const link = PUBLIC_URL.replace(/\/+$/, '') + '/continue/' + key;
        const text = remindText(s, m.inspectorName, link);
        try {
          const resp = await fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', { method: 'POST', signal: AbortSignal.timeout(20000),
            headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign({ from: REPORT_FROM_EMAIL, to: [to], subject: 'Finish your ' + String(m.inspectionType || 'check-in').toLowerCase() + ' report' + (m.address ? ' for ' + clip(m.address, 120) : ''), text }, REPORT_TO_EMAIL ? { reply_to: REPORT_TO_EMAIL } : {})) });
          if (!resp.ok) { console.error('finish reminder failed: HTTP ' + resp.status, (await resp.text().catch(() => '')).slice(0, 200)); continue; }
        } catch (e) { console.error('finish reminder failed:', e.message); continue; }
        drafts.saveState(key, { _finishReminders: (s._finishReminders || 0) + 1, _finishRemindedAt: new Date().toISOString(),
          _reminders: (s._reminders || []).concat([{ at: new Date().toISOString(), via: 'Auto email', to }]).slice(-30) });
        console.log('finish reminder emailed (automatic): ' + key + ' → ' + to + ' (reminder ' + ((s._finishReminders || 0) + 1) + ')');
      }
    } catch (e) { console.error('finish reminder sweep failed:', e.message); }
    finally { finishReminding = false; }
  }
  setTimeout(() => finishReminderSweep().catch(() => {}), 3 * 60 * 1000).unref();
  // "Your report is complete: pay to get it" (the owner: "when a report is complete, email them to say their report
  // is complete and they should make payment"). A finished report stored as not paid yet (the phone's locked copy, or
  // one made from the backup) emails the person who did it, 5 minutes after it arrives: what's in it and the link back
  // to it (/continue/<backup key>, which opens the finished report and its Pay £29.99 button; /buy when there is no
  // backup). One reminder 2 days later if still unpaid; nothing once it's paid or marked complete. Never the owner's.
  let payNudging = false;
  async function payNudgeSweep(){
    if (payNudging || !RESEND_API_KEY || !REPORT_FROM_EMAIL || !PUBLIC_URL) return; payNudging = true;
    try {
      const now = Date.now(), base = PUBLIC_URL.replace(/\/+$/, '');
      for (const r0 of listReports()) {
        if (!notPaid(r0) || r0.source === 'uploaded' || (r0.paidWith && /admin/i.test(r0.paidWith))) continue;
        const got = Date.parse(r0.receivedAt || r0.storedAt || 0) || 0;
        if (!got || now - got < 5 * 60000 || now - got > 14 * 864e5) continue;
        const sent = r0.payNudges || 0, last = Date.parse(r0.payNudgedAt || 0) || 0;
        if (sent >= 2 || (sent === 1 && now - last < 2 * 864e5)) continue;
        const b = drafts.all().find(({ s }) => isBackupOf(s, r0));
        if (b && (b.s._byOwner || b.s.ownerEdit)) continue;
        const to = [r0.copyEmail, b && (b.s.meta || {}).copyEmail].map(e => String(e || '').trim().toLowerCase()).find(e => EMAIL_RE.test(e));
        if (!to) continue;
        const type = String(r0.inspectionType || 'check-in').toLowerCase(), link = b ? base + '/continue/' + b.key : base + '/buy';
        const name = String(r0.inspectorName || r0.signedBy || '').trim().split(' ')[0];
        const text = [name ? 'Hi ' + name + ',' : 'Hi,', '',
          sent ? 'A reminder: your ' + type + ' report for ' + (r0.address || 'the property') + ' is finished and waiting for you.' : 'Good news: your ' + type + ' report for ' + (r0.address || 'the property') + ' is complete.',
          (r0.rooms ? r0.rooms + ' rooms and ' + r0.photos + ' photos, every one dated and time-stamped' : 'Every photo is dated and time-stamped') + (r0.signedBy ? ', signed by ' + r0.signedBy : '') + '.', '',
          'To download the PDF, get it emailed to you and send it to the other party to check and sign, pay £29.99 (one payment, no subscription):', link, '',
          b ? 'Tap the link and choose Pay £29.99. Your report is saved and opens where you left it.' : 'Open DIY Inventory on the phone you did the report on and choose Pay £29.99 on the finished report (or pay at the link above in that same browser).', '',
          'Questions? Just reply to this email.', '', 'DIY Inventory'].join('\n');
        try {
          const resp = await fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', { method: 'POST', signal: AbortSignal.timeout(20000),
            headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign({ from: REPORT_FROM_EMAIL, to: [to], subject: (sent ? 'Reminder: y' : 'Y') + 'our ' + type + ' report is complete: ' + clip(r0.address || 'your property', 100), text }, REPORT_TO_EMAIL ? { reply_to: REPORT_TO_EMAIL } : {})) });
          if (!resp.ok) { console.error('payment email failed: HTTP ' + resp.status, (await resp.text().catch(() => '')).slice(0, 200)); continue; }
        } catch (e) { console.error('payment email failed:', e.message); continue; }
        const r = readMeta(r0.id); if (!r) continue;
        r.payNudges = sent + 1; r.payNudgedAt = new Date().toISOString(); r.payNudgeTo = to;
        fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(r, null, 2));
        console.log('payment email ' + r.payNudges + ' sent: ' + r.id + ' → ' + to);
      }
    } catch (e) { console.error('payment email sweep failed:', e.message); }
    finally { payNudging = false; }
  }
  setTimeout(() => payNudgeSweep().catch(() => {}), +process.env.PAY_NUDGE_DELAY_MS || 4 * 60 * 1000).unref();   // the env var is for tests
  setInterval(() => payNudgeSweep().catch(() => {}), 10 * 60 * 1000).unref();
  setInterval(() => finishReminderSweep().catch(() => {}), 3 * 3600 * 1000).unref();

  // A finished report being edited (on the phone, or by the owner from /admin) is kept up to date by itself: about a
  // minute after the last change reaches its online backup (and once its photos are there), the stored report is
  // rebuilt from the backup with the app's own design and replaced in place: same id, link, payment and copies.
  // Finishing the edit on the phone still sends the phone's own PDF, which replaces this one.
  let liveBusy = false;
  async function liveEditSweep(){
    if (liveBusy) return; liveBusy = true;
    try {
      for (const { key, s } of drafts.all()) {
        if (!s.editOf || !s._savedAt || s._liveBuiltAt === s._savedAt) continue;
        const idle = Date.now() - new Date(s._savedAt).getTime();
        if (idle < 45000) continue;
        if (drafts.missingPhotos(key, s) && idle < 10 * 60000) continue;
        const r = listReports().find(x => isBackupOf(s, x));
        if (!r || r.source === 'uploaded') { drafts.saveState(key, { _liveBuiltAt: s._savedAt }); continue; }
        try {
          const s2 = Object.assign({}, s, { finalizedAt: s.editOf, declarationAccepted: true, photoKey: r.photoKey || s.photoKey });
          const { pdf, photos, photoFile } = await drafts.buildFor(key, s2);
          fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.pdf'), pdf);
          // The photo links follow the new numbering: the old full-size copies go, the backup's are put in their place.
          const dir = photoDir(r.id);
          try { fs.readdirSync(dir).forEach(f => { if (/^\d+\.jpg$/.test(f)) fs.unlinkSync(path.join(dir, f)); }); fs.writeFileSync(path.join(dir, 'index.json'), '{}'); } catch (e) {}
          attachBackupPhotos(r.id, s2.photoKey, photos, photoFile);
          const now = readMeta(r.id), m = s.meta || {}, pr = s.property || {};
          let n = 0; (s.rooms || []).forEach(x => { (x.items || []).forEach(i => { n += (i.photos || []).length; }); n += (x.extraPhotos || []).length; }); n += ((pr.exterior || {}).photos || []).length;
          Object.assign(now, { size: pdf.length, rooms: (s.rooms || []).length, photos: n, editedAt: new Date().toISOString(), edits: (now.edits || 0) + (now.liveEditOf === s._createdAt + s.editOf ? 0 : 1), liveEditOf: s._createdAt + s.editOf });
          ['address', 'inspectionType', 'inspectorName', 'signedBy'].forEach(k => { if (m[k]) now[k] = clip(m[k], 300); });
          if (now.tenantSignedAt) now.editedAfterSigning = true;
          fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(now, null, 2));
          drafts.saveState(key, { _liveBuiltAt: s._savedAt });
          console.log('report updated from its edit: ' + r.id + ' (' + now.rooms + ' rooms, ' + n + ' photos)');
        } catch (e) { console.error('report edit update failed: ' + r.id + ': ' + e.message); drafts.saveState(key, { _liveBuiltAt: s._savedAt }); }
      }
    } finally { liveBusy = false; }
  }
  setInterval(() => liveEditSweep().catch(() => {}), 30000).unref();

  // Photos turned upright in a backup (automatically or with ↺ ↻ on /admin; drafts.js orientSweep) put right in the
  // stored report too (the owner: "rebuild the reports that had sideways photos"): two minutes after the last turn,
  // the report made from that backup is rebuilt with the app's own design and replaced in place (same id, link,
  // payment and copies), its full-size photos replaced. A signed copy stays the version that was signed.
  let uprightBusy = false; const uprightWaitLogged = new Set();
  async function uprightSweep(){
    if (uprightBusy) return; uprightBusy = true;
    try {
      for (const { key, s, om } of drafts.turnedSince()) {
        const turnedAt = om['#turnedAt'];
        if (Date.now() - Date.parse(turnedAt) < 2 * 60000) continue;
        if (s.editOf) continue;   // an edit in progress rebuilds it itself (liveEditSweep)
        const r = (s.finalizedAt || s._serverReportId) ? listReports().find(x => isBackupOf(s, x)) : null;
        // Not stored yet: wait for it (the phone's own PDF still has the photos as taken), for 30 days at most.
        if (!r) {
          if (!uprightWaitLogged.has(key)) { uprightWaitLogged.add(key); console.log('photos turned upright in backup ' + key + ' (' + ((s.meta || {}).address || '') + '): no stored report yet, it will be rebuilt when one arrives'); }
          if (Date.now() - Date.parse(s._savedAt || turnedAt) > 30 * 864e5) drafts.markUprightBuilt(key, turnedAt); continue;
        }
        if (r.source === 'uploaded') { drafts.markUprightBuilt(key, turnedAt); continue; }
        try {
          const s2 = Object.assign({}, s, { declarationAccepted: true, photoKey: r.photoKey || s.photoKey, finalizedAt: s.finalizedAt || r.finalizedAt });
          const { pdf, photos, photoFile } = await drafts.buildFor(key, s2);
          fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.pdf'), pdf);
          const dir = photoDir(r.id);
          try { fs.readdirSync(dir).forEach(f => { if (/^\d+\.jpg$/.test(f)) fs.unlinkSync(path.join(dir, f)); }); fs.writeFileSync(path.join(dir, 'index.json'), '{}'); } catch (e) {}
          attachBackupPhotos(r.id, s2.photoKey, photos, photoFile);
          const now = readMeta(r.id); now.size = pdf.length; now.uprightRebuiltAt = new Date().toISOString();
          fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(now, null, 2));
          console.log('report rebuilt with its photos turned upright: ' + r.id + ' (' + (now.address || '') + ', ' + photos.length + ' photos)');
        } catch (e) { console.error('report not rebuilt after turning photos: ' + r.id + ': ' + e.message); }
        drafts.markUprightBuilt(key, turnedAt);
      }
    } finally { uprightBusy = false; }
  }
  // The photo-sorting bot (the owner: "make a bot check this for everyone"). The app files photos itself while a report
  // is being done (it owns that copy: anything the server changed would be overwritten by the phone's next save), so
  // the bot takes finished reports: once a backup has been finished and quiet for 30 minutes, the photos the app never
  // checked are shown to the AI with each room's checklist (sort-ai.js, 8 at a time), the ones it is sure are filed
  // under the wrong item are moved in the backup, and the stored report is rebuilt in place with the app's own design
  // (same id, link and payment; a tenant's signed copy stays the version they signed). The moves are listed on /admin
  // with Undo. Each backup is checked once (_aiSortAt); an API error pauses the bot for 10 minutes.
  const sortAi = require('./sort-ai');
  async function rebuildStored(r, key, s){
    const s2 = Object.assign({}, s, { declarationAccepted: true, photoKey: r.photoKey || s.photoKey, finalizedAt: s.finalizedAt || r.finalizedAt });
    const { pdf, photos, photoFile } = await drafts.buildFor(key, s2);
    fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.pdf'), pdf);
    const dir = photoDir(r.id);
    try { fs.readdirSync(dir).forEach(f => { if (/^\d+\.jpg$/.test(f)) fs.unlinkSync(path.join(dir, f)); }); fs.writeFileSync(path.join(dir, 'index.json'), '{}'); } catch (e) {}
    attachBackupPhotos(r.id, s2.photoKey, photos, photoFile);
    return pdf.length;
  }
  let sortBotBusy = false, sortBotPause = 0;
  async function aiSortSweep(){
    if (sortBotBusy || !sortAi.enabled() || Date.now() < sortBotPause) return; sortBotBusy = true;
    let done = 0;
    try {
      for (const { key, s } of drafts.all()) {
        if (done >= 2) break;
        if (s._aiSortAt || !s.finalizedAt || s.editOf || s.ownerEdit || s._byOwner) continue;
        const saved = Date.parse(s._savedAt || 0) || 0;
        if (!saved || Date.now() - saved < 30 * 60000 || Date.now() - saved > 30 * 864e5) continue;
        const r = listReports().find(x => isBackupOf(s, x));
        if (!r || r.source === 'uploaded') continue;
        done++;
        const rooms = JSON.parse(JSON.stringify(s.rooms || [])), before = JSON.parse(JSON.stringify(s.rooms || [])), moves = [];
        try {
          for (const room of rooms) {
            const todo = sortAi.unchecked(room); if (!todo.length) continue;
            const labels = (room.items || []).filter(i => !i.notApplicable).map(i => i.label), answers = [];
            for (let k = 0; k < todo.length; k += 8) {
              const batch = todo.slice(k, k + 8).map(x => ({ x, f: drafts.photoFileOf(key, x.id) })).filter(y => y.f && fs.existsSync(y.f));
              if (!batch.length) continue;
              const ans = await sortAi.itemsFor(room.name, labels, batch.map(y => fs.readFileSync(y.f)));
              batch.forEach((y, n) => { if (ans[n]) answers.push({ id: y.x.id, item: ans[n].item, confidence: ans[n].confidence }); });
            }
            moves.push(...sortAi.applyMoves(room, answers));   // the whole room at once, so the "too many moves" check sees all of it
          }
        } catch (e) { console.error('photo sorting bot: AI error, pausing 10 minutes:', e.message); sortBotPause = Date.now() + 10 * 60000; break; }
        drafts.saveState(key, Object.assign({ rooms, _aiSortAt: new Date().toISOString(), _aiSorted: moves }, moves.length ? { _aiSortBefore: before } : {}));
        if (!moves.length) continue;
        try {
          const size = await rebuildStored(r, key, Object.assign({}, s, { rooms }));
          const m = readMeta(r.id); m.size = size; m.aiSorted = moves; m.aiSortedAt = new Date().toISOString(); delete m.aiSortUndoneAt;
          fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(m, null, 2));
          console.log('photo sorting bot: ' + moves.length + ' photo(s) re-filed and report rebuilt: ' + r.id + ' (' + (m.address || '') + ')');
          try { notifyOwner({ title: '✨ AI re-filed ' + moves.length + ' photo' + (moves.length === 1 ? '' : 's') + ' in ' + (m.address || 'a report'), message: moves.slice(0, 6).map(x => x.room + ': ' + x.from + ' → ' + x.to).join('\n') + '\nCheck or undo on /admin → Reports.', tags: 'sparkles' }); } catch (e) {}
        } catch (e) { console.error('photo sorting bot: report not rebuilt ' + r.id + ': ' + e.message); }
      }
    } finally { sortBotBusy = false; }
  }
  setTimeout(() => aiSortSweep().catch(() => {}), +process.env.SORT_BOT_DELAY_MS || 6 * 60000).unref();   // the env var is for tests
  setInterval(() => aiSortSweep().catch(() => {}), 10 * 60000).unref();
  // Undo the bot's moves on one report: the rooms as they were, the report rebuilt again; the photos stay checked.
  app.post('/admin/reports/:id/ai-sort-undo', requireAdmin, async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Undo it from the reports page.');
    const id = String(req.params.id), r = ID_RE.test(id) && readMeta(id);
    if (!r) return res.status(404).type('text/plain').send('Report not found.');
    const b = drafts.all().find(({ s }) => isBackupOf(s, r));
    if (!b || !Array.isArray(b.s._aiSortBefore)) return res.status(409).type('text/plain').send('There is nothing to undo for this report.');
    const rooms = b.s._aiSortBefore;
    rooms.forEach(rm => { (rm.items || []).forEach(i => (i.photos || []).forEach(p => { p.sortChecked = true; })); (rm.extraPhotos || []).forEach(p => { p.sortChecked = true; }); });
    try {
      const size = await rebuildStored(r, b.key, Object.assign({}, b.s, { rooms }));
      drafts.saveState(b.key, { rooms, _aiSortBefore: null, _aiSortUndoneAt: new Date().toISOString() });
      const m = readMeta(id); m.size = size; m.aiSortUndoneAt = new Date().toISOString(); m.aiSortedUndone = m.aiSorted; delete m.aiSorted;
      fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(m, null, 2));
      console.log('photo sorting bot: undone by the owner on ' + id);
    } catch (e) { return res.status(500).type('text/plain').send('The report couldn’t be rebuilt: ' + e.message); }
    res.redirect(303, '/admin#reports');
  });

  setTimeout(() => uprightSweep().catch(() => {}), 3 * 60000).unref();
  setInterval(() => uprightSweep().catch(() => {}), 60000).unref();

  // Full-size photos the phone never sent (the tenant left the page straight after finishing: 37 Galsworthy Avenue,
  // 16 Nov 2026, every /p/ link said "isn't available"). The online backup holds every photo, so after 10 minutes
  // the server numbers them exactly as the phone's PDF did (the app's own builder, run on the backup) and puts in the
  // ones missing. The phone's PDF itself is left as it is.
  let fillBusy = false; const fillSeen = new Set();
  async function photoFillSweep(){
    if (fillBusy) return; fillBusy = true;
    try {
      const since = Date.now() - 14 * 864e5;
      for (const r of listReports()) {
        if (!r.photos || (r.photoFillAt && (r.photoFillV === 3 || !/no backup|no photo key/.test(r.photoFill || ''))) || r.source === 'uploaded') {
          if (Date.now() - Date.parse(r.receivedAt || 0) < 3 * 864e5 && !fillSeen.has(r.id)) { fillSeen.add(r.id); console.log('photo fill: skipped ' + r.id + ' (photos ' + r.photos + ', unpaid ' + notPaid(r) + ', done ' + (r.photoFill || '—') + ', source ' + r.source + ')'); }
          continue;
        }
        const at = Date.parse(r.receivedAt || r.storedAt || r.createdAt || 0) || 0;
        if (at && (at < since || Date.now() - at < 10 * 60000)) continue;
        let have = 0; try { have = fs.readdirSync(photoDir(r.id)).filter(f => /^\d+\.jpg$/.test(f)).length; } catch (e) {}
        if (have >= r.photos) continue;
        const all = drafts.all();
        let b = all.filter(({ s }) => isBackupOf(s, r)).sort((x, y) => String(y.s._savedAt || '').localeCompare(String(x.s._savedAt || '')))[0];
        // Wider match: the same reference (or address and finish time) as the stored report.
        if (!b) b = all.filter(({ s }) => (s.meta || {}).ref && (s.meta || {}).ref === r.ref && (s.finalizedAt || s.editOf)).sort((x, y) => String(y.s._savedAt || '').localeCompare(String(x.s._savedAt || '')))[0];
        const meta = readMeta(r.id); if (!meta) continue;
        console.log('photo fill: ' + r.id + ' has ' + have + ' of ' + r.photos + ' photos; backup ' + (b ? b.key : 'not found') + ' (ref ' + (r.ref || '—') + ', key ' + String(r.photoKey).slice(0, 8) + ')');
        if (!b) { meta.photoFillAt = new Date().toISOString(); meta.photoFill = 'no backup'; meta.photoFillV = 2; fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(meta, null, 2)); continue; }
        if (drafts.missingPhotos(b.key, b.s) && Date.now() - at < 60 * 60000) continue;   // photos still arriving
        try {
          let useKey = r.photoKey || b.s.photoKey;
          // Neither recorded the key (seen 16 Nov: 37 Galsworthy Avenue): the phone's PDF itself links every photo to /p/<key>/<n>, so read it from there.
          if (!useKey) { try { const m = /\/p\/([a-f0-9]{32})\//.exec(fs.readFileSync(path.join(REPORTS_DIR, r.id + '.pdf')).toString('latin1')); if (m) useKey = m[1]; } catch (e) {} }
          if (!useKey) throw new Error('no photo key on the report or its backup');
          if (!r.photoKey) { const m0 = readMeta(r.id); m0.photoKey = useKey; m0.photoFillV = 3; fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(m0, null, 2)); keyToId.set(useKey, r.id); console.log('photo fill: ' + r.id + ' photo key taken from its PDF'); }
          const s2 = Object.assign({}, b.s, { photoKey: useKey, declarationAccepted: true });
          const built = await drafts.buildFor(b.key, s2);
          const dir = photoDir(r.id); fs.mkdirSync(dir, { recursive: true });
          const missing = (built.photos || []).filter(ph => !fs.existsSync(path.join(dir, ph.n + '.jpg')));
          attachBackupPhotos(r.id, useKey, missing, built.photoFile);
          if (built.data && !fs.existsSync(path.join(dir, 'data.json'))) fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(built.data));
          const now = readMeta(r.id); now.photoFillAt = new Date().toISOString(); now.photoFill = missing.length + ' photos from the backup';
          fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(now, null, 2));
          console.log('full-size photos filled in from the backup: ' + r.id + ' (' + missing.length + ' of ' + r.photos + ')');
        } catch (e) { console.error('photos not filled in from the backup: ' + r.id + ': ' + e.message); meta.photoFillAt = new Date().toISOString(); meta.photoFill = 'failed: ' + e.message.slice(0, 120); fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(meta, null, 2)); }
      }
    } finally { fillBusy = false; }
  }
  setTimeout(() => photoFillSweep().catch(() => {}), 2 * 60000).unref();
  setInterval(() => photoFillSweep().catch(() => {}), 5 * 60000).unref();

  // The tenant sign-off page needs the report's room-by-room data (data.json). A report can finish and its PDF and
  // photos arrive, but the final data upload never land (the page was closed straight after finishing) — then /sign/<key>
  // says "Report not found" even though it is paid. photoFillSweep only fills data when photos are also missing, so a paid
  // report with all its photos but no data would never get it. This fills just the data from the online backup, so the
  // tenant can sign. Once data.json exists the report is signable and the Sign-off link buttons appear.
  let dataBusy = false; const dataSeen = new Set();
  async function dataFillSweep(){
    if (dataBusy) return; dataBusy = true;
    try {
      for (const r of listReports()) {
        if (notPaid(r) || !r.photoKey || r.source === 'uploaded' || r.tenantSignedAt) continue;
        if (fs.existsSync(path.join(photoDir(r.id), 'data.json'))) continue;       // already signable
        if (/no data in backup/.test(r.dataFill || '')) continue;                  // the backup genuinely has no data
        const at = Date.parse(r.receivedAt || r.storedAt || r.createdAt || 0) || 0;
        if (at && Date.now() - at < 5 * 60000) continue;                           // give the phone time to send the data itself
        const meta = readMeta(r.id); if (!meta) continue;
        const all = drafts.all();
        let b = all.filter(({ s }) => isBackupOf(s, r)).sort((x, y) => String(y.s._savedAt || '').localeCompare(String(x.s._savedAt || '')))[0];
        if (!b) b = all.filter(({ s }) => (s.meta || {}).ref && (s.meta || {}).ref === r.ref && (s.finalizedAt || s.editOf)).sort((x, y) => String(y.s._savedAt || '').localeCompare(String(x.s._savedAt || '')))[0];
        if (!b) {
          if (!dataSeen.has(r.id)) { dataSeen.add(r.id); console.log('sign-off data: no backup for ' + r.id + ' (ref ' + (r.ref || '—') + ', key ' + String(r.photoKey).slice(0, 8) + ')'); }
          continue;   // the backup may still turn up, so try again next time
        }
        try {
          const s2 = Object.assign({}, b.s, { photoKey: r.photoKey, declarationAccepted: true });
          const built = await drafts.buildFor(b.key, s2);
          const now = readMeta(r.id); now.dataFillAt = new Date().toISOString();
          if (built && built.data) {
            fs.mkdirSync(photoDir(r.id), { recursive: true });
            fs.writeFileSync(path.join(photoDir(r.id), 'data.json'), JSON.stringify(built.data));
            now.dataFill = 'filled';
            console.log('sign-off data filled from the backup: ' + r.id + ' (ref ' + (r.ref || '—') + ') — the tenant can sign now');
          } else { now.dataFill = 'no data in backup'; }
          fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(now, null, 2));
        } catch (e) {
          console.error('sign-off data not filled for ' + r.id + ': ' + e.message);
        }
      }
    } finally { dataBusy = false; }
  }
  setTimeout(() => dataFillSweep().catch(() => {}), 45000).unref();
  setInterval(() => dataFillSweep().catch(() => {}), 5 * 60000).unref();

  // Every email we hold for a report (the person who did it first): the admin Email form and the automatic copies.
  // Every email sent about a report, newest first, with when: the copies after payment, links sent from here, and the owner's own copy.
  const whenTxt = t => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  function sentLog(r){
    const L = [];
    Object.entries(r.copies || {}).forEach(([to, at]) => L.push({ to, at, what: 'copy after payment' }));
    (r.linkEmails || []).forEach(x => L.push({ to: x.to, at: x.at, what: 'link sent from admin' }));
    if (r.emailedAt) L.push({ to: REPORT_TO_EMAIL || 'you', at: r.emailedAt, what: 'your copy' });
    if (!L.length) return '';
    L.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const line = x => '<li><b>' + esc(whenTxt(x.at)) + '</b> ' + esc(x.to) + ' <span class="what">' + esc(x.what) + '</span></li>';
    return ` <details class="sub sentlog"><summary>✉ Emailed ${L.length === 1 ? 'once' : L.length + ' times'} · last ${esc(whenTxt(L[0].at))}</summary><ul>${L.map(line).join('')}</ul></details>`;
  }
  // A landlord account's inventory reports (landlords.js; the owner: "if a landlord creates a landlord account, match it to the
  // inventory and always give them access"): every paid report linked to the account's (verified) email, plus every paid report
  // at one of the account's properties: same postcode, the same door/flat numbers and a street or building word in common.
  shared.reportsForLandlord = (email, props, accName) => {
    email = String(email || '').trim().toLowerCase();
    // A purchase or report email typed with one letter wrong (danuel.c.bell@ for daniel.c.bell@) still counts when the
    // domain is the same and the name on it agrees with the account's name (the surname at least).
    const lev1 = (a, b) => { if (a === b) return true; if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 5) return false;
      let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i)
        || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)); };
    const nw = t => String(t || '').toLowerCase().replace(/[^a-z ]+/g, ' ').split(/\s+/).filter(w => w.length >= 2 && !/^(mr|mrs|ms|miss|dr)$/.test(w));
    const accW = nw(accName), accSur = accW[accW.length - 1] || '';
    const [eLocal, eDom] = email.split('@');
    const nearEmail = (k, r) => { const [l, d] = String(k.e || '').split('@'); if (!eDom || d !== eDom || l === eLocal || !lev1(l, eLocal)) return false;
      const names = nw((k.name || '') + ' ' + (r.signedBy || r.inspectorName || '')); return !!accSur && names.includes(accSur); };
    const pcOf = t => { const m = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/.exec(String(t || '').toUpperCase()); return m ? m[1] + m[2] : ''; };
    const nums = t => (String(t || '').toUpperCase().match(/\b\d+[A-Z]?\b/g) || []);
    const STOP = /^(ROAD|STREET|AVENUE|LANE|CLOSE|DRIVE|COURT|HOUSE|PLACE|WAY|FLAT|APARTMENT|LONDON|THE|AND)$/;
    const words = t => (String(t || '').toUpperCase().match(/[A-Z]{4,}/g) || []).filter(w => !STOP.test(w));
    const wanted = (props || []).map(p => { const a = p.address || {}; const pc = pcOf(a.postcode); if (!pc) return null;
      const line = [a.houseNo, a.building, a.road].filter(Boolean).join(' '); return { id: p.id, pc, nums: nums([a.houseNo, a.building].join(' ')), words: words([a.building, a.road].join(' ')) }; }).filter(Boolean);
    const out = [];
    for (const r of listReports()) {
      if (notPaid(r) || r.source === 'uploaded' && !r.address) continue;
      let why = '', propId = '';
      if (EMAIL_RE.test(email)) { const ks = emailsForReport(r); if (ks.some(k => k.e === email)) why = 'email'; else if (ks.some(k => nearEmail(k, r))) why = 'email'; }
      const ra = String(r.address || ''), rpc = pcOf(ra);
      if (rpc) { const before = ra.toUpperCase().split(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/)[0], rn = nums(before), rw = new Set(words(before));
        const hit = wanted.find(w => w.pc === rpc && w.nums.length && w.nums.every(n => rn.includes(n)) && (!w.words.length || w.words.some(x => rw.has(x))));
        if (hit) { propId = hit.id; why = why ? why + '+property' : 'property'; } }
      if (!why) continue;
      if (!r.photoKey) { r.photoKey = crypto.randomBytes(16).toString('hex'); keyToId.set(r.photoKey, r.id); try { fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(r, null, 2)); } catch (e) {} }
      out.push({ id: r.id, address: r.address || '', type: r.inspectionType || 'Report', at: r.finalizedAt || r.receivedAt, key: r.photoKey, why, propId,
        doneBy: r.signedBy || r.inspectorName || '', tenantSigned: r.tenantSignedAt ? (r.tenantSignedBy || 'yes') : '' });
    }
    return out.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 300);
  };
  // "Get my report by email" (/my-report): every paid report this address is linked to (did it, paid for it, agent, copies).
  shared.reportsForEmail = email => { email = String(email || '').trim().toLowerCase(); if (!EMAIL_RE.test(email)) return [];
    return listReports().filter(r => !notPaid(r) && r.source !== 'uploaded' && emailsForReport(r).some(k => k.e === email)).slice(0, 20).map(r => {
      if (!r.photoKey) { r.photoKey = crypto.randomBytes(16).toString('hex'); keyToId.set(r.photoKey, r.id); try { fs.writeFileSync(path.join(REPORTS_DIR, r.id + '.json'), JSON.stringify(r, null, 2)); } catch (e) {} }
      return { id: r.id, address: r.address || '', type: r.inspectionType || 'Report', at: r.finalizedAt || r.receivedAt, key: r.photoKey }; }); };
  let efCache = null;
  function emailsForReport(r){
      if (!efCache || Date.now() - efCache.at > 30000) {
        const m = new Map(); try { drafts.all().forEach(({ s }) => { if (s._serverReportId) m.set('id:' + s._serverReportId, s); if (s.submittedId) m.set('id:' + s.submittedId, s); if (s.finalizedAt || s.editOf) m.set('k:' + backupKey(Object.assign({}, s, { finalizedAt: s.finalizedAt || s.editOf })), s); }); } catch (e) {}
        let b = []; try { b = require('./purchases').paidWithEmail(); } catch (e) {}
        efCache = { at: Date.now(), bk: m, agents: readAgents(), buys: b };
      }
      const bk = efCache.bk, agentsAll = efCache.agents, buys = efCache.buys;
      const norm = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const emailsFor = r => {
        const out = [], add = (e, who, name) => { e = String(e || '').trim().toLowerCase(); if (EMAIL_RE.test(e) && !out.some(x => x.e === e)) out.push({ e, who, name: name || '' }); };
        const s = bk.get('id:' + r.id) || bk.get('k:' + r.key) || null, doer = r.signedBy || r.inspectorName || '';
        add(r.copyEmail, 'did the report', doer); if (s) add((s.meta || {}).copyEmail, 'did the report', doer);
        let buyer = ''; try { buyer = s && s._token ? require('./purchases').emailFor(s._token) : ''; } catch (e) {}
        add(buyer, 'paid for it');
        // A purchase that names this report's person, or was used for this address, even if the report was never linked to it.
        const dn = norm(doer), ad = norm(r.address);
        const sameName = (a, b) => { if (!a || !b) return false; if (a === b) return true; const A = a.split(' '), B = b.split(' '), [x, y] = A.length <= B.length ? [A, B] : [B, A]; return x.length >= 2 && x.every(w => y.includes(w)); };
        buys.forEach(b => { const bn = norm(b.name), bu = norm(b.usedFor); if (sameName(bn, dn) || (bu && ad && (bu === ad || bu.includes(ad) || ad.includes(bu))) || (s && s._token && s._token === b.token)) add(b.email, 'paid for it', b.name); });
        { const pw = String(r.paidWith || ''), m = / by ([^,()]+?),\s*([^\s,()<>]+@[^\s,()<>]+\.[a-z]{2,})/i.exec(pw); if (m) add(m[2], 'paid for it', m[1].trim()); (pw.match(/[^\s,()<>]+@[^\s,()<>]+\.[a-z]{2,}/gi) || []).forEach(e => add(e, 'paid for it')); }
        const ag = r.agentId && agentsAll.find(a => a.id === r.agentId); if (ag) add(ag.email, 'agent link: ' + ag.name, ag.name);
        Object.keys(r.copies || {}).forEach(e => add(e, 'sent a copy'));
        (r.linkEmails || []).forEach(x => add(x.to, 'emailed before', x.name));
        return out;
      };
    return emailsFor(r);
  }
  knownTargets = r => emailsForReport(r);
  // Once a report is paid for, the link goes to the person who did it and whoever paid, by itself: checked every
  // 30 minutes for paid reports of the last 30 days, so one that couldn't be sent before (e.g. while the email domain
  // wasn't verified) still goes. Each address once (r.copies, with the time).
  let copySweeping = false;
  async function copySweep(){
    if (copySweeping || !RESEND_API_KEY) return; copySweeping = true;
    try {
      for (const r of listReports()) {
        if (r.unpaid && !r.paidAt) continue;
        if (r.source === 'uploaded' || r.source === 'copy') continue;
        if (Date.now() - new Date(r.paidAt || r.receivedAt || 0).getTime() > 30 * 86400000) continue;
        let want = emailsForReport(r).filter(k => /did the report|paid for it/.test(k.who) && !(r.copies || {})[k.e]);
        if (!want.length) { try { want = require('./landlords').accountsForReport(r, emailsForReport(r).map(k => k.e)).filter(a => !(r.copies || {})[a.email]); } catch (e) {} }
        if (!want.length) continue;
        if (!r.photoKey) { r.photoKey = crypto.randomBytes(16).toString('hex'); keyToId.set(r.photoKey, r.id); }
        await deliverCopies(r, '').catch(e => console.error('automatic copy failed:', e.message));
      }
    } finally { copySweeping = false; }
  }
  setTimeout(() => copySweep().catch(() => {}), 90 * 1000).unref();
  setInterval(() => copySweep().catch(() => {}), 30 * 60 * 1000).unref();
  // Tenant sign-off links (/sign/<key>), in signoff.js.
  require('./signoff').mount(app, { REPORTS_DIR, photoDir, findByKey, readMeta, notPaid, logAccess: (...a) => logAccess(...a), esc, clip, clientIp, limiter, deviceName, notify: notifyOwner, PUBLIC_URL });

  // A finished report's details (rooms, items, conditions, meters, keys; photos as their numbers), so a
  // later check-out or inspection can start from it and compare. Kept beside its photos (data.json).
  app.post('/api/reports/:id/data', (req, res) => {
    if (!photoUploads(clientIp(req))) return res.status(429).json({ error: 'Too many uploads. Try again later.' });
    const id = String(req.params.id), b = req.body || {}, key = String(b.key || '');
    const r = ID_RE.test(id) && readMeta(id);
    if (!r) return res.status(404).json({ error: 'Report not found.' });
    if (!KEY_RE.test(key) || (r.photoKey && r.photoKey !== key)) return res.status(403).json({ error: 'Wrong photo key.' });
    const d = b.data;
    if (!d || typeof d !== 'object' || !Array.isArray(d.rooms) || d.rooms.length > 60) return res.status(400).json({ error: 'Expected the report details.' });
    const text = JSON.stringify(d);
    if (text.length > 2 * 1024 * 1024) return res.status(413).json({ error: 'The report details are too large.' });
    fs.mkdirSync(photoDir(id), { recursive: true });
    fs.writeFileSync(path.join(photoDir(id), 'data.json'), text);
    if (!r.photoKey){ r.photoKey = key; fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(r, null, 2)); }
    keyToId.set(key, id);
    res.json({ ok: true });
  });
  // An earlier report's details, for starting a new report from it. The random key is the access.
  app.get('/api/earlier/:key', (req, res) => {
    const key = String(req.params.key).toLowerCase();
    if (!KEY_RE.test(key)) return res.status(404).json({ error: 'That report could not be found.' });
    const id = findByKey(key);
    if (id && notPaid(readMeta(id))) return res.status(402).json({ error: 'That report hasn’t been paid for yet, so it can’t be used to start a new one.' });
    let data = null;
    try { data = id && JSON.parse(fs.readFileSync(path.join(photoDir(id), 'data.json'), 'utf8')); } catch (e) {}
    if (!data) return res.status(404).json({ error: id ? 'That report was made before reports could be reused, so it can’t be used to start a new one.' : 'That report could not be found.' });
    res.set('Cache-Control', 'no-store').json({ id, base: '/p/' + key + '/', data });
  });

  app.post('/api/reports/:id/photos', (req, res) => {
    if (!photoUploads(clientIp(req))) return res.status(429).json({ error: 'Too many uploads. Try again later.' });
    const id = String(req.params.id), b = req.body || {}, key = String(b.key || '');
    const r = ID_RE.test(id) && readMeta(id);
    if (!r) return res.status(404).json({ error: 'Report not found.' });
    if (!KEY_RE.test(key) || (r.photoKey && r.photoKey !== key)) return res.status(403).json({ error: 'Wrong photo key.' });
    const list = Array.isArray(b.photos) ? b.photos.slice(0, 12) : [];
    const dir = photoDir(id);
    fs.mkdirSync(dir, { recursive: true });
    // The first photo of an edited version: the earlier version's photos (numbered differently) are cleared first.
    const edit = /^[\w:.\-]{10,40}$/.test(String(b.edit || '')) ? String(b.edit) : '';
    if (edit) {
      let was = ''; try { was = fs.readFileSync(path.join(dir, 'edit.txt'), 'utf8'); } catch (e) {}
      if (was !== edit) {
        try { for (const f of fs.readdirSync(dir)) if (/^\d+\.jpg$/.test(f)) fs.unlinkSync(path.join(dir, f)); } catch (e) {}
        try { fs.unlinkSync(path.join(dir, 'index.json')); } catch (e) {}
        fs.writeFileSync(path.join(dir, 'edit.txt'), edit);
      }
    }
    let index = {};
    try { index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')); } catch (e) {}
    let saved = 0;
    for (const ph of list){
      const n = parseInt(ph && ph.n, 10);
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String((ph && ph.dataUrl) || ''));
      if (!(n >= 1 && n <= 5000) || !m) continue;
      const buf = Buffer.from(m[1], 'base64');
      if (buf.length < 100 || buf.length > 12 * 1024 * 1024 || buf[0] !== 0xFF || buf[1] !== 0xD8) continue;
      const file = path.join(dir, n + '.jpg');
      if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
      index[n] = { title: clip(ph.title, 200), ts: clip(ph.ts, 40) };
      saved++;
    }
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
    if (!r.photoKey){ r.photoKey = key; fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(r, null, 2)); }
    keyToId.set(key, id);
    res.json({ ok: true, saved });
  });
  // The full-size file of photo n of a report (by its key), for the AI comparison of a check-out with its check-in.
  shared.photoFile = (key, n) => { const f = photoFor({ params: { key: String(key || ''), n: String(n || '') } }); return f && f.file && fs.existsSync(f.file) ? f.file : null; };
  function photoFor(req){
    const key = String(req.params.key), n = parseInt(req.params.n, 10);
    if (!KEY_RE.test(key) || !(n >= 1 && n <= 5000)) return null;
    if (key === EXAMPLE_KEY){   // the example report on the website: its photos ship with the app
      let idx = {}; try { idx = JSON.parse(fs.readFileSync(path.join(EXAMPLE_DIR, 'index.json'), 'utf8')); } catch (e) {}
      return { id: 'example', n, file: path.join(EXAMPLE_DIR, n + '.jpg'), info: idx[n] || {}, meta: { address: idx.address } };
    }
    const id = findByKey(key);
    // Not paid yet: hidden from everyone with the link, but never from the owner signed in to /admin (the owner: "although
    // it's not paid, I should be able to go through each photo").
    if (!id || (notPaid(readMeta(id)) && !signedIn(req))) return null;
    const file = path.join(photoDir(id), n + '.jpg');
    let info = {};
    try { info = JSON.parse(fs.readFileSync(path.join(photoDir(id), 'index.json'), 'utf8'))[n] || {}; } catch (e) {}
    return { id, n, file, info, meta: readMeta(id) };
  }
  // How many photos the report has, so the viewer can step Previous/Next and stop at the ends.
  // Photos are numbered 1..N in the order drawn in the PDF; the highest numbered entry in index.json is N.
  function photoTotal(f){
    if (!f) return 0;
    try {
      const dir = f.id === 'example' ? EXAMPLE_DIR : photoDir(f.id);
      const idx = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
      let max = 0;
      for (const k of Object.keys(idx)) { const v = parseInt(k, 10); if (v >= 1 && v <= 5000 && v > max) max = v; }
      return max;
    } catch (e) { return 0; }
  }
  // The photo numbers that have actually arrived (a file on disk), sorted. Previous/Next step through
  // these, so a photo that never finished uploading is skipped over instead of dead-ending the viewer.
  function photoNums(f){
    if (!f) return [];
    try {
      const dir = f.id === 'example' ? EXAMPLE_DIR : photoDir(f.id);
      return fs.readdirSync(dir).map(x => /^(\d+)\.jpg$/.exec(x)).filter(Boolean).map(m => parseInt(m[1], 10)).filter(v => v >= 1 && v <= 5000).sort((a, b) => a - b);
    } catch (e) { return []; }
  }
  const photoHeaders = res => res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' });
  app.get('/p/:key/:n.jpg', (req, res) => {
    photoHeaders(res);
    const f = photoFor(req);
    if (!f || !fs.existsSync(f.file)) return res.status(404).type('text/plain').send('Photo not found.');
    res.set('Cache-Control', 'private, max-age=31536000, immutable');
    res.type('jpeg').sendFile(f.file);
  });
  app.get('/p/:key/:n', (req, res) => {
    photoHeaders(res);
    const f = photoFor(req);
    const ok = f && fs.existsSync(f.file);
    const when = f && f.info.ts ? new Date(f.info.ts) : null;
    const taken = when && !isNaN(when) ? when.toLocaleString('en-GB', { timeZone: 'Europe/London', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const key = String(req.params.key);
    // The report's intended photo count (the "of" number), and the photos that have actually arrived.
    const total = f ? ((f.meta && f.meta.photos) || photoTotal(f)) : 0;
    const nums = f ? photoNums(f) : [];
    const n = f ? f.n : (parseInt(req.params.n, 10) || 0);
    const base = '/p/' + esc(key) + '/';
    // Step to the nearest photo that's actually there, in either direction, so a missing one is skipped,
    // not a wall. Works whether this photo loaded or not, as long as the report (paid) was found.
    const prevN = nums.filter(x => x < n).pop();
    const nextN = nums.filter(x => x > n)[0];
    const hasPrev = prevN != null, hasNext = nextN != null;
    const prevUrl = base + prevN, nextUrl = base + nextN;
    // Previous/Next so you can step straight through every photo (links, plus arrow keys and swipe).
    const nav = (hasPrev || hasNext) ? `<nav class="pv">
  <a class="prev${hasPrev ? '' : ' disabled'}"${hasPrev ? ` href="${prevUrl}"` : ' aria-disabled="true"'} rel="prev">‹ Previous</a>
  <span class="count">${total ? n + ' of ' + total : ''}</span>
  <a class="next${hasNext ? '' : ' disabled'}"${hasNext ? ` href="${nextUrl}"` : ' aria-disabled="true"'} rel="next">Next ›</a>
</nav>
${hasPrev ? `<link rel="prefetch" href="${prevUrl}.jpg">` : ''}${hasNext ? `<link rel="prefetch" href="${nextUrl}.jpg">` : ''}
<script>(function(){
  var prev=${hasPrev ? `'${prevUrl}'` : 'null'}, next=${hasNext ? `'${nextUrl}'` : 'null'};
  document.addEventListener('keydown',function(e){ if(e.key==='ArrowRight'&&next){location.href=next;} else if(e.key==='ArrowLeft'&&prev){location.href=prev;} });
  var x0=null,y0=null;
  document.addEventListener('touchstart',function(e){ if(e.touches.length===1){ x0=e.touches[0].clientX; y0=e.touches[0].clientY; } },{passive:true});
  document.addEventListener('touchend',function(e){ if(x0===null)return; var t=e.changedTouches[0], dx=t.clientX-x0, dy=t.clientY-y0; x0=null;
    if(Math.abs(dx)>50&&Math.abs(dx)>Math.abs(dy)*1.5){ if(dx<0&&next){location.href=next;} else if(dx>0&&prev){location.href=prev;} } },{passive:true});
})();</script>` : '';
    res.status(ok ? 200 : 404).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${ok ? esc(f.info.title || 'Photograph') : 'Photo not available'}</title><link rel="icon" href="/icons/icon.svg" type="image/svg+xml">
<style>
  * { box-sizing: border-box; } body { margin:0; background:#0B0F19; color:#E5E9F0; font:15px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
  header { padding:14px 16px 10px; } h1 { font-size:15px; margin:0 0 3px; font-weight:650; } .sub { color:#9AA4B5; font-size:13px; }
  main { padding:0 8px 16px; display:flex; justify-content:center; } img { max-width:100%; height:auto; display:block; border-radius:6px; }
  .none { padding:40px 16px; text-align:center; color:#9AA4B5; }
  nav.pv { position:sticky; bottom:0; display:flex; gap:10px; align-items:center; padding:12px 12px calc(12px + env(safe-area-inset-bottom)); background:linear-gradient(to top, #0B0F19 72%, rgba(11,15,25,0)); }
  nav.pv a { flex:1 1 0; text-align:center; padding:14px 8px; border-radius:12px; text-decoration:none; font-weight:650; font-size:15px; border:1px solid #273048; background:#1A2234; color:#E5E9F0; -webkit-tap-highlight-color:transparent; }
  nav.pv a.next { background:#3257C8; border-color:#3257C8; color:#fff; }
  nav.pv a:active { filter:brightness(1.25); }
  nav.pv a.disabled { opacity:.32; pointer-events:none; }
  nav.pv .count { flex:0 0 auto; text-align:center; color:#9AA4B5; font-size:13px; font-weight:600; min-width:70px; }
  /* On a computer the whole thing fits one screen: the photo fills the height left between the title and the Prev/Next bar, never taller than the window. Phones are left as they are (fill the width). */
  @media (min-width:700px){
    body { min-height:100vh; min-height:100dvh; display:flex; flex-direction:column; }
    header { flex:0 0 auto; }
    main { flex:1 1 auto; min-height:0; padding:0 16px 10px; align-items:center; }
    main img { max-height:100%; width:auto; object-fit:contain; }
    nav.pv { flex:0 0 auto; position:static; }
  }
</style></head><body>
${ok ? `<header><h1>${esc(f.info.title || 'Photograph')}</h1><div class="sub">${esc([f.meta && f.meta.address, taken ? 'Taken ' + taken : ''].filter(Boolean).join(' · '))}</div></header>
<main><img src="/p/${esc(key)}/${f.n}.jpg" alt="${esc(f.info.title || 'Photograph')}"></main>
${nav}`
      : `<header><h1>Photo not available${total ? ' (' + n + ' of ' + total + ')' : ''}</h1><div class="sub">${esc((f && f.meta && f.meta.address) || '')}</div></header>
<div class="none">This photo hasn’t finished uploading yet.${hasNext ? ' The rest are fine — tap <b>Next</b> to carry on.' : hasPrev ? ' Tap <b>Previous</b> to go back.' : ' It may still be uploading, or the report has been removed.'}</div>
${nav}`}
</body></html>`);
  });

  /* ---------- owner side: /admin, behind ADMIN_PASSWORD ---------- */
  // Sign-in: a form, then a signed cookie that keeps the owner signed in on that device for a year
  // (until they sign out, or ADMIN_PASSWORD changes, which signs every device out).
  const secure = req => req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  function setSession(req, res, token, maxAge){
    // Lax, so links to a report (e.g. from the email) open straight away; changes still need the same origin.
    const flags = `HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`;
    // Path=/ covers the app too; the old Path=/admin cookie is cleared so signing out signs out everywhere.
    res.set('Set-Cookie', [`diy_admin=${token}; Path=/; ${flags}`, `diy_admin=; Path=/admin; HttpOnly; SameSite=Lax; Max-Age=0`]);
  }
  const safeNext = v => (typeof v === 'string' && /^\/admin(\/[\w.\-\/]*)?(\?download=1)?$/.test(v)) ? v : '/admin';
  function loginPage(res, status, next, msg){
    res.status(status).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Reports sign in</title><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png"><link rel="icon" href="/icons/icon.svg" type="image/svg+xml"><meta name="apple-mobile-web-app-title" content="Reports">
<style>
  * { box-sizing: border-box; } body { margin:0; min-height:100vh; display:grid; place-items:center; background:#F3F5F9; color:#0F172A; font:16px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding:16px; }
  form { width:100%; max-width:360px; background:#fff; border:1px solid #E4E8EF; border-radius:18px; padding:26px 22px; box-shadow:0 4px 16px rgba(15,23,42,.06); }
  img { width:52px; height:52px; border-radius:13px; display:block; margin-bottom:14px; } h1 { font-size:21px; margin:0 0 4px; } p { color:#475569; margin:0 0 18px; font-size:14.5px; }
  label { font-size:13px; font-weight:600; display:block; margin-bottom:6px; } input { width:100%; font:inherit; padding:12px 13px; border:1px solid #CDD4DF; border-radius:11px; }
  input:focus { outline:none; border-color:#3257C8; box-shadow:0 0 0 4px rgba(50,87,200,.16); }
  button { width:100%; margin-top:14px; font:inherit; font-weight:700; padding:13px; border:0; border-radius:11px; background:#3257C8; color:#fff; cursor:pointer; }
  .err { background:#FDECEA; color:#B42318; font-size:14px; padding:10px 12px; border-radius:10px; margin-bottom:14px; }
</style></head><body>
<form method="post" action="/admin/login">
  <img src="/icons/apple-touch-icon.png" alt="">
  <h1>Submitted reports</h1><p>Sign in once and you stay signed in on this device.</p>
  ${msg ? `<div class="err">${esc(msg)}</div>` : ''}
  <input type="hidden" name="next" value="${esc(next)}">
  <label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" autofocus required>
  <button type="submit">Sign in</button>
</form></body></html>`);
  }
  function requireAdmin(req, res, next){
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
    if (!ADMIN_PASSWORD) return res.status(503).type('text/plain').send('Reports are locked. Set ADMIN_PASSWORD in Railway → Variables to open this page.');
    if (signedIn(req)){
      if (req.method === 'GET' && req.path === '/admin' && !/(?:^|;\s*)diy_admin=[^;]+;[^]*diy_admin=/.test(String(req.headers.cookie || ''))) setSession(req, res, makeToken(), SESSION_DAYS * 86400);
      return next();
    }
    if (req.method !== 'GET') return res.status(401).json({ error: 'Signed out. Reload the page and sign in.' });
    loginPage(res, 401, safeNext(req.originalUrl), '');
  }
  app.post('/admin/login', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
    if (!ADMIN_PASSWORD) return res.status(503).type('text/plain').send('Reports are locked. Set ADMIN_PASSWORD in Railway → Variables to open this page.');
    const next = safeNext((req.body || {}).next);
    if (!sameOrigin(req)) return loginPage(res, 403, next, 'Please sign in from this page.');
    const given = String((req.body || {}).password || '');
    const a = crypto.createHash('sha256').update(given).digest(), b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
    if (!crypto.timingSafeEqual(a, b)){
      if (!loginFailures(clientIp(req))) return loginPage(res, 429, next, 'Too many attempts. Try again in 15 minutes.');
      return loginPage(res, 401, next, "That password isn't right.");
    }
    setSession(req, res, makeToken(), SESSION_DAYS * 86400);
    res.redirect(303, next);
  });
  app.post('/admin/logout', (req, res) => { setSession(req, res, '', 0); res.redirect(303, '/admin'); });
  // Deleting only from the admin page itself, never from another site's form.
  function sameOrigin(req){
    const origin = req.headers.origin || req.headers.referer || '';
    try { return new URL(origin).host === req.headers.host; } catch (e) { return false; }
  }

  // Certificate bookings (Gas Safety, EICR, EPC) and their prices: certs.js.
  const certs = require('./certs').mountAdmin(app, { REPORTS_DIR, esc, requireAdmin, sameOrigin });
  // Visits and sales funnel: /admin/analytics (analytics.js).
  // The admin sidebar, shared by /admin and the pages beside it (Visits and sales), so they look like one place.
  const ADMIN_SECTIONS = [['overview', 'Overview', '◎'], ['reports', 'Reports', '📄'], ['sales', 'Sales', '💷'], ['enquiries', 'Enquiries', '✉️'], ['work', 'In progress', '📝'], ['landlords', 'Landlords', '🏠'], ['access', 'Access & links', '🔑']];
  const SHELL_CSS = `.shell{display:grid;grid-template-columns:240px minmax(0,1fr);min-height:100vh}.shell>main{min-width:0}
  .shell aside{background:#1B2A4A;color:#DCE3EF;padding:20px 14px;position:sticky;top:0;height:100vh;display:flex;flex-direction:column;gap:4px;font:14.5px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
  .shell aside .brand{display:flex;align-items:center;gap:10px;font-weight:750;color:#fff;padding:2px 10px 18px;font-size:15px}.shell aside .brand img{border-radius:8px}
  .shell aside nav{display:flex;flex-direction:column;gap:2px}
  .shell aside nav a{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:10px;color:#C9D3E3;text-decoration:none;font-weight:600}
  .shell aside nav a i{font-style:normal;width:20px;text-align:center}.shell aside nav a:hover{background:rgba(255,255,255,.07);color:#fff}.shell aside nav a.on{background:#fff;color:#1B2A4A}
  .shell aside .foot{margin-top:auto;display:flex;flex-direction:column;gap:8px;padding:10px;font-size:12px;color:#9FB0C8}
  .shell aside .foot a,.shell aside .foot button{display:block;text-align:center;font:inherit;font-size:13px;font-weight:600;padding:7px 13px;border-radius:999px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);color:#fff;text-decoration:none;cursor:pointer;width:100%}
  .shell aside .foot a.primary{background:#C49A6C;border-color:#C49A6C;color:#1B2A4A}
  @media(max-width:760px){.shell{grid-template-columns:minmax(0,1fr)}.shell aside{position:sticky;top:0;z-index:5;height:auto;padding:10px 10px 8px}.shell aside .brand{padding:2px 4px 8px}.shell aside .foot{display:none}
  .shell aside nav{flex-direction:row;overflow-x:auto;gap:6px;scrollbar-width:none}.shell aside nav::-webkit-scrollbar{display:none}.shell aside nav a{flex:0 0 auto;padding:7px 12px;border-radius:999px;background:rgba(255,255,255,.08)}.shell aside nav a i{display:none}}`;
  const shellAside = active => `<aside><div class="brand"><img src="/icons/icon-192.png" alt="" width="28" height="28">DIY Inventory · Admin</div>
<nav>${ADMIN_SECTIONS.map(([k, l, i]) => `<a href="/admin#${k}"${active === k ? ' class="on"' : ''}><i>${i}</i><span>${esc(l)}</span></a>`).join('')}<a href="/admin/analytics"${active === 'analytics' ? ' class="on"' : ''}><i>📈</i><span>Visits and sales</span></a><a href="/admin/microsites"${active === 'microsites' ? ' class="on"' : ''}><i>🌐</i><span>Microsites</span></a></nav>
<div class="foot"><a class="primary" href="/app">Open the app</a><form method="post" action="/admin/logout"><button>Sign out</button></form></div></aside>`;
  const analytics = require('./analytics'); analytics.mountAdmin(app, { esc, requireAdmin, shell: { css: SHELL_CSS, aside: shellAside } });

  // Contact form messages for the admin page; opening the page marks them as seen.
  // A purchase made with the same email (or the same name) as a message: the owner can see straight away what they bought
  // and resend their link.
  function msgPurchases(m){
    let list = []; try { list = require('./purchases').paidWithEmail(); } catch (e) { return ''; }
    const em = String(m.email || '').toLowerCase(), nm = String(m.name || '').toLowerCase().trim();
    const hits = list.filter(p => p.email.toLowerCase() === em || (nm && p.name && p.name.toLowerCase().trim() === nm));
    if (!hits.length) return '';
    const base = PUBLIC_URL || '';
    return hits.slice(0, 5).map(p => { const r = p.usedFor ? reportForToken(p.token) : null;
      return `<div class="sub" style="margin-top:6px">💳 Bought a report as ${esc(p.name || p.email)} (${esc(p.email)})${p.usedFor ? ' · used for ' + esc(p.usedFor) : ' · not used yet'} · their link: <input readonly value="${esc(base + '/?access=' + p.token)}" style="width:min(100%,360px);font-size:12px" onclick="this.select()"></div>`
      + (r ? `<div class="sub" style="margin-top:4px">📄 The report: <b>${esc(r.type)} – ${esc(r.address)}</b> · <a href="${esc(r.link)}" target="_blank" rel="noopener">Open</a> · <input readonly value="${esc(base + r.link)}" style="width:min(100%,320px);font-size:12px" onclick="this.select()"> <button class="btn" type="button" onclick="copyLink(this,'${esc(base + r.link)}')">🔗 Copy link</button></div>` : ''); }).join('');
  }
  // The reports a message's sender is linked to (purchases by email/name, or reports linked to their email): offered ready to send in the reply.
  function msgReports(m){
    const out = [], add = r => { if (r && !out.some(x => x.link === r.link)) out.push(r); };
    try { const em = String(m.email || '').toLowerCase(), nm = String(m.name || '').toLowerCase().trim();
      require('./purchases').paidWithEmail().filter(p => p.usedFor && (p.email.toLowerCase() === em || (nm && p.name && p.name.toLowerCase().trim() === nm))).forEach(p => add(reportForToken(p.token)));
      (shared.reportsForEmail ? shared.reportsForEmail(em) : []).forEach(x => add({ type: x.type, address: x.address, link: '/report/' + x.key }));
    } catch (e) {}
    return out.slice(0, 5);
  }
  function messagesHTML(req){
    const d = readMessages(), seen = d.seenAt, list = d.list.slice().reverse();
    const isNew = m => !seen || m.at > seen, fresh = list.filter(isNew).length;
    if (list.length) { d.seenAt = new Date().toISOString(); writeMessages(d); }
    const when = t => new Date(t).toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
    const rows = list.slice(0, 200).map(m => `<li${isNew(m) ? ' class="isnew"' : ''}><div style="flex:1;min-width:0"><strong>${esc(m.name)}</strong>${isNew(m) ? ' <span class="pill new">New</span>' : ''}${m.topic ? ' <span class="pill">' + esc(m.topic) + '</span>' : ''}
      <div class="sub"><a href="mailto:${esc(m.email)}?subject=${encodeURIComponent('Re: your message to DIY Inventory')}">${esc(m.email)}</a>${m.phone ? ' · <a href="tel:' + esc(m.phone.replace(/[^\d+]/g, '')) + '">' + esc(m.phone) + '</a>' : ''} · ${esc(when(m.at))}</div>
      <div class="msg">${esc(m.message)}</div>${Origin.html(m.origin, esc)}${msgPurchases(m)}
      ${(m.replies || []).map(rp => `<div class="sub" style="margin-top:6px">↩ Replied ${esc(when(rp.at))} to ${esc(rp.to)}: <span style="white-space:pre-wrap">${esc(rp.text.slice(0, 300))}${rp.text.length > 300 ? '…' : ''}</span></div>`).join('')}
      <details class="reply" style="margin-top:8px"${req && req.query && req.query.replied === m.id ? '' : ''}><summary class="btn" style="display:inline-block">✉ Reply by email</summary>
        ${RESEND_API_KEY ? `<form method="post" action="/admin/messages/${esc(m.id)}/reply" style="display:grid;gap:8px;margin-top:8px;max-width:640px">
          <input name="subject" value="Re: your message to DIY Inventory" maxlength="150" style="padding:9px 10px;border:1px solid #ccd;border-radius:10px;font:inherit">
          <textarea name="text" rows="${msgReports(m).length ? 12 : 8}" required maxlength="5000" style="padding:10px;border:1px solid #ccd;border-radius:10px;font:inherit">Hi ${esc(String(m.name || '').split(/\s+/)[0] || 'there')},

${(() => { const L = msgReports(m); if (!L.length) return ''; return esc('Thank you for your message. Your ' + (L.length === 1 ? 'report is ready' : 'reports are ready') + ': open the link to view it and download the PDF.\n\n' + L.map(r => r.type + ' – ' + r.address + '\n' + (PUBLIC_URL || '') + r.link).join('\n\n') + '\n\nKeep this email: the link is your access to the report. You can also get it again at any time at ' + (PUBLIC_URL || '') + '/my-report by typing your email address.\n\nKind regards,\nDIY Inventory'); })()}</textarea>
          <div class="sub">Sent to ${esc(m.email)}; their reply comes back to ${esc(REPORT_TO_EMAIL || 'the sender address')}.</div>
          <div><button class="btn primary">Send</button></div></form>` : '<p class="sub">Email isn’t switched on (RESEND_API_KEY). Use the email address above.</p>'}
      </details></div>
      <div class="actions"><form method="post" action="/admin/messages/${esc(m.id)}/delete" onsubmit="return confirm('Delete this message?')"><button class="btn danger">Delete</button></form></div></li>`).join('');
    const banner = fresh ? `<a class="news" href="#messages" onclick="document.getElementById('messages').open=true">✉️ ${fresh} new message${fresh === 1 ? '' : 's'} from the website</a>` : '';
    return banner + `<details class="codes" id="messages"${fresh ? ' open' : ''}><summary>✉️ Messages <span class="sub" style="display:inline">— ${list.length ? list.length + ' from the contact form' : 'none yet'}</span></summary>
${rows ? '<ul>' + rows + '</ul>' : '<p class="sub">Messages sent from the website’s Contact page appear here.</p>'}</details>`;
  }
  app.post('/admin/messages/:id/reply', requireAdmin, express.urlencoded({ extended: false, limit: '32kb' }), async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Reply from the admin page.');
    const d = readMessages(), m = d.list.find(x => x.id === String(req.params.id));
    if (!m) return res.redirect(303, '/admin#messages');
    const text = String((req.body || {}).text || '').replace(/\r/g, '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 5000);
    const subject = clip((req.body || {}).subject, 150) || 'Re: your message to DIY Inventory';
    const fail = msg => res.status(502).type('html').send(`<!doctype html><meta name="viewport" content="width=device-width"><body style="font:16px system-ui;padding:24px"><p>The reply didn’t go: ${esc(msg)}</p><p><a href="/admin#messages">Back</a></p>`);
    if (!RESEND_API_KEY) return fail('email isn’t switched on (RESEND_API_KEY).');
    if (!text || !EMAIL_RE.test(String(m.email || ''))) return fail('the message is empty or their email address isn’t valid.');
    const quoted = '\n\n— On ' + new Date(m.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) + ', ' + m.name + ' wrote:\n' + String(m.message || '').split('\n').map(l => '> ' + l).join('\n');
    try {
      const resp = await fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', { method: 'POST', signal: AbortSignal.timeout(20000),
        headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ from: REPORT_FROM_EMAIL, to: [m.email], subject, text: text + quoted }, REPORT_TO_EMAIL ? { reply_to: REPORT_TO_EMAIL } : {})) });
      if (!resp.ok) { const t = (await resp.text().catch(() => '')).slice(0, 300); console.error('message reply failed: HTTP ' + resp.status, t); let msg = ''; try { msg = JSON.parse(t).message; } catch (e) {} return fail(msg || ('HTTP ' + resp.status)); }
    } catch (e) { return fail(e.message); }
    const d2 = readMessages(), m2 = d2.list.find(x => x.id === m.id);
    if (m2) { m2.replies = (m2.replies || []).concat([{ at: new Date().toISOString(), to: m.email, subject, text }]).slice(-20); writeMessages(d2); }
    console.log('message replied to: ' + m.email);
    res.redirect(303, '/admin#messages');
  });
  app.post('/admin/messages/:id/delete', requireAdmin, (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Delete messages from the reports page.');
    const d = readMessages(); d.list = d.list.filter(m => m.id !== String(req.params.id)); writeMessages(d);
    res.redirect(303, '/admin#messages');
  });

  // Access code activity for the admin page; opening the page marks everything as seen.
  function activityHTML(){
    const log = readLog(), seen = log.seenAt, entries = log.entries.slice().reverse();
    const isNew = e => !seen || e.at > seen, fresh = entries.filter(isNew);
    if (entries.length) { log.seenAt = new Date().toISOString(); writeLog(log); }
    const when = d => new Date(d).toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
    const ins = fresh.filter(e => e.kind === 'in').length, reps = fresh.filter(e => e.kind === 'report').length;
    const banner = fresh.length ? `<a class="news" href="#activity" onclick="document.getElementById('activity').open=true">🔔 ${[ins ? ins + ' new login' + (ins === 1 ? '' : 's') + ' with the access code' : '', reps ? reps + ' new report' + (reps === 1 ? '' : 's') + ' made with it' : ''].filter(Boolean).join(' and ')} since your last visit</a>` : '';
    const rows = entries.slice(0, 100).map(e => `<li${isNew(e) ? ' class="isnew"' : ''}><div><strong>${e.kind === 'report' ? '📄 Made a report' + (e.address ? ': ' + esc(e.address) : '') : '🔓 Logged in with ' + (/^agent link: /.test(e.code) ? 'the ' + esc(e.code) : 'the access code')}</strong>${isNew(e) ? ' <span class="pill new">New</span>' : ''}
      <div class="sub">${esc(when(e.at))} · ${esc(e.device)} · ${/^agent link: /.test(e.code) ? esc(e.code) : 'code ' + esc(e.code)}</div></div></li>`).join('');
    return banner + `<details class="codes" id="activity"${fresh.length ? ' open' : ''}><summary>👥 Who has used the access code <span class="sub" style="display:inline">— ${entries.length ? entries.filter(e => e.kind === 'in').length + ' login' + (entries.filter(e => e.kind === 'in').length === 1 ? '' : 's') + ', ' + entries.filter(e => e.kind === 'report').length + ' report' + (entries.filter(e => e.kind === 'report').length === 1 ? '' : 's') : 'nobody yet'}</span></summary>
${rows ? '<ul>' + rows + '</ul>' : '<p class="sub">When someone gets in with the access code, it shows here with the time and their device.</p>'}</details>`;
  }

  function codesHTML(req){
    const base = (PUBLIC_URL || (req.protocol + '://' + req.headers.host)) + '/?access=';
    const day = d => new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Europe/London' });
    const rows = readCodes().slice().reverse().map(c => `<li><div><code>${esc(c.code)}</code>${c.name ? ' <strong>' + esc(c.name) + '</strong>' : ''}
      <div class="sub">Made ${esc(day(c.createdAt))} · ${c.usedAt ? '<span class="pill">Used ' + esc(day(c.usedAt)) + (c.usedFor ? ' · ' + esc(c.usedFor) : '') + '</span>' : '<span class="pill sent">Not used yet</span>'}</div></div>
      <div class="actions">${c.usedAt ? '' : `<button class="btn" type="button" onclick="copyLink(this,'${esc(base + c.code)}')">Copy link</button>`}<form method="post" action="/admin/codes/${esc(c.code)}/delete" onsubmit="return confirm('Delete code ${esc(c.code)}? It will stop working.')"><button class="btn danger">Delete</button></form></div></li>`).join('');
    const d = readShared();
    return `<details class="codes" id="codes"><summary>🔑 Access code: <code>${esc(d.code)}</code></summary>
<p class="sub">Give this code to anyone you want to use the app without paying. They type it on the “Buy a report” page, or you send them the link. It works for as many reports as they like${d.uses ? `; used for ${d.uses} report${d.uses === 1 ? '' : 's'} so far, last ${esc(day(d.lastUsedAt))}${d.lastUsedFor ? ' (' + esc(d.lastUsedFor) + ')' : ''}` : ''}.</p>
<div class="newcode"><button class="btn" type="button" onclick="copyLink(this,'${esc(base + d.code)}')">Copy link</button></div>
<form method="post" action="/admin/code" class="newcode" onsubmit="return confirm('Change the access code? The old one will stop working, including for anyone part-way through a report with it.')"><input name="code" required pattern="[A-Za-z0-9]{4,20}" maxlength="20" placeholder="New code (4–20 letters or numbers)" autocomplete="off"><button class="btn">Change code</button></form>
${rows ? '<p class="sub" style="margin-top:12px">One-off codes made before:</p><ul>' + rows + '</ul>' : ''}</details>`;
  }

  function agentsHTML(req){
    const base = (PUBLIC_URL || (req.protocol + '://' + req.headers.host)) + '/?access=', end = '&start=checkin';
    const day = d => new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Europe/London' });
    const list = readAgents().slice().reverse();
    const inspMsg = 'Please carry out an inspection of the property using this link. It takes you room by room on your phone and sends it straight to me when it is done:\n\n';
    const rows = list.map(a => { const insp = base + a.token + '&start=inspection&brand=' + encodeURIComponent(a.brand || a.name || ''); return `<li><div style="flex:1;min-width:0"><strong>${esc(a.name)}</strong>
      ${a.credits != null ? `<div class="sub"><span class="pill ${agentLeft(a) ? 'sent' : ''}">Prepaid: ${agentLeft(a)} of ${a.credits} left</span> ${(a.packs || []).map(p => esc(p.credits + ' bought ' + day(p.at))).join(' · ')}${a.contact ? ' · ' + esc(a.contact) : ''}</div>
      <form method="post" action="/admin/agents/${esc(a.id)}/credits" style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap"><input name="add" type="number" min="-500" max="500" required placeholder="Add reports (e.g. 10, or -1)" style="width:200px"><button class="btn">Add</button></form>` : ''}
      <div class="sub">Made ${esc(day(a.createdAt))} · ${a.uses ? 'used for ' + a.uses + ' report' + (a.uses === 1 ? '' : 's') + ', last ' + esc(day(a.lastUsedAt)) + (a.lastUsedFor ? ' (' + esc(a.lastUsedFor) + ')' : '') : 'not used yet'}</div>
      <input readonly value="${esc(base + a.token + end)}" onclick="this.select()" style="width:100%;margin-top:6px;font:13px monospace">
      <div class="sub" style="margin-top:8px">🔍 <strong>Inspection link</strong> — send a current tenant this for them to do their own inspection (interim / routine) for you, free:</div>
      <input readonly value="${esc(insp)}" onclick="this.select()" style="width:100%;margin-top:4px;font:13px monospace">
      <div class="actions" style="margin-top:4px"><button class="btn" type="button" onclick="copyLink(this,'${esc(insp)}')">Copy</button><a class="btn" target="_blank" rel="noopener" href="${esc('https://wa.me/?text=' + encodeURIComponent(inspMsg + insp))}">WhatsApp</a><a class="btn" href="${esc('sms:?&body=' + encodeURIComponent(inspMsg + insp))}">Text</a><a class="btn" href="${esc('mailto:?subject=' + encodeURIComponent('Your property inspection') + '&body=' + encodeURIComponent(inspMsg + insp))}">Email</a></div>
      <div class="sub" style="margin-top:6px">📊 Their dashboard (every report from this link): <a href="${esc((PUBLIC_URL || '') + '/agent/' + agentDashKey(a.id))}" target="_blank" rel="noopener">open</a> · <button class="btn" type="button" style="padding:2px 10px" onclick="copyLink(this,'${esc((PUBLIC_URL || (req.protocol + '://' + req.headers.host)) + '/agent/' + agentDashKey(a.id))}')">Copy dashboard link</button></div>
      <form method="post" action="/admin/agents/${esc(a.id)}/email" style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap"><input name="email" type="email" maxlength="120" value="${esc(a.email || '')}" placeholder="Email finished reports to… (optional)" style="flex:1;min-width:180px"><button class="btn">Save</button></form>
      <div class="sub">${a.email ? '📧 Each finished report from this link is emailed to ' + esc(a.email) + (RESEND_API_KEY ? '' : ' (once email is set up: RESEND_API_KEY)') : 'No email: finished reports from this link only come to you.'}</div></div>
      <div class="actions"><button class="btn" type="button" onclick="copyLink(this,'${esc(base + a.token + end)}')">Copy link</button><form method="post" action="/admin/agents/${esc(a.id)}/delete" onsubmit="return confirm('Remove the link for ${esc(String(a.name).replace(/'/g, ''))}? It will stop working straight away.')"><button class="btn danger">Remove</button></form></div></li>`; }).join('');
    return `<details class="codes" id="agents"><summary>🏢 Tenant links: check-in, check-out or inspection <span class="sub" style="display:inline">— ${list.length ? list.length + ' link' + (list.length === 1 ? '' : 's') : 'none yet'}</span></summary>
<p class="sub">A link for tenants to do their own check-in or check-out, without paying or typing a code. It opens straight on a new report with Check-In chosen, and they can change it to Check-Out (or an inspection). Make one per estate agent (or landlord) and they can send the same link to every tenant; it keeps working until you remove it, and each report made with it is counted here. The reports arrive here like any other. <strong>To have a current tenant do their own inspection for you</strong>, send them the 🔍 <strong>Inspection link</strong> shown under each link below — it opens straight on an interim inspection.</p>
<form method="post" action="/admin/agents" class="newcode"><input name="name" required maxlength="80" placeholder="Which agent or landlord is it for? e.g. Smith &amp; Co Lettings" autocomplete="off"><input name="email" type="email" maxlength="120" placeholder="Their email for finished reports (optional)" autocomplete="off"><button class="btn primary">Make a link</button></form>
${rows ? '<ul>' + rows + '</ul>' : ''}</details>`;
  }
  app.post('/admin/agents', requireAdmin, express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Make links from the reports page.');
    const name = clip(req.body && req.body.name, 80);
    if (!name) return res.status(400).type('text/plain').send('Please say who the link is for.');
    const list = readAgents();
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (email && !EMAIL_RE.test(email)) return res.status(400).type('text/plain').send('Please check the email address, or leave it blank.');
    list.push({ id: crypto.randomBytes(6).toString('hex'), name, email: clip(email, 120), token: 'AGT-' + crypto.randomBytes(18).toString('base64url'), createdAt: new Date().toISOString(), uses: 0 });
    writeAgents(list);
    res.redirect(303, '/admin#agents');
  });
  app.post('/admin/agents/:id/email', requireAdmin, express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Change links from the reports page.');
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (email && !EMAIL_RE.test(email)) return res.status(400).type('text/plain').send('Please check the email address, or leave it blank.');
    const list = readAgents(), a = list.find(a => a.id === String(req.params.id));
    if (!a) return res.status(404).type('text/plain').send('That link has been removed.');
    a.email = clip(email, 120); writeAgents(list);
    res.redirect(303, '/admin#agents');
  });
  app.post('/admin/agents/:id/credits', requireAdmin, express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Change links from the reports page.');
    const add = parseInt(req.body && req.body.add, 10);
    const list = readAgents(), a = list.find(a => a.id === String(req.params.id));
    if (!a) return res.status(404).type('text/plain').send('That link has been removed.');
    if (!add || Math.abs(add) > 500) return res.status(400).type('text/plain').send('Type how many reports to add (or a minus number to take some off).');
    a.credits = Math.max(a.uses || 0, Number(a.credits || 0) + add); a.packs = (a.packs || []).concat([{ ref: 'admin', credits: add, at: new Date().toISOString() }]);
    writeAgents(list); res.redirect(303, '/admin#agents');
  });
  app.post('/admin/agents/:id/delete', requireAdmin, (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Remove links from the reports page.');
    writeAgents(readAgents().filter(a => a.id !== String(req.params.id)));
    res.redirect(303, '/admin#agents');
  });

  app.post('/admin/code', requireAdmin, express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Change the code from the reports page.');
    const code = normCode(req.body && req.body.code);
    if (!/^[A-Z0-9]{4,20}$/.test(code)) return res.status(400).type('text/plain').send('The code must be 4 to 20 letters or numbers.');
    const d = readShared(); if (code !== d.code) { d.code = code; d.uses = 0; delete d.lastUsedAt; delete d.lastUsedFor; writeShared(d); }
    res.redirect(303, '/admin#codes');
  });

  app.post('/admin/codes/:code/delete', requireAdmin, (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Delete codes from the reports page.');
    writeCodes(readCodes().filter(c => c.code !== String(req.params.code)));
    res.redirect(303, '/admin#codes');
  });

  app.get('/admin', requireAdmin, (req, res) => {
    const reports = listReports();
    const rows = reports.map(r => { const known = emailsForReport(r); return `
      <tr data-q="${esc((r.address + ' ' + r.ref + ' ' + r.inspectorName + ' ' + r.inspectionType).toLowerCase())}">
        <td>${esc(new Date(r.receivedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }))}</td>
        <td><strong>${esc(r.address || '—')}</strong><div class="sub">${esc([r.inspectionType, r.ref, r.basedOnRef ? 'compared with ' + r.basedOnRef : '', r.source === 'uploaded' ? 'added from a PDF' : '', r.source === 'backup' ? 'made from the online backup (the phone’s PDF didn’t arrive)' + (r.backupMissingPhotos ? ', ' + r.backupMissingPhotos + ' photos missing' : '') : ''].filter(Boolean).join(' · '))}</div>${r.origin ? Origin.html(r.origin, esc) : ''}</td>
        <td>${esc(r.signedBy || r.inspectorName || '—')}<div class="sub">${r.source === 'uploaded' ? '' : r.sentAt ? '<span class="pill sent">Sent ' + esc(new Date(r.sentAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })) + (r.emailedAt ? ' · emailed' : '') + '</span>' : '<span class="pill">Not sent by tenant yet</span>'}${r.unpaid && r.payNudges ? ' <span class="pill">💌 Asked to pay ' + r.payNudges + '× · ' + esc(new Date(r.payNudgedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })) + '</span>' : ''}${r.unpaid ? ' <span class="pill wait">Not paid yet</span><div class="sub" style="color:#B54708">⚠ Its photo links and online page stay switched off until it’s paid. If you send it to them, press <b>Mark as complete</b> first, or every photo link says “Photo not found”.</div>' : ''}${r.paidWith ? ' <div class="sub">💳 ' + esc(r.paidWith) + '</div>' : ''}${r.agentName ? ' <span class="pill">via ' + esc(r.agentName) + '</span>' : ''}${r.tenantSignedAt ? ' <span class="pill sent">✍️ Signed by ' + esc(r.tenantSignedBy) + (r.tenantAgree === 'comments' ? ', with comments' : '') + '</span>' : ''}${sentLog(r)}${r.aiSorted && r.aiSorted.length ? `<details class="sub"><summary>✨ AI re-filed ${r.aiSorted.length} photo${r.aiSorted.length === 1 ? '' : 's'} · ${esc(new Date(r.aiSortedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}</summary><ul>${r.aiSorted.slice(0, 30).map(x => '<li>' + esc(x.room) + ': ' + esc(x.from) + ' → <b>' + esc(x.to) + '</b></li>').join('')}</ul><form method="post" action="/admin/reports/${r.id}/ai-sort-undo" onsubmit="return confirm('Put these photos back where they were and rebuild the report?')"><button class="btn">↶ Undo the AI's moves</button></form></details>` : ''}${r.aiSortUndoneAt ? ' <div class="sub">↶ AI photo moves undone</div>' : ''}${r.copiedFrom ? ' <div class="sub">📄 Copy of the ' + esc(r.copiedFromType || 'report') + ' ' + esc(r.copiedFromRef || '') + '</div>' : ''}${r.editedAt ? ' <div class="sub">✏️ Edited on the phone ' + esc(new Date(r.editedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })) + (r.edits > 1 ? ' (' + r.edits + ' times)' : '') + (r.editedAfterSigning ? ' · after the tenant signed: their signed copy is the earlier version' : '') + '</div>' : ''}</div></td>
        <td class="num">${r.rooms ? r.rooms + ' rooms · ' + r.photos + ' photos' : '—'}<div class="sub">${(r.size / 1048576).toFixed(1)} MB</div>${(() => { const L = readAccess(r.id); if (!L.length) return ''; const dl = L.filter(x => /download|app_share/.test(x.what)).length; return `<div class="sub"><a href="/admin/reports/${r.id}/opened">👁 ${L.length - dl} view${L.length - dl === 1 ? '' : 's'} · ⬇ ${dl} download${dl === 1 ? '' : 's'}</a></div>`; })()}</td>
        <td class="actions"><div class="act">
          ${notPaid(r) || (!r.sentAt && r.source !== 'uploaded') ? `<form method="post" action="/admin/reports/${r.id}/complete" onsubmit="return confirm('Mark this report as complete${notPaid(r) ? ' and paid' : ''}? Its online link will work and any copies are emailed.')"><button class="btn primary">Mark as complete</button></form>` : ''}
          <a class="btn" href="/admin/reports/${r.id}.pdf" target="_blank" rel="noopener">View</a>
          <a class="btn" href="/admin/reports/${r.id}.pdf?download=1">Download</a>
          <button class="btn" type="button" title="Send the PDF itself by WhatsApp, Mail, Messages… (on a phone), or save it to attach" onclick="sharePdf(this,'${r.id}')">📤 Send PDF</button>
          ${r.source !== 'uploaded' ? `<a class="btn" href="/admin/reports/${r.id}/edit" title="Open it in the app on this device, change anything, finish again: it replaces this report (same link and payment)">✏️ Edit</a>` : ''}
          ${!notPaid(r) && r.photoKey ? `<button class="btn" type="button" title="Copy the report's online link to send by WhatsApp, text or email" onclick="copyLink(this,'${esc(onlineLink(r) || '/report/' + r.photoKey)}')">🔗 Copy link</button>` : ''}
          ${signableReport(r) ? `<button class="btn" type="button" title="Copy the link to send the tenant so they check the report and sign it online — their signed page is added to this report" onclick="copyLink(this,'${esc(signShareLink(r) || '/sign/' + r.photoKey)}')">✍️ Sign-off link</button>` : ''}
          ${!notPaid(r) ? `<details class="more mail"><summary class="btn">✉ Email</summary><form class="menu mailf" onsubmit="return sendLink(this, '${r.id}')">
            ${known.length ? `<div class="known"><span>Send to:</span>${known.map((k, i) => `<button type="button" class="kchip${i ? '' : ' on'}" data-e="${esc(k.e)}" data-n="${esc(k.name)}" onclick="pickTo(this)"><b>${esc(k.name || k.e)}</b> · ${esc(k.who)}<i>${esc(k.e)}</i></button>`).join('')}</div>` : ''}
            <label>Email address<input type="email" name="to" required placeholder="name@example.com" value="${esc(known[0] ? known[0].e : '')}"></label>
            <label>Their name <span>(optional)</span><input name="name" placeholder="e.g. Mr Smith" value="${esc(known[0] ? known[0].name : '')}"></label>
            <label>Message<textarea name="note" rows="4">Please find the ${esc((r.inspectionType || 'inventory').toLowerCase())} report for ${esc(r.address || 'your property')} attached as a PDF. You can also view it online.</textarea></label>
            <div class="mrow"><button class="btn primary">Send the PDF</button><span class="mres"></span></div></form></details>` : ''}
          <details class="more"><summary class="btn">More ▾</summary><div class="menu">
            ${!notPaid(r) && r.photoKey ? `<button class="mi" type="button" onclick="copyLink(this,'${esc(onlineLink(r) || '/report/' + r.photoKey)}')">🔗 Copy link</button><a class="mi" href="/report/${r.photoKey}" target="_blank" rel="noopener">🌐 Open the online page</a>` : ''}
            ${!notPaid(r) && !r.photoKey ? `<form method="post" action="/admin/reports/${r.id}/link"><button class="mi">🌐 Make an online link</button></form>` : ''}
            ${r.tenantSignedAt && r.photoKey ? `<a class="mi" href="/sign/${r.photoKey}/signed.pdf" target="_blank" rel="noopener">✍️ Signed copy</a>` : ''}
            <form method="post" action="/admin/reports/${r.id}/copy" class="copyas" onsubmit="if(!this.type.value){alert('Choose the type for the copy.');return false}this.querySelector('button').textContent='Copying…'"><span class="ml">📄 Make a copy as another type</span><span class="mr"><select name="type" aria-label="Type for the copy"><option value="">Choose…</option>${COPY_TYPES.filter(t => t !== r.inspectionType).map(t => `<option>${t}</option>`).join('')}</select><button class="btn" title="A separate copy: same rooms, conditions and photos, new reference. The original stays as it is.">Make copy</button></span></form>
            ${r.source === 'backup' ? `<form method="post" action="/admin/reports/${r.id}/rebuild" onsubmit="this.querySelector('button').textContent='Rebuilding…'"><button class="mi" title="Remake it with clickable full-size photos and an index of photographs">🔄 Rebuild from backup</button></form>` : ''}
            <form method="post" action="/admin/reports/${r.id}/delete" onsubmit="return confirm('Delete the report for ${esc(String(r.address).replace(/'/g, ''))}? This cannot be undone.')"><button class="mi danger">🗑 Delete</button></form>
          </div></details>
        </div></td>
      </tr>`; }).join('');
    // Reports finished on a phone whose PDF hasn't arrived (not paid, or the upload failed): shown from their backup.
    const have = new Set(reports.map(r => r.key));
    const orphans = drafts.finishedOnly().filter(({ s }) => !have.has(crypto.createHash('sha256').update(clip((s.meta || {}).ref, 40) + '|' + clip(s.finalizedAt, 40)).digest('hex').slice(0, 12)));
    const orphanRows = orphans.map(({ key, s }) => { const m = s.meta || {}; return `
      <tr data-q="${esc(((m.address || '') + ' ' + (m.ref || '') + ' ' + (m.inspectorName || '') + ' ' + (m.inspectionType || '')).toLowerCase())}">
        <td>${esc(new Date(s.finalizedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }))}</td>
        <td><strong>${esc(m.address || '—')}</strong><div class="sub">${esc([m.inspectionType, m.ref, s._device].filter(Boolean).join(' · '))}</div></td>
        <td>${esc(m.signedBy || m.inspectorName || '—')}<div class="sub"><span class="pill wait">Finished on the phone · PDF not received</span></div></td>
        <td class="num">${(s.rooms || []).length} rooms<div class="sub">from the online backup</div></td>
        <td class="actions"><a class="btn" href="/admin/drafts/${key}" target="_blank" rel="noopener">View</a><form method="post" action="/admin/drafts/${key}/make" onsubmit="this.querySelector('button').textContent='Making it…'"><button class="btn primary">Make the report now</button></form></td>
      </tr>`; }).join('');
    // The page is laid out as a dashboard: a sidebar of sections, each shown on its own (#hash), with an Overview first.
    // Every block (bookings, purchases, messages…) is still made by its own module; here they're only sorted into groups.
    const secs = [];
    const addSec = html => {
      if (!html) return;
      const i = html.indexOf('<details'), banner = i > 0 ? html.slice(0, i) : '', body = i >= 0 ? html.slice(i) : html;
      const tag = body.slice(0, body.indexOf('>') + 1), id = (/\sid="([^"]+)"/.exec(tag) || [])[1] || '';
      const title = ((/<summary>([\s\S]*?)<\/summary>/.exec(body) || [])[1] || '');
      secs.push({ id, banner, body: body.replace(/^<details(?![^>]*\sopen)/, '<details open'), fresh: /\sopen[\s>]/.test(tag), title });
    };
    const safe = f => { try { return f(); } catch (e) { console.error('admin section failed:', e.message); return ''; } };
    addSec(safe(() => certs.adminHTML()));
    adminSections.forEach(f => addSec(safe(() => f(req))));
    addSec(safe(messagesHTML)); addSec(safe(() => drafts.draftsHTML())); addSec(safe(activityHTML)); addSec(safe(() => codesHTML(req))); addSec(safe(() => agentsHTML(req)));
    const GROUPS = [['sales', 'Sales', '💷', ['purchases', 'floorplans', 'seoauto']], ['marketing', 'Marketing', '📣', ['growth', 'marketing']], ['enquiries', 'Enquiries', '✉️', ['inbox', 'agentleads', 'clerkleads', 'messages', 'feedback', 'bookings', 'prleads']],
      ['work', 'In progress', '📝', ['drafts', 'inspections', 'midterm']], ['landlords', 'Landlords', '🏠', ['landlords']], ['access', 'Access & links', '🔑', ['agents', 'codes', 'activity']]];
    const known = new Set(GROUPS.flatMap(g => g[3]));
    const groups = GROUPS.map(([k, label, icon, ids]) => ({ k, label, icon, secs: ids.map(id => secs.find(x => x.id === id)).filter(Boolean) }))
      .concat([{ k: 'more', label: 'More', icon: '⋯', secs: secs.filter(x => !known.has(x.id)) }]).filter(g => g.secs.length);
    const groupOf = id => (groups.find(g => g.secs.some(x => x.id === id)) || {}).k || 'overview';
    const plain = h => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const weekAgo = Date.now() - 7 * 864e5;
    const thisWeek = reports.filter(r => Date.parse(r.receivedAt) > weekAgo).length, unpaidN = reports.filter(r => notPaid(r)).length;
    const attention = [].concat(
      orphans.length ? [`<a href="#reports"><div><b>${orphans.length}</b> finished on a phone, PDF not received yet</div><span>Reports</span></a>`] : [],
      unpaidN ? [`<a href="#reports"><div><b>${unpaidN}</b> finished report${unpaidN === 1 ? '' : 's'} not paid for yet</div><span>Reports</span></a>`] : [],
      secs.filter(x => x.fresh || x.banner).map(x => `<a href="#${esc(x.id)}"><div>${esc(plain(x.banner) || plain(x.title))}</div><span>${esc((groups.find(g => g.k === groupOf(x.id)) || {}).label || '')}</span></a>`));
    const fmt = d => new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
    const latest = reports.slice(0, 5).map(r => `<a href="#reports"><div><b>${esc(r.address || '—')}</b></div><span>${esc([r.inspectionType, fmt(r.receivedAt), notPaid(r) ? 'not paid yet' : ''].filter(Boolean).join(' · '))}</span></a>`).join('');
    const NAV = [['overview', 'Overview', '◎', attention.length], ['reports', 'Reports', '📄', 0]].concat(groups.map(g => [g.k, g.label, g.icon, g.secs.filter(x => x.fresh).length]));
    const nav = NAV.map(([k, label, icon, n]) => `<a href="#${k}" data-k="${k}"><i>${icon}</i><span>${esc(label)}</span>${k === 'reports' ? `<em class="c">${reports.length}</em>` : n ? `<em>${n}</em>` : ''}</a>`).join('') + '<a href="/admin/analytics"><i>📈</i><span>Visits and sales</span></a><a href="/admin/microsites"><i>🌐</i><span>Microsites</span></a>';
    res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Admin · DIY Inventory</title><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png"><link rel="icon" href="/icons/icon.svg" type="image/svg+xml"><meta name="apple-mobile-web-app-title" content="Admin">
<style>
  :root { --ink:#13203A; --soft:#5B677C; --faint:#8A95A8; --line:#E6E9F0; --bg:#F5F6F9; --card:#fff; --navy:#1B2A4A; --accent:#1B2A4A; --camel:#C49A6C; --danger:#B42318; --good:#15803D; }
  * { box-sizing:border-box; } body { margin:0; background:var(--bg); color:var(--ink); font:14.5px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
  .shell { display:grid; grid-template-columns:240px minmax(0,1fr); min-height:100vh; } main { min-width:0; }
  .list a > div { min-width:0; } .list a span { text-align:right; }
  aside { background:var(--navy); color:#DCE3EF; padding:20px 14px; position:sticky; top:0; height:100vh; display:flex; flex-direction:column; gap:4px; }
  aside .brand { display:flex; align-items:center; gap:10px; font-weight:750; color:#fff; padding:2px 10px 18px; font-size:15px; } aside .brand img { border-radius:8px; }
  aside nav { display:flex; flex-direction:column; gap:2px; }
  aside nav a { display:flex; align-items:center; gap:10px; padding:9px 10px; border-radius:10px; color:#C9D3E3; text-decoration:none; font-weight:600; }
  aside nav a i { font-style:normal; width:20px; text-align:center; } aside nav a span { flex:1; }
  aside nav a:hover { background:rgba(255,255,255,.07); color:#fff; } aside nav a.on { background:#fff; color:var(--navy); }
  aside nav a em { font-style:normal; font-size:11.5px; font-weight:700; background:var(--camel); color:#1B2A4A; border-radius:999px; padding:1px 7px; } aside nav a em.c { background:rgba(255,255,255,.14); color:#fff; } aside nav a.on em.c { background:#EEF1F6; color:var(--navy); }
  aside .foot { margin-top:auto; display:flex; flex-direction:column; gap:8px; padding:10px; font-size:12px; color:#9FB0C8; }
  aside .foot .btn { text-align:center; margin:0; }
  main { padding:28px 32px 60px; max-width:1180px; width:100%; }
  .top { display:flex; align-items:flex-end; justify-content:space-between; gap:12px; margin-bottom:18px; flex-wrap:wrap; }
  h1 { font-size:26px; margin:0; letter-spacing:-.02em; font-weight:800; } .lead { color:var(--soft); margin:4px 0 0; }
  h2.ph { font-size:13px; text-transform:uppercase; letter-spacing:.08em; color:var(--faint); margin:26px 0 10px; }
  .tiles { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; }
  .tile { background:var(--card); border-radius:16px; padding:16px 18px; box-shadow:0 1px 2px rgba(19,32,58,.05), 0 0 0 1px var(--line); text-decoration:none; color:inherit; }
  .tile b { display:block; font-size:28px; letter-spacing:-.02em; } .tile span { color:var(--soft); font-size:13px; } .tile.warn b { color:#B45309; }
  .list { background:var(--card); border-radius:16px; box-shadow:0 0 0 1px var(--line); overflow:hidden; }
  .list a { display:flex; justify-content:space-between; gap:12px; padding:13px 16px; border-top:1px solid var(--line); color:var(--ink); text-decoration:none; } .list a:first-child { border-top:0; }
  .list a:hover { background:#FAFBFD; } .list a span { color:var(--faint); font-size:13px; white-space:nowrap; } .list a b { font-weight:600; }
  .list .none { padding:16px; color:var(--soft); }
  .two { display:grid; grid-template-columns:1fr 1fr; gap:16px; } .two > div { min-width:0; }
  .warn { background:#FDF3E1; color:#8A5A16; padding:12px 14px; border-radius:10px; margin-bottom:16px; font-size:14px; }
  input[type=search] { width:100%; max-width:420px; padding:11px 16px; border:0; background:#fff; box-shadow:0 0 0 1px var(--line); border-radius:999px; font-size:15px; }
  .card { background:#fff; border-radius:16px; overflow:hidden; box-shadow:0 0 0 1px var(--line); }
  table { width:100%; border-collapse:collapse; } th { text-align:left; font-size:11.5px; text-transform:uppercase; letter-spacing:.06em; color:var(--faint); padding:12px 14px; border-bottom:1px solid var(--line); background:#FAFBFD; }
  td { padding:13px 14px; border-bottom:1px solid var(--line); vertical-align:top; } tr:last-child td { border-bottom:none; }
  .sub { color:var(--soft); font-size:12.5px; margin-top:2px; } .num { white-space:nowrap; }
  .actions { white-space:nowrap; } .actions form { display:inline; }
  td.actions { width:330px; min-width:330px; } .act { display:flex; flex-wrap:wrap; gap:6px; justify-content:flex-end; align-items:flex-start; } .act .btn { margin:0; white-space:nowrap; padding:6px 11px; }
  details.more > summary { list-style:none; } details.more > summary::-webkit-details-marker { display:none; } details.more[open] > summary { background:#F1F3F7; }
  @media (max-width:760px) { .act { justify-content:flex-start; max-width:none; margin-left:0; } td.actions { width:auto; min-width:0; } }
  /* Under ~1200px the 5 columns didn't fit beside the sidebar: the buttons ran off the card and the other columns became one word wide (the owner: "why is it coming up like this?"). Each report becomes a card, buttons underneath. */
  /* Long addresses, emails and web links used to make the table wider than its card at every screen size (seen live, 16 Nov): fixed column widths, and long text wraps inside its column. */
  table.rtab { table-layout:fixed; } table.rtab th:nth-child(1) { width:118px; } table.rtab th:nth-child(3) { width:24%; } table.rtab th:nth-child(4) { width:128px; } table.rtab th:nth-child(5) { width:300px; }
  table.rtab td { overflow-wrap:anywhere; word-break:normal; min-width:0; } table.rtab td.actions { width:auto; min-width:0; white-space:normal; }
  @media (max-width:1250px) { table.rtab, table.rtab tbody, table.rtab tr, table.rtab td { display:block; width:auto; } table.rtab thead { display:none; } table.rtab tr { border-bottom:1px solid var(--line); padding:6px 0; } table.rtab td { border:0; padding:6px 16px; } table.rtab td.actions { width:auto; min-width:0; white-space:normal; } table.rtab .act { justify-content:flex-start; } }
  details.more { flex-basis:auto; } details.more[open] { flex-basis:100%; }
  .menu { margin-top:8px; background:#FAFBFD; border:1px solid var(--line); border-radius:12px; padding:6px; display:grid; gap:2px; white-space:normal; text-align:left; }
  .actions form.mailf { display:grid; gap:2px; }
  .sentlog { margin-top:4px; } .sentlog summary { cursor:pointer; color:var(--soft); } .sentlog ul { margin:4px 0 0; padding-left:16px; } .sentlog li { margin:2px 0; overflow-wrap:anywhere; } .sentlog .what { display:block; color:var(--faint); font-size:11px; }
  .known { display:flex; flex-wrap:wrap; gap:6px; align-items:center; padding:4px 6px 6px; } .known > span { font-size:12.5px; font-weight:600; color:var(--soft); width:100%; }
  .kchip { font:inherit; font-size:12.5px; text-align:left; background:#fff; border:1px solid #CDD4DF; border-radius:10px; padding:6px 10px; cursor:pointer; color:var(--ink); max-width:100%; } .kchip b { font-weight:600; } .kchip i { display:block; font-style:normal; color:var(--soft); font-size:12px; overflow-wrap:anywhere; } .kchip.on { border-color:var(--navy); box-shadow:0 0 0 1px var(--navy); }
  .mailf label { display:block; font-size:12.5px; font-weight:600; color:var(--soft); padding:4px 6px; } .mailf label span { font-weight:400; } .mailf input, .mailf textarea { display:block; width:100%; margin-top:4px; font:inherit; font-size:14px; font-weight:400; color:var(--ink); padding:8px 10px; border:1px solid #CDD4DF; border-radius:8px; background:#fff; } .mailf textarea { resize:vertical; }
  .mailf .mrow { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:6px; } .mres { font-size:13px; } .mres.ok { color:var(--good); } .mres.bad { color:var(--danger); }
  .menu form { display:block; } .menu .mi { display:block; width:100%; text-align:left; font:inherit; font-size:14px; color:var(--ink); background:none; border:0; border-radius:8px; padding:9px 10px; cursor:pointer; text-decoration:none; } .menu .mi:hover { background:#EEF1F6; } .menu .mi.danger { color:var(--danger); }
  .menu .copyas { display:flex; flex-wrap:wrap; align-items:center; gap:6px 10px; padding:8px 10px; border-top:1px solid var(--line); border-bottom:1px solid var(--line); margin:2px 0; } .menu .ml { font-size:14px; } .menu .mr { display:flex; gap:6px; } .menu select { font:inherit; font-size:13px; padding:6px 8px; border-radius:8px; border:1px solid #CDD4DF; background:#fff; color:var(--ink); }
  .btn { display:inline-block; font:inherit; font-size:13px; font-weight:600; padding:7px 13px; border-radius:999px; border:1px solid #CDD4DF; background:#fff; color:var(--ink); text-decoration:none; cursor:pointer; margin:2px 4px 2px 0; }
  .btn:hover { border-color:var(--navy); } .btn.danger { color:var(--danger); } .btn.danger:hover { border-color:var(--danger); }
  .btn.primary { background:var(--navy); border-color:var(--navy); color:#fff; } .btn.primary:hover { opacity:.92; }
  aside .btn { background:rgba(255,255,255,.08); border-color:rgba(255,255,255,.18); color:#fff; } aside .btn.primary { background:var(--camel); border-color:var(--camel); color:#1B2A4A; }
  .tools { display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:14px; } #upStatus { font-size:14px; color:var(--soft); }
  .empty { padding:40px 16px; text-align:center; color:var(--soft); }
  .alerts { background:#fff; border-radius:12px; padding:12px 16px; font-size:14px; color:var(--soft); line-height:1.6; box-shadow:0 0 0 1px var(--line); }
  .alerts code { background:#F1F3F7; color:var(--ink); padding:2px 6px; border-radius:6px; font-size:13px; user-select:all; word-break:break-all; }
  .pill { display:inline-block; margin-top:4px; font-size:11.5px; font-weight:600; padding:2px 8px; border-radius:999px; background:#F1F3F7; color:var(--soft); } .pill.sent { background:#E7F6EC; color:var(--good); } .pill.wait { background:#FEF3E2; color:#B45309; } .pill.new { background:var(--navy); color:#fff; }
  /* sections from each module: shown as open cards with a heading */
  .codes { background:#fff; border-radius:16px; padding:16px 18px; margin-bottom:16px; box-shadow:0 0 0 1px var(--line); }
  .codes > summary { list-style:none; cursor:default; font-weight:750; font-size:17px; margin-bottom:8px; pointer-events:none; } .codes > summary::-webkit-details-marker { display:none; }
  .codes > summary .sub { font-weight:500; font-size:13px; }
  .codes .newcode { display:flex; gap:8px; flex-wrap:wrap; margin:6px 0 10px; } .codes input:not([type=checkbox]):not([type=radio]) { flex:1; min-width:180px; padding:10px 14px; border:0; background:#F1F3F7; border-radius:999px; font:inherit; }
  .codes ul { list-style:none; margin:0; padding:0; } .codes li { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; padding:10px 0; border-top:1px solid var(--line); }
  .codes select { padding:8px 12px; border:0; background:#F1F3F7; border-radius:999px; font:inherit; }
  .codes .msg { white-space:pre-wrap; overflow-wrap:anywhere; margin-top:6px; color:var(--ink); }
  /* On phones a row's details take the full width and its buttons wrap underneath (they used to squeeze the text into a
     one-word column beside them). */
  @media (max-width:760px) { .codes li > div:first-child { flex:1 1 100% !important; } .codes li .actions { white-space:normal; display:flex; flex-wrap:wrap; gap:8px; } .codes li .actions .btn { margin:0; } }
  .codes li.isnew { background:#F7F8FC; margin:0 -18px; padding:10px 18px; }
  .codes code { background:#EEF1F6; color:var(--navy); padding:3px 8px; border-radius:6px; font-weight:700; letter-spacing:.04em; user-select:all; } .codes li.new code { background:var(--navy); color:#fff; }
  .news { display:block; background:#FFF6EA; color:#7A4B12; font-weight:650; text-decoration:none; padding:12px 16px; border-radius:12px; margin-bottom:12px; }
  .news.stats { display:flex; justify-content:space-between; align-items:center; gap:10px; background:#fff; color:var(--ink); box-shadow:0 0 0 1px var(--line); border-radius:16px; } .news.stats b { font-size:17px; } .news.stats .open { white-space:nowrap; background:var(--navy); color:#fff; padding:6px 12px; border-radius:999px; font-size:13px; }
  .pane > .banner .news { margin-bottom:12px; }
  @media (max-width: 980px) { .tiles { grid-template-columns:repeat(2,minmax(0,1fr)); } .two { grid-template-columns:1fr; } }
  @media (max-width: 760px) {
    .shell { grid-template-columns:minmax(0,1fr); } main { padding:16px 14px 50px; } .list a { flex-wrap:wrap; } .list a span { white-space:normal; text-align:left; }
    aside { position:sticky; top:0; z-index:5; height:auto; padding:10px 10px 8px; flex-direction:column; }
    aside .brand { padding:2px 4px 8px; } aside .foot { display:none; }
    aside nav { flex-direction:row; overflow-x:auto; gap:6px; scrollbar-width:none; } aside nav::-webkit-scrollbar { display:none; }
    aside nav a { flex:0 0 auto; padding:7px 12px; border-radius:999px; background:rgba(255,255,255,.08); } aside nav a i { display:none; }
    thead { display:none; } tr { display:block; border-bottom:1px solid var(--line); padding:8px 0; } td { display:block; border:none; padding:4px 14px; }
    .mob-foot { display:flex !important; }
  }
  .mob-foot { display:none; gap:8px; flex-wrap:wrap; margin-top:28px; }
</style></head><body><div class="shell">
<aside><div class="brand"><img src="/icons/icon-192.png" alt="" width="28" height="28">DIY Inventory · Admin</div>
<nav>${nav}</nav>
<div class="foot"><a class="btn primary" href="/app">Open the app</a><form method="post" action="/admin/logout"><button class="btn" style="width:100%">Sign out</button></form>
<span>Updated ${esc(STARTED_AT.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }))}${DEPLOY_NOTE ? ': ' + esc(DEPLOY_NOTE) : ''}</span></div></aside>
<main>
${PERSISTENT ? '' : '<div class="warn">No storage volume is attached, so reports stored here are lost the next time the app is deployed. Attach a volume to this service in Railway.</div>'}
<section class="pane" id="p-overview">
  <div class="top"><div><h1>Overview</h1><p class="lead">What needs you, and how things are going.</p></div></div>
  <div class="tiles">
    <a class="tile" href="#reports"><b>${reports.length}</b><span>reports received</span></a>
    <a class="tile" href="#reports"><b>${thisWeek}</b><span>in the last 7 days</span></a>
    <a class="tile${unpaidN ? ' warn' : ''}" href="#reports"><b>${unpaidN}</b><span>finished, not paid yet</span></a>
    <a class="tile${orphans.length ? ' warn' : ''}" href="#reports"><b>${orphans.length}</b><span>PDF not received yet</span></a>
  </div>
  <h2 class="ph">Needs your attention</h2>
  <div class="list">${attention.length ? attention.join('') : '<div class="none">Nothing waiting for you. ✓</div>'}</div>
  <div class="two"><div><h2 class="ph">Latest reports</h2><div class="list">${latest || '<div class="none">No reports yet.</div>'}</div></div>
  <div><h2 class="ph">Visits and sales</h2>${analytics.summaryHTML(esc)}
  ${NTFY_TOPIC ? `<div class="alerts">📱 Phone alerts: in the <strong>ntfy</strong> app, subscribe to <code>${esc(NTFY_TOPIC)}</code></div>` : ''}
  <h2 class="ph">Email</h2><div class="alerts">${RESEND_API_KEY ? `✉️ On · sending from <code>${esc(REPORT_FROM_EMAIL)}</code>${REPORT_TO_EMAIL ? ' · your copies go to <code>' + esc(REPORT_TO_EMAIL) + '</code>' : ' · <b>REPORT_TO_EMAIL isn’t set</b>, so you don’t get a copy of each report'}` : '✉️ <b>Off</b>: set RESEND_API_KEY in Railway.'}
  ${req.query.mail ? `<p style="margin:8px 0 0;font-weight:600;color:${String(req.query.mail)[0] === '✓' ? '#15803D' : '#B42318'}">${esc(String(req.query.mail).slice(0, 300))}</p>` : ''}
  <form method="post" action="/admin/test-email" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><input name="to" type="email" required placeholder="Send a test email to…" value="${esc(REPORT_TO_EMAIL)}" style="flex:1;min-width:200px;padding:9px 14px;border:0;background:#F1F3F7;border-radius:999px;font:inherit"><button class="btn primary">Send a test email</button></form></div></div></div>
</section>
<section class="pane" id="p-reports">
  <div class="top"><div><h1>Reports</h1><p class="lead">${reports.length} report${reports.length === 1 ? '' : 's'}, newest first.</p></div></div>
  <div class="tools">${reports.length || orphanRows ? `<input type="search" placeholder="Search by address, reference or name" oninput="const q=this.value.toLowerCase();document.querySelectorAll('#p-reports tbody tr').forEach(r=>r.style.display=r.dataset.q.includes(q)?'':'none')">` : ''}
  <a class="btn" href="/admin/opened">👁 Who viewed and downloaded</a>
  <label class="btn">Upload report PDFs<input type="file" accept="application/pdf,.pdf" multiple onchange="uploadPdfs(this)" hidden></label><span id="upStatus"></span></div>
  ${reports.length || orphanRows ? `<div class="card"><table class="rtab"><thead><tr><th>Received</th><th>Property</th><th>Signed by / sent</th><th>Contents</th><th></th></tr></thead><tbody>${orphanRows}${rows}</tbody></table></div>`
      : '<div class="card"><div class="empty">No reports yet. They appear here as soon as a tenant finishes one.</div></div>'}
</section>
${groups.map(g => `<section class="pane" id="p-${g.k}">
  <div class="top"><div><h1>${esc(g.label)}</h1></div></div>
  ${g.secs.map(x => (x.banner ? `<div class="banner">${x.banner}</div>` : '') + x.body).join('')}
</section>`).join('')}
<div class="mob-foot"><a class="btn primary" href="/app">Open the app</a><a class="btn" href="/admin/analytics">Visits and sales</a><form method="post" action="/admin/logout"><button class="btn">Sign out</button></form></div>
</main></div>
<script>
// One section at a time, by the address's #: a section name (#reports, #sales…) or any block inside one (#agents, #purchases…).
(function(){
  const panes = [].slice.call(document.querySelectorAll('.pane')), links = [].slice.call(document.querySelectorAll('aside nav a'));
  function show(h){
    const id = String(h || '').replace(/^#/, '');
    let pane = id && document.getElementById('p-' + id), target = null;
    if (!pane && id) { target = document.getElementById(id); pane = target && target.closest('.pane'); }
    if (!pane) pane = document.getElementById('p-overview');
    panes.forEach(p => { p.hidden = p !== pane; });
    links.forEach(a => a.classList.toggle('on', 'p-' + a.dataset.k === pane.id));
    if (target) target.scrollIntoView({ block: 'start' }); else window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', () => show(location.hash));
  show(location.hash);
})();

function pickTo(b){ const f = b.closest('form'); f.to.value = b.dataset.e; f.name.value = b.dataset.n || ''; f.querySelectorAll('.kchip').forEach(x => x.classList.toggle('on', x === b)); }
function sendLink(f, id){
  const out = f.querySelector('.mres'), btn = f.querySelector('button'); btn.disabled = true; out.className = 'mres'; out.textContent = 'Sending…';
  fetch('/admin/reports/' + id + '/email', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(new FormData(f)) })
    .then(r => r.json().catch(() => ({})).then(d => { btn.disabled = false; if (d.ok) { out.className = 'mres ok'; out.textContent = '✓ Sent to ' + d.to + (d.pdf ? ' with the PDF' : ' (link only: too big to attach)'); f.to.value = ''; f.name.value = ''; } else { out.className = 'mres bad'; out.textContent = d.error || 'It didn’t send.'; } }))
    .catch(() => { btn.disabled = false; out.className = 'mres bad'; out.textContent = 'No connection. Try again.'; });
  return false;
}
// Send the PDF itself (the owner: "I should easily be able to send a report by a PDF"): on a phone the share sheet
// opens with the PDF attached (WhatsApp, Mail, Messages…); elsewhere it downloads, ready to attach. The signed copy
// once there is one, and the lighter email-sized copy for a very large report (/admin/reports/:id/send.pdf).
function sharePdf(btn, id){
  const was = btn.textContent; btn.disabled = true; btn.textContent = 'Getting the PDF…';
  fetch('/admin/reports/' + id + '/send.pdf').then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); const n = (/filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '') || [])[1] || 'report.pdf'; return r.blob().then(b => new File([b], n, { type: 'application/pdf' })); })
    .then(file => {
      btn.disabled = false; btn.textContent = was;
      if (navigator.canShare && navigator.canShare({ files: [file] })) return navigator.share({ files: [file], title: file.name }).catch(() => {});
      const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
      btn.textContent = 'Saved ✓ attach it to your email'; setTimeout(() => btn.textContent = was, 4000);
    })
    .catch(e => { btn.disabled = false; btn.textContent = was; alert('The PDF couldn’t be fetched: ' + e.message); });
}
function copyLink(btn, url){
  const was = btn.textContent, done = () => { btn.textContent = 'Copied ✓'; setTimeout(() => btn.textContent = was, 2000); };
  if (navigator.clipboard) navigator.clipboard.writeText(url).then(done, () => prompt('Copy this link:', url)); else prompt('Copy this link:', url);
}
// A code just made: open the section and show it.
(function(){ const c = new URLSearchParams(location.search).get('code'), d = document.getElementById('codes');
  if (d && (location.hash === '#codes' || c)) { d.open = true; if (c) location.hash = '#codes'; }
  if (c) document.querySelectorAll('#codes li').forEach(li => { const k = li.querySelector('code'); if (k && k.textContent === c) li.classList.add('new'); });
  if (c) history.replaceState(null, '', '/admin#codes'); })();
// Details come from the app's file names: "Address - Type - Date - Ref.pdf"; anything else keeps its file name.
function metaFromName(name){
  const base = name.replace(/\.pdf$/i, ''), parts = base.split(' - ');
  if (parts.length >= 4) return { address: parts[0].replace(/-/g, ' ').trim(), inspectionType: parts[1].trim(), ref: parts[parts.length - 1].trim(), fileName: name };
  return { address: base, fileName: name };
}
async function uploadPdfs(input){
  const files = Array.from(input.files || []), st = document.getElementById('upStatus');
  let added = 0, dup = 0, failed = [];
  for (const [i, f] of files.entries()){
    st.textContent = 'Uploading ' + (i + 1) + ' of ' + files.length + '…';
    try {
      const res = await fetch('/admin/upload', { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-Report-Meta': encodeURIComponent(JSON.stringify(metaFromName(f.name))) }, body: f });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      data.duplicate ? dup++ : added++;
    } catch (e) { failed.push(f.name + ' (' + e.message + ')'); }
  }
  st.textContent = added + ' added' + (dup ? ', ' + dup + ' already here' : '') + (failed.length ? '. Not added: ' + failed.join(', ') : '');
  if (added) setTimeout(() => location.reload(), 900);
}
</script>
</main></body></html>`);
  });

  // The PDF to send (the 📤 Send PDF button): the signed copy once there is one, made lighter when it's too big for email.
  app.get('/admin/reports/:id/send.pdf', requireAdmin, async (req, res) => {
    const id = String(req.params.id), meta = ID_RE.test(id) && readMeta(id);
    if (!meta) return res.status(404).type('text/plain').send('Report not found.');
    const buf = await pdfForEmail(meta) || (() => { const f = path.join(REPORTS_DIR, id + (fs.existsSync(path.join(REPORTS_DIR, id + '.signed.pdf')) ? '.signed.pdf' : '.pdf')); return fs.readFileSync(f); })();
    const name = (meta.fileName || (id + '.pdf')).replace(/[^\w .,()-]/g, '-');
    res.set({ 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
    res.type('application/pdf').send(buf);
  });
  app.get('/admin/reports/:file', requireAdmin, (req, res) => {
    const id = String(req.params.file).replace(/\.pdf$/, '');
    const meta = ID_RE.test(id) && readMeta(id);
    if (!meta) return res.status(404).type('text/plain').send('Report not found.');
    const name = (meta.fileName || (id + '.pdf')).replace(/[^\w .,()-]/g, '-');
    res.set('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${name}"`);
    res.type('application/pdf').sendFile(path.join(REPORTS_DIR, id + '.pdf'));
  });

  // The owner adds a report PDF they already have (for example one finished before reports were stored).
  app.post('/admin/upload', requireAdmin, express.raw({ type: 'application/pdf', limit: MAX_PDF }), (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Upload from the reports page.' });
    const [status, body] = storeReport(req.body, metaHeader(req), 'uploaded');
    res.status(status).json(body);
  });

  // Remake a report that was made from the online backup with the current builder (clickable photos, index of photographs).
  // The owner edits any report in the app (the owner asked: "allow me to edit the report"): its online backup is opened
  // in the app on the owner's device (/app?ownerEdit=<backup key>), where everything can be changed; finishing replaces
  // the stored report in place (same id, link and payment), as an edit on the phone does.
  app.get('/admin/reports/:id/edit', requireAdmin, (req, res) => {
    const id = String(req.params.id), r = ID_RE.test(id) && readMeta(id);
    if (!r) return res.status(404).type('text/plain').send('Report not found.');
    const b = (drafts.all().filter(({ s }) => isBackupOf(s, r)).sort((a, b) => String(b.s._savedAt || '').localeCompare(String(a.s._savedAt || '')))[0] || null);
    if (!b) return res.status(404).type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;max-width:560px;margin:40px auto;padding:0 16px;line-height:1.5"><h1 style="font-size:20px">This report can’t be edited</h1><p>Its online backup is no longer on the server (backups are kept for 180 days, or it was uploaded as a PDF), so there is nothing to open in the app.</p><p><a href="/admin#reports">Back to reports</a></p></body>');
    res.redirect(302, '/app?ownerEdit=' + b.key);
  });
  app.post('/admin/reports/:id/rebuild', requireAdmin, async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Rebuild from the reports page.');
    const id = String(req.params.id), r = ID_RE.test(id) && readMeta(id);
    if (!r || r.source !== 'backup') return res.status(404).type('text/plain').send('Only a report made from the backup can be rebuilt.');
    try {
      const b = await drafts.rebuild(id);
      if (!b) return res.status(404).type('text/plain').send('Its backup is no longer on the server.');
      fs.writeFileSync(path.join(REPORTS_DIR, id + '.pdf'), b.pdf);
      const now = readMeta(id); now.size = b.pdf.length; now.rebuiltAt = new Date().toISOString(); fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(now, null, 2));
      attachBackupPhotos(id, b.s.photoKey, b.photos, b.photoFile);
      console.log('report rebuilt from its backup: ' + id + ' (' + b.photos.length + ' photos linked)');
      res.redirect(303, '/admin#reports');
    } catch (e) { console.error('rebuild failed: ' + e.message); res.status(500).type('text/plain').send('The rebuild failed: ' + e.message); }
  });
  // The owner emails a report's online link (view and download) to the property owner, or anyone, from /admin.
  // Each email is kept on the report (r.linkEmails) and shown on the row. Never for a report not paid for yet.
  app.post('/admin/reports/:id/email', requireAdmin, express.urlencoded({ extended: false }), async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Send it from the reports page.' });
    const id = String(req.params.id), r = ID_RE.test(id) && readMeta(id);
    if (!r) return res.status(404).json({ error: 'Report not found.' });
    if (notPaid(r)) return res.status(409).json({ error: 'This report isn’t paid for yet, so its link doesn’t open. Mark it as complete first.' });
    const b = req.body || {}, to = String(b.to || '').trim().toLowerCase(), name = clip(b.name, 80), note = String(b.note || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 2000);
    if (!EMAIL_RE.test(to)) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (!RESEND_API_KEY) return res.status(503).json({ error: 'Email isn’t switched on (RESEND_API_KEY isn’t set).' });
    if (!r.photoKey) { r.photoKey = crypto.randomBytes(16).toString('hex'); keyToId.set(r.photoKey, id); fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(r, null, 2)); }
    const link = (PUBLIC_URL || (req.protocol + '://' + req.get('host'))) + '/report/' + r.photoKey;
    const type = r.inspectionType || 'Inventory';
    const pdf = await pdfForEmail(r);
    const text = [name ? 'Dear ' + name + ',' : 'Hello,', '', note || ('Please find the ' + type.toLowerCase() + ' report for ' + (r.address || 'the property') + (pdf ? ' attached.' : ' below.')), '',
      pdf ? 'The report is attached as a PDF. You can also view and download it online: ' + link : 'View and download the report: ' + link, '', 'Property: ' + (r.address || '—'), r.ref ? 'Reference: ' + r.ref : '', r.rooms ? 'Contents: ' + r.rooms + ' rooms, ' + r.photos + ' photos' : '', '',
      'Every photograph in the report is date and time stamped; tap one to see it full size.'].filter(l => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    try {
      const resp = await fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', { method: 'POST', signal: AbortSignal.timeout(90000),
        headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ from: REPORT_FROM_EMAIL, to: [to], subject: type + ' report: ' + (r.address || 'your property'), text },
          pdf ? { attachments: [{ filename: r.fileName || (r.id + '.pdf'), content: pdf.toString('base64') }] } : {}, REPORT_TO_EMAIL ? { reply_to: REPORT_TO_EMAIL } : {})) });
      if (!resp.ok) { const t = (await resp.text().catch(() => '')).slice(0, 300); console.error('report link email failed: HTTP ' + resp.status, t); let m = ''; try { m = JSON.parse(t).message; } catch (e) {} return res.status(502).json({ error: 'The email didn’t go: ' + (m || 'HTTP ' + resp.status) }); }
    } catch (e) { return res.status(502).json({ error: 'The email didn’t go: ' + e.message }); }
    const now = readMeta(id) || r; now.linkEmails = (now.linkEmails || []).concat([{ to, name, at: new Date().toISOString(), pdf: !!pdf }]).slice(-50);
    fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(now, null, 2));
    console.log('report link emailed by the owner: ' + id + ' → ' + to);
    res.json({ ok: true, to, pdf: !!pdf });
  });
  // The owner (only) makes a copy of a report as another type, e.g. a check-out copied as a check-in: the same rooms,
  // items, conditions and photos from its online backup, a new reference and photo key, built with the app's own
  // design and stored as a separate, paid report. The original is left exactly as it is; nothing is emailed to anyone.
  async function copyAs(id, type){
    const r = ID_RE.test(id) && readMeta(id);
    if (!r) return { error: 'Report not found.', status: 404 };
    if (!COPY_TYPES.includes(type)) return { error: 'Choose the type for the copy.', status: 400 };
    const b = (drafts.all().filter(({ s }) => isBackupOf(s, r)).sort((a, b) => String(b.s._savedAt || '').localeCompare(String(a.s._savedAt || '')))[0] || null);
    if (!b) return { error: 'This report’s online backup is no longer on the server, so it can’t be copied.', status: 404 };
    const s = JSON.parse(JSON.stringify(b.s));
    ['_serverReportId', '_rescueFailed', '_token', '_access', '_startAlerted', 'submittedId', 'unpaidId', 'sentAt', 'editOf', 'editedAt', 'pendingReplace', 'photosUploaded', 'dataUploaded', 'cloudSent'].forEach(k => delete s[k]);
    s.meta = Object.assign({}, s.meta, { inspectionType: type, ref: 'SC-' + crypto.randomBytes(5).toString('hex').slice(0, 7).toUpperCase(), copyEmail: '' });
    if (type === 'Check-In') s.earlier = null;   // a check-in isn't compared with an earlier report
    s.photoKey = crypto.randomBytes(16).toString('hex');
    s.finalizedAt = s.finalizedAt || new Date().toISOString();
    const built = await drafts.buildFor(b.key, s);
    const pr = s.property || {}; let photos = ((pr.exterior || {}).photos || []).length;
    (s.rooms || []).forEach(x => { (x.items || []).forEach(i => { photos += (i.photos || []).length; }); photos += (x.extraPhotos || []).length; });
    const m = s.meta;
    const [status, body] = storeReport(built.pdf, Object.assign({}, m, { finalizedAt: s.finalizedAt, rooms: (s.rooms || []).length, photos, photoKey: s.photoKey,
      basedOnRef: (s.earlier && s.earlier.ref) || '', fileName: [m.address, type, m.date, m.ref].filter(Boolean).join(' - ').replace(/[\\/:*?"<>|]/g, '-') + '.pdf' }), 'copy', {});
    if (status >= 400 || !body.id) return { error: body.error || 'It could not be saved.', status: 500 };
    attachBackupPhotos(body.id, s.photoKey, built.photos, built.photoFile);
    const c = readMeta(body.id);
    Object.assign(c, { sentAt: new Date().toISOString(), paidWith: 'You (copied from ' + (r.inspectionType || 'report') + ' ' + (r.ref || r.id) + ')', copiedFrom: r.id, copiedFromRef: r.ref || '', copiedFromType: r.inspectionType || '' });
    fs.writeFileSync(path.join(REPORTS_DIR, c.id + '.json'), JSON.stringify(c, null, 2));
    console.log('report copied by the owner: ' + r.id + ' (' + r.inspectionType + ') → ' + c.id + ' (' + type + ', ' + built.design + ' design)');
    return { id: c.id, key: c.photoKey, ref: c.ref, type };
  }
  app.post('/admin/reports/:id/copy', requireAdmin, express.urlencoded({ extended: false }), async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Copy it from the reports page.');
    const wantsJson = /json/.test(String(req.headers.accept || ''));
    try {
      const out = await copyAs(String(req.params.id), String((req.body || {}).type || ''));
      if (out.error) return wantsJson ? res.status(out.status).json({ error: out.error }) : res.status(out.status).type('text/plain').send(out.error);
      if (wantsJson) return res.json(Object.assign({ ok: true, url: '/report/' + out.key }, out));
      res.redirect(303, '/admin#reports');
    } catch (e) { console.error('report copy failed: ' + e.message); return wantsJson ? res.status(500).json({ error: 'The copy failed: ' + e.message }) : res.status(500).type('text/plain').send('The copy failed: ' + e.message); }
  });
  // The owner marks a report as complete at any time: paid and sent, so its online link and copies work.
  app.post('/admin/reports/:id/complete', requireAdmin, async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Mark it from the reports page.');
    const id = String(req.params.id), r = ID_RE.test(id) && readMeta(id);
    if (!r) return res.status(404).type('text/plain').send('Report not found.');
    const now = new Date().toISOString();
    if (r.unpaid) { r.unpaid = false; r.paidAt = now; r.completedByOwner = now; r.paidWith = r.paidWith || 'You (marked complete in admin)'; }
    if (!r.sentAt) r.sentAt = now;
    if (!r.photoKey) { r.photoKey = crypto.randomBytes(16).toString('hex'); keyToId.set(r.photoKey, id); }
    fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(r, null, 2));
    console.log('report marked complete by the owner: ' + id);
    await deliverCopies(r, '').catch(() => {});
    res.redirect(303, '/admin#reports');
  });
  // Who opened a report (/admin/reports/:id/opened), and every report's opens together (/admin/opened).
  const accessRows = (list, withReport) => list.map(x => `<tr><td class="num">${esc(new Date(x.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }))}</td>${withReport ? `<td><a href="/admin/reports/${esc(x.id)}/opened">${esc(x.address || '—')}</a><div class="sub">${esc(x.ref || '')}</div></td>` : ''}<td><b>${esc(ACCESS_KIND[x.what] || x.what)}</b><div class="sub">${esc(x.who || '')}</div></td><td>${esc(x.device || '')}<div class="sub">${esc([x.place && x.place.city, x.place && x.place.region, x.place && x.place.postcode, x.place && x.place.country].filter(Boolean).join(', ') || 'Location not known')}${x.from ? ' · came from ' + esc(x.from) : ''}</div></td></tr>`).join('');
  const shellPage = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Admin</title><link rel="icon" href="/icons/icon.svg" type="image/svg+xml">
<style>body{margin:0;background:#F5F6F9;color:#13203A;font:14.5px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}${SHELL_CSS}main{padding:28px 32px 60px;max-width:1180px}@media(max-width:760px){main{padding:16px 14px 50px}}
h1{font-size:26px;margin:0 0 4px}.lead{color:#5B677C;margin:0 0 18px}.card{background:#fff;border-radius:16px;box-shadow:0 0 0 1px #E6E9F0;overflow:hidden}table{width:100%;border-collapse:collapse}th{text-align:left;font-size:11.5px;text-transform:uppercase;letter-spacing:.06em;color:#8A95A8;padding:12px 14px;border-bottom:1px solid #E6E9F0;background:#FAFBFD}td{padding:12px 14px;border-bottom:1px solid #E6E9F0;vertical-align:top}.sub{color:#5B677C;font-size:12.5px;margin-top:2px}.num{white-space:nowrap}a{color:#1B2A4A}.empty{padding:30px;text-align:center;color:#5B677C}
@media(max-width:760px){thead{display:none}tr{display:block;border-bottom:1px solid #E6E9F0;padding:8px 0}td{display:block;border:none;padding:4px 14px}}</style></head>
<body><div class="shell">${shellAside('reports')}<main>${body}</main></div></body></html>`;
  app.get('/admin/reports/:id/opened', requireAdmin, (req, res) => {
    const id = String(req.params.id), r = ID_RE.test(id) && readMeta(id);
    if (!r) return res.status(404).type('text/plain').send('Report not found.');
    const L = readAccess(id).slice().reverse();
    res.type('html').send(shellPage('Who opened it', `<p><a href="/admin#reports">‹ Reports</a></p><h1>Who opened it</h1><p class="lead">${esc(r.address || '—')} · ${esc(r.inspectionType || '')} · ${esc(r.ref || '')}. Every view and download of this report, newest first (not your own).</p>
<div class="card">${L.length ? `<table><thead><tr><th>When</th><th>What and who</th><th>Device and where</th></tr></thead><tbody>${accessRows(L, false)}</tbody></table>` : '<div class="empty">Nobody has opened it yet.</div>'}</div>`));
  });
  app.get('/admin/opened', requireAdmin, (req, res) => {
    const all = [];
    for (const r of listReports()) for (const x of readAccess(r.id)) all.push(Object.assign({ id: r.id, address: r.address, ref: r.ref }, x));
    all.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const only = req.query.downloads ? all.filter(x => /download|app_share/.test(x.what)) : all;
    res.type('html').send(shellPage('Views and downloads', `<p><a href="/admin#reports">‹ Reports</a></p><h1>Views and downloads</h1><p class="lead">${req.query.downloads ? 'Every download of a report' : 'Every view and download of every report'}, newest first (not your own). ${req.query.downloads ? '<a href="/admin/opened">Show views too</a>' : '<a href="/admin/opened?downloads=1">Downloads only</a>'}</p>
<div class="card">${only.length ? `<table><thead><tr><th>When</th><th>Report</th><th>What and who</th><th>Device and where</th></tr></thead><tbody>${accessRows(only.slice(0, 1000), true)}</tbody></table>` : '<div class="empty">Nothing yet.</div>'}</div>`));
  });
  // A test email from the admin page, with Resend's own answer shown (domain not verified, wrong key…).
  app.post('/admin/test-email', requireAdmin, express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Send it from the admin page.');
    const to = String((req.body && req.body.to) || '').trim().toLowerCase();
    const back = m => res.redirect(303, '/admin?mail=' + encodeURIComponent(m.slice(0, 300)) + '#overview');
    if (!RESEND_API_KEY) return back('Email is off: RESEND_API_KEY isn’t set in Railway.');
    if (!EMAIL_RE.test(to)) return back('Please enter a valid email address.');
    try {
      const r = await fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', { method: 'POST', signal: AbortSignal.timeout(20000),
        headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: REPORT_FROM_EMAIL, to: [to], subject: 'DIY Inventory: test email', text: 'This is a test email from your DIY Inventory admin page.\n\nIf you can read this, report copies, receipts and reminders will reach people too.\n\nSent from: ' + REPORT_FROM_EMAIL }) });
      const body = await r.text().catch(() => '');
      if (r.ok) { console.log('test email sent to ' + to); return back('✓ Sent to ' + to + ' from ' + REPORT_FROM_EMAIL + '. Check that inbox (and spam).'); }
      let msg = body; try { msg = JSON.parse(body).message || body; } catch (e) {}
      console.error('test email failed: HTTP ' + r.status + ' ' + msg);
      back('✗ Resend said: ' + msg + ' (HTTP ' + r.status + ')');
    } catch (e) { back('✗ Could not reach Resend: ' + e.message); }
  });
  app.post('/admin/reports/:id/link', requireAdmin, (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Make links from the reports page.');
    const id = String(req.params.id), r = ID_RE.test(id) && readMeta(id);
    if (!r) return res.status(404).type('text/plain').send('Report not found.');
    if (!r.photoKey) { r.photoKey = crypto.randomBytes(16).toString('hex'); fs.writeFileSync(path.join(REPORTS_DIR, id + '.json'), JSON.stringify(r, null, 2)); keyToId.set(r.photoKey, id); }
    res.redirect(303, '/admin#reports');
  });
  app.post('/admin/reports/:id/delete', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Delete from the reports page.');
    if (!ID_RE.test(id) || !readMeta(id)) return res.status(404).type('text/plain').send('Report not found.');
    for (const ext of ['.pdf', '.json', '.signed.pdf', '.email.pdf', '.signed.email.pdf']) { try { fs.unlinkSync(path.join(REPORTS_DIR, id + ext)); } catch (e) {} }
    try { fs.rmSync(photoDir(id), { recursive: true, force: true }); } catch (e) {}
    console.log('report deleted: ' + id);
    res.redirect(303, '/admin');
  });

  console.log(`reports: stored in ${REPORTS_DIR}${PERSISTENT ? '' : ' (NOT persistent: no volume attached)'}, admin ${ADMIN_PASSWORD ? 'enabled' : 'locked (ADMIN_PASSWORD not set)'}`);
}

// May this upload replace a stored report with an edited copy, without paying again? Only the phone that made it
// (same reference, finish time and private photo key), only for a report already paid for.
function editAllowed(m){
  m = m || {};
  if (!m.editedAt || !/^[a-f0-9]{32}$/.test(String(m.photoKey || '')) || !m.finalizedAt) return false;
  const key = crypto.createHash('sha256').update(clip(m.ref, 40) + '|' + clip(m.finalizedAt, 40)).digest('hex').slice(0, 12);
  const r = listReports().find(x => x.key === key);
  return !!(r && r.photoKey === m.photoKey && !(r.unpaid && !r.paidAt));
}

// Emails the person their report links (same answer whether or not anything matched).
async function emailMyReports(email, base){
  const L = shared.reportsForEmail ? shared.reportsForEmail(email) : [];
  console.log('my report: ' + (L.length ? L.length + ' report(s) emailed to ' : 'nothing found for ') + String(email).replace(/^(.).*@/, '$1…@'));
  if (!L.length || !RESEND_API_KEY) return L.length;
  const d = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
  const text = ['Hello,', '', L.length === 1 ? 'Here is the link to your report:' : 'Here are the links to your reports:', '',
    ...L.map(x => x.type + ' – ' + (x.address || 'your property') + (x.at ? ' (' + d(x.at) + ')' : '') + '\n' + base + '/report/' + x.key + '\n'),
    'Open the link to view the report and download the PDF. Every photograph is date and time stamped; tap one to see it full size.', '', 'Keep this email: the link is your access to the report.', '', 'DIY Inventory'].join('\n');
  try {
    const resp = await fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', { method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ from: REPORT_FROM_EMAIL, to: [email], subject: L.length === 1 ? 'Your report: ' + (L[0].address || 'your property') : 'Your DIY Inventory reports', text }, REPORT_TO_EMAIL ? { reply_to: REPORT_TO_EMAIL } : {})) });
    if (!resp.ok) console.error('my report email failed: HTTP ' + resp.status, (await resp.text().catch(() => '')).slice(0, 200));
  } catch (e) { console.error('my report email failed: ' + e.message); }
  return L.length;
}
module.exports = { reportsForLandlord: (e, p, n) => shared.reportsForLandlord ? shared.reportsForLandlord(e, p, n) : [], emailMyReports, reportForToken, agentsAll: () => readAgents(), agentDashKey, agentReports, agentDrafts, reportFileOf, addAgentCredits, agentByToken, photoFile: (key, n) => shared.photoFile ? shared.photoFile(key, n) : null, mount, editAllowed, deviceName, REPORTS_DIR, isOwner: signedIn, canonicalCode, codeAccess, useCode, codeLogin, saveMessage, clip, clientIp, limiter, notifyOwner, addAdminSection };
