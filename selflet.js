// For landlords who let and manage their own property, with no agent: /inventory-for-self-managing-landlords.
// One page for the self-letting landlord with one or two homes: every report a self-managed tenancy needs (check-in,
// mid-term and renewal inspections, check-out), done by them or their tenant for £29.99 each, against a typical
// £100–£250 for a clerk. Distinct from /inventory-app-for-landlords (portfolios, packs) and /inventory-clerk (clerk
// or DIY). In the sitemap and llms.txt; Service + FAQPage + BreadcrumbList JSON-LD. No other company is named, no AI
// claim outside <!--AI--> markers (the FAQ JSON-LD carries none).
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PATH = '/inventory-for-self-managing-landlords';
const ALIASES = ['/self-managing-landlords', '/self-letting-landlord-inventory'];
const SHORT = 'Inventories for landlords who let their own property';
const DESC = 'Letting your property yourself? Do the inventory, check-in, mid-term inspection and check-out yourself too, for £29.99 each, instead of a typical £100–£250 for a clerk.';
const GUIDE = '/guides/letting-your-property-yourself-reports';

const FAQS = [
  ['Do I need an inventory if I let the property myself?', 'There is no law that says you must have one, but without it you have little to show what the property was like when the tenant moved in. If you want to keep any of the deposit at the end, you need to show the condition at the start, and a dated, signed check-in report is the usual way to do that.'],
  ['Should I do the check-in, or let my tenant do it?', 'Either works. Do it yourself at the property before the tenant moves in, or pay for the report and send your tenant the link to do it on move-in day. Either way the other person can check it and sign it from a link, with comments where they disagree.'],
  ['How often should I do a mid-term inspection?', 'Many landlords look every three to six months, with at least 24 hours’ written notice to the tenant. You don’t have to visit: send your tenant a link and they do the inspection on their phone, started from the check-in so each item is compared with how it was.'],
  ['What does it cost across a whole tenancy?', 'Each report is £29.99: a check-in, a mid-term inspection and a check-out come to £89.97. A clerk typically charges £100–£250 for each report. There is no subscription, and you only pay when a report is finished.'],
  ['Will the report help if there is a deposit dispute?', 'It is made to be used as evidence: every photo has the date and time in the picture, both sides can sign, and the check-out lists what has changed since the check-in, item by item. Whether any deduction is fair is for you and the tenant, or the deposit scheme, to decide.'],
  ['I let more than one property. Is there a cheaper way?', 'Yes. Prepaid packs bring the price down to as little as £19.98 a report, the reports don’t expire, and you get one tenant link and a dashboard of every report.'],
];

