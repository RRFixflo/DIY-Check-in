'use strict';
// Damp & mould report (£99, no VAT): a standalone, guided report that a TENANT makes to raise damp/mould with their
// landlord or managing agent, or a LANDLORD makes to raise it with their freeholder or managing agent. The report is
// addressed automatically to whoever is responsible, based on who is making it. It is a dated, photographic record
// "made to be used as evidence" — NOT a professional survey and NOT legal advice (said plainly throughout).
//
// Flow: /damp-and-mould-report (landing) → /damp-and-mould-report/new (guided builder, saved in the browser) →
//   POST /damp-and-mould-report/pay (stores the report + photos, creates a £99 card checkout via payments.js) →
//   provider → /damp-and-mould-report/done?ref= (verifies with the provider, builds the PDF, emails it, ntfy) →
//   /damp-and-mould-report/r/<id>-<token> (view / download the finished PDF).
// Storage: REPORTS_DIR/damp-reports/<id>/{report.json, photos/*.jpg, report.pdf}; index in damp-reports/index.json.
// Reuses: payments.createCheckout/verify (SumUp or Stripe), reports.notifyOwner (ntfy + owner email), Resend for the
// buyer/recipient copies, pdf-lib for the PDF. Same card account as /buy and floor plans.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const payments = require('./payments');

const PRICE = 99, PENCE = 9900, CURRENCY = 'GBP';
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const env = (k) => (process.env[k] || '').trim();
const rid = (n) => crypto.randomBytes(n || 12).toString('hex');
const fmtDate = (d) => new Date(d || Date.now()).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

// Severity bands (how bad the damp/mould is in a room): colour per level, like a damp-meter scale.
const SEV = {
  light: { label: 'Light', col: [0.78, 0.54, 0.18], note: 'surface mould or a small damp patch' },
  moderate: { label: 'Moderate', col: [0.82, 0.41, 0.12], note: 'spreading mould or clear, persistent damp' },
  severe: { label: 'Severe', col: [0.70, 0.29, 0.23], note: 'heavy mould, wet walls or damage to the room' },
};
const CAUSE = { condensation: 'Condensation (everyday moisture on cold surfaces)', penetrating: 'Penetrating damp (water getting in from outside)', rising: 'Rising damp (moisture from the ground)', leak: 'A leak (plumbing, roof or gutter)', unsure: 'Not sure' };
const AFFECTED = ['Walls', 'Ceiling', 'Window and reveals', 'Floor', 'Belongings or furniture', 'Sealant or grout'];
const DURATION = { lt1m: 'Less than a month', '1to6': '1 to 6 months', '6to12': '6 to 12 months', over1y: 'Over a year' };

function dir(REPORTS_DIR) { return path.join(REPORTS_DIR, 'damp-reports'); }
function ensure(d) { fs.mkdirSync(d, { recursive: true }); }
function readIndex(REPORTS_DIR) { try { return JSON.parse(fs.readFileSync(path.join(dir(REPORTS_DIR), 'index.json'), 'utf8')) || []; } catch (e) { return []; } }
function writeIndex(REPORTS_DIR, list) { const d = dir(REPORTS_DIR); ensure(d); const tmp = path.join(d, 'index.tmp.json'); fs.writeFileSync(tmp, JSON.stringify(list.slice(-2000))); fs.renameSync(tmp, path.join(d, 'index.json')); }
function readReport(REPORTS_DIR, id) { try { return JSON.parse(fs.readFileSync(path.join(dir(REPORTS_DIR), id, 'report.json'), 'utf8')); } catch (e) { return null; } }

// Who the report is addressed to, decided by who is making it.
function recipientRole(role) { return role === 'landlord' ? 'your freeholder or managing agent' : 'your landlord or managing agent'; }

