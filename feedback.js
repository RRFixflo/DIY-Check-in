// Real customer feedback, and a reviews page built only from it (no testimonials are ever written for us).
//
//   GET  /feedback[?r=<report id>&t=<signature>]   the form (noindex): 1–5 rating, a comment, a name to show, and
//                                                 "You may show my comment and first name on the website". The link
//                                                 in each finished-report email (reports.js emailCopy) carries the
//                                                 report's id, signed, so feedback can be tied to a real report.
//   POST /feedback                                honeypot `lea_hp_7`, 5 per IP per hour; REPORTS_DIR/feedback.json
//                                                 (the last 1000), an ntfy alert. One entry per report (a second
//                                                 answer from the same report link replaces the first).
//   /admin → Enquiries → "⭐ Customer feedback" (#feedback): every entry with Approve (only with permission) / Hide /
//                                                 Delete (owner + same-origin, POST /admin/feedback/:id).
//   GET  /reviews                                 only approved feedback that gave permission: first name, rating,
//                                                 comment, month. Negative comments aren't removed for being negative.
//                                                 With none approved it says so, is noindex and not in the sitemap;
//                                                 the first approval adds it (seo.js setPath). No AggregateRating
//                                                 JSON-LD (self-serving reviews aren't eligible).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, n);
const ID_RE = /^[A-Za-z0-9_-]{4,80}$/;
const stars = n => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);

