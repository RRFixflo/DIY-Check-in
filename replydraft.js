// Auto-drafted replies to enquiries, editable, that learn from the owner's edits
// (the owner: "Always prepare a reply automatically and allow me to make changes and learn from them").
// On /admin, each agent/landlord enquiry, inventory-company enquiry and certificate booking gets a
// "Prepare a reply" button: Claude drafts a reply from our own facts only, the owner edits it and sends,
// and each edit is turned into one short GENERAL style rule (never personal data) kept in reply-learned.json
// and fed into later drafts.
//
// This module READS the enquiry files (agent-enquiries / clerk-enquiries / bookings / messages) but NEVER
// writes them — it only writes its own reply-learned.json and reply-sent.json.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const payments = require('./payments');

module.exports.mount = function mount(app, ctx) {
  const DIR = ctx.REPORTS_DIR;
  const anthropic = ctx.anthropic || null;
  const MODEL = ctx.ANTHROPIC_MODEL;
  const AI_EFFORT = !!ctx.AI_EFFORT;
  const AI_FALLBACK = !!ctx.AI_FALLBACK;
  const isOwner = ctx.isOwner || (() => false);
  const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();
  const REPORT_TO_EMAIL = (process.env.REPORT_TO_EMAIL || '').trim();
  const REPORT_FROM_EMAIL = (process.env.REPORT_FROM_EMAIL || '').trim() || 'DIY Inventory <onboarding@resend.dev>';
  const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
  const clip = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, n);
  const clean = s => String(s || '').replace(/\r/g, '').replace(/[\u0000-\u0008\u000b-\u001f]/g, m => m === '\n' ? '\n' : ' ').trim();

  function sameOrigin(req) {
    const origin = req.headers.origin || req.headers.referer || '';
    try { return new URL(origin).host === req.headers.host; } catch (e) { return false; }
  }
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch (e) { return d; } };
  const readList = f => { const d = readJson(f, null); return Array.isArray(d) ? d : (d && Array.isArray(d.list) ? d.list : []); };
  const learnedFile = path.join(DIR, 'reply-learned.json');
  const sentFile = path.join(DIR, 'reply-sent.json');
  const learned = () => { const d = readJson('reply-learned.json', null); return Array.isArray(d) ? d.filter(x => typeof x === 'string').slice(-20) : []; };

  function find(kind, id) {
    id = String(id || '');
    if (kind === 'agent') return readList('agent-enquiries.json').find(x => x && x.id === id);
    if (kind === 'clerk') return readList('clerk-enquiries.json').find(x => x && x.id === id);
    if (kind === 'cert') return readList('bookings.json').find(x => x && x.id === id);
    if (kind === 'message') return readList('messages.json').find(x => x && x.id === id);
    if (kind === 'inbox') {
      if (!/^[a-f0-9]{8,40}$/.test(id)) return null;
      try {
        const m = JSON.parse(fs.readFileSync(path.join(DIR, 'inbox', id, 'mail.json'), 'utf8'));
        const t = (m.replyTo && m.replyTo.address) ? m.replyTo : (m.from || {});
        return { id: m.id, _inbox: true, name: String(t.name || (m.from && m.from.name) || ''), email: String(t.address || (m.from && m.from.address) || ''), _subject: String(m.subject || ''), _text: String(m.text || '') };
      } catch (e) { return null; }
    }
    return null;
  }
  const reSubject = s => { s = String(s || '').trim(); return /^re:/i.test(s) ? s : 'Re: ' + (s || 'your email'); };

  // Facts only — never invented. VAT is NEVER mentioned anywhere (business rule).
  const BASE_RULES = [
    'You write a reply on behalf of DIY Inventory (diyinventory.co.uk) to an enquiry in its admin inbox.',
    'Warm, clear, professional British English. No marketing fluff, no emoji. A few short paragraphs, or tight bullet points where it helps.',
    'Use ONLY the facts you are given below. Never invent prices, dates, names, figures or promises. If something is not known, say you will confirm it.',
    'NEVER mention VAT in any form. When you give a price, give it as the final, all-in amount ("that is the full amount, with nothing further to add").',
    'Do not name any other company. Never say the report wins or guarantees a deposit dispute; say it is "made to be used as evidence".',
    'Answer every question the sender asked, in order where you can.',
    'Sign off as "DIY Inventory Team" on one line with "diyinventory.co.uk" on the next. Do not invent a personal name.',
    'Reply with a single JSON object and nothing else: {"subject":"...","body":"..."} . The body is plain text with real line breaks (\\n).'
  ];
  const AGENT_FACTS = [
    'DIY Inventory is a phone app for property inventories, check-ins, check-outs and inspections: the tenant or clerk does the walk-round themselves and a professional PDF is produced, made to be used as evidence.',
    'Price: £29.99 per completed report, pay-as-you-go. No subscription and no per-login fee — a whole team can share one account at no extra cost.',
    'Prepaid report packs (reports never expire): 10 for £249, 25 for £549, 50 for £999.',
    'For a company that wants its own brand (logo, colours, name on the app, reports and emails), there is a separate monthly plan — offer to put a tailored quote together.',
    'They can get set up at https://diyinventory.co.uk/agents .'
  ];
  const CLERK_FACTS = [
    'DIY Inventory offers inventory companies the app in their own brand (logo, colours, company name on the app, PDF reports and emails, and their own web address) for one monthly fee priced per company — no per-report charge, and no price is published.',
    'Reports are finished on site, guided room by room, with the date and time burned into every photo, check-outs built from the check-in, and tenant sign-off.',
    'Offer a price and a free trial, and to set their branding up for them.'
  ];
  const CERT_FACTS = [
    'This is a London-only certificate booking service: Gas Safety (CP12), EICR (electrical) and EPC.',
    'Quote the booking total shown below as the final, all-in amount — never mention VAT.',
    'Turnaround: certificates are completed and emailed as PDFs within 2 to 3 working days (weekdays).',
    'The Gas Safety certificate is carried out by a Gas Safe registered engineer and the EICR by a qualified electrician — two different specialists, so they are two separate appointments, not one visit.',
    'If the EICR finds any remedial work, it is invoiced separately and we send a fixed quote for approval before any additional work is carried out.',
    'Nothing is paid online — once the details and a date are confirmed, payment is arranged then.',
    'Coordinate the date directly with whoever provides access.'
  ];

  const INBOX_FACTS = [
    'This is a real email a person has sent to DIY Inventory. Read what they actually wrote and reply to it directly — answer their questions and acknowledge anything they sent.',
    'DIY Inventory is a phone app for property inventories, check-ins, check-outs and inspections; the tenant or clerk does the walk-round and a professional PDF is produced, made to be used as evidence.',
    'Price: £29.99 per completed report, pay-as-you-go. No subscription and no per-login fee — a whole team can share one account. Prepaid packs (never expire): 10 for £249, 25 for £549, 50 for £999.',
    'A finished report is downloaded at https://diyinventory.co.uk/my-report (enter the email used; a link to every paid report for that address is sent). A report is only produced once the whole walk-round is finished.',
    'Free landlord accounts are separate, at https://diyinventory.co.uk/account. London-only certificate bookings (Gas Safety, EICR, EPC) are a separate service; if asked, say you will confirm a price and date.',
    'Do not invent anything about their specific situation, order, or property. If you do not know, say you will check and come back to them, and invite them to reply.'
  ];

  function factsFor(kind, rec) {
    if (kind === 'inbox') return INBOX_FACTS.concat([
      'The email subject was: "' + clip(rec._subject, 160) + '".',
      'What they wrote: "' + clip(rec._text, 1500) + '".'
    ].filter(Boolean));
    if (kind === 'cert') {
      const items = (rec.items || []).map(i => i.name).join(' + ');
      return CERT_FACTS.concat([
        'Their booking: ' + (items || 'certificate') + '.',
        'Property: ' + [rec.address, rec.postcode].filter(Boolean).join(', ') + (rec.beds != null ? ' (' + (rec.beds === 0 ? 'studio' : rec.beds + ' bedroom') + ')' : '') + '.',
        'Booking total to quote as the all-in price: £' + Number(rec.total || 0).toFixed(2) + '.',
        rec.when ? 'They would like: ' + clip(rec.when, 120) + '.' : '',
        rec.access ? 'Access: ' + clip(rec.access, 60) + '.' : '',
        rec.notes ? 'Their note: "' + clip(rec.notes, 600) + '".' : ''
      ].filter(Boolean));
    }
    if (kind === 'agent') return AGENT_FACTS.concat([
      'Their enquiry is from ' + [clip(rec.name, 80), clip(rec.company, 80)].filter(Boolean).join(' at ') + '.',
      rec.properties ? 'Properties: ' + clip(rec.properties, 40) + '.' : '',
      rec.volume ? 'Reports a year: ' + clip(rec.volume, 40) + '.' : '',
      rec.message ? 'Their message: "' + clip(rec.message, 800) + '".' : ''
    ].filter(Boolean));
    if (kind === 'clerk') return CLERK_FACTS.concat([
      'Their enquiry is from ' + [clip(rec.name, 80), clip(rec.company, 80)].filter(Boolean).join(' at ') + '.',
      rec.clerks ? 'Clerks: ' + clip(rec.clerks, 40) + '.' : '',
      rec.volume ? 'Reports a month: ' + clip(rec.volume, 40) + '.' : '',
      rec.message ? 'Their message: "' + clip(rec.message, 800) + '".' : ''
    ].filter(Boolean));
    return [
      'This is a message sent through the DIY Inventory website contact form. Reply helpfully and concisely, answering their actual question.',
      'DIY Inventory is a phone app for property inventories, check-ins, check-outs and inspections; £29.99 per completed report, no subscription, no VAT.',
      'A finished report is downloaded at https://diyinventory.co.uk/my-report — the person enters the email they used and is sent a link to every paid report for that address.',
      'A purchased report link looks like https://diyinventory.co.uk/?access=RPT-… and is on the confirmation page and in the receipt email from the purchase; it is the access to that one report.',
      'Buying a one-off report is not a landlord account and has no username or password; free landlord accounts are separate, at https://diyinventory.co.uk/account.',
      'A report is only produced once the tenant has finished the whole walk-round; until then there is nothing to download.',
      'If they still cannot find it, offer to look it up and send their report link directly, and invite them to reply.',
      rec.topic ? 'Topic: ' + clip(rec.topic, 80) + '.' : '',
      rec.message ? 'Their message: "' + clip(rec.message, 900) + '".' : ''
    ].filter(Boolean);
  }

  const greeting = rec => { const n = clip(rec.name, 60).split(/\s+/)[0]; return n ? ('Hi ' + n) : 'Hello'; };

  function extractJson(text) {
    if (!text) return null;
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch (e) { return null; }
  }

  const aiOpts = () => Object.assign(
    { model: MODEL, max_tokens: 2000 },
    AI_EFFORT ? { output_config: { effort: 'low' } } : {},
    AI_FALLBACK ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}
  );

  async function draft(kind, rec) {
    const sys = BASE_RULES
      .concat(['', 'Facts you may use:'], factsFor(kind, rec).map(f => '- ' + f),
        learned().length ? ['', 'The owner prefers (learned from past edits — apply where sensible):'].concat(learned().map(r => '- ' + r)) : [])
      .join('\n');
    const resp = await anthropic.beta.messages.create(Object.assign(aiOpts(), {
      system: sys,
      messages: [{ role: 'user', content: 'Draft the reply now. Greet them with "' + greeting(rec) + ',".' }]
    }));
    if (resp.stop_reason === 'refusal') return null;
    const out = extractJson(resp.content.filter(x => x.type === 'text').map(x => x.text).join(''));
    if (!out || typeof out.body !== 'string') return null;
    return { subject: clip(out.subject, 150) || 'Re: your enquiry', body: clean(out.body).slice(0, 6000) };
  }

  // Turn one owner edit into a short GENERAL rule (best effort; never blocks the send).
  async function learnFrom(before, after) {
    if (!anthropic || !before || !after || before.trim() === after.trim()) return;
    try {
      const resp = await anthropic.beta.messages.create(Object.assign(aiOpts(), {
        max_tokens: 400,
        system: [
          'The owner edited an AI-drafted reply before sending it. Turn the change into ONE short, GENERAL style/content rule for future replies.',
          'The rule must be general (tone, structure, wording, what to include or leave out) — NEVER a person-specific fact, name, address, price or date.',
          'If the edit is trivial or purely personal with no general lesson, return an empty rule.',
          'Reply with a single JSON object and nothing else: {"rule":"..."} (under 160 characters) or {"rule":""}.'
        ].join('\n'),
        messages: [{ role: 'user', content: 'DRAFT:\n' + before.slice(0, 3000) + '\n\nSENT:\n' + after.slice(0, 3000) }]
      }));
      const out = extractJson(resp.content.filter(x => x.type === 'text').map(x => x.text).join(''));
      const rule = out && typeof out.rule === 'string' ? clip(out.rule, 160) : '';
      if (!rule) return;
      const cur = learned();
      if (cur.some(r => r.toLowerCase() === rule.toLowerCase())) return;
      try { fs.writeFileSync(learnedFile, JSON.stringify(cur.concat([rule]).slice(-20), null, 2)); } catch (e) {}
    } catch (e) { /* best effort */ }
  }

  app.get('/admin/reply-draft', async (req, res) => {
    if (!isOwner(req)) return res.status(403).json({ error: 'Sign in to the admin page.' });
    if (!anthropic) return res.status(503).json({ error: 'AI replies are not switched on (ANTHROPIC_API_KEY).' });
    const rec = find(String(req.query.kind || ''), String(req.query.id || ''));
    if (!rec) return res.status(404).json({ error: 'Enquiry not found.' });
    try {
      const d = await draft(String(req.query.kind || ''), rec);
      if (!d) return res.status(502).json({ error: 'The draft could not be written. Try again.' });
      const qk = String(req.query.kind || '');
      res.json({ subject: qk === 'inbox' ? reSubject(rec._subject) : d.subject, body: d.body, to: rec.email || '', toValid: EMAIL_RE.test(String(rec.email || '')), payAmount: qk === 'cert' ? Number(rec.total || 0) : 0 });
    } catch (e) {
      console.error('reply draft failed', e && e.status, e && e.message);
      res.status(502).json({ error: 'The draft service had an error. Try again.' });
    }
  });

  app.post('/admin/reply-send', express.urlencoded({ extended: false, limit: '32kb' }), async (req, res) => {
    if (!isOwner(req)) return res.status(403).json({ error: 'Sign in to the admin page.' });
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Send it from the admin page.' });
    const b = req.body || {};
    const kind = String(b.kind || ''), id = String(b.id || '');
    const rec = find(kind, id);
    if (!rec) return res.status(404).json({ error: 'Enquiry not found.' });
    const to = String(rec.email || '');
    if (!EMAIL_RE.test(to)) return res.status(400).json({ error: 'No valid email address on this enquiry.' });
    if (!RESEND_API_KEY) return res.status(503).json({ error: 'Email is not switched on (RESEND_API_KEY).' });
    const subject = clip(b.subject, 150) || 'Re: your enquiry';
    const body = clean(b.body).slice(0, 8000);
    const original = String(b.draft || '');
    if (!body) return res.status(400).json({ error: 'The reply is empty.' });
    try {
      const resp = await fetch((process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '') + '/emails', {
        method: 'POST', signal: AbortSignal.timeout(20000),
        headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ from: REPORT_FROM_EMAIL, to: [to], subject, text: body }, REPORT_TO_EMAIL ? { reply_to: REPORT_TO_EMAIL } : {}))
      });
      if (!resp.ok) { const t = (await resp.text().catch(() => '')).slice(0, 300); let msg = ''; try { msg = JSON.parse(t).message; } catch (e) {} console.error('reply send failed: HTTP ' + resp.status, t); return res.status(502).json({ error: msg || ('HTTP ' + resp.status) }); }
    } catch (e) { return res.status(502).json({ error: e.message }); }
    try { const log = readJson('reply-sent.json', []); (Array.isArray(log) ? log : []).push({ at: new Date().toISOString(), kind, id, to, subject, edited: !!original && original.trim() !== body.trim() }); fs.writeFileSync(sentFile, JSON.stringify((Array.isArray(log) ? log : []).slice(-1000), null, 2)); } catch (e) {}
    console.log('enquiry reply sent to: ' + to);
    res.json({ ok: true });
    learnFrom(original, body);
  });

  // The Inbox sends its own replies (they must thread, In-Reply-To/References), so when the owner
  // edits an inbox AI draft before sending, the page reports the edit here so it is still learned from.
  app.post('/admin/reply-learn', express.json({ limit: '64kb' }), (req, res) => {
    if (!isOwner(req)) return res.status(403).json({ error: 'Sign in to the admin page.' });
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Send it from the admin page.' });
    const b = req.body || {};
    res.json({ ok: true });
    learnFrom(String(b.before || ''), String(b.after || ''));
  });

  // ---- Card-payment links: "give a button to make the proposed payment" ----
  // The owner drops a Pay-by-card link into a reply; the customer taps it and pays by card
  // through the same SumUp/Stripe checkout as /buy and floor plans; the owner is alerted and
  // the payment is listed on /admin. Stored only in our own pay-links.json (no enquiry file touched).
  const PUBLIC_BASE = (ctx.PUBLIC_BASE || process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  const notify = ctx.notify || null;
  const addAdminSection = ctx.addAdminSection || null;
  const payFile = path.join(DIR, 'pay-links.json');
  const readPay = () => { const d = readJson('pay-links.json', null); return Array.isArray(d) ? d : []; };
  const writePay = list => { try { fs.writeFileSync(payFile, JSON.stringify(list.slice(-1000), null, 2)); } catch (e) {} };
  const money = p => '\u00a3' + (p / 100).toFixed(2).replace(/\.00$/, '');
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const whenTxt = t => { try { return new Date(t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }); } catch (e) { return ''; } };
  const payPage = (title, inner) => '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>' + esc(title) + ' \u00b7 DIY Inventory</title>'
    + '<style>body{margin:0;background:#F5F6F9;color:#13203A;font:16px/1.5 -apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif}main{max-width:460px;margin:0 auto;padding:44px 20px;text-align:center}.card{background:#fff;border-radius:16px;box-shadow:0 0 0 1px #E6E9F0;padding:28px 22px}h1{font-size:22px;margin:0 0 8px}p{color:#5B677C;margin:6px 0}.big{font-size:32px;font-weight:700;margin:6px 0 12px}.ok{color:#0a7a2f}.btn{display:inline-block;background:#1B2A4A;color:#fff;text-decoration:none;font-weight:600;padding:12px 24px;border-radius:999px;margin-top:10px}</style></head>'
    + '<body><main><div class="card">' + inner + '</div><p style="font-size:12px;color:#9aa4b5;margin-top:16px">DIY Inventory</p></main></body></html>';
  const payHits = {};
  function payRate(req) {
    const ip = String(req.headers['cf-connecting-ip'] || req.ip || 'x'), now = Date.now();
    const e = payHits[ip] && now - payHits[ip].t < 60000 ? payHits[ip] : { n: 0, t: now };
    e.n++; payHits[ip] = e; return e.n <= 60;
  }

  // Create a pay-by-card link for an amount, to paste into a reply.
  app.post('/admin/reply-pay-link', express.urlencoded({ extended: false, limit: '8kb' }), (req, res) => {
    if (!isOwner(req)) return res.status(403).json({ error: 'Sign in to the admin page.' });
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Make it from the admin page.' });
    if (!payments.provider()) return res.status(503).json({ error: 'Card payments are not switched on.' });
    if (!PUBLIC_BASE) return res.status(503).json({ error: 'The site address is not configured.' });
    const b = req.body || {};
    const rec0 = find(String(b.kind || ''), String(b.id || ''));
    const pounds = Math.round(parseFloat(String(b.amount || '').replace(/[^0-9.]/g, '')) * 100) / 100;
    if (!(pounds >= 1 && pounds <= 10000)) return res.status(400).json({ error: 'Enter an amount between \u00a31 and \u00a310,000.' });
    const amountPence = Math.round(pounds * 100);
    const label = (rec0 ? ((rec0.items ? rec0.items.map(i => i.name).join(' + ') + ' \u2014 ' : '') + (rec0.address || rec0.company || rec0.name || '')) : '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 180) || 'DIY Inventory';
    const token = 'pay_' + crypto.randomBytes(16).toString('base64url');
    const list = readPay();
    list.push({ token, ref: '', amountPence, label, email: (rec0 && rec0.email) || '', kind: String(b.kind || ''), enquiryId: String(b.id || ''), status: 'pending', provider: '', providerId: '', checkoutUrl: '', checkoutAt: '', createdAt: new Date().toISOString(), paidAt: '' });
    writePay(list);
    const url = PUBLIC_BASE + '/pay/' + token;
    res.json({ url, amount: money(amountPence), line: 'Pay ' + money(amountPence) + ' securely by card: ' + url });
  });

  // Customer opens the link -> start (or reuse) a checkout and send them to it.
  app.get('/pay/:token', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    if (!payRate(req)) return res.status(429).type('html').send(payPage('One moment', '<h1>One moment</h1><p>Please try again shortly.</p>'));
    const list = readPay(), rec = list.find(x => x.token === req.params.token);
    if (!rec) return res.status(404).type('html').send(payPage('Not found', '<h1>Link not found</h1><p>This payment link isn\u2019t valid.</p>'));
    if (rec.status === 'paid') return res.type('html').send(payPage('Paid', '<h1 class="ok">\u2713 Already paid</h1><p>Thank you \u2014 this payment has been received.</p>'));
    if (!payments.provider()) return res.status(503).type('html').send(payPage('Unavailable', '<h1>Payment unavailable</h1><p>Please contact us to pay.</p>'));
    try {
      var fresh = !rec.providerId || !rec.checkoutUrl || (Date.now() - new Date(rec.checkoutAt || 0).getTime() > 25 * 60 * 1000);
      if (fresh) {
        rec.ref = crypto.randomBytes(12).toString('hex');
        const c = await payments.createCheckout({ provider: payments.provider(), ref: rec.ref, amountPence: rec.amountPence, name: 'DIY Inventory', detail: rec.label, email: rec.email, returnUrl: PUBLIC_BASE + '/pay/' + rec.token + '/done', cancelUrl: PUBLIC_BASE + '/pay/' + rec.token + '?cancelled=1', hookUrl: PUBLIC_BASE + '/pay/' + rec.token + '/done', tag: 'paylink' });
        if (!c.url) throw new Error('no checkout url');
        rec.provider = c.provider; rec.providerId = c.id; rec.checkoutUrl = c.url; rec.checkoutAt = new Date().toISOString(); writePay(list);
      }
      res.redirect(302, rec.checkoutUrl);
    } catch (e) {
      console.error('pay link checkout failed:', e && e.message);
      res.status(502).type('html').send(payPage('Problem', '<h1>Couldn\u2019t start the payment</h1><p>Please contact us and we\u2019ll help.</p>'));
    }
  });

  // Customer lands here after paying (and the provider's webhook too): verify and confirm.
  app.all('/pay/:token/done', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    const list = readPay(), rec = list.find(x => x.token === req.params.token);
    if (!rec) return req.method === 'POST' ? res.status(404).json({ ok: false }) : res.status(404).type('html').send(payPage('Not found', '<h1>Link not found</h1>'));
    const done = () => req.method === 'POST' ? res.json({ ok: true }) : res.type('html').send(payPage('Thank you', '<h1 class="ok">\u2713 Payment received</h1><div class="big">' + money(rec.amountPence) + '</div><p>Thank you \u2014 your payment has been received. We\u2019ll be in touch.</p>'));
    if (rec.status === 'paid') return done();
    let v = null;
    if (rec.provider && rec.providerId) { try { v = await payments.verify({ provider: rec.provider, providerId: rec.providerId, ref: rec.ref, amountPence: rec.amountPence, tag: 'paylink' }); } catch (e) { v = null; } }
    if (v && v.paid) {
      rec.status = 'paid'; rec.paidAt = new Date().toISOString(); writePay(list);
      if (notify) notify({ title: '\ud83d\udcb3 Payment received: ' + money(rec.amountPence), message: [rec.label || '', rec.email || ''].filter(Boolean).join('\n'), tags: ['credit_card'], email: true, click: PUBLIC_BASE + '/admin#paylinks' });
      return done();
    }
    if (req.method === 'POST') return res.json({ ok: false });
    return res.type('html').send(payPage('Checking', '<h1>Payment not completed yet</h1><p>If you\u2019ve just paid, give it a moment.</p><p><a class="btn" href="/pay/' + esc(rec.token) + '">Try the payment again</a></p>'));
  });

  // Catch payments even when the customer doesn't return: re-check pending links.
  async function sweepPay() {
    const list = readPay(); let changed = false;
    const cutoff = Date.now() - 48 * 3600 * 1000;
    for (const rec of list) {
      if (rec.status !== 'pending' || !rec.provider || !rec.providerId) continue;
      if (new Date(rec.createdAt).getTime() < cutoff) continue;
      try {
        const v = await payments.verify({ provider: rec.provider, providerId: rec.providerId, ref: rec.ref, amountPence: rec.amountPence, tag: 'paylink' });
        if (v && v.paid) {
          rec.status = 'paid'; rec.paidAt = new Date().toISOString(); changed = true;
          if (notify) notify({ title: '\ud83d\udcb3 Payment received: ' + money(rec.amountPence), message: [rec.label || '', rec.email || ''].filter(Boolean).join('\n'), tags: ['credit_card'], email: true, click: PUBLIC_BASE + '/admin#paylinks' });
        }
      } catch (e) { /* retry next time */ }
    }
    if (changed) writePay(list);
  }
  if (payments.provider()) setInterval(() => sweepPay().catch(() => {}), 5 * 60 * 1000);

  // Show the owner their payment links on /admin.
  if (addAdminSection) addAdminSection(() => {
    const list = readPay().slice().reverse();
    if (!list.length) return '';
    const paid = list.filter(x => x.status === 'paid'), rev = Math.round(paid.reduce((a, x) => a + x.amountPence, 0)) / 100;
    const rows = list.slice(0, 100).map(r => '<li><div style="flex:1;min-width:0"><strong>' + esc(money(r.amountPence)) + '</strong> <span class="pill ' + (r.status === 'paid' ? 'sent' : '') + '">' + (r.status === 'paid' ? 'Paid' : 'Awaiting payment') + '</span>'
      + '<div class="sub">' + esc(r.label || '') + (r.email ? ' \u00b7 ' + esc(r.email) : '') + ' \u00b7 ' + esc(whenTxt(r.createdAt)) + (r.paidAt ? ' \u00b7 paid ' + esc(whenTxt(r.paidAt)) : '') + '</div>'
      + (r.status !== 'paid' ? '<div class="sub" style="overflow-wrap:anywhere">Link: <a href="' + esc(PUBLIC_BASE + '/pay/' + r.token) + '" target="_blank" rel="noopener">' + esc(PUBLIC_BASE + '/pay/' + r.token) + '</a></div>' : '')
      + '</div></li>').join('');
    return '<details class="codes" id="paylinks"><summary>\ud83d\udcb3 Card-payment links <span class="sub" style="display:inline">\u2014 ' + paid.length + '/' + list.length + ' paid \u00b7 \u00a3' + rev.toFixed(2) + ' received</span></summary><ul>' + rows + '</ul></details>';
  });
};