async function sendEmail({ to, subject, text, html, attachments, replyTo, fromName }) {
  const key = env('RESEND_API_KEY'); if (!key || !to) return { ok: false, skipped: true };
  const from = env('REPORT_FROM_EMAIL') || 'DIY Inventory <onboarding@resend.dev>';
  const body = { from: fromName ? from.replace(/^[^<]*/, fromName + ' ') : from, to: Array.isArray(to) ? to : [to], subject, text };
  if (html) body.html = html; if (replyTo) body.reply_to = replyTo; if (attachments) body.attachments = attachments;
  try {
    const res = await fetch((env('RESEND_API_BASE') || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { ok: res.ok, status: res.status };
  } catch (e) { return { ok: false, error: e.message }; }
}

// ---------------------------------------------------------------------------------------------- the PDF (Propchecks style)
async function buildPdf(REPORTS_DIR, id, base) {
  const r = readReport(REPORTS_DIR, id); if (!r) throw new Error('no report');
  const doc = await PDFDocument.create();
  doc.setTitle('Damp & Mould Report — ' + (r.address || ''));
  doc.setAuthor('Prepared with DIY Inventory');
  const F = await doc.embedFont(StandardFonts.Helvetica), B = await doc.embedFont(StandardFonts.HelveticaBold), T = await doc.embedFont(StandardFonts.TimesRomanBold);
  const W = 595.28, H = 841.89, M = 48;
  const ink = rgb(0.17, 0.15, 0.13), soft = rgb(0.42, 0.39, 0.36), line = rgb(0.86, 0.83, 0.78), camel = rgb(0.61, 0.48, 0.29), paper = rgb(0.98, 0.967, 0.945), dark = rgb(0.17, 0.16, 0.15);
  const col = (c) => rgb(c[0], c[1], c[2]);
  const photoDir = path.join(dir(REPORTS_DIR), id, 'photos');
  const photoBytes = (name) => { try { return fs.readFileSync(path.join(photoDir, name)); } catch (e) { return null; } };
  async function embed(name) { const b = photoBytes(name); if (!b) return null; try { return await doc.embedJpg(b); } catch (e) { try { return await doc.embedPng(b); } catch (e2) { return null; } } }

  // pdf-lib's standard fonts are WinAnsi-only: replace smart punctuation and drop anything outside Latin-1 (incl. emoji in user notes), so no character can crash the build.
  const safe = (s) => String(s == null ? '' : s).replace(/[\u2018\u2019\u201A\u201B]/g, "'").replace(/[\u201C\u201D\u201E]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[\u2713\u2714\u2302]/g, '').replace(/[\u2022\u25AA\u25A0\u2219]/g, '-').replace(/\u00A0/g, ' ').replace(/[^\x09\x0A\x0D\x20-\xFF]/g, '');
  let pg, y;
  const foot = (p) => { p.drawText(safe('Damp & mould report · ' + (r.address || '') + ' · prepared ' + fmtDate(r.createdAt)), { x: M, y: 30, size: 7.5, font: F, color: soft }); p.drawText('Page ' + doc.getPageIndices().length, { x: W - M - 48, y: 30, size: 7.5, font: F, color: soft }); };
  function newPage() { pg = doc.addPage([W, H]); y = H - M; foot(pg); return pg; }
  const tx = (s, x, yy, f, size, c) => pg.drawText(safe(s), { x, y: yy, size, font: f || F, color: c || ink });
  function wrap(s, f, size, max) { const words = safe(s).split(/\s+/); const lines = []; let cur = ''; for (const w of words) { const t = cur ? cur + ' ' + w : w; if (f.widthOfTextAtSize(t, size) > max && cur) { lines.push(cur); cur = w; } else cur = t; } if (cur) lines.push(cur); return lines; }
  function para(s, f, size, c, lh, x, maxw) { x = x == null ? M : x; maxw = maxw || (W - 2 * M); for (const ln of wrap(s, f || F, size, maxw)) { if (y < M + 50) { newPage(); } tx(ln, x, y, f || F, size, c || ink); y -= (lh || size + 4); } }
  const need = (h) => { if (y - h < M + 46) newPage(); };
  function kicker(s, x, yy) { tx(String(s).toUpperCase(), x == null ? M : x, yy == null ? y : yy, B, 8.5, camel); }
  function sectionHead(n, title, sub) { need(74); tx(n, M, y - 24, B, 30, rgb(0.80, 0.78, 0.74)); tx(title, M + 58, y - 18, B, 19, ink); if (sub) tx(sub, M + 58, y - 34, F, 10, soft); y -= (sub ? 44 : 30); pg.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.8, color: line }); y -= 22; }

  // ---- COVER
  newPage();
  // header
  pg.drawRectangle({ x: M, y: H - M - 2, width: 20, height: 18, color: camel, borderColor: camel });
  tx('⌂', M + 4, H - M + 1, B, 14, rgb(1, 1, 1));
  tx('DIY Inventory', M + 28, H - M + 1, B, 14, ink);
  tx('DAMP & MOULD REPORT', W - M - B.widthOfTextAtSize('DAMP & MOULD REPORT', 9), H - M + 2, B, 9, camel);
  // cover photo
  const coverImg = await embed(r.coverPhoto || (r.rooms[0] && r.rooms[0].photos && r.rooms[0].photos[0]) || '');
  const cph = 300, cpw = W - 2 * M, cy = H - M - 20 - cph;
  if (coverImg) { const d = coverImg.scaleToFit(cpw, cph); pg.drawImage(coverImg, { x: M + (cpw - d.width) / 2, y: cy + (cph - d.height) / 2, width: d.width, height: d.height }); pg.drawRectangle({ x: M, y: cy, width: cpw, height: cph, borderColor: line, borderWidth: 1 }); }
  else { pg.drawRectangle({ x: M, y: cy, width: cpw, height: cph, color: paper, borderColor: line, borderWidth: 1 }); tx('Damp & mould', M + 20, cy + cph / 2, T, 20, rgb(0.8, 0.78, 0.74)); }
  y = cy - 36;
  pg.drawRectangle({ x: M, y: y - 40, width: 4, height: 54, color: camel });
  tx('Damp & Mould', M + 18, y, T, 30, ink); tx('Report', M + 18, y - 34, T, 30, ink); y -= 60;
  tx(r.address || '', M + 18, y, F, 13, camel); y -= 40;
  pg.drawLine({ start: { x: M, y }, end: { x: M + 220, y }, thickness: 0.8, color: line });
  pg.drawLine({ start: { x: W / 2 + 10, y }, end: { x: W - M, y }, thickness: 0.8, color: line }); y -= 16;
  kicker('Prepared by', M, y); kicker('Report date', W / 2 + 10, y); y -= 16;
  tx(r.reporterName || '', M, y, B, 12, ink); tx(fmtDate(r.createdAt), W / 2 + 10, y, B, 12, ink);
  // dark footer block
  const fby = M + 60;
  pg.drawRectangle({ x: M, y: fby, width: W - 2 * M, height: 78, color: dark });
  tx('Prepared with DIY Inventory', M + 18, fby + 54, B, 10, rgb(1, 1, 1));
  tx('A dated, photographic damp & mould report', M + 18, fby + 40, F, 9, rgb(0.85, 0.84, 0.82));
  tx('diyinventory.co.uk', M + 18, fby + 26, F, 9, rgb(0.85, 0.84, 0.82));
  wrap('This is a record made to be used as evidence. It is not a professional survey and not legal advice.', F, 8.5, 230).forEach((l, i) => tx(l, W - M - 248, fby + 54 - i * 12, F, 8.5, rgb(0.82, 0.81, 0.79)));

  // ---- CONTENTS + IN SHORT
  newPage();
  const toc = [['01', 'About this report', 'Who made it and what it is for'], ['02', 'The property', 'Who this report is for'], ['03', 'Room by room', 'What was found, with photos'], ['04', 'What I am asking for', 'Addressed to who is responsible']];
  for (const [n, t, d] of toc) { tx(n, M, y - 4, B, 13, camel); tx(t, M + 42, y - 4, B, 13, ink); const rw = F.widthOfTextAtSize(d, 9.5); tx(d, W - M - rw, y - 4, F, 9.5, soft); y -= 10; for (let x = M + 42 + B.widthOfTextAtSize(t, 13) + 8; x < W - M - rw - 8; x += 5) pg.drawText('.', { x, y: y + 2, size: 8, font: F, color: line }); y -= 20; }
  y -= 10;
  // IN SHORT panel
  const summary = r.summary || autoSummary(r);
  const slines = wrap(summary, F, 10.5, W - 2 * M - 36);
  const ph = 22 + slines.length * 15 + 14;
  need(ph + 10); pg.drawRectangle({ x: M, y: y - ph, width: W - 2 * M, height: ph, color: paper });
  tx('IN SHORT', M + 18, y - 20, B, 8.5, camel); let yy = y - 38; for (const l of slines) { tx(l, M + 18, yy, F, 10.5, ink); yy -= 15; } y -= ph + 24;

  // ---- 01 ABOUT
  sectionHead('01', 'About this report');
  para('This report records the damp and mould at ' + (r.address || 'the property') + ', with dated photographs, so it can be given to ' + recipientRole(r.role) + ' as evidence that the problem exists and needs putting right.', F, 10.5, ink, 15);
  y -= 6; para('It was prepared by ' + (r.reporterName || 'the person named on the cover') + ', who ' + (r.role === 'landlord' ? 'owns or manages the property' : 'lives in the property') + '. It is a plain, honest record of what can be seen. It is not a professional damp survey, it does not open up walls or use specialist equipment, and it is not legal advice.', F, 10.5, ink, 15);
  y -= 10; kicker('How bad each room is'); y -= 16;
  const bands = [['Light', SEV.light], ['Moderate', SEV.moderate], ['Severe', SEV.severe]];
  const bw = (W - 2 * M - 16) / 3; let bx = M;
  for (const [lab, s] of bands) { pg.drawRectangle({ x: bx, y: y - 34, width: bw, height: 34, color: col(s.col) }); tx(lab, bx + 10, y - 15, B, 11, rgb(1, 1, 1)); wrap(s.note, F, 7.5, bw - 16).slice(0, 2).forEach((l, i) => tx(l, bx + 10, y - 25 - i * 9, F, 7.5, rgb(1, 1, 1))); bx += bw + 8; }
  y -= 50;

  // ---- 02 THE PROPERTY
  sectionHead('02', 'The property', 'Who this report is for');
  const rows = [
    ['Prepared by', r.reporterName, r.role === 'landlord' ? 'Role' : 'Role', r.role === 'landlord' ? 'Landlord / owner' : 'Tenant'],
    ['Property address', r.address, 'Report date', fmtDate(r.createdAt)],
    ['Addressed to', (r.recipientName || '') + (r.recipientName ? ' — ' : '') + recipientRole(r.role), 'Their email', r.recipientEmail || 'Not given'],
    ['Reporter email', r.reporterEmail, 'Reference', r.reference || '—'],
  ];
  for (const [l1, v1, l2, v2] of rows) { need(44); const colw = (W - 2 * M - 24) / 2; kicker(l1, M, y); kicker(l2, M + colw + 24, y); y -= 14; para2(v1, M, colw); const save = y; y = save; para2keep(v2, M + colw + 24, colw); y = Math.min(save, y) - 8; pg.drawLine({ start: { x: M, y: y + 2 }, end: { x: W - M, y: y + 2 }, thickness: 0.5, color: line }); y -= 10; }
  function para2(v, x, w) { for (const ln of wrap(v || '—', F, 10.5, w)) { tx(ln, x, y, F, 10.5, ink); y -= 14; } }
  function para2keep(v, x, w) { let yy2 = y; for (const ln of wrap(v || '—', F, 10.5, w)) { tx(ln, x, yy2, F, 10.5, ink); yy2 -= 14; } }
  if (r.propertyType || r.occupants) { need(30); kicker('Also noted'); y -= 14; para([r.propertyType ? 'Property type: ' + r.propertyType : '', r.occupants ? 'Occupants: ' + r.occupants : ''].filter(Boolean).join('   ·   '), F, 10, soft, 14); }

  // ---- 03 ROOM BY ROOM
  sectionHead('03', 'Room by room', 'What was found, with dated photos');
  let rno = 0;
  for (const room of r.rooms) {
    rno++;
    const s = SEV[room.severity] || SEV.moderate;
    need(60);
    // header bar
    pg.drawRectangle({ x: M, y: y - 26, width: W - 2 * M, height: 26, color: paper });
    pg.drawRectangle({ x: M, y: y - 26, width: 30, height: 26, color: dark });
    tx('3.' + rno, M + 5, y - 18, B, 9, rgb(1, 1, 1));
    tx(room.name || ('Room ' + rno), M + 40, y - 18, B, 12.5, ink);
    const tag = s.label.toUpperCase();
    const tw = B.widthOfTextAtSize(tag, 8) + 16; pg.drawRectangle({ x: W - M - tw, y: y - 22, width: tw, height: 18, color: col(s.col) }); tx(tag, W - M - tw + 8, y - 16, B, 8, rgb(1, 1, 1));
    y -= 38;
    const facts = [room.affected && room.affected.length ? 'Affected: ' + room.affected.join(', ') : '', room.cause ? 'Likely cause: ' + (CAUSE[room.cause] || room.cause) : '', room.duration ? 'Present for: ' + (DURATION[room.duration] || room.duration) : ''].filter(Boolean).join('    ·    ');
    if (facts) { para(facts, B, 9.5, soft, 13); y -= 2; }
    if (room.notes) { para(room.notes, F, 10.5, ink, 15); }
    y -= 6;
    // photos 4-up
    const photos = room.photos || [];
    const per = 4, gap = 8, iw = (W - 2 * M - gap * (per - 1)) / per, ih = iw * 0.75;
    for (let i = 0; i < photos.length; i++) {
      if (i % per === 0) { need(ih + 20); }
      const img = await embed(photos[i]);
      const cx = M + (i % per) * (iw + gap);
      if (img) { const d = img.scaleToFit(iw, ih); pg.drawImage(img, { x: cx + (iw - d.width) / 2, y: y - ih + (ih - d.height) / 2, width: d.width, height: d.height }); }
      pg.drawRectangle({ x: cx, y: y - ih, width: iw, height: ih, borderColor: line, borderWidth: 0.8 });
      tx('Photo 3.' + rno + '.' + (i + 1), cx, y - ih - 10, F, 7.5, soft);
      if (i % per === per - 1 || i === photos.length - 1) y -= ih + 22;
    }
    y -= 10;
  }

  // ---- 04 WHAT I'M ASKING FOR (the complaint, addressed to the recipient)
  sectionHead('04', 'What I am asking for', 'Addressed to ' + recipientRole(r.role));
  para('To ' + (r.recipientName || recipientRole(r.role)) + ',', B, 11, ink, 16); y -= 4;
  const worst = worstSeverity(r);
  para('There is ' + (worst ? SEV[worst].label.toLowerCase() + ' ' : '') + 'damp and mould at ' + (r.address || 'the property') + ', shown in the dated photographs in this report. ' + (r.rooms.length > 1 ? 'It affects ' + r.rooms.length + ' rooms.' : '') + ' I am asking you to arrange for it to be inspected and put right.', F, 10.5, ink, 15);
  y -= 6;
  if (r.health) { para('Health: ' + r.health, F, 10.5, ink, 15); y -= 4; }
  if (r.vulnerable) { para('There are children, elderly or vulnerable people living in the home.', F, 10.5, ink, 15); y -= 4; }
  if (r.reportedBefore) { para('This has been raised before' + (r.reportedWhen ? ' (' + r.reportedWhen + ')' : '') + '.' + (r.reportedResponse ? ' ' + r.reportedResponse : ''), F, 10.5, ink, 15); y -= 4; }
  y -= 6; kicker('For reference'); y -= 15;
  const refText = r.role === 'landlord'
    ? 'Under most leases the freeholder or managing agent is responsible for the structure, roof and common parts, and for keeping the building watertight. Where the damp comes from those parts, I am asking you to investigate and carry out the repairs, and to confirm a timescale.'
    : 'A rented home must be free from serious damp and mould under the Homes (Fitness for Human Habitation) Act 2018 and the Landlord and Tenant Act 1985. If this is a social or council tenancy, Awaab\u2019s Law and the Housing Ombudsman also apply. I am asking you to inspect the property, find the cause, and carry out the repairs, and to confirm a timescale.';
  para(refText, F, 10, soft, 14);
  y -= 8; para('This is general information, not legal advice. For advice specific to your situation, contact Citizens Advice, Shelter or a solicitor.', F, 8.5, soft, 12);
  y -= 16; para('From: ' + (r.reporterName || '') + (r.reporterEmail ? '  ·  ' + r.reporterEmail : '') + '  ·  ' + fmtDate(r.createdAt), B, 10, ink, 14);

  const bytes = await doc.save();
  const out = path.join(dir(REPORTS_DIR), id, 'report.pdf');
  fs.writeFileSync(out, bytes);
  return out;
}