const fileOf = dir => path.join(dir, 'feedback.json');
function readAll(dir){
  try { const d = JSON.parse(fs.readFileSync(fileOf(dir), 'utf8')); return { secret: d.secret || '', seenAt: d.seenAt || '', list: Array.isArray(d.list) ? d.list : [] }; }
  catch (e) { return { secret: '', seenAt: '', list: [] }; }
}
function writeAll(dir, d){ d.list = d.list.slice(-1000); const f = fileOf(dir); fs.writeFileSync(f + '.tmp', JSON.stringify(d, null, 1)); fs.renameSync(f + '.tmp', f); }
function secretOf(dir){
  const d = readAll(dir);
  if (!/^[a-f0-9]{64}$/.test(d.secret)) { d.secret = crypto.randomBytes(32).toString('hex'); try { writeAll(dir, d); } catch (e) {} }
  return d.secret;
}
const sig = (dir, id) => crypto.createHmac('sha256', secretOf(dir)).update('feedback:' + id).digest('base64url').slice(0, 22);
// The link for a finished report's emails: /feedback?r=<id>&t=<signature>.
function linkFor(dir, r, base){
  if (!base || !r || !ID_RE.test(String(r.id || ''))) return '';
  return base.replace(/\/+$/, '') + '/feedback?r=' + encodeURIComponent(r.id) + '&t=' + sig(dir, r.id);
}
function sigOk(dir, id, t){
  if (!ID_RE.test(String(id || '')) || typeof t !== 'string') return false;
  const a = Buffer.from(t), b = Buffer.from(sig(dir, id));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function mount(app, ctx){
  const DIR = ctx.REPORTS_DIR;
  const allowed = ctx.limiter(5, 60 * 60 * 1000);
  let seo = null;
  const shown = () => readAll(DIR).list.filter(f => f.status === 'approved' && f.consent && f.comment);
  const syncSitemap = () => { if (seo && seo.setPath) seo.setPath('/reviews', shown().length > 0); };
  const reportOf = id => { try { const m = JSON.parse(fs.readFileSync(path.join(DIR, id + '.json'), 'utf8')); return m && m.id === id ? m : null; } catch (e) { return null; } };

  const CSS = `<style>.fb-wrap{max-width:620px}.fb-stars{display:flex;flex-direction:row-reverse;justify-content:flex-end;gap:4px;border:0;padding:0;margin:0 0 6px}
.fb-stars input{position:absolute;opacity:0;width:1px;height:1px}.fb-stars label{font-size:38px;line-height:1;cursor:pointer;color:#C9CED6;padding:2px}
.fb-stars input:checked~label,.fb-stars label:hover,.fb-stars label:hover~label{color:#D4A017}.fb-stars input:focus-visible+label{outline:2px solid var(--ink);border-radius:6px}
.fb-consent{display:flex;gap:10px;align-items:flex-start;font-weight:500}.fb-consent input{width:20px;height:20px;flex:none;margin-top:2px}
.rv-list{display:grid;gap:14px}.rv{min-width:0}.rv .s{color:#D4A017;font-size:20px;letter-spacing:2px}.rv p{margin:8px 0;white-space:pre-wrap;overflow-wrap:anywhere}.rv .by{font-size:14px;color:var(--ink-faint);margin:0}</style>`;

  function formPage(req, o){
    o = o || {};
    const f = o.form || {}, q = req.query || {};
    const r = String(o.r != null ? o.r : q.r || ''), t = String(o.t != null ? o.t : q.t || '');
    const rep = sigOk(DIR, r, t) ? reportOf(r) : null;
    const body = `<div class="page-head"><div class="wrap"><span class="kicker">Your feedback</span><h1>How did it go?</h1><p>${rep ? 'Tell us about your ' + esc(String(rep.inspectionType || 'report').toLowerCase()) + ' report. ' : ''}It takes a minute, and every answer is read.</p></div></div>
<section class="tight"><div class="wrap fb-wrap">${o.sent ? `<div class="card"><h2>Thank you</h2><p>We’ve got your feedback. If you said we may show it, it may appear on our <a href="/reviews">reviews page</a> once we’ve checked it’s from a real customer.</p><p><a class="btn ghost" href="/">Back to the home page</a></p></div>`
  : `<form class="card form" method="post" action="/feedback">
<fieldset style="border:0;padding:0;margin:0"><legend><b>Your rating</b></legend><div class="fb-stars">${[5, 4, 3, 2, 1].map(n => `<input type="radio" name="rating" id="fb${n}" value="${n}"${String(f.rating) === String(n) ? ' checked' : ''} required><label for="fb${n}" title="${n} out of 5" aria-label="${n} out of 5">★</label>`).join('')}</div></fieldset>
<label><b>Your comment <span>optional</span></b><textarea name="comment" maxlength="1500" style="min-height:120px" placeholder="What worked, what didn’t, what we could do better">${esc(f.comment || '')}</textarea></label>
<label><b>Your name <span>optional</span></b><input name="name" maxlength="40" autocomplete="given-name" value="${esc(f.name || '')}"></label>
<label class="fb-consent"><input type="checkbox" name="consent" value="1"${f.consent ? ' checked' : ''}><span>You may show my comment and first name on the website</span></label>
<input type="hidden" name="r" value="${esc(r)}"><input type="hidden" name="t" value="${esc(t)}">
<input name="lea_hp_7" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-5000px">
<button class="btn primary">Send feedback</button></form>`}</div></section>`;
    return ctx.renderPage({ key: '', path: '/feedback', title: 'Your feedback · DIY Inventory', desc: 'Tell us how your DIY Inventory report went.', body,
      head: CSS + '<meta name="robots" content="noindex, nofollow">', jsonld: [] }, req, o.notice);
  }

  app.get(['/feedback', '/feedback/'], (req, res) => res.set('Cache-Control', 'no-store').type('html').send(formPage(req, { sent: !!req.query.sent })));
  app.post(['/feedback', '/feedback/'], express.urlencoded({ extended: false, limit: '16kb' }), (req, res) => {
    const b = req.body || {};
    if (clip(b.lea_hp_7, 200)) return res.redirect(303, '/feedback?sent=1');   // the hidden field only robots fill in
    const e = { rating: parseInt(b.rating, 10), comment: String(b.comment == null ? '' : b.comment).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 1500),
      name: clip(b.name, 40), consent: b.consent === '1' || b.consent === 'on' };
    const r = clip(b.r, 80), t = clip(b.t, 40);
    if (!(e.rating >= 1 && e.rating <= 5)) return res.status(400).type('html').send(formPage(req, { form: e, r, t, notice: { text: 'Please choose a rating from 1 to 5 stars.' } }));
    if (!allowed(ctx.clientIp(req))) return res.status(429).type('html').send(formPage(req, { form: e, r, t, notice: { text: 'Too many answers from here. Please try again in an hour.' } }));
    const verified = sigOk(DIR, r, t), rep = verified ? reportOf(r) : null;
    const d = readAll(DIR);
    const rec = Object.assign({ id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), status: 'new', verified: !!rep,
      reportId: rep ? rep.id : '', ref: rep ? clip(rep.ref, 40) : '', type: rep ? clip(rep.inspectionType, 40) : '', device: ctx.deviceName ? ctx.deviceName(req.headers['user-agent']) : '' }, e);
    if (rep) d.list = d.list.filter(x => x.reportId !== rep.id);   // one answer per report: the newest
    d.list.push(rec); writeAll(DIR, d); syncSitemap();
    console.log('feedback: ' + e.rating + '/5' + (rep ? ' for report ' + rep.id : ' (no report link)'));
    if (ctx.notify) ctx.notify({ title: 'Feedback: ' + stars(e.rating) + (e.name ? ' from ' + e.name : ''), message: [e.comment.slice(0, 300) || '(no comment)', rep ? (rep.inspectionType || 'Report') + ' · ' + (rep.address || '') : 'Not from a report link', e.consent ? 'May be shown on the website' : 'Not for the website'].join('\n'),
      tags: ['star'], click: ctx.PUBLIC_BASE ? ctx.PUBLIC_BASE.replace(/\/+$/, '') + '/admin#feedback' : '' });
    res.redirect(303, '/feedback?sent=1');
  });

  /* ---------------------------------- /reviews ---------------------------------- */
  app.get(['/reviews', '/reviews/'], (req, res) => {
    const list = shown().sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const month = t => new Date(t).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'Europe/London' });
    const first = n => clip(String(n || '').split(/\s+/)[0], 30) || 'A customer';
    const body = `<div class="page-head"><div class="wrap"><span class="kicker">Reviews</span><h1>What customers say</h1><p>Every comment here comes from a customer who used the app and said we may show it. Negative comments aren’t removed for being negative; we only leave out ones that aren’t about the service or that name other people.</p></div></div>
<section class="tight"><div class="wrap fb-wrap">${list.length ? `<p style="margin:0 0 14px;color:var(--ink-soft)">${list.length} review${list.length === 1 ? '' : 's'}, newest first.</p><div class="rv-list">${list.map(f => `<div class="card rv"><div class="s" aria-label="${f.rating} out of 5">${stars(f.rating)}</div><p>${esc(f.comment)}</p><p class="by">${esc(first(f.name))}${f.type ? ' · ' + esc(f.type) : ''} · ${esc(month(f.at))}</p></div>`).join('')}</div>`
  : `<div class="card"><h2>No reviews to show yet</h2><p>We ask every customer for feedback when their report is finished, and we’ll show the comments they let us share here, good or bad. Nothing is written for us.</p></div>`}
<div class="card" style="margin-top:18px"><h2>Try it yourself</h2><p>Do your own check-in, check-out or inspection on your phone. Free to start, £29.99 per report.</p><div style="display:flex;gap:10px;flex-wrap:wrap"><a class="btn primary" href="/app">Start free</a><a class="btn ghost" href="/example-report">See an example report</a></div></div></div></section>`;
    res.set('Cache-Control', 'no-store').type('html').send(ctx.renderPage({ key: '', path: '/reviews', title: 'Customer reviews · DIY Inventory', og: 'DIY Inventory customer reviews',
      desc: 'Comments from customers who used DIY Inventory for their check-in, check-out or inspection report, shown with their permission.', body,
      head: CSS + (list.length ? '' : '<meta name="robots" content="noindex, follow">'),
      jsonld: base => [{ '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: base + '/' }, { '@type': 'ListItem', position: 2, name: 'Reviews', item: base + '/reviews' }] }] }, req));
  });

  /* ----------------------------------- /admin ----------------------------------- */
  const ownerOk = req => ctx.isOwner(req) && (() => { const o = String(req.get('origin') || req.get('referer') || ''); try { return !!o && new URL(o).host === req.get('host'); } catch (x) { return false; } })();
  app.post('/admin/feedback/:id', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    if (!ownerOk(req)) return res.status(403).type('text/plain').send('Change feedback from the admin page.');
    const d = readAll(DIR), f = d.list.find(x => x.id === String(req.params.id)), act = String((req.body || {}).action || '');
    if (f && act === 'delete') d.list = d.list.filter(x => x !== f);
    else if (f && act === 'approve' && f.consent) f.status = 'approved';
    else if (f && act === 'hide') f.status = 'hidden';
    writeAll(DIR, d); syncSitemap();
    res.redirect(303, '/admin#feedback');
  });
  if (ctx.addAdminSection) ctx.addAdminSection(() => {
    const d = readAll(DIR), list = d.list.slice().reverse(), seen = d.seenAt, fresh = list.filter(f => !seen || f.at > seen).length;
    if (fresh) { d.seenAt = new Date().toISOString(); writeAll(DIR, d); }
    const when = t => new Date(t).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
    const avg = list.length ? (list.reduce((s, f) => s + f.rating, 0) / list.length).toFixed(1) : '';
    const ST = { new: 'Not checked yet', approved: 'Shown on /reviews', hidden: 'Hidden' };
    const rows = list.slice(0, 300).map(f => `<li><div style="flex:1;min-width:0"><strong style="color:#B8860B">${stars(f.rating)}</strong> ${esc(f.name || 'No name')} ${(!seen || f.at > seen) ? '<span class="pill sent">New</span>' : ''} <span class="pill">${esc(ST[f.status] || f.status)}</span>
      <div class="sub">${esc(when(f.at))} · ${f.verified ? 'From the ' + esc(f.type || 'report') + ' report' + (f.ref ? ' ' + esc(f.ref) : '') + (f.reportId ? ' · <a href="/admin/reports/' + esc(f.reportId) + '.pdf">PDF</a>' : '') : 'Not from a report link'} · ${f.consent ? 'May be shown on the website' : 'Not for the website'}${f.device ? ' · ' + esc(f.device) : ''}</div>
      ${f.comment ? '<div class="sub" style="white-space:pre-wrap;margin-top:4px;overflow-wrap:anywhere">' + esc(f.comment) + '</div>' : ''}
      <form method="post" action="/admin/feedback/${esc(f.id)}" style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">${f.consent && f.comment && f.status !== 'approved' ? '<button class="btn" name="action" value="approve">Approve: show on /reviews</button>' : ''}${f.status !== 'hidden' ? '<button class="btn" name="action" value="hide">Hide</button>' : ''}<button class="btn" name="action" value="delete" onclick="return confirm('Delete this feedback?')">Delete</button></form></div></li>`).join('');
    return `<details class="codes" id="feedback"${fresh ? ' open' : ''}><summary>⭐ Customer feedback <span class="sub" style="display:inline">— ${list.length ? list.length + ' · average ' + avg + ' of 5' + (fresh ? ' · ' + fresh + ' new' : '') : 'none yet'}</span></summary>
      <p class="sub">Asked for in every finished-report email. Approve a comment to show it (first name, rating, comment, month) on <a href="/reviews">/reviews</a>; only ones given permission can be shown. Don’t hide a comment for being negative.</p>
      ${rows ? '<ul>' + rows + '</ul>' : '<p class="sub">No feedback yet.</p>'}</details>`;
  });

  return { attach(s){ seo = s; syncSitemap(); }, paths: [] };
}

module.exports = { mount, linkFor };
