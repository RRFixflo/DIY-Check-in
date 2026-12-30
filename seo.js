// SEO on autopilot.
// - Room checklist pages (/checklists, /checklists/<room>) are generated from the app's own checklists and
//   photo tips (ROOM_TYPE_ITEMS, TIP_RULES, photoTipFor in public/index.html), so they change when the app does.
// - Guides (/guides, /guides/<slug>) are written pages in views/guides/, listed in GUIDES below.
// - /sitemap.xml lists every public page, /robots.txt points to it, and every page carries structured data.
// - IndexNow: when the set of pages or their content changes (a deploy), the new list is sent to the search
//   engines that take IndexNow (Bing, Yandex, Seznam, Naver…) once, from the site's public address.
//   Google reads the sitemap: add the site once in Google Search Console (GOOGLE_SITE_VERIFICATION).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GUIDES = [
  { slug: 'how-to-do-a-check-in-inventory', cat: 'Inventories', title: 'How to do a check-in inventory yourself', desc: 'A step-by-step guide to doing your own property check-in inventory on your phone: what to photograph, how to record condition, and how to get it signed.', date: '2026-10-22' },
  { slug: 'how-to-photograph-a-rental-property', cat: 'Inventories', title: 'How to photograph a rental property for an inventory', desc: 'Practical tips for inventory photos that hold up later: light, angles, wide shots and close-ups, and the date and time on every photo.', date: '2026-10-22' },
  { slug: 'check-out-inspection-guide', cat: 'Inventories', title: 'Check-out inspections: comparing a property with the check-in', desc: 'How to do a check-out inspection, compare each item with the check-in report, and record what has changed fairly.', date: '2026-10-22' },
  { slug: 'mid-tenancy-inspection-checklist', cat: 'Inventories', title: 'Mid-tenancy inspection checklist for landlords', desc: 'What to check during a routine inspection: damp, leaks, safety alarms, appliances and wear, room by room.', date: '2026-10-22' },
  { slug: 'fair-wear-and-tear-vs-damage', cat: 'Deposits and moving', title: 'Fair wear and tear vs damage: what’s the difference?', desc: 'How inventories usually tell normal wear from damage, with examples for carpets, walls, furniture and appliances. General information, not legal advice.', date: '2026-10-22' },
].concat(require('./views/guides/guides.json'));
const CATS = ['Inventories', 'Deposits and moving', 'Landlord rules', 'For letting agents and landlords', 'For inventory companies'];
const ROOM_NAMES = { bedroom: 'Bedroom', bathroom: 'Bathroom', kitchen: 'Kitchen', living: 'Living room', hallway: 'Hallway and entrance', garden: 'Garden and outdoor space', utility: 'Utility room', wc: 'Separate WC', other: 'Any other room' };
const ROOM_SLUGS = { bedroom: 'bedroom', bathroom: 'bathroom', kitchen: 'kitchen', living: 'living-room', hallway: 'hallway', garden: 'garden', utility: 'utility-room', wc: 'wc', other: 'other-rooms' };

