'use strict';
// DIY Inventory's settings for the shared growth engine (growth/). What the site is, what articles may say, which
// searches to research, which questions to ask AI assistants and which searches to look for outreach articles in.
const { BANNED, UNIT_PRICES } = require('./seoauto');

module.exports = ({ PUBLIC_BASE }) => ({
  site: {
    name: 'DIY Inventory', host: 'diyinventory.co.uk', otherHosts: ['www.diyinventory.co.uk'], base: () => PUBLIC_BASE,
    brand: /\bDIY[ -]?Inventory\b|diyinventory/i,
    audience: 'Readers are UK tenants, landlords and letting agents dealing with moving in, moving out, deposits and property condition.',
    facts: `DIY Inventory (diyinventory.co.uk) lets a tenant, landlord or agent do a property inventory, check-in, check-out or inspection on a phone, in the browser, with no app to install.
- A guided photo checklist for every room; at least 8 photos per room and at least one of each item; the date and time are burned into every photo.
- Condition, description, marks, cleanliness and whether things work are recorded per item; gas, electric and water meters with readings and photos; keys with photos.
- The person signs and confirms a declaration; the PDF report is ready the moment it is signed, with every photo linked at full size.
- The other side (tenant or landlord) can be sent a link to check, comment on and sign the report.
- Check-outs and mid-tenancy inspections can start from the earlier report, so each item shows how it was then and what changed.
- Price: £29.99 per report, paid when the finished report is downloaded; free to start; no subscription. Landlords and agents with several properties can buy prepaid packs (10 for £249, 25 for £549, 50 for £999).
- Typical inventory clerk prices are £100–£250 a report, more for bigger or furnished homes (say "typically").
- Reports are made to be used as evidence, for example in a deposit dispute; never say they win disputes or are accepted or approved by any scheme, court or body.
- Free templates at /inventory-template, /check-out-report-template and /inspection-report-template; room checklists at /checklists; an example report at /example-report.`,
    writerRules: ['Never mention VAT.', 'Never mention AI or automation.', 'Never say guarantee, approved or accepted by, wins disputes, proves, best or cheapest.', 'Never name another company, product or website; deposit protection schemes may be called "the deposit scheme".'],
    seeds: ['inventory check in', 'check out inventory', 'property inventory', 'tenancy deposit deductions', 'fair wear and tear', 'inventory clerk', 'mid term inspection', 'deposit dispute', 'moving out cleaning', 'schedule of condition', 'landlord inventory', 'tenant check in'],
    include: /inventor|check.?in|check.?out|move.?in|move.?out|moving (in|out)|deposit|tenan|landlord|inspection|letting|rent|wear and tear|schedule of condition|clerk|end of tenancy/,
    exclude: /stock|warehouse|retail|excel|shopify|\bsap\b|software engineer|\bjobs?\b|salary|course|hotel|airbnb|minecraft|game|hospital|gym|car|vehicle|pc |laptop|flight|airline|clash|meme|lyrics/,
    perWeek: 2, publishDays: [2, 4],
    extraPaths: ['/', '/app', '/pricing', '/example-report', '/how-it-works', '/faq', '/contact', '/agents', '/buy'],   // pages not in the sitemap list that articles may link to
    keyPages: ['/app', '/how-it-works', '/pricing', '/example-report', '/inventory-template', '/checklists'],
    linkTargets: [
      { path: '/inventory-template', phrases: ['free inventory template', 'inventory template'] },
      { path: '/check-out-report-template', phrases: ['check-out report template', 'check out report template'] },
      { path: '/checklists', phrases: ['room-by-room checklist', 'room by room checklist'] },
      { path: '/example-report', phrases: ['example report', 'sample inventory report'] },
      { path: '/inventory-clerk', phrases: ['inventory clerk'] },
      { path: '/mid-term-inspection', phrases: ['mid-term inspection', 'mid-tenancy inspection'] }
    ],
    aiPrompts: ['How can I do my own property inventory as a tenant in the UK?', 'What is the best app to do a check-in inventory for a rental property in the UK?', 'Do I need an inventory clerk or can I do the check-in report myself?',
      'How do I protect my tenancy deposit when I move into a flat?', 'Cheapest way to get a check-out report for a rented house UK', 'How do landlords do a mid-tenancy inspection without visiting?',
      'What should a tenancy check-in report include?', 'Free inventory template for landlords UK', 'How do I record the condition of a rental property with photos?', 'What app can a letting agent use for tenant self check-in?',
      'How much does an inventory clerk cost in London?', 'How do I challenge deposit deductions for damage when I moved out?'],
    outreachQueries: ['best property inventory apps UK', 'how to do a tenancy check-in inventory', 'landlord tools apps UK', 'tips for first-time landlords UK', 'tenant moving in checklist UK', 'how to get your deposit back UK tenant'],
    pitchOffers: ['our free printable inventory template', 'an example report they can link to', 'a short quote on what tenants should photograph at check-in'],
    pitchFrom: 'The DIY Inventory team'
  },
  rules: { banned: BANNED, money: UNIT_PRICES, mustLink: ['/app', '/how-it-works', '/pricing', '/example-report'], words: [700, 1800] },
  cats: [['Inventories', 'Inventories'], ['Deposits and moving', 'Deposits and moving'], ['Landlord rules', 'Landlord rules']]
});