function worstSeverity(r) { const order = ['severe', 'moderate', 'light']; for (const s of order) if ((r.rooms || []).some((x) => x.severity === s)) return s; return ''; }
function autoSummary(r) {
  const rooms = (r.rooms || []).map((x) => x.name).filter(Boolean);
  const where = rooms.length > 1 ? rooms.slice(0, -1).join(', ') + ' and ' + rooms[rooms.length - 1] : rooms.join('');
  const causes = [...new Set((r.rooms || []).map((x) => x.cause).filter(Boolean))].map((c) => (CAUSE[c] || c).replace(/\s*\(.*\)$/, '').toLowerCase());
  const w = worstSeverity(r);
  return 'Damp and mould' + (where ? ' in the ' + where : '') + (w ? ', at its worst ' + SEV[w].label.toLowerCase() : '') + (causes.length ? '. The likely cause is ' + causes.join(' and ') : '') + '. The dated photographs in this report show the problem, which needs to be inspected and put right.';
}

function mount(app, ctx) {
  ctx = ctx || {};
  const REPORTS_DIR = ctx.REPORTS_DIR, renderPage = ctx.renderPage, clientIp = ctx.clientIp || (() => ''), limiter = ctx.limiter || (() => true);
  const notify = ctx.notify || (() => {}), isOwner = ctx.isOwner || (() => false), track = ctx.track || (() => {});
  const PUBLIC_BASE = (ctx.PUBLIC_BASE || '').replace(/\/+$/, '');
  const addAdminSection = ctx.addAdminSection;
  ensure(dir(REPORTS_DIR));
  const payLimit = limiter(10, 60 * 60 * 1000); // 10 attempts / IP / hour
  const configured = () => !!payments.provider();

  // -------------------------------------------------------------------- landing page
  const LAND = '/damp-and-mould-report';
  app.get(LAND, (req, res) => {
    const body = `<style>.steps3{display:grid;gap:16px;margin:12px 0 26px}@media(min-width:720px){.steps3{grid-template-columns:repeat(3,1fr)}}.steps3 .step{background:#fff;border:1px solid var(--line,#e4e8ee);border-radius:14px;padding:18px}.steps3 .step b{display:block;margin:0 0 6px}.fineprint{color:var(--muted,#5c6775);font-size:14px;margin:18px 0}.damp-ticks{list-style:none;padding:0;margin:8px 0 18px}.damp-ticks li{padding:4px 0 4px 26px;position:relative}.damp-ticks li:before{content:"✓";position:absolute;left:0;color:#9b7a4b;font-weight:800}
.hero .wrap{grid-template-columns:.92fr 1.08fr!important;align-items:center!important}
@media(max-width:820px){.hero .wrap{grid-template-columns:1fr!important}}
.damp-copy h1{font-size:clamp(30px,3.4vw,46px)!important;line-height:1.06!important;letter-spacing:-.02em!important;margin:8px 0 14px!important}
.damp-copy .lead{max-width:52ch}
.damp-credit{grid-column:1/-1}
.damp-shots{position:relative;min-height:430px}
.damp-shots figure{margin:0;position:absolute;border-radius:12px;overflow:hidden;background:#fff;box-shadow:0 18px 44px rgba(20,28,45,.22);border:4px solid #fff}
.damp-shots img{display:block;width:100%;height:100%;object-fit:cover}
.damp-shots .s1{width:62%;left:0;top:0;aspect-ratio:4/3;z-index:2}
.damp-shots .s2{width:50%;right:0;top:20%;aspect-ratio:4/3;z-index:3}
.damp-shots .s3{width:54%;left:16%;bottom:0;aspect-ratio:4/3;z-index:1}
.damp-shots figcaption{position:absolute;right:6px;bottom:6px;background:rgba(18,22,30,.72);color:#fff;font:600 10px/1 Inter,system-ui,sans-serif;padding:4px 6px;border-radius:5px;letter-spacing:.02em}
.damp-shots .tag{position:absolute;z-index:4;top:7%;left:-4px;background:#b2493b;color:#fff;font:700 11px/1 Inter,sans-serif;padding:6px 10px;border-radius:7px;box-shadow:0 6px 16px rgba(0,0,0,.25)}
.damp-credit{color:var(--muted,#8a8578);font-size:11px;margin:16px 0 0}.damp-credit a{color:inherit}
@media(max-width:820px){.damp-shots{min-height:0;display:grid;grid-template-columns:1fr 1fr;gap:10px;max-width:430px;margin:0 auto}.damp-shots figure{position:static!important;width:auto!important;inset:auto!important;aspect-ratio:4/3}.damp-shots .s1{grid-column:1/-1}.damp-shots .tag{top:10px;left:10px}}</style>
<section class="hero masthead"><div class="wrap">
<div class="damp-shots" aria-label="Examples of damp and mould in homes">
<span class="tag">Severe</span>
<figure class="s1"><img src="/damp/mould-bathroom.jpg" alt="Black mould along a bathroom ceiling corner" loading="eager" width="1024" height="768"><figcaption>12/11/2026 09:14</figcaption></figure>
<figure class="s2"><img src="/damp/damp-wall.jpg" alt="Damp and mould spreading up a wall" loading="lazy" width="1024" height="768"><figcaption>12/11/2026 09:21</figcaption></figure>
<figure class="s3"><img src="/damp/mould-ceiling.jpg" alt="Mould spots across a ceiling" loading="lazy" width="1024" height="768"><figcaption>12/11/2026 09:27</figcaption></figure>
</div>
<div class="damp-copy">
<span class="kicker">Damp & mould · £${PRICE}, no VAT</span>
<h1>Make a <em>damp &amp; mould report</em> that gets taken seriously</h1>
<p class="lead">A dated, photographic report you fill in on your phone. Tenants use it to raise damp and mould with their landlord or agent; landlords use it to raise it with their freeholder or managing agent. It is <strong>made to be used as evidence</strong>, and it is addressed automatically to whoever is responsible.</p>
<div class="cta"><a class="btn primary" href="${LAND}/new">Start your report</a><a class="btn ghost" href="#how">How it works</a></div>
<p class="price-note">Free to fill in. £${PRICE} to download and send. No subscription, no VAT.</p>
</div>
<p class="damp-credit">Example photos: <a href="https://www.flickr.com/photos/89953410@N00/1779849027" rel="nofollow">sermoa</a>, <a href="https://www.flickr.com/photos/22327904@N05/3564681451" rel="nofollow">seishin17</a>, <a href="https://www.flickr.com/photos/14023865@N06/3419646308" rel="nofollow">stevefaeembra</a> · CC BY / BY-SA 2.0. The report uses your own photos.</p>
</div></section>
<section id="how" class="band"><div class="wrap">
<h2>How it works</h2>
<div class="steps3">
<div class="step"><b>1 · Who you are</b><p>Say whether you are the tenant or the landlord. The report is then addressed to the right person — your landlord/agent, or your freeholder/agent.</p></div>
<div class="step"><b>2 · Room by room</b><p>Add each affected room with a few taps: how bad it is, what is affected, the likely cause, how long it has been there, and photos. Every photo is stamped with the date and time.</p></div>
<div class="step"><b>3 · Download &amp; send</b><p>Pay £${PRICE} and get a clean PDF report with a cover, a summary, room-by-room photos and a clear request to inspect and repair — ready to email.</p></div>
</div>
<h2>What goes in it</h2>
<ul class="damp-ticks">
<li>A professional-looking cover with your property photo and address</li>
<li>An “in short” summary of the damp and mould and its likely cause</li>
<li>Every affected room, graded Light / Moderate / Severe, with dated photos</li>
<li>A clear, factual request addressed to whoever is responsible, with the relevant tenant or leaseholder responsibilities noted</li>
<li>Health and vulnerability, and whether it has been reported before</li>
</ul>
<p class="fineprint">This is a record you make yourself, to be used as evidence. It is <strong>not a professional damp survey</strong> and <strong>not legal advice</strong>. For advice on your situation, contact Citizens Advice, Shelter or a solicitor.</p>
<div class="cta"><a class="btn primary" href="${LAND}/new">Start your report — £${PRICE}</a></div>
</div></section>
<section class="band" style="background:#faf7f2"><div class="wrap">
<span class="kicker">Council or housing association tenant?</span>
<h2>Awaab’s Law: your landlord has to act</h2>
<p>If you rent from a council or a housing association in England, <strong>Awaab’s Law</strong> sets time limits for social landlords to investigate and fix damp and mould once it is reported — and the Housing Ombudsman can be asked to step in if they don’t. The hard part is proving you reported it, and when.</p>
<p>That is exactly what this report gives you: a dated, photographic record of the damp and mould, room by room, addressed to your landlord. It puts the problem in writing with the date on it, so there is a clear record of when they were told and what they were told about.</p>
<ul class="damp-ticks">
<li>Dated photos of every affected room, so the timeline is clear</li>
<li>Addressed to your landlord or managing agent, ready to send</li>
<li>Notes health and vulnerable people in the home, which raise the priority</li>
<li>A record you can give to the Housing Ombudsman or an adviser if it isn’t sorted</li>
</ul>
<p class="fineprint">Awaab’s Law and the exact timescales apply to social housing in England and are being rolled out in stages. This is general information, not legal advice — for your situation, speak to Citizens Advice, Shelter or your council’s environmental health team.</p>
<div class="cta"><a class="btn primary" href="${LAND}/new">Start your report — £${PRICE}</a><a class="btn ghost" href="/contact">Ask us a question</a></div>
</div></section>`;
    res.send(renderPage({ key: '', path: LAND, title: 'Damp & mould report — £' + PRICE + ' | DIY Inventory', desc: 'Make a dated, photographic damp and mould report on your phone. For tenants raising it with a landlord, and landlords raising it with a freeholder. £' + PRICE + ', no VAT. Made to be used as evidence.', body, jsonld: [{ '@context': 'https://schema.org', '@type': 'Product', name: 'Damp & mould report', description: 'A dated, photographic damp and mould report, prepared by the tenant or landlord and addressed to whoever is responsible.', offers: { '@type': 'Offer', price: PRICE.toFixed(2), priceCurrency: CURRENCY, url: (PUBLIC_BASE || '') + LAND } }] }, req));
  });

  // -------------------------------------------------------------------- the guided builder (standalone, saved in the browser)
  app.get(LAND + '/new', (req, res) => {
    res.set('X-Robots-Tag', 'noindex').type('html').send(builderHtml({ LAND, PRICE, configured: configured() }));
  });

  // -------------------------------------------------------------------- pay: store the report + photos, create a £99 checkout
  app.post(LAND + '/pay', require('express').json({ limit: '45mb' }), async (req, res) => {
    if (!payLimit(clientIp(req))) return res.status(429).json({ ok: false, error: 'Too many attempts from here. Please try again later.' });
    if (!configured()) return res.status(503).json({ ok: false, error: 'Card payments are being switched on. Please contact us.' });
    const d = req.body || {};
    // validate the essentials
    const role = d.role === 'landlord' ? 'landlord' : 'tenant';
    if (!d.address || !d.reporterName || !/.+@.+\..+/.test(String(d.reporterEmail || ''))) return res.status(400).json({ ok: false, error: 'Please give the property address, your name and a valid email.' });
    if (!Array.isArray(d.rooms) || !d.rooms.length) return res.status(400).json({ ok: false, error: 'Please add at least one affected room.' });
    const id = rid(12), token = crypto.randomBytes(16).toString('base64url');
    const rdirp = path.join(dir(REPORTS_DIR), id), photoDir = path.join(rdirp, 'photos'); ensure(photoDir);
    // decode and store photos (data URLs → files), keeping only file names on the report
    const saveDataUrl = (durl, name) => { const m = /^data:image\/(jpe?g|png);base64,(.+)$/i.exec(String(durl || '')); if (!m) return false; const buf = Buffer.from(m[2], 'base64'); if (buf.length > 8 * 1024 * 1024) return false; fs.writeFileSync(path.join(photoDir, name), buf); return true; };
    const rooms = [];
    d.rooms.slice(0, 12).forEach((room, ri) => {
      const photos = [];
      (room.photos || []).slice(0, 12).forEach((p, pi) => { const name = 'r' + ri + '_' + pi + '.jpg'; if (saveDataUrl(p, name)) photos.push(name); });
      rooms.push({ name: String(room.name || '').slice(0, 80), severity: ['light', 'moderate', 'severe'].includes(room.severity) ? room.severity : 'moderate', affected: (room.affected || []).filter((x) => AFFECTED.includes(x)).slice(0, 6), cause: Object.keys(CAUSE).includes(room.cause) ? room.cause : '', duration: Object.keys(DURATION).includes(room.duration) ? room.duration : '', notes: String(room.notes || '').slice(0, 1200), photos });
    });
    let coverPhoto = '';
    if (d.coverPhoto) { if (saveDataUrl(d.coverPhoto, 'cover.jpg')) coverPhoto = 'cover.jpg'; }
    const clip = (s, n) => String(s || '').slice(0, n);
    const report = { id, token, role, address: clip(d.address, 200), reporterName: clip(d.reporterName, 120), reporterEmail: clip(d.reporterEmail, 160), recipientName: clip(d.recipientName, 160), recipientEmail: clip(d.recipientEmail, 160), reference: clip(d.reference, 80), propertyType: clip(d.propertyType, 80), occupants: clip(d.occupants, 120), health: clip(d.health, 600), vulnerable: !!d.vulnerable, reportedBefore: !!d.reportedBefore, reportedWhen: clip(d.reportedWhen, 80), reportedResponse: clip(d.reportedResponse, 600), summary: clip(d.summary, 1200), coverPhoto, rooms, createdAt: Date.now(), paidAt: 0 };
    fs.writeFileSync(path.join(rdirp, 'report.json'), JSON.stringify(report));
    const list = readIndex(REPORTS_DIR); list.push({ id, address: report.address, role, reporterName: report.reporterName, reporterEmail: report.reporterEmail, createdAt: report.createdAt, paidAt: 0, rooms: rooms.length }); writeIndex(REPORTS_DIR, list);
    const ref = rid(12);
    fs.writeFileSync(path.join(rdirp, 'pay.json'), JSON.stringify({ ref }));
    const urls = (p) => (PUBLIC_BASE || ('https://' + req.get('host'))) + p;
    try {
      const c = await payments.createCheckout({ ref, amountPence: PENCE, name: 'Damp & mould report', detail: report.address, email: report.reporterEmail, returnUrl: urls(LAND + '/done?ref=' + ref + '&id=' + id), cancelUrl: urls(LAND + '/new?cancelled=1'), hookUrl: urls(LAND + '/done?ref=' + ref + '&id=' + id), tag: 'damp' });
      fs.writeFileSync(path.join(rdirp, 'pay.json'), JSON.stringify({ ref, provider: c.provider, providerId: c.id }));
      track(req, 'damp_report_started', PRICE, 'damp');
      return res.json({ ok: true, url: c.url, id });
    } catch (e) { console.error('damp: checkout failed: ' + e.message); return res.status(502).json({ ok: false, error: 'Could not start the payment. Please try again.' }); }
  });

  // -------------------------------------------------------------------- done: verify, build the PDF, deliver
  app.get(LAND + '/done', async (req, res) => {
    const id = String(req.query.id || '').replace(/[^a-f0-9]/g, ''), ref = String(req.query.ref || '').replace(/[^a-f0-9]/g, '');
    const report = id && readReport(REPORTS_DIR, id); if (!report) return res.status(404).type('html').send(donePage({ LAND, state: 'notfound' }));
    let pay = {}; try { pay = JSON.parse(fs.readFileSync(path.join(dir(REPORTS_DIR), id, 'pay.json'), 'utf8')); } catch (e) {}
    if (!report.paidAt) {
      let v; try { v = await payments.verify({ provider: pay.provider, providerId: pay.providerId, ref: pay.ref || ref, amountPence: PENCE, tag: 'damp' }); } catch (e) { v = { paid: false }; }
      if (!v.paid) { const n = Math.max(0, Math.min(10, parseInt(req.query.n, 10) || 0)); return res.type('html').send(donePage({ LAND, state: 'checking', id, ref, n })); }
      report.paidAt = Date.now(); report.providerRef = v.providerRef || '';
      fs.writeFileSync(path.join(dir(REPORTS_DIR), id, 'report.json'), JSON.stringify(report));
      const list = readIndex(REPORTS_DIR); const row = list.find((x) => x.id === id); if (row) { row.paidAt = report.paidAt; writeIndex(REPORTS_DIR, list); }
      try { await buildPdf(REPORTS_DIR, id, PUBLIC_BASE); } catch (e) { console.error('damp: PDF build failed for ' + id + ': ' + e.message); }
      track(req, 'damp_report_purchase', PRICE, 'damp');
      notify({ title: 'Damp & mould report sold: £' + PRICE, message: [report.address, report.reporterName + ' · ' + report.reporterEmail, (report.role === 'landlord' ? 'Landlord → freeholder/agent' : 'Tenant → landlord/agent') + ' · ' + report.rooms.length + ' room(s)'].join('\n'), tags: ['moneybag', 'droplet'], click: PUBLIC_BASE ? PUBLIC_BASE + '/admin#damp' : '', email: true });
      // email the report to the person who made it, PDF attached
      deliver(id).catch((e) => console.error('damp: deliver failed: ' + e.message));
    }
    return res.redirect(LAND + '/r/' + id + '-' + report.token);
  });

  async function deliver(id) {
    const report = readReport(REPORTS_DIR, id); if (!report || report.delivered) return;
    const pdfPath = path.join(dir(REPORTS_DIR), id, 'report.pdf');
    if (!fs.existsSync(pdfPath)) { try { await buildPdf(REPORTS_DIR, id); } catch (e) { return; } }
    const link = (PUBLIC_BASE || '') + LAND + '/r/' + id + '-' + report.token;
    let attachments; try { const b = fs.readFileSync(pdfPath); if (b.length < 20 * 1024 * 1024) attachments = [{ filename: 'Damp-and-mould-report.pdf', content: b.toString('base64') }]; } catch (e) {}
    const txt = 'Your damp & mould report for ' + report.address + ' is ready.\n\nIt is attached as a PDF, and you can also open it here:\n' + link + '\n\nSend it to ' + recipientRole(report.role) + '. It is a record made to be used as evidence; it is not a professional survey or legal advice.\n\n— DIY Inventory';
    const r1 = await sendEmail({ to: report.reporterEmail, subject: 'Your damp & mould report: ' + report.address, text: txt, attachments, replyTo: env('REPORT_TO_EMAIL') || undefined, fromName: 'DIY Inventory' });
    report.delivered = Date.now(); report.deliveredOk = !!r1.ok; fs.writeFileSync(path.join(dir(REPORTS_DIR), id, 'report.json'), JSON.stringify(report));
  }

  // -------------------------------------------------------------------- view / download the finished report
  app.get(LAND + '/r/:idtoken', async (req, res) => {
    const m = /^([a-f0-9]{8,})-(.+)$/.exec(String(req.params.idtoken || '')); if (!m) return res.status(404).type('html').send(donePage({ LAND, state: 'notfound' }));
    const id = m[1], token = m[2], report = readReport(REPORTS_DIR, id);
    if (!report || report.token !== token) { if (!(isOwner(req) && report)) return res.status(404).type('html').send(donePage({ LAND, state: 'notfound' })); }
    if (!report.paidAt && !isOwner(req)) return res.status(402).type('html').send(donePage({ LAND, state: 'unpaid', id, token }));
    res.set('X-Robots-Tag', 'noindex, nofollow');
    if (String(req.query.download || '') === '1' || req.query.pdf !== undefined) {
      const pdfPath = path.join(dir(REPORTS_DIR), id, 'report.pdf');
      if (!fs.existsSync(pdfPath)) { try { await buildPdf(REPORTS_DIR, id); } catch (e) { return res.status(500).send('Report not ready yet, please try again in a moment.'); } }
      res.set('Content-Type', 'application/pdf').set('Content-Disposition', (req.query.pdf !== undefined ? 'inline' : 'attachment') + '; filename="Damp-and-mould-report.pdf"');
      return res.send(fs.readFileSync(pdfPath));
    }
    return res.type('html').send(donePage({ LAND, state: 'ready', id, token, report }));
  });

  // -------------------------------------------------------------------- admin section
  if (addAdminSection) addAdminSection(() => {
    const list = readIndex(REPORTS_DIR).slice().reverse();
    const paid = list.filter((x) => x.paidAt).length;
    const rows = list.slice(0, 200).map((x) => `<tr><td><b>${esc(x.address || '—')}</b><div class="sub">${esc(x.reporterName || '')} · ${esc(x.reporterEmail || '')} · ${x.role === 'landlord' ? 'landlord→freeholder' : 'tenant→landlord'} · ${x.rooms || 0} room(s)</div></td>
<td>${x.paidAt ? '£' + PRICE + ' paid' : '<span style="color:#9a6a10">not paid</span>'}<div class="sub">${new Date(x.createdAt).toLocaleDateString('en-GB')}</div></td>
<td>${x.paidAt ? `<a href="${LAND}/r/${esc(x.id)}?pdf" target="_blank" rel="noopener">View PDF</a> · <a href="${LAND}/r/${esc(x.id)}?download=1">⬇</a>` : `<a href="${LAND}/r/${esc(x.id)}?pdf" target="_blank" rel="noopener">Preview</a>`}</td></tr>`).join('');
    return `<details id="damp"${paid && list.some((x) => x.paidAt && Date.now() - x.paidAt < 7 * 864e5) ? ' open' : ''}><summary>💧 Damp & mould reports (${paid} paid${list.length - paid ? ', ' + (list.length - paid) + ' unpaid' : ''})</summary>
<p class="sub">£${PRICE} damp & mould reports made by tenants and landlords. ${configured() ? '' : '<b>Card payments not configured.</b> '}</p>
${list.length ? `<table><tr><th>Report</th><th>Status</th><th>PDF</th></tr>${rows}</table>` : '<p class="sub">No damp & mould reports yet.</p>'}</details>`;
  });

  return { paths: [LAND] };
};