// Extra practical detail for some room checklist pages: what to look at closely, and questions (FAQPage data).
const ROOM_EXTRA = {
  bathroom: {
    look: [
      ['Silicone sealant', 'Look along the bath, shower tray and basin. Note any black mould spots, gaps or peeling, and photograph them close up. Mould on sealant is one of the most common check-out arguments.'],
      ['Grout and tiles', 'Note discoloured or missing grout and any cracked or chipped tiles, with the wall they are on.'],
      ['Limescale', 'Check taps, the shower head, the shower screen and the toilet bowl. Record how much there is at the start, so the check-out can be compared fairly.'],
      ['Bath, shower tray and basin', 'Look for chips in the enamel, scratches, stains and slow drains. Run the taps and the shower and note the water pressure and whether the water gets hot.'],
      ['Toilet', 'Flush it, check the seat is secure and the cistern refills and stops. Look for cracks or stains.'],
      ['Extractor fan and ventilation', 'Turn it on and check it runs. Note whether there is a window that opens. This matters if damp or mould appears later.'],
      ['Under the basin and around the bath panel', 'Look for drips, water marks or swelling in the cupboard or panel, which can show an old leak.'],
      ['Mirror, cabinet, towel rail and accessories', 'List each one, whether it works (heated rails, shaver points, lights) and any marks.'],
    ],
    faqs: [
      ['What should a bathroom inventory include?', 'Every fitting and item: bath or shower, screen or curtain, basin, toilet, taps, tiles and grout, sealant, mirror and cabinet, extractor fan, lights, towel rail, flooring, door and window, each with its condition, how clean it is and dated photos.'],
      ['Is mould on the sealant fair wear and tear?', 'It depends on what caused it and what it was like at check-in. Some discolouring over time is normal. Heavy mould where the fan was never used or the room was never aired may be treated differently. That is why the check-in should record the sealant clearly. General information, not legal advice.'],
      ['How do I record limescale on an inventory?', 'Describe where it is and how much (light, moderate or heavy) and take a close-up photo of the taps, shower head and screen. At check-out the same photos can be compared.'],
      ['Should I photograph the bathroom with the extractor fan on?', 'You don’t need to, but note in the inventory that you tested it and that it works. A short note like “extractor fan tested, working” is enough.'],
    ],
  },
};

// The app's checklists and tips, read from public/index.html.
function appChecklists(root){
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const grab = re => { const m = re.exec(html); if (!m) throw new Error('seo: could not find ' + re); return m[0]; };
  const src = [grab(/const ROOM_TYPE_ITEMS = \{[\s\S]*?\n\};/), grab(/const TIP_RULES = \[[\s\S]*?\n\];/), grab(/function photoTipFor\(label\)\{[\s\S]*?\n\}/), grab(/const MIN_PHOTOS = \d+;/), grab(/const MAX_PHOTOS = \d+;/)].join('\n');
  // eslint-disable-next-line no-new-func
  return new Function(src + '\nreturn { ROOM_TYPE_ITEMS, photoTipFor, MIN_PHOTOS, MAX_PHOTOS };')();
}

