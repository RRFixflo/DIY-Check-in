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
const express = require('express');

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
    return null;
  }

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

  function factsFor(kind, rec) {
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
      res.json({ subject: d.subject, body: d.body, to: rec.email || '', toValid: EMAIL_RE.test(String(rec.email || '')) });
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
};