function mount(app, ctx){
  const CSS = require('./agentseo').CSS + `
.sl-steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin: 4px 0 0; }
.sl-steps > div { border-radius: 14px; padding: 16px; background: var(--soft); min-width: 0; }
.sl-steps b { display: block; font-size: 13px; letter-spacing: .04em; text-transform: uppercase; color: var(--ink-faint); margin-bottom: 4px; }
.sl-steps h3 { margin: 0 0 6px; font-size: 18px; } .sl-steps p { margin: 0; font-size: 15px; }
.sl-sum { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 14px 0 4px; } .sl-sum > div { border-radius: 14px; padding: 14px; text-align: center; background: var(--soft); }
.sl-sum .n { display: block; font-size: 24px; font-weight: 800; color: var(--ink); } .sl-sum .l { font-size: 13px; }`;
  const body = `<div class="page-head"><div class="wrap"><span class="kicker">For landlords who let their own property</span>
<h1>You let it yourself. Do the reports yourself too.</h1>
<p>No agent, no clerk to book. Do the inventory and check-in, the mid-term inspections and the check-out on your phone (or send your tenant the link), for £29.99 a report instead of a typical £100–£250 for a clerk.</p>
<div class="cta" style="justify-content:center;display:flex;gap:10px;flex-wrap:wrap"><a class="btn primary" href="/app">Start free</a><a class="btn ghost" href="/buy?for=tenant">Pay now and send your tenant the link</a></div></div></div>
<section class="tight"><div class="wrap as-wrap">
<div class="card as-sec"><h2>Every report a self-managed tenancy needs</h2>
<div class="sl-steps">
<div><b>Before move-in</b><h3>Inventory and check-in</h3><p>Every room photographed item by item, meters, keys and smoke alarms, signed by you and your tenant.</p></div>
<div><b>During the tenancy</b><h3>Mid-term inspection</h3><p>Every three to six months, done by your tenant from a link, compared with the check-in. No visit needed.</p></div>
<div><b>At renewal</b><h3>Renewal inspection</h3><p>A fresh record before a new fixed term, so the next check-out starts from where things stand now.</p></div>
<div><b>At move-out</b><h3>Check-out</h3><p>Started from the check-in, so each item shows how it was and what has changed, photos side by side.</p></div>
</div>
<div class="sl-sum"><div><span class="n">£29.99</span><span class="l">each report on DIY Inventory, no subscription</span></div><div><span class="n">£100–£250</span><span class="l">what a clerk typically charges for each report</span></div></div>
<p class="as-note">Clerk prices vary by area and property size; they are typical figures, not a quote. Try yours on the <a href="/inventory-cost-calculator">inventory cost calculator</a>.</p></div>

<div class="card as-sec"><h2>Without an agent, the record is yours to keep</h2>
<p>When you manage the tenancy yourself, nobody else holds the paperwork. If the tenant disagrees about the condition when they leave, what you can show is what you recorded at the start.</p>
<ul><li><b>The date and time are burned into every photo</b>, not just stored with the file.</li><li><b>Every item in every room</b> needs a photo before the room can be finished, and at least 8 photos per room.</li><li><b>Meter readings, keys and alarms</b> are in the report, with photos.</li><li><b>Backed up online as you go</b>, and emailed to you as a PDF with a link to view it at any time.</li></ul>
<p>Keep the report with the property in the free <a href="/landlords">landlord dashboard</a>, alongside the Gas Safety certificate, EICR, EPC, rent and receipts.</p>
<p>Thinking of handing it to an agent after all? Our partner site’s <a href="https://localestateagents.co.uk/letting-agent-comparison">letting agent comparison</a> lists the letting agents near you with the fees they publish on their own websites.</p></div>

<div class="card as-sec"><h2>You do it, or your tenant does</h2>
<ol><li><b>Do it yourself</b> at the property before the tenant moves in: open the app, walk round room by room, sign, and pay £29.99 when it’s finished.</li>
<li><b>Or send your tenant a paid link</b>: <a href="/buy?for=tenant">pay for the report</a> and send the link by WhatsApp, text or email. They do the walk-round on move-in day and never see a price; you get the report.</li>
<li><b>Mid-term, send a link instead of visiting</b>: the finished check-in has a link for an inspection, and you can ask to be reminded every three or six months. See <a href="/mid-term-inspection">mid-term inspections</a>.</li></ol></div>

<div class="card as-sec"><h2>Your evidence for the deposit</h2>
<p>When a deposit is disputed, the question is what the property was like at the start and what it is like at the end. DIY Inventory is made to be used as evidence for that conversation:</p>
<ul><li>The check-in is signed by the tenant, who can comment on any item before signing.</li><li>The check-out starts from the check-in and lists every change, item by item, with the earlier and new photos side by side<!--AI-->, and AI compares each pair of photos for you<!--/AI-->.</li><li>Meter readings then and now, and the keys handed back.</li></ul>
<p>Whether a deduction is fair is for you and your tenant, or the deposit scheme, to decide; the report gives both of you the same dated record to look at. See <a href="/example-report">an example report</a>.</p></div>

<div class="card as-sec"><h2>Checked and signed by your tenant</h2>
<p>Send your tenant the sign-off link. They see the report room by room with its photos, add a comment under any item they disagree with, and sign with a finger. You get the signed copy, with their comments, as a PDF.</p></div>

<div class="card as-sec as-cta"><h2>Letting more than one?</h2><p>Prepaid packs bring the price down to as little as £19.98 a report: 10 reports for £249, 25 for £549, 50 for £999. They don’t expire, and you get one tenant link for every property and a dashboard of every report.</p>
<div style="display:flex;gap:10px;flex-wrap:wrap"><a class="btn primary" href="/agents#packs">See the packs</a><a class="btn ghost" href="/inventory-app-for-landlords">For landlords with several properties</a></div></div>

<div class="as-sec"><h2>Questions</h2><div class="faq">${FAQS.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</div></div>
<div class="as-sec as-rel"><h2>Related</h2><ul><li><a href="${GUIDE}">Guide: letting your property yourself, the reports you need at each stage</a></li><li><a href="/mid-term-inspection">Mid-term inspections by link</a></li><li><a href="/inventory-clerk">Inventory clerk, or do it yourself?</a></li><li><a href="/inventory-cost-calculator">Inventory cost calculator</a></li><li><a href="/inventory-template">Free inventory template (PDF and Word)</a></li><li><a href="/landlords">Free landlord dashboard</a></li></ul></div>
</div></section>`;
  app.get([PATH, PATH + '/'], (req, res) => res.type('html').send(ctx.renderPage({ key: '', path: PATH, title: 'Inventory for Self-Managing Landlords · £29.99 a Report · DIY Inventory', desc: DESC, og: SHORT, body,
    head: '<style>' + CSS + '</style>',
    jsonld: base => [
      { '@type': 'Service', name: SHORT, serviceType: 'Property inventory, check-in, inspection and check-out reports', provider: { '@id': base + '/#org' }, areaServed: 'GB', url: base + PATH,
        audience: { '@type': 'Audience', audienceType: 'Landlords who let and manage their own property' },
        offers: { '@type': 'Offer', price: '29.99', priceCurrency: 'GBP', url: base + '/buy' } },
      { '@type': 'FAQPage', mainEntity: FAQS.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
      { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: base + '/' }, { '@type': 'ListItem', position: 2, name: SHORT, item: base + PATH }] }] }, req)));
  app.get(ALIASES, (req, res) => res.redirect(301, PATH));
  return { paths: [PATH], llms: base => ['- [' + SHORT + '](' + base + PATH + '): ' + DESC] };
}

module.exports = { mount, PATH };