// ---------------------------------------------------------------------------------------------- the done/view page chrome
function donePage({ LAND, state, id, ref, token, report, n }) {
  const head = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Damp & mould report · DIY Inventory</title>
${state === 'checking' && n < 10 ? `<meta http-equiv="refresh" content="3;url=${LAND}/done?ref=${ref}&id=${id}&n=${n + 1}">` : ''}
<style>body{font:17px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#17202e;background:#f5f7fa;margin:0}.wrap{max-width:620px;margin:0 auto;padding:40px 18px}.card{background:#fff;border:1px solid #e4e8ee;border-radius:16px;padding:26px}h1{font-size:24px;margin:0 0 10px}a.btn{display:inline-block;background:#1B2A4A;color:#fff;text-decoration:none;padding:12px 20px;border-radius:999px;font-weight:700;margin:6px 8px 0 0}a.btn.ghost{background:#fff;color:#1B2A4A;border:1px solid #cdd5e0}.sub{color:#5c6775;font-size:15px}</style></head><body><div class="wrap"><div class="card">`;
  const foot = `</div></div></body></html>`;
  if (state === 'notfound') return head + `<h1>Report not found</h1><p class="sub">This link isn’t valid. <a href="${LAND}">Start a new damp & mould report</a>.</p>` + foot;
  if (state === 'unpaid') return head + `<h1>Not paid yet</h1><p class="sub">This report hasn’t been paid for. <a class="btn" href="${LAND}/new">Go back to your report</a></p>` + foot;
  if (state === 'checking') return head + `<h1>Checking your payment…</h1><p class="sub">This can take a few seconds. The page will refresh itself.</p><a class="btn" href="${LAND}/done?ref=${ref}&id=${id}&n=${(n || 0) + 1}">Check again</a>` + foot;
  // ready
  return head + `<h1>✓ Your damp &amp; mould report is ready</h1>
<p class="sub">For ${esc(report ? report.address : '')}. We’ve emailed it to you as well, if you gave an email.</p>
<p><a class="btn" href="${LAND}/r/${id}?download=1">⬇ Download the PDF</a><a class="btn ghost" href="${LAND}/r/${id}?pdf" target="_blank" rel="noopener">View it</a></p>
<p class="sub" style="margin-top:16px">Send it to ${report ? recipientRole(report.role) : 'whoever is responsible'} by email, with the PDF attached. It is a record made to be used as evidence; it is not a professional survey or legal advice.</p>` + foot;
}

// ---------------------------------------------------------------------------------------------- the builder (client app)
function builderHtml({ LAND, PRICE, configured }) {
  const sevOpts = Object.entries(SEV).map(([k, v]) => `<option value="${k}">${v.label} — ${v.note}</option>`).join('');
  const causeOpts = '<option value="">Choose…</option>' + Object.entries(CAUSE).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  const durOpts = '<option value="">Choose…</option>' + Object.entries(DURATION).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  const affChecks = AFFECTED.map((a) => `<label class="chk"><input type="checkbox" value="${a}" class="aff"> ${a}</label>`).join('');
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Make your damp & mould report · DIY Inventory</title>
<style>
:root{--navy:#1B2A4A;--camel:#9b7a4b;--paper:#faf7f2;--ink:#17202e;--mut:#5c6775;--line:#e4e8ee}
*{box-sizing:border-box}body{font:17px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--ink);background:#f1f4f8;margin:0}
.top{background:var(--navy);color:#fff;padding:12px 16px;display:flex;align-items:center;gap:10px;position:sticky;top:0;z-index:5}.top b{font-size:16px}.top .px{margin-left:auto;font-size:14px;opacity:.85}
.wrap{max-width:720px;margin:0 auto;padding:18px 16px 120px}
h1{font-size:23px;margin:6px 0 2px}.lead{color:var(--mut);margin:0 0 16px}
.card{background:#fff;border:1px solid var(--line);border-radius:14px;padding:18px;margin:0 0 14px}
.card h2{font-size:17px;margin:0 0 12px}
label.f{display:block;font-weight:600;font-size:15px;margin:0 0 10px}label.f span{display:block;font-weight:400;color:var(--mut);font-size:13px;margin-bottom:4px}
input,select,textarea{font:inherit;width:100%;padding:11px;border:1px solid var(--line);border-radius:10px;background:#fff;color:var(--ink)}textarea{min-height:70px}
.row{display:grid;gap:10px}@media(min-width:560px){.row.two{grid-template-columns:1fr 1fr}}
.chk{display:inline-flex;align-items:center;gap:6px;font-weight:500;font-size:14px;border:1px solid var(--line);border-radius:999px;padding:6px 12px;margin:0 6px 6px 0;cursor:pointer}.chk input{width:auto}
.rolepick{display:grid;gap:10px}@media(min-width:560px){.rolepick{grid-template-columns:1fr 1fr}}
.roleopt{border:2px solid var(--line);border-radius:12px;padding:14px;cursor:pointer}.roleopt.on{border-color:var(--navy);background:#f4f7ff}.roleopt b{display:block}.roleopt span{color:var(--mut);font-size:14px}
.room{border:1px solid var(--line);border-radius:12px;padding:14px;margin:0 0 12px;background:var(--paper)}
.room .rh{display:flex;align-items:center;gap:8px;margin:0 0 10px}.room .rh input{font-weight:700}
.thumbs{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 0}.thumb{position:relative;width:76px;height:60px;border-radius:8px;overflow:hidden;border:1px solid var(--line)}.thumb img{width:100%;height:100%;object-fit:cover}.thumb button{position:absolute;top:2px;right:2px;border:0;background:rgba(0,0,0,.6);color:#fff;border-radius:50%;width:18px;height:18px;line-height:16px;cursor:pointer;font-size:12px}
.addphoto{display:inline-block;border:1px dashed #b9c2cf;border-radius:10px;padding:9px 14px;font-weight:600;color:var(--navy);cursor:pointer;margin-top:8px}
.btn{display:inline-block;background:var(--navy);color:#fff;border:0;text-decoration:none;padding:12px 20px;border-radius:999px;font-weight:700;cursor:pointer;font:inherit}
.btn.ghost{background:#fff;color:var(--navy);border:1px solid #cdd5e0}.btn.block{display:block;width:100%;text-align:center}
.bar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid var(--line);padding:10px 16px;display:flex;gap:10px;align-items:center}.bar .tot{font-weight:800;margin-left:auto}
.note{color:var(--mut);font-size:13px}.err{background:#fdecec;color:#8a1c1c;border-radius:10px;padding:10px 12px;margin:0 0 12px}.hide{display:none}
.recipient-label{font-weight:700}
</style></head><body>
<div class="top"><b>Damp &amp; mould report</b><span class="px">£${PRICE} · no VAT</span></div>
<div class="wrap">
<h1>Make your report</h1>
<p class="lead">Fill it in as you go. It saves on this device. You only pay £${PRICE} at the end, to download and send it.</p>
<div id="err" class="err hide"></div>

<div class="card"><h2>1 · Who is making this report?</h2>
<div class="rolepick">
<div class="roleopt" data-role="tenant"><b>I’m the tenant</b><span>Raise damp &amp; mould with your landlord or managing agent.</span></div>
<div class="roleopt" data-role="landlord"><b>I’m the landlord</b><span>Raise it with your freeholder or managing agent.</span></div>
</div></div>

<div class="card"><h2>2 · The property</h2>
<label class="f">Property address<span>The home with the damp or mould.</span><input id="address" placeholder="e.g. Flat 2, 14 High Street, London SW1A 1AA"></label>
<div class="row two"><label class="f">Your name<input id="reporterName"></label><label class="f">Your email<span>We send the report here.</span><input id="reporterEmail" type="email"></label></div>
</div>

<div class="card"><h2>3 · Who it goes to</h2>
<p class="note">Addressed to <span class="recipient-label" id="recLabel">your landlord or managing agent</span>.</p>
<div class="row two"><label class="f">Their name (optional)<input id="recipientName" placeholder="Name of the landlord or agent"></label><label class="f">Their email (optional)<input id="recipientEmail" type="email"></label></div>
</div>

<div class="card"><h2>4 · The rooms with damp or mould</h2>
<div id="rooms"></div>
<button class="btn ghost" id="addRoom" type="button">+ Add a room</button>
</div>

<div class="card"><h2>5 · Anything else</h2>
<label class="f">Is anyone’s health affected?<span>e.g. asthma, coughs, a chest condition made worse by it. Leave blank if not.</span><textarea id="health" placeholder="Optional"></textarea></label>
<label class="chk"><input type="checkbox" id="vulnerable"> Children, elderly or vulnerable people live in the home</label>
<label class="chk"><input type="checkbox" id="reportedBefore"> I’ve reported this before</label>
<div id="beforeBox" class="hide" style="margin-top:10px"><div class="row two"><label class="f">When?<input id="reportedWhen" placeholder="e.g. October 2026"></label><label class="f">What happened?<input id="reportedResponse" placeholder="e.g. no reply / painted over"></label></div></div>
</div>

<input type="file" id="fileInput" accept="image/*" capture="environment" multiple class="hide">
</div>
<div class="bar"><span class="note">${configured ? 'Pay £' + PRICE + ' to finish' : 'Card payments switching on'}</span><button class="btn" id="finish" type="button">Finish &amp; pay £${PRICE}</button></div>
<script>
var S=JSON.parse(localStorage.getItem('diy-damp')||'{}');if(!S.rooms)S.rooms=[];if(!S.role)S.role='tenant';
function save(){localStorage.setItem('diy-damp',JSON.stringify(S));}
var AFF=${JSON.stringify(AFFECTED)};
function recLabel(){return S.role==='landlord'?'your freeholder or managing agent':'your landlord or managing agent';}
function paintRole(){document.querySelectorAll('.roleopt').forEach(function(o){o.classList.toggle('on',o.getAttribute('data-role')===S.role);});document.getElementById('recLabel').textContent=recLabel();}
document.querySelectorAll('.roleopt').forEach(function(o){o.onclick=function(){S.role=o.getAttribute('data-role');save();paintRole();};});
['address','reporterName','reporterEmail','recipientName','recipientEmail','health','reportedWhen','reportedResponse'].forEach(function(k){var el=document.getElementById(k);if(S[k])el.value=S[k];el.addEventListener('input',function(){S[k]=el.value;save();});});
var vb=document.getElementById('vulnerable');vb.checked=!!S.vulnerable;vb.onchange=function(){S.vulnerable=vb.checked;save();};
var rb=document.getElementById('reportedBefore');rb.checked=!!S.reportedBefore;document.getElementById('beforeBox').classList.toggle('hide',!rb.checked);rb.onchange=function(){S.reportedBefore=rb.checked;document.getElementById('beforeBox').classList.toggle('hide',!rb.checked);save();};
// photo capture: downscale + stamp date/time into the pixels (evidence)
function stamp(file,cb){var img=new Image();var url=URL.createObjectURL(file);img.onload=function(){URL.revokeObjectURL(url);var max=1400,w=img.width,h=img.height;if(w>max||h>max){if(w>h){h=Math.round(h*max/w);w=max;}else{w=Math.round(w*max/h);h=max;}}var c=document.createElement('canvas');c.width=w;c.height=h;var x=c.getContext('2d');x.drawImage(img,0,0,w,h);var t=new Date().toLocaleString('en-GB',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});var fs=Math.max(13,Math.round(w*0.028));x.font='700 '+fs+'px system-ui,sans-serif';var tw=x.measureText(t).width;x.fillStyle='rgba(0,0,0,.6)';x.fillRect(w-tw-16,h-fs-14,tw+14,fs+10);x.fillStyle='#fff';x.textBaseline='top';x.fillText(t,w-tw-9,h-fs-9);cb(c.toDataURL('image/jpeg',0.72));};img.onerror=function(){URL.revokeObjectURL(url);cb(null);};img.src=url;}
var pendRoom=null,fi=document.getElementById('fileInput');
fi.onchange=function(){var files=Array.from(fi.files||[]);fi.value='';if(pendRoom==null)return;var room=S.rooms[pendRoom];if(!room.photos)room.photos=[];var left=files.slice(0,12-(room.photos.length));(function next(){if(!left.length){save();render();return;}var f=left.shift();stamp(f,function(d){if(d)room.photos.push(d);next();});})();};
function addRoom(){S.rooms.push({name:'',severity:'moderate',affected:[],cause:'',duration:'',notes:'',photos:[]});save();render();}
document.getElementById('addRoom').onclick=addRoom;
function render(){var box=document.getElementById('rooms');box.innerHTML='';S.rooms.forEach(function(room,i){var el=document.createElement('div');el.className='room';
el.innerHTML='<div class="rh"><input placeholder="Room (e.g. Bathroom)" value="'+(room.name||'').replace(/"/g,'&quot;')+'" data-k="name"><button class="btn ghost" data-del style="padding:6px 12px">Remove</button></div>'+
'<label class="f">How bad is it?<select data-k="severity">${sevOpts}</select></label>'+
'<div style="font-weight:600;font-size:15px;margin:0 0 6px">What is affected?</div><div data-aff>'+AFF.map(function(a){return '<label class="chk"><input type="checkbox" value="'+a+'"'+((room.affected||[]).indexOf(a)>=0?' checked':'')+'> '+a+'</label>';}).join('')+'</div>'+
'<div class="row two" style="margin-top:8px"><label class="f">Likely cause<select data-k="cause">${causeOpts}</select></label><label class="f">How long present?<select data-k="duration">${durOpts}</select></label></div>'+
'<label class="f">Notes<span>What you can see — stains, black spots, peeling, smell, belongings ruined.</span><textarea data-k="notes" placeholder="Optional">'+(room.notes||'').replace(/</g,'&lt;')+'</textarea></label>'+
'<div class="thumbs"></div><div><span class="addphoto" data-add>📷 Add photos</span> <span class="note">'+((room.photos||[]).length)+' added · date &amp; time stamped</span></div>';
el.querySelector('[data-k=severity]').value=room.severity||'moderate';el.querySelector('[data-k=cause]').value=room.cause||'';el.querySelector('[data-k=duration]').value=room.duration||'';
el.querySelectorAll('[data-k]').forEach(function(inp){inp.addEventListener('input',function(){room[inp.getAttribute('data-k')]=inp.value;save();});});
el.querySelectorAll('[data-aff] input').forEach(function(c){c.onchange=function(){room.affected=Array.from(el.querySelectorAll('[data-aff] input:checked')).map(function(x){return x.value;});save();};});
el.querySelector('[data-del]').onclick=function(){if(confirm('Remove this room?')){S.rooms.splice(i,1);save();render();}};
el.querySelector('[data-add]').onclick=function(){pendRoom=i;fi.click();};
var tb=el.querySelector('.thumbs');(room.photos||[]).forEach(function(p,pi){var d=document.createElement('div');d.className='thumb';d.innerHTML='<img src="'+p+'"><button type="button">×</button>';d.querySelector('button').onclick=function(){room.photos.splice(pi,1);save();render();};tb.appendChild(d);});
box.appendChild(el);});}
if(!S.rooms.length)addRoom();else render();paintRole();
// finish
document.getElementById('finish').onclick=function(){var err=document.getElementById('err');function fail(m){err.textContent=m;err.classList.remove('hide');window.scrollTo(0,0);}
if(!S.address||!S.reporterName)return fail('Please add the property address and your name.');
if(!/.+@.+\\..+/.test(S.reporterEmail||''))return fail('Please add a valid email — we send the report there.');
if(!S.rooms.length||!S.rooms.some(function(r){return (r.photos||[]).length;}))return fail('Please add at least one room with a photo.');
err.classList.add('hide');var btn=this;btn.disabled=true;btn.textContent='Starting payment…';
var payload={role:S.role,address:S.address,reporterName:S.reporterName,reporterEmail:S.reporterEmail,recipientName:S.recipientName||'',recipientEmail:S.recipientEmail||'',health:S.health||'',vulnerable:!!S.vulnerable,reportedBefore:!!S.reportedBefore,reportedWhen:S.reportedWhen||'',reportedResponse:S.reportedResponse||'',coverPhoto:(S.rooms[0]&&S.rooms[0].photos&&S.rooms[0].photos[0])||'',rooms:S.rooms};
fetch('${LAND}/pay',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}).then(function(r){return r.json();}).then(function(d){if(d.ok&&d.url){location.href=d.url;}else{btn.disabled=false;btn.textContent='Finish & pay £${PRICE}';fail(d.error||'Something went wrong. Please try again.');}}).catch(function(){btn.disabled=false;btn.textContent='Finish & pay £${PRICE}';fail('Network error. Please try again.');});
};
</script></body></html>`;
}

module.exports = { mount, buildPdf, _test: { buildPdf, builderHtml, autoSummary } };