function mount(app, ctx){
  const { ROOT, REPORTS_DIR, renderPage, canonicalBase, PUBLIC_BASE, escHtml } = ctx;
  const C = appChecklists(ROOT);
  const guideBody = slug => fs.readFileSync(path.join(ROOT, 'views', 'guides', slug + '.html'), 'utf8');
  GUIDES.forEach(g => { g.body = guideBody(g.slug); });

  const crumbs = (base, list) => ({ '@type': 'BreadcrumbList', itemListElement: list.map(([name, p], i) => ({ '@type': 'ListItem', position: i + 1, name, item: base + p })) });
  const cta = `<div class="final" style="padding-top:28px"><div class="wrap"><div class="card"><h2>Do it on your phone</h2><p>DIY Inventory gives every room its own photo checklist, stamps the date and time on every photo, and turns it into a professional PDF report. Free to start.</p><a class="btn" href="/app">Start free</a></div></div></div>`;
  const BULK = 'For letting agents and landlords';
  const bulkCta = `<div class="final" style="padding-top:28px"><div class="wrap"><div class="card"><h2>Several properties? Pay less per report</h2><p>Letting agents and landlords with several properties buy prepaid packs: 10 reports for £249, 25 for £549 or 50 for £999, from £19.98 a report against £29.99 for one. One tenant link for every tenant, your own dashboard of every report, and the reports never expire.</p><a class="btn" href="/agents#packs">See the packs</a> <a class="btn ghost" href="/agents#talk">Talk to us</a></div></div></div>`;
  const clerkCta = `<div class="final" style="padding-top:28px"><div class="wrap"><div class="card"><h2>Your own inventory app, in your brand</h2><p>For inventory companies: a guided phone app and PDF reports with your logo, colours and name, on your own web address, for one monthly fee with no charge per report. Try it on a real property first.</p><a class="btn" href="/inventory-companies#talk">Get a price and a free trial</a> <a class="btn ghost" href="/inventory-companies">For inventory companies</a></div></div></div>`;
  const head = (kicker, title, lead, back) => `<div class="page-head"><div class="wrap">${back ? `<p style="margin:0 0 6px"><a href="${back[1]}">← ${back[0]}</a></p>` : ''}<span class="kicker">${kicker}</span><h1>${escHtml(title)}</h1><p>${lead}</p></div></div>`;

  /* ---------------------------- room checklists ---------------------------- */
  const types = Object.keys(C.ROOM_TYPE_ITEMS);
  const pdfRooms = require('./templates').ROOMS.map(([t]) => t).filter(t => (C.ROOM_TYPE_ITEMS[t] || []).length);
  const checklistPage = type => {
    const name = ROOM_NAMES[type] || type, items = C.ROOM_TYPE_ITEMS[type];
    const title = name === 'Any other room' ? 'Inventory checklist for any other room' : name + ' inventory checklist';
    const titleTag = type === 'bathroom' ? 'Bathroom inventory checklist (free PDF)' : title;
    const body = head('Room checklist', title, `What to photograph and record in ${name === 'Any other room' ? 'any other room' : 'the ' + name.toLowerCase()} for a check-in, check-out or inspection report, with a photo tip for each item.`, ['All room checklists', '/checklists']) +
      `<section class="tight"><div class="wrap"><div class="card prose">
        <ol class="checklist-list">${items.map(it => `<li><strong>${escHtml(it)}</strong><span>${escHtml(C.photoTipFor(it))}</span></li>`).join('')}</ol>
        <h2>For each item, record</h2>
        <ul><li>Its condition: new, good, fair or poor.</li><li>A short description: colour, material, type.</li><li>Any marks or damage, and how clean it is.</li><li>Whether it works, for doors, windows, appliances and fittings.</li></ul>
        <p>Take at least ${C.MIN_PHOTOS} photos in every room, and at least one of each item. A wide shot first, then close-ups of anything worn or damaged.</p>
        ${pdfRooms.includes(type) ? `<div class="tpl-dl"><div><b>Print this checklist</b><span>A free one-page PDF of the ${escHtml(name.toLowerCase())} items with columns for description, condition, cleanliness and photo numbers. No sign-up.</span></div><div style="display:flex;gap:10px;flex-wrap:wrap"><a class="btn primary" href="/templates/checklist-${ROOM_SLUGS[type]}.pdf?download=1">⬇ Download the ${escHtml(name.toLowerCase())} checklist (PDF)</a><a class="btn ghost" href="/inventory-template">Full inventory template (PDF and Word)</a></div></div>` : ''}
        ${ROOM_EXTRA[type] ? `<h2>What to look at closely</h2><ul>${ROOM_EXTRA[type].look.map(([h, t]) => `<li><strong>${escHtml(h)}:</strong> ${escHtml(t)}</li>`).join('')}</ul><h2>Questions</h2><div class="faq">${ROOM_EXTRA[type].faqs.map(([q, a]) => `<details><summary>${escHtml(q)}</summary><p>${escHtml(a)}</p></details>`).join('')}</div>` : ''}
        <h2>Other rooms</h2><p>${types.filter(t => t !== type).map(t => `<a href="/checklists/${ROOM_SLUGS[t]}">${escHtml(ROOM_NAMES[t])}</a>`).join(' · ')}</p>
      </div></div></section>` + cta;
    return { key: 'checklists', path: '/checklists/' + ROOM_SLUGS[type], title: titleTag + ' · DIY Inventory', og: title, desc: `${title}: the ${items.length} items to photograph and record, with a photo tip for each. Free printable checklist for check-ins, check-outs and inspections.`, body,
      head: '<style>.tpl-dl{border:2px solid var(--navy,#1B2E4B);border-radius:14px;padding:16px 18px;margin:18px 0;background:var(--paper,#F5EFE4)}.tpl-dl b{display:block;font-size:18px}.tpl-dl span{display:block;color:var(--ink-soft,#5A6475);margin-top:4px}.tpl-dl>div:last-child{margin:12px 0 0}</style>',
      jsonld: base => [crumbs(base, [['Home', '/'], ['Room checklists', '/checklists'], [name, '/checklists/' + ROOM_SLUGS[type]]]),
        { '@type': 'ItemList', name: title, itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it, description: C.photoTipFor(it) })) }]
        .concat(ROOM_EXTRA[type] ? [{ '@type': 'FAQPage', mainEntity: ROOM_EXTRA[type].faqs.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) }] : []) };
  };
  const checklistIndex = () => ({ key: 'checklists', path: '/checklists', title: 'Room-by-room inventory checklists · DIY Inventory', og: 'Room-by-room inventory checklists', desc: 'Free room-by-room inventory checklists for check-ins, check-outs and inspections: what to photograph in every room, with photo tips.',
    body: head('Checklists', 'Room-by-room inventory checklists', 'What to photograph and record in every room, with a tip for each item. These are the same checklists the DIY Inventory app uses.') +
      `<section class="tight"><div class="wrap"><div class="features">${types.map(t => `<a class="card feature" style="text-decoration:none;color:inherit" href="/checklists/${ROOM_SLUGS[t]}"><h3>${escHtml(ROOM_NAMES[t])}</h3><p>${C.ROOM_TYPE_ITEMS[t].slice(0, 4).map(escHtml).join(', ')} and more</p></a>`).join('')}</div></div></section>` + cta,
    jsonld: base => [crumbs(base, [['Home', '/'], ['Room checklists', '/checklists']])] });

  /* --------------------------------- guides --------------------------------- */
  let linkify = b => b;   // growth engine: automatic internal links (growth/links.js), set by setLinkify()
  // Questions in a guide's <details> blocks become FAQPage structured data (rich results in Google).
  const faqOf = body => [...body.matchAll(/<details><summary>([\s\S]*?)<\/summary><p>([\s\S]*?)<\/p><\/details>/g)].map(m => ({ q: m[1].replace(/<[^>]+>/g, '').trim(), a: m[2].replace(/<[^>]+>/g, '').trim() }));
  // Related guides: the same topic first, then the rest, so every guide links on to several others.
  const related = g => GUIDES.filter(x => x !== g && x.cat === g.cat).concat(GUIDES.filter(x => x !== g && x.cat !== g.cat)).slice(0, 5);
  const guidePage = g => ({ key: 'guides', path: '/guides/' + g.slug, title: g.title + ' · DIY Inventory', og: g.title, desc: g.desc,
    body: head('Guide · ' + escHtml(g.cat), g.title, escHtml(g.desc), ['All guides', '/guides']) + `<section class="tight"><div class="wrap"><article class="card prose">${linkify(g.body, '/guides/' + g.slug)}<p class="updated">Updated ${new Date(g.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</p></article>
      <div class="card prose" style="margin-top:18px"><h2>Related guides</h2><ul>${related(g).map(x => `<li><a href="/guides/${x.slug}">${escHtml(x.title)}</a></li>`).join('')}<li><a href="/inventory-template">Free inventory template (PDF and Word)</a></li></ul></div></div></section>` + (g.cat === BULK ? bulkCta : g.cat === 'For inventory companies' ? clerkCta : cta),
    jsonld: base => [crumbs(base, [['Home', '/'], ['Guides', '/guides'], [g.title, '/guides/' + g.slug]]),
      { '@type': 'Article', headline: g.title, description: g.desc, datePublished: g.date, dateModified: g.updated || g.date, inLanguage: 'en-GB', articleSection: g.cat, mainEntityOfPage: base + '/guides/' + g.slug, author: { '@id': base + '/#org' }, publisher: { '@id': base + '/#org' }, image: base + '/img/og.jpg' }]
      .concat(faqOf(g.body).length ? [{ '@type': 'FAQPage', mainEntity: faqOf(g.body).map(x => ({ '@type': 'Question', name: x.q, acceptedAnswer: { '@type': 'Answer', text: x.a } })) }] : []) });
  const guideIndex = () => ({ key: 'guides', path: '/guides', title: 'Landlord and tenant guides: inventories, deposits, rules · DIY Inventory', og: 'Landlord and tenant guides', desc: 'Free guides for landlords and tenants: inventories, check-ins and check-outs, deposit deductions and disputes, safety certificates, EPCs and the Renters’ Rights Act.',
    body: head('Guides', 'Guides for landlords and tenants', 'Practical help for tenants, landlords and agents: inventories, deposits, moving in and out, and the rules landlords must follow.') +
      CATS.filter(c => GUIDES.some(g => g.cat === c)).map(c => `<section class="tight"><div class="wrap"><h2 style="margin:0 0 14px">${escHtml(c)}</h2><div class="timeline">${GUIDES.filter(g => g.cat === c).map(g => `<a class="card" style="display:block;text-decoration:none;color:inherit" href="/guides/${g.slug}"><h3 style="margin:0 0 6px">${escHtml(g.title)}</h3><p style="margin:0;color:var(--ink-soft)">${escHtml(g.desc)}</p></a>`).join('')}</div></div></section>`).join('') +
      `<section class="tight"><div class="wrap"><h2 style="margin:0 0 14px">Templates and checklists</h2><div class="timeline">
      <a class="card" style="display:block;text-decoration:none;color:inherit" href="/inventory-template"><h3 style="margin:0 0 6px">Free inventory template (PDF and Word)</h3><p style="margin:0;color:var(--ink-soft)">A room-by-room check-in inventory to print or edit, plus check-out and inspection templates.</p></a>
      <a class="card" style="display:block;text-decoration:none;color:inherit" href="/inventory-for-tenants"><h3 style="margin:0 0 6px">Inventory for tenants: checking in step by step</h3><p style="margin:0;color:var(--ink-soft)">What to check on moving day, how to photograph it and how to send your comments.</p></a>
      <a class="card" style="display:block;text-decoration:none;color:inherit" href="/inventory-clerk"><h3 style="margin:0 0 6px">Inventory clerk, or do it yourself?</h3><p style="margin:0;color:var(--ink-soft)">What a clerk does and costs, and doing the inventory yourself for £29.99.</p></a>
      <a class="card" style="display:block;text-decoration:none;color:inherit" href="/checklists"><h3 style="margin:0 0 6px">Room-by-room inventory checklists</h3><p style="margin:0;color:var(--ink-soft)">What to photograph in every room, with a tip for each item.</p></a></div></div></section>` + cta,
    jsonld: base => [crumbs(base, [['Home', '/'], ['Guides', '/guides']])] });

  // Free inventory, check-out and inspection templates, and the inventory clerk page: templates.js.
  const TPL = require('./templates').mount(app, { C, renderPage, escHtml, head, crumbs, PUBLIC_BASE });
  const send = pg => (req, res) => res.type('html').send(renderPage(pg, req));
  app.get(['/checklists', '/checklists/'], send(checklistIndex()));
  types.forEach(t => app.get(['/checklists/' + ROOM_SLUGS[t], '/checklists/' + ROOM_SLUGS[t] + '/'], send(checklistPage(t))));
  app.get(['/guides', '/guides/'], (req, res) => res.type('html').send(renderPage(guideIndex(), req)));
  // One route for every guide, so guides published while the server runs (seoauto.js) work at once.
  app.get(['/guides/:slug', '/guides/:slug/'], (req, res, next) => { const g = GUIDES.find(x => x.slug === req.params.slug); if (!g) return next(); res.type('html').send(renderPage(guidePage(g), req)); });

  /* ------------------------- sitemap, robots, IndexNow ------------------------- */
  const sitePaths = ctx.sitePaths.concat(['/guides'], GUIDES.map(g => '/guides/' + g.slug), ['/checklists'], types.map(t => '/checklists/' + ROOM_SLUGS[t]), TPL.paths);
  // A fingerprint of everything the pages are made from: it changes when a deploy changes them.
  const layoutSrc = fs.readFileSync(path.join(ROOT, 'views', 'layout.html'));
  const versionOf = () => crypto.createHash('sha1').update(sitePaths.join('|')).update(layoutSrc)
    .update(ctx.siteBodies.join('|')).update(TPL.bodies.join('|')).update(GUIDES.map(g => g.body).join('|')).update(JSON.stringify(C.ROOM_TYPE_ITEMS)).digest('hex');
  let version = versionOf();
  const seoFile = path.join(REPORTS_DIR, 'seo.json');
  const readSeo = () => { try { return JSON.parse(fs.readFileSync(seoFile, 'utf8')); } catch (e) { return {}; } };
  const seo = readSeo();
  if (!/^[a-f0-9]{32}$/.test(seo.indexNowKey || '')) { seo.indexNowKey = crypto.randomBytes(16).toString('hex'); try { fs.writeFileSync(seoFile, JSON.stringify(seo)); } catch (e) {} }
  const stamp = () => { if (seo.version !== version) { seo.version = version; seo.modified = new Date().toISOString().slice(0, 10); try { fs.writeFileSync(seoFile, JSON.stringify(Object.assign(readSeo(), { version: seo.version, modified: seo.modified }))); } catch (e) {} } };
  stamp();

  app.get('/sitemap.xml', (req, res) => {
    const base = canonicalBase(req);
    res.type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      sitePaths.map(p => `  <url><loc>${escHtml(base + p)}</loc><lastmod>${seo.modified || new Date().toISOString().slice(0, 10)}</lastmod><changefreq>${p === '/' ? 'weekly' : 'monthly'}</changefreq><priority>${p === '/' ? '1.0' : p.split('/').length > 2 ? '0.6' : '0.8'}</priority></url>`).join('\n') + '\n</urlset>\n');
  });
  // Search engines and AI assistants (ChatGPT, Claude, Perplexity, Gemini, Copilot…) are all welcome on the
  // public pages; private ones stay out. /llms.txt is a plain summary of the site for AI tools.
  const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'anthropic-ai', 'PerplexityBot', 'Perplexity-User', 'Google-Extended', 'Applebot-Extended', 'Bingbot', 'Googlebot', 'CCBot', 'Meta-ExternalAgent', 'Amazonbot', 'DuckAssistBot', 'MistralAI-User'];
  const PRIVATE = ['Disallow: /admin', 'Disallow: /hq', 'Disallow: /api/', 'Disallow: /buy/done', 'Disallow: /sign/', 'Disallow: /report/', 'Disallow: /continue/', 'Disallow: /p/', 'Disallow: /app', 'Disallow: /account', 'Disallow: /inspect/', 'Disallow: /ip/', 'Disallow: /agent/'];
  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send(['User-agent: *', 'Allow: /'].concat(PRIVATE, [''], AI_BOTS.map(b => 'User-agent: ' + b), ['Allow: /'], PRIVATE,
      ['', 'Sitemap: ' + canonicalBase(req) + '/sitemap.xml', '# A summary for AI assistants: ' + canonicalBase(req) + '/llms.txt', '']).join('\n'));
  });
  app.get(['/llms.txt', '/llms-full.txt'], (req, res) => {
    const base = canonicalBase(req), strip = t => String(t).replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const faq = [...String(ctx.faqBody()).matchAll(/<details><summary>([\s\S]*?)<\/summary><p>([\s\S]*?)<\/p><\/details>/g)].map(m => '- **' + strip(m[1]) + '** ' + strip(m[2]));
    res.type('text/plain; charset=utf-8').send([
      '# DIY Inventory', '',
      '> Property inventories, check-in and check-out reports and inspections done on a phone, for landlords, letting agents and tenants anywhere in the world. Free to start; £29.99 per report, paid when the finished report is downloaded. The PDF report is ready instantly, the moment it is signed.', '',
      '## What it does',
      '- A photo checklist for every room; at least 8 photos per room, with the date and time burned into every photo.',
      ctx.aiOn() ? '- AI suggests each item’s condition, a short description, marks or damage and cleanliness from its photo; the person can change anything.' : '',
      ctx.aiOn() ? '- Check-out compared with the check-in by AI (' + base + '/check-out-comparison): each check-out photo is compared with the check-in photo of the same item, and every change is listed (possible damage, wear and tear, needs cleaning, missing; how serious; where), with both dated photos side by side. Made to be used as evidence in deposit disputes; the AI says what the photos show, the people involved (or the deposit scheme) decide.' : '',
      '- The report is a professional PDF, ready instantly when signed: cover, room-by-room condition, meters, keys, signature and declaration, with every photo linked at full size.',
      '- Do it yourself as a landlord or agent, or send the tenant a link to do it. Either side can send the other a link to check, comment and sign.',
      '- Check-outs and mid-tenancy inspections start from the earlier report and compare the two: what changed, meter readings then and now, photos side by side.',
      '- Works in any phone browser, no app to install, in any country. Saved as you go, on the phone and backed up online.',
      '- Floor plans: type each room’s width and length and a clean, measured floor plan is drawn, with room sizes and the total floor area, as a PDF and a picture. Free to draw, £9.55 to download, on its own or added to a report: ' + base + '/floor-plan',
      '- London landlords can also book a Gas Safety certificate (CP12), an electrical safety report (EICR) or an EPC at fixed prices: ' + base + '/certificates', '',
      '## Pages',
      '- [Home](' + base + '/)', '- [How it works](' + base + '/how-it-works)', '- [Pricing](' + base + '/pricing)', '- [FAQ](' + base + '/faq)', '- [Guides](' + base + '/guides)', '- [Room-by-room checklists](' + base + '/checklists)', '- [Free landlord property report: EPC rating and expiry, sold prices, crime, flood risk, rental yield and letting checklist for any UK postcode](' + base + '/property-report)', '- [Free inventory template, PDF and Word](' + base + '/inventory-template)', '- [Inventory clerk, or do it yourself for £29.99](' + base + '/inventory-clerk)', '- [Inventory, move-in and condition reports by area, worldwide: UK, USA, Canada, Australia, New Zealand, Ireland, UAE, South Africa](' + base + '/inventory-reports)', '- [United States: move-in and move-out inspections for renters and landlords, with the security deposit law of every state](' + base + '/us)', '- [Move-in inspection checklist (US)](' + base + '/us/move-in-checklist)', '- [Gas Safety, EICR and EPC certificates for landlords](' + base + '/certificates)', '- [For letting agents and landlords with several properties: one tenant link, prepaid packs of 10, 25 or 50 reports (from £19.98 a report), larger volumes by arrangement](' + base + '/agents)', '- [For inventory companies: the app and its reports in your own brand (logo, colours, company name, your own web address) for one monthly fee](' + base + '/inventory-companies)', ...require('./clerkseo').PAGES.map(p => '- [' + p.short + '](' + base + p.path + '): ' + p.desc), ...require('./agentseo').PAGES.map(p => '- [' + p.short + '](' + base + p.path + '): ' + p.desc), ...(ctx.llmsExtra ? ctx.llmsExtra(base) : []), '- [Agent dashboard: every report from a tenant link, PDFs, reports left](' + base + '/agents#packs)', '- [Floor plans](' + base + '/floor-plan)', '- [Start a report (free)](' + base + '/app)', '- [Contact](' + base + '/contact)', '',
      '## Guides'].concat(GUIDES.map(g => '- [' + g.title + '](' + base + '/guides/' + g.slug + '): ' + g.desc), ['', '## Free templates and inventory clerks'], TPL.llms(base), ['', '## Questions and answers'], faq, ['', 'Reports are made to be used as evidence, including in deposit disputes (TDS, DPS, mydeposits): dated photos, both sides’ signatures, and check-out compared with check-in.', '']).filter(l => l !== '').join('\n').replace(/\n## /g, '\n\n## ').replace(/\n- \[Home/, '\n- [Home'));
  });
  app.get('/' + seo.indexNowKey + '.txt', (req, res) => res.type('text/plain').send(seo.indexNowKey));

  // Just these pages to IndexNow (the growth engine, for important pages Google hasn't indexed yet).
  async function pingPaths(paths){
    if (!PUBLIC_BASE || /localhost|127\.0\.0\.1/.test(PUBLIC_BASE) || !paths.length) return;
    const res = await fetch('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ host: new URL(PUBLIC_BASE).host, key: seo.indexNowKey, keyLocation: PUBLIC_BASE + '/' + seo.indexNowKey + '.txt', urlList: paths.slice(0, 9000).map(p => PUBLIC_BASE + p) }) });
    console.log('seo: IndexNow (growth engine) ' + paths.length + ' pages, HTTP ' + res.status);
    if (!res.ok && res.status !== 202) throw new Error('HTTP ' + res.status);
  }
  async function indexNow(){
    if (!PUBLIC_BASE || /localhost|127\.0\.0\.1/.test(PUBLIC_BASE)) return;
    const now = readSeo();
    if (now.submitted === version + '|' + PUBLIC_BASE) return;
    try {
      const res = await fetch('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ host: new URL(PUBLIC_BASE).host, key: seo.indexNowKey, keyLocation: PUBLIC_BASE + '/' + seo.indexNowKey + '.txt', urlList: sitePaths.map(p => PUBLIC_BASE + p) }) });
      if (res.ok || res.status === 202) { now.submitted = version + '|' + PUBLIC_BASE; now.submittedAt = new Date().toISOString(); fs.writeFileSync(seoFile, JSON.stringify(Object.assign(readSeo(), now))); console.log('seo: ' + sitePaths.length + ' pages sent to IndexNow'); }
      else console.error('seo: IndexNow said HTTP ' + res.status);
    } catch (e) { console.error('seo: IndexNow failed:', e.message); }
  }
  setTimeout(indexNow, 90 * 1000).unref();
  setInterval(indexNow, 24 * 3600 * 1000).unref();   // tries again daily if it didn't go through

  // Guides added or taken down while the server runs (seoauto.js): sitemap, llms.txt, version and IndexNow follow.
  const refresh = () => { version = versionOf(); stamp(); setTimeout(indexNow, 5000).unref(); };
  function addGuide(g, quiet){
    if (!g || !/^[a-z0-9-]{3,90}$/.test(g.slug) || GUIDES.some(x => x.slug === g.slug)) return false;
    GUIDES.push(g); sitePaths.push('/guides/' + g.slug); if (!quiet) refresh(); return true;
  }
  function removeGuide(slug){
    const i = GUIDES.findIndex(x => x.slug === slug && x.auto); if (i < 0) return false;
    GUIDES.splice(i, 1); const j = sitePaths.indexOf('/guides/' + slug); if (j >= 0) sitePaths.splice(j, 1); refresh(); return true;
  }
  // A page that joins or leaves the sitemap while the server runs (feedback.js: /reviews once a comment is approved).
  function setPath(p, want){
    const i = sitePaths.indexOf(p);
    if (want && i < 0) { sitePaths.push(p); refresh(); } else if (!want && i >= 0) { sitePaths.splice(i, 1); refresh(); }
  }
  return { paths: sitePaths, addGuide, removeGuide, refresh, setPath, guides: () => GUIDES, pingPaths, setLinkify: f => { linkify = f; } };
}

module.exports = { mount, GUIDES };
