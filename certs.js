// Landlord certificates: Gas Safety (CP12), electrical (EICR) and EPC, booked on /certificates. A booking is
// a request: it's stored (REPORTS_DIR/bookings.json, the last 1000), the owner gets a phone alert, and it's
// listed on /admin, where the owner also sets the prices (REPORTS_DIR/cert-prices.json). The owner then
// confirms the date and takes payment. Nothing here talks to any other system.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const address = require('./address');

const SERVICES = [
  { id: 'gas', group: 'gas', name: 'Gas Safety certificate (CP12)', short: 'Gas Safety', desc: 'Annual gas safety check of the boiler and gas appliances by a Gas Safe registered engineer.', price: 70 },
  { id: 'eicr_s', group: 'eicr', name: 'Electrical safety (EICR), studio to 2 bedrooms', short: 'EICR', desc: 'Electrical Installation Condition Report by a qualified electrician.', price: 120, beds: [0, 2] },
  { id: 'eicr_m', group: 'eicr', name: 'Electrical safety (EICR), 3 to 4 bedrooms', short: 'EICR', desc: 'Electrical Installation Condition Report by a qualified electrician.', price: 120, beds: [3, 4] },
  { id: 'eicr_l', group: 'eicr', name: 'Electrical safety (EICR), 5 or more bedrooms', short: 'EICR', desc: 'Electrical Installation Condition Report by a qualified electrician.', price: 150, beds: [5, 99] },
  { id: 'epc', group: 'epc', name: 'EPC (Energy Performance Certificate)', short: 'EPC', desc: 'Survey by an accredited energy assessor, lodged on the government register and valid for 10 years.', price: 120 },
];
const VAT = 0;   // the business doesn't charge VAT
const money = n => '£' + Number(n).toLocaleString('en-GB', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });

let DIR = '';
const pricesFile = () => path.join(DIR, 'cert-prices.json');
const bookingsFile = () => path.join(DIR, 'bookings.json');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const writeJson = (f, d) => { fs.writeFileSync(f + '.tmp', JSON.stringify(d, null, 1)); fs.renameSync(f + '.tmp', f); };
function services(){ const p = readJson(pricesFile(), {}); return SERVICES.map(s => Object.assign({}, s, { price: typeof p[s.id] === 'number' ? p[s.id] : s.price })); }
const eicrFor = (list, beds) => list.find(s => s.group === 'eicr' && beds >= s.beds[0] && beds <= s.beds[1]) || list.find(s => s.id === 'eicr_s');
function priceOf(id){ const s = services().find(x => x.id === id); return s ? s.price : null; }
// "£70", or the lowest EICR price for 'eicr': for {{PRICE_…}} on the website's pages.
function priceText(group){ return money(Math.min.apply(null, services().filter(s => s.group === group).map(s => s.price))); }

// Certificates are London only. Inner London postcode areas are London outright; for the outer areas (and anything
// else) postcodes.io says which region the postcode is in. If postcodes.io can't be reached, the outer London areas
// are let through (the owner checks when confirming) and everything else is refused.
const INNER_LONDON = ['E', 'EC', 'N', 'NW', 'SE', 'SW', 'W', 'WC'];
const OUTER_LONDON = ['BR', 'CR', 'DA', 'EN', 'HA', 'IG', 'KT', 'RM', 'SM', 'TW', 'UB', 'WD'];
const pcArea = pc => (String(pc || '').toUpperCase().match(/^([A-Z]{1,2})\d/) || [])[1] || '';
const postcodesBase = () => (process.env.PR_POSTCODES_BASE || 'https://api.postcodes.io').replace(/\/$/, '');
async function inLondon(pc){
  const area = pcArea(pc);
  if (!area) return false;
  if (INNER_LONDON.includes(area)) return true;
  try {
    const r = await fetch(postcodesBase() + '/postcodes/' + encodeURIComponent(String(pc).replace(/\s+/g, '')), { signal: AbortSignal.timeout(4000) });
    if (r.status === 404) return false;
    if (r.ok) { const j = await r.json(); return !!(j.result && j.result.region === 'London'); }
  } catch (e) { console.log('certificates: postcode check failed (' + e.message + '), using the area list'); }
  return OUTER_LONDON.includes(area);
}
const OUTSIDE = 'Sorry, we only carry out certificates in London at the moment, and this postcode is outside London. If you think that’s wrong, call us or use the contact form.';

// Where a website booking came from, from the hidden fields the form fills in (site.js keeps the first page of the
// visit and the site that sent the visitor, for this browser tab only) and the browser it was sent from.
function originOf(b, req, device, clip){
  const host = u => { try { return new URL(u).host.replace(/^www\./, ''); } catch (e) { return ''; } };
  const land = clip(b.src_land, 300), ref = clip(b.src_ref, 300);
  let utm = '';
  try { const q = new URL(land, 'https://x').searchParams; utm = ['utm_source', 'utm_medium', 'utm_campaign'].map(k => q.get(k)).filter(Boolean).join(' / ').slice(0, 150); } catch (e) {}
  const o = { from: ref ? host(ref) || ref.slice(0, 100) : (land ? 'direct' : ''), referrer: ref, landing: land, before: clip(b.src_prev, 300), utm, device: device(req.headers['user-agent']) };
  Object.keys(o).forEach(k => { if (!o[k]) delete o[k]; });
  return o;
}

/* ------------------------------- public page ------------------------------- */
// Postcode lookup on the booking form (only when a provider key is set: address.js). Without JavaScript the
// form is plain inputs. Typing a full postcode (or Find address) lists every address there; picking one
// fills "Property address", which stays editable. The postcode field has autocomplete off so the browser's
// own saved-address list doesn't cover ours.
const ADDRESS_UI = String.raw`<style>
.cert-addr { display: grid; gap: 12px; }
.cert-addr [hidden] { display: none !important; }
.cert-pc-row { display: grid; grid-template-columns: 1fr auto; gap: 10px; align-items: end; }
.cert-pc-row .btn { min-height: 48px; }
.cert-addr-msg { margin: 0; font-size: 14px; color: var(--ink-faint); }
</style>
<script>
(function(){
  var pc = document.getElementById('certPc'), btn = document.getElementById('certFind'), msg = document.getElementById('certAddrMsg'),
      wrap = document.getElementById('certPickWrap'), pick = document.getElementById('certPick'), addr = document.getElementById('certAddr');
  if (!pc || !btn || !window.fetch) return;
  var RE = /^[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}$/, last = '', timer = 0, seq = 0, list = [];
  btn.hidden = false;
  function tidy(v){ var s = String(v || '').toUpperCase().replace(/\s+/g, ''); return RE.test(s) ? s.slice(0, -3) + ' ' + s.slice(-3) : ''; }
  function say(t){ msg.textContent = t; msg.hidden = !t; }
  function opt(v, t){ var o = document.createElement('option'); o.value = v; o.textContent = t; return o; }
  function find(force){
    var p = tidy(pc.value);
    if (!p) { if (force) say('Enter the full postcode, e.g. SE16 4JU.'); return; }
    if (p === last && !force) return;
    last = p; pc.value = p; var my = ++seq;
    say('Looking up ' + p + '…'); btn.disabled = true;
    fetch('/api/address/' + encodeURIComponent(p)).then(function(r){ return r.json(); }).catch(function(){ return { ok: false }; }).then(function(d){
      if (my !== seq) return;
      btn.disabled = false;
      if (d.reason === 'not-configured') { btn.hidden = true; say(''); return; }
      list = d.ok && d.addresses ? d.addresses : [];
      pick.innerHTML = '';
      if (list.length) {
        pick.appendChild(opt('', 'Choose the address (' + list.length + ' found)'));
        list.forEach(function(a, i){ pick.appendChild(opt(String(i), a.label)); });
        pick.appendChild(opt('manual', 'It’s not listed: I’ll type it'));
        wrap.hidden = false; say('');
        pick.focus();
      } else {
        wrap.hidden = true; if (!d.ok) last = '';
        say(d.ok ? 'We couldn’t find any addresses at ' + p + '. Check the postcode, or type the address below.'
          : d.reason === 'invalid' ? 'Enter the full postcode, e.g. SE16 4JU.'
          : 'Address search isn’t available right now. Please type the address below.');
      }
    });
  }
  pc.addEventListener('input', function(){ clearTimeout(timer); if (tidy(pc.value)) timer = setTimeout(find, 350); });
  pc.addEventListener('keydown', function(e){ if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); find(true); } });
  btn.addEventListener('click', function(){ clearTimeout(timer); find(true); });
  pick.addEventListener('change', function(){
    if (pick.value === 'manual') { wrap.hidden = true; say('Type the address below.'); addr.focus(); return; }
    var a = list[+pick.value]; if (pick.value === '' || !a) return;
    addr.value = a.label; say('Check the address below, and change it if it isn’t quite right.');
  });
})();
</script>`;
// London boroughs (and the City of London) from the council area list, with their researched local facts
// (content/areas/<slug>.json, the same files as the inventory hubs): each gets its own certificates page.
function londonBoroughs(){
  let list = []; try { list = JSON.parse(fs.readFileSync(path.join(__dirname, 'content', 'area-list.json'), 'utf8')).filter(a => a.region === 'London'); } catch (e) {}
  return list.map(a => { let d = null; try { d = JSON.parse(fs.readFileSync(path.join(__dirname, 'content', 'areas', a.slug + '.json'), 'utf8')); } catch (e) {} return d ? Object.assign({}, a, { d, place: a.slug === 'city-of-london' ? 'the City of London' : a.name }) : null; }).filter(Boolean).sort((x, y) => x.name.localeCompare(y.name));
}
function mountPublic(app, ctx){
  DIR = ctx.REPORTS_DIR;
  const { renderPage, esc, clip, clientIp, limiter, notify, PUBLIC_BASE } = ctx;
  const device = ctx.deviceName || (() => '');
  const bookLimit = limiter(6, 60 * 60 * 1000);
  const ic = p => `<div class="ic"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${p}</svg></div>`;
  const ICON = { gas: '<path d="M12 2c1 3 4 5 4 9a4 4 0 1 1-8 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 0-8z"/>', eicr: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>', epc: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9v11h14V9"/><path d="M9 20v-5h6v5"/>' };

  const BOROUGHS = londonBoroughs(), bySlug = Object.fromEntries(BOROUGHS.map(b => [b.slug, b]));
  const firstSentence = t => { const m = String(t || '').match(/^.*?[.!?](\s|$)/); return (m ? m[0] : String(t || '')).trim(); };
  // The local part of a borough's page: postcodes, licensing (as researched, with the council's page), the homes, rents.
  function local(a){
    const d = a.d, P = a.place, Pc = P.replace(/^the /, 'The '), lic = d.licensing || {};
    const pcs = (d.postcodes || []).slice(0, 30);
    const hoods = (d.neighbourhoods || []).slice(0, 10);
    const facts = [d.rent && ['Average rent', d.rent.text, d.rent.source], d.privateRentedShare && ['Renting privately', d.privateRentedShare.text, d.privateRentedShare.source], d.price && ['Average house price', d.price.text, d.price.source]].filter(Boolean);
    const near = (d.nearby || []).map(x => bySlug[x]).filter(Boolean);
    return `<section style="padding-top:8px"><div class="wrap">
  <div class="sec-head"><span class="kicker">${esc(Pc)}</span><h2>Letting in ${esc(P)}: what your certificates are for.</h2></div>
  <div class="card" style="max-width:860px;margin:0 auto">
    ${d.housing ? `<p>${esc(d.housing)}</p>` : ''}
    <p>Every rented home in ${esc(P)} needs a Gas Safety certificate each year (where there’s gas), an EICR at least every five years, and an EPC rated E or above before it’s let.${lic.selective || lic.additional ? ' If the property needs a council licence, the council will usually ask for all three with the application.' : ''}</p>
    ${lic.selective || lic.additional ? `<h3 id="licensing">Landlord licensing in ${esc(P)}</h3>${lic.selective ? `<p><b>Selective licensing:</b> ${esc(lic.selective)}</p>` : ''}${lic.additional ? `<p><b>HMOs:</b> ${esc(lic.additional)}</p>` : ''}${lic.fee ? `<p><b>Fee:</b> ${esc(lic.fee)}</p>` : ''}<p class="sub">As checked ${esc(lic.checked || 'in 2026')}${lic.source ? `: <a href="${esc(lic.source)}" rel="noopener" target="_blank">the council’s page</a>` : ''}. Schemes change, so check with ${esc(d.council && d.council.name || 'the council')} before you let.</p>` : ''}
    ${facts.length ? `<h3>${esc(Pc)} in figures</h3><ul>${facts.map(f => `<li><b>${esc(f[0])}:</b> ${esc(f[1])} <a class="sub" href="${esc(f[2])}" rel="noopener" target="_blank">source</a></li>`).join('')}</ul>` : ''}
    ${pcs.length ? `<h3>Postcodes we cover in ${esc(P)}</h3><p>${pcs.map(x => esc(x)).join(', ')}, and every other postcode in London.</p>` : ''}
    ${hoods.length ? `<h3>Areas of ${esc(P)}</h3><ul>${hoods.map(h => `<li><b>${esc(h.name)}</b>${h.postcodes ? ' (' + esc(h.postcodes) + ')' : ''}${h.housing ? ': ' + esc(h.housing) : ''}</li>`).join('')}</ul>` : ''}
    <p><a class="arrow" href="/inventory-reports/${a.slug}/landlords">Landlords in ${esc(P)}: licensing, deposits and inventories</a></p>
  </div>
  ${near.length ? `<p style="text-align:center;line-height:2.2;margin-top:22px">${near.map(q => `<a class="btn ghost sm" style="margin:0 4px" href="/certificates/${q.slug}">Certificates in ${esc(q.place.replace(/^the /, ''))}</a>`).join('')}<a class="btn ghost sm" style="margin:0 4px" href="/certificates#boroughs">All London boroughs</a></p>` : ''}
</div></section>`;
  }
  function faqs(a){
    const P = a.place, d = a.d, lic = d.licensing || {}, pcs = (d.postcodes || []).slice(0, 12).join(', ');
    return [
      ['How much is a Gas Safety certificate in ' + P + '?', 'A Gas Safety certificate (CP12) is ' + money(priceOf('gas')) + ' per property, including the engineer’s visit. An EICR is from ' + priceText('eicr') + ' and an EPC ' + money(priceOf('epc')) + '. Nothing is paid online: we confirm the date with you first.'],
      ['Do you cover all of ' + P + '?', 'Yes. We cover every postcode in ' + P + (pcs ? ' (' + pcs + ')' : '') + ', and the rest of London.'],
      lic.selective || lic.additional ? ['Do I need a landlord licence in ' + P + '?', firstSentence(lic.selective || lic.additional) + ' Check the exact address with ' + (d.council && d.council.name || 'the council') + '.'] : null,
      ['How often does a rented home in ' + P + ' need each certificate?', 'Gas Safety every 12 months, an EICR at least every 5 years (sooner if the last report says so), and an EPC every 10 years, rated E or above to let it.'],
      ['Who lets the engineer in?', 'You, your tenant, your agent, or a key safe: tell us when you book and we arrange it with them.']
    ].filter(Boolean);
  }
  function boroughIndex(){
    return `<section id="boroughs" style="padding-top:8px"><div class="wrap"><div class="sec-head"><span class="kicker">Across London</span><h2>Certificates in every London borough.</h2></div><p style="text-align:center;line-height:2.2">${BOROUGHS.map(b => `<a class="btn ghost sm" style="margin:0 4px" href="/certificates/${b.slug}">${esc(b.place.replace(/^the /, ''))}</a>`).join('')}</p></div></section>`;
  }

  function page(req, notice, area){
    const lookup = address.configured();
    const list = services(), gas = list.find(s => s.id === 'gas'), epc = list.find(s => s.id === 'epc'), eicrs = list.filter(s => s.group === 'eicr');
    const eLow = Math.min.apply(null, eicrs.map(s => s.price));
    const cards = [
      ['gas', 'Gas Safety certificate', 'CP12', money(gas.price), gas.desc, ['Boiler, hob and every gas appliance checked', 'Certificate emailed to you', 'A legal requirement every 12 months for rented homes in the UK']],
      ['eicr', 'Electrical safety (EICR)', 'Electrical Installation Condition Report', 'From ' + money(eLow), eicrs[0].desc, eicrs.map(s => s.name.replace('Electrical safety (EICR), ', '').replace(/^./, c => c.toUpperCase()) + ': ' + money(s.price)).concat(['Required at least every 5 years for rented homes in England'])],
      ['epc', 'EPC', 'Energy Performance Certificate', money(epc.price), epc.desc, ['Assessor visit and energy rating', 'Valid for 10 years', 'Needed before you advertise to rent or sell']],
    ].map(([k, t, sub, price, desc, pts]) => `<div class="card feature cert-card">${ic(ICON[k])}<h3>${t}</h3><p class="cert-sub">${sub}</p><div class="cert-price">${price}</div><p>${esc(desc)}</p><ul>${pts.map(x => '<li>' + esc(x) + '</li>').join('')}</ul><a class="btn ghost sm" href="#book" data-pick="${k}">Book ${k === 'eicr' ? 'an EICR' : 'a ' + (k === 'gas' ? 'Gas Safety check' : 'EPC')}</a></div>`).join('');
    const AP = area ? area.place : '', self = area ? '/certificates/' + area.slug : '/certificates';
    const head = area
      ? `<div class="page-head"><div class="wrap"><span class="kicker">Landlord services · ${esc(AP.replace(/^the /, 'The '))}</span><h1>Gas Safety, EICR and EPC certificates in ${esc(AP)}.</h1><p>Letting a home in ${esc(AP)}? We book a Gas Safe engineer, a qualified electrician or an energy assessor at the property, anywhere in ${esc(AP)}${(area.d.postcodes || []).length ? ' (' + esc(area.d.postcodes.slice(0, 8).join(', ')) + ')' : ''}. Gas Safety ${money(gas.price)}, EICR from ${money(eLow)}, EPC ${money(epc.price)}. You get the certificate by email. Nothing to pay online.</p></div></div>`
      : `<div class="page-head"><div class="wrap"><span class="kicker">Landlord services</span><h1>Gas Safety, EICR and EPC certificates in London, arranged for you.</h1><p>As well as inventory reports, DIY Inventory arranges the safety certificates every rented home needs. Choose what you need, tell us about the property, and we book a qualified Gas Safe engineer, electrician or energy assessor, anywhere in London. You get the certificate by email. Fixed prices, nothing to pay online.</p></div></div>`;
    const qs = area ? faqs(area) : null;
    const body = `${head}
<section class="tight"><div class="wrap"><div class="cert-intro">${cards}</div><p style="margin:28px 0 0"><a class="arrow" href="/landlords">Keep every certificate in one place, with reminders before they expire: the free landlord dashboard</a></p></div></section>
${area ? local(area) : ''}
<section id="book" style="padding-top:8px"><div class="wrap">
  <div class="sec-head"><span class="kicker">Book</span><h2>Book your certificates.</h2><p>Nothing to pay now. We’ll confirm the date with you, and send payment details.</p></div>
  <form class="card form cert-form" method="post" action="${self}#book">
    <fieldset class="cert-pick"><legend>What do you need?</legend>
      <label class="pick"><input type="checkbox" name="svc" value="gas"><span><b>Gas Safety (CP12)</b><em>${money(gas.price)}</em></span></label>
      <label class="pick"><input type="checkbox" name="svc" value="eicr"><span><b>Electrical safety (EICR)</b><em>from ${money(eLow)}</em></span></label>
      <label class="pick"><input type="checkbox" name="svc" value="epc"><span><b>EPC</b><em>${money(epc.price)}</em></span></label>
    </fieldset>
    <div class="cert-addr">
      <div class="cert-pc-row"><label>Postcode<input name="postcode" id="certPc" required maxlength="12" autocapitalize="characters" ${lookup ? 'autocomplete="off" spellcheck="false" aria-describedby="certAddrMsg"' : 'autocomplete="postal-code"'} placeholder="e.g. ${area && (area.d.postcodes || [])[0] ? esc(area.d.postcodes[0]) + ' 1AA' : 'SE16 4JU'}"></label>${lookup ? '<button type="button" class="btn ghost sm" id="certFind" hidden>Find address</button>' : ''}</div>
      ${lookup ? '<label id="certPickWrap" hidden>Choose the address<select id="certPick"></select></label><p class="cert-addr-msg" id="certAddrMsg" aria-live="polite" hidden></p>' : ''}
      <label>Property address<input name="address" id="certAddr" required maxlength="200" autocomplete="${lookup ? 'off' : 'street-address'}"></label>
    </div>
    <div class="row">
      <label>Bedrooms<select name="beds">${[0, 1, 2, 3, 4, 5, 6].map(n => `<option value="${n}"${n === 2 ? ' selected' : ''}>${n === 0 ? 'Studio' : n === 6 ? '6 or more' : n}</option>`).join('')}</select></label>
      <label>Who will let us in?<select name="access"><option>Me (the landlord)</option><option>The tenant</option><option>An agent</option><option>Key safe / collect keys</option></select></label>
    </div>
    <div class="row">
      <label>Your name<input name="name" required maxlength="80" autocomplete="name"></label>
      <label>Phone<input name="phone" type="tel" required maxlength="30" autocomplete="tel"></label>
    </div>
    <label>Email<input name="email" type="email" required maxlength="120" autocomplete="email"></label>
    <label><b>Preferred dates <span>(optional)</span></b><input name="when" maxlength="120" placeholder="e.g. any weekday next week"></label>
    <label><b>Notes <span>(optional)</span></b><textarea name="notes" maxlength="1500" placeholder="Tenant’s name and phone, parking, boiler location…"></textarea></label>
    <label class="hp" aria-hidden="true">Leave this empty<input name="lea_hp_7" tabindex="-1" autocomplete="off"></label>
    <input type="hidden" name="src_land"><input type="hidden" name="src_ref"><input type="hidden" name="src_prev">
    <div class="cert-total" aria-live="polite"><span>Total</span><strong id="certTotal">£0</strong><small id="certVat">Choose what you need</small></div>
    <button class="btn primary">Request booking</button>
    <p class="sub" style="margin:0">We cover every London borough and the City of London. We’ll confirm a date with you. Prices are per property and include the visit.</p>
  </form>
</div></section>
<script>
(function(){
  var P = ${JSON.stringify(Object.fromEntries(list.map(s => [s.id, s.price])))}, f = document.querySelector('.cert-form');
  function eicr(b){ b = +b; return b >= 5 ? 'eicr_l' : b >= 3 ? 'eicr_m' : 'eicr_s'; }
  function fmt(n){ return '£' + n.toLocaleString('en-GB', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); }
  function total(){ var sub = 0; f.querySelectorAll('[name=svc]:checked').forEach(function(x){ sub += x.value === 'eicr' ? P[eicr(f.beds.value)] : P[x.value]; });
    document.getElementById('certTotal').textContent = fmt(sub);
    document.getElementById('certVat').textContent = sub ? 'Total to pay' : 'Choose what you need'; }
  // Prefilled from a "Book a renewal" link on the landlord dashboard: ?svc=gas&postcode=…&address=…&beds=…
  var q = new URLSearchParams(location.search);
  q.getAll('svc').forEach(function(v){ var c = f.querySelector('[name=svc][value="' + v.replace(/[^a-z]/g, '') + '"]'); if (c) c.checked = true; });
  ['postcode', 'address', 'beds'].forEach(function(k){ var v = q.get(k), el = f.elements[k]; if (v && el && (el.tagName === 'SELECT' || !el.value)) el.value = v.slice(0, 200); });
  f.addEventListener('change', total); total();
  // Where this visit came from (site.js keeps the first page of the visit for this tab), sent with the booking.
  try { var v = JSON.parse(sessionStorage.getItem('diy-visit') || '{}'); f.elements.src_land.value = v.land || ''; f.elements.src_ref.value = v.ref || ''; } catch (e) {}
  f.elements.src_prev.value = document.referrer || '';
  // London only: say so as soon as a postcode outside the London areas is typed (the server checks properly).
  var LON = ${JSON.stringify(INNER_LONDON.concat(OUTER_LONDON))}, pcEl = f.elements.postcode, warn = document.createElement('p');
  warn.className = 'notice'; warn.hidden = true; warn.textContent = 'We only cover London at the moment, and this postcode looks outside London.';
  pcEl.closest('label').after(warn);
  pcEl.addEventListener('input', function(){ var m = pcEl.value.toUpperCase().match(/^\\s*([A-Z]{1,2})\\d/); warn.hidden = !m || LON.indexOf(m[1]) >= 0; });
  document.querySelectorAll('[data-pick]').forEach(function(a){ a.addEventListener('click', function(){ var c = f.querySelector('[name=svc][value=' + a.getAttribute('data-pick') + ']'); if (c) { c.checked = true; total(); } }); });
})();
</script>${lookup ? ADDRESS_UI : ''}
${qs ? `<section style="padding-top:8px"><div class="wrap"><div class="sec-head"><span class="kicker">Questions</span><h2>Certificates in ${esc(AP)}: your questions.</h2></div><div class="faq" style="max-width:860px;margin:0 auto">${qs.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</div></div></section>` : ''}
${boroughIndex()}`;
    const AN = area ? AP.replace(/^the /, '') : '';
    return renderPage({ key: 'certificates', path: self, title: area ? 'Gas Safety Certificate, EICR & EPC in ' + AN + ' · DIY Inventory' : 'Gas Safety, EICR & EPC certificates in London for landlords · DIY Inventory', og: area ? 'Gas Safety, EICR and EPC certificates in ' + AN : 'Landlord services: Gas Safety, EICR and EPC certificates',
      desc: area ? AN + ' landlords: Gas Safety certificate ' + money(gas.price) + ', EICR from ' + money(eLow) + ', EPC ' + money(epc.price) + '. A qualified engineer at your rental in ' + AN + ', certificate by email, nothing to pay online.'
        : 'London landlords: book a Gas Safety certificate (' + money(gas.price) + '), electrical safety EICR (from ' + money(eLow) + ') or EPC (' + money(epc.price) + ') for your rental property.', body,
      jsonld: base => list.filter(s => s.id !== 'eicr_m' && s.id !== 'eicr_l').map(s => ({ '@type': 'Service', name: (s.group === 'eicr' ? 'Electrical safety certificate (EICR)' : s.name) + (area ? ' in ' + AN : ''), description: s.desc, serviceType: s.short, provider: { '@id': base + '/#org' }, areaServed: area ? { '@type': 'AdministrativeArea', name: area.slug === 'city-of-london' ? 'City of London' : 'London Borough of ' + area.name, containedInPlace: { '@type': 'City', name: 'London' } } : { '@type': 'City', name: 'London' },
        offers: { '@type': 'Offer', price: (s.group === 'eicr' ? eLow : s.price).toFixed(2), priceCurrency: 'GBP', priceSpecification: { '@type': 'UnitPriceSpecification', price: (s.group === 'eicr' ? eLow : s.price).toFixed(2), priceCurrency: 'GBP' } } })).concat(area ? [
        { '@type': 'FAQPage', mainEntity: qs.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
        { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: base + '/' }, { '@type': 'ListItem', position: 2, name: 'Certificates', item: base + '/certificates' }, { '@type': 'ListItem', position: 3, name: AN, item: base + self }] }] : []) }, req, notice);
  }

  const thanks = req => req.query.booked ? { ok: true, text: 'Thanks, your booking request has been sent. We’ll be in touch to confirm the date.' } : null;
  app.get(['/certificates', '/certificates/'], (req, res) => res.type('html').send(page(req, thanks(req))));
  // A page per London borough (and the City of London): /certificates/croydon, /certificates/westminster …
  app.get(['/certificates/:slug', '/certificates/:slug/'], (req, res, next) => { const a = bySlug[String(req.params.slug).toLowerCase()]; if (!a) return next(); res.type('html').send(page(req, thanks(req), a)); });
  // One booking from the website's form or a microsite (source = the microsite's domain). Returns { error, code } or { booking }.
  async function book(b, ip, req, source, origin){
    const picks = [].concat(b.svc || []).filter(x => ['gas', 'eicr', 'epc'].includes(x));
    const beds = Math.max(0, Math.min(99, parseInt(b.beds, 10) || 0));
    const m = { name: clip(b.name, 80), email: clip(b.email, 120), phone: clip(b.phone, 30), address: clip(b.address, 200), postcode: clip(b.postcode, 12).toUpperCase(), when: clip(b.when, 120), access: clip(b.access, 40), notes: String(b.notes || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 1500) };
    if (!picks.length) return { error: 'Please choose at least one certificate.' };
    if (!m.name || !m.phone || !m.address || !m.postcode) return { error: 'Please fill in your name, phone number, and the property’s address and postcode.' };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.email)) return { error: 'Please enter a valid email address.' };
    if (!(await inLondon(m.postcode))) { console.log('certificate booking refused, outside London: ' + m.postcode + (source ? ' via ' + source : '')); return { error: OUTSIDE }; }
    if (!bookLimit(ip)) return { error: 'Too many booking requests from here. Please try again later, or use the contact form.', code: 429 };
    const list = services();
    const items = picks.map(k => k === 'eicr' ? eicrFor(list, beds) : list.find(s => s.id === k)).map(s => ({ id: s.id, name: s.name, price: s.price }));
    const sub = Math.round(items.reduce((a, i) => a + i.price, 0) * 100) / 100, vat = Math.round(sub * VAT * 100) / 100;
    const booking = Object.assign({ id: Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), at: new Date().toISOString(), status: 'new', beds, items, subtotal: sub, vat, total: Math.round((sub + vat) * 100) / 100 }, m, source ? { source } : {}, origin && Object.keys(origin).length ? { origin } : {});
    const all = readJson(bookingsFile(), []); all.push(booking); writeJson(bookingsFile(), all.slice(-1000));
    console.log('certificate booking: ' + booking.id + ' ' + items.map(i => i.id).join('+') + (source ? ' via ' + source : ''));
    if (ctx.track) ctx.track(req, 'certificate_booking', booking.total, source ? 'microsite' : undefined);
    try { require('./analytics').lead(source ? null : req, 'booking', booking.origin); } catch (e) {}
    notify({ title: 'New certificate booking: ' + items.map(i => i.id === 'gas' ? 'Gas Safety' : i.id === 'epc' ? 'EPC' : 'EICR').join(' + ') + (source ? ' (' + source + ')' : ''), message: [m.address + ', ' + m.postcode, m.name + ' · ' + m.phone, money(booking.total) + (m.when ? ' · ' + m.when : '')].join('\n'), tags: ['calendar'], email: true, origin: booking.origin, click: PUBLIC_BASE ? PUBLIC_BASE + '/admin#bookings' : '' });
    return { booking };
  }

  app.post(['/certificates', '/certificates/:slug'], express.urlencoded({ extended: false, limit: '16kb' }), async (req, res, next) => {
    const a = req.params.slug ? bySlug[String(req.params.slug).toLowerCase()] : null;
    if (req.params.slug && !a) return next();
    const self = a ? '/certificates/' + a.slug : '/certificates';
    const b = req.body || {};
    if (clip(b.lea_hp_7, 200)) return res.redirect(303, self + '?booked=1#book');   // robots
    const r = await book(b, clientIp(req), req, '', require('./origin').of(req, b));
    if (r.error) return res.status(r.code || 400).type('html').send(page(req, { text: r.error }, a));
    res.redirect(303, self + '?booked=1#book');
  });

  // Bookings from the microsites (the landlord-microsites repo): each site's Cloudflare Pages Function forwards its
  // form here, server to server, with the shared key LEADS_KEY in X-Leads-Key, the site's domain and the visitor's IP
  // (for the same 6 per hour limit). Stored with the website's bookings, marked with the site it came from.
  app.post('/api/leads', express.json({ limit: '16kb' }), async (req, res) => {
    const want = String(process.env.LEADS_KEY || ''), got = String(req.get('x-leads-key') || '');
    if (want.length < 16) return res.status(503).json({ ok: false, error: 'not-configured' });
    const a = crypto.createHash('sha256').update(got).digest(), w = crypto.createHash('sha256').update(want).digest();
    if (!crypto.timingSafeEqual(a, w)) return res.status(401).json({ ok: false, error: 'key' });
    const b = req.body || {};
    const site = clip(b.site, 100).toLowerCase().replace(/[^a-z0-9.-]/g, '');
    if (!site) return res.status(400).json({ ok: false, error: 'Missing site.' });
    const ip = clip(b.ip, 64) || clientIp(req);
    const r = await book(b, 'lead:' + ip, req, site, Object.assign(require('./origin').of(null, b, { microsite: site }), clip(b.device, 60) ? { device: clip(b.device, 60) } : {}));
    if (r.error) return res.status(r.code || 400).json({ ok: false, error: r.error });
    res.status(201).json({ ok: true, id: r.booking.id, total: r.booking.total });
  });
  return { paths: ['/certificates'].concat(BOROUGHS.map(b => '/certificates/' + b.slug)), boroughs: BOROUGHS.map(b => b.slug) };
}

/* ------------------------------- owner's side ------------------------------- */
function mountAdmin(app, ctx){
  DIR = ctx.REPORTS_DIR;
  const { esc, requireAdmin, sameOrigin } = ctx;
  const when = t => new Date(t).toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  const ago = t => { const s = Math.max(0, (Date.now() - new Date(t).getTime()) / 1000), f = (n, u) => n + ' ' + u + (n === 1 ? '' : 's') + ' ago'; if (s < 60) return 'just now'; if (s < 3600) return f(Math.floor(s / 60), 'min'); if (s < 86400) return f(Math.floor(s / 3600), 'hour'); if (s < 604800) return f(Math.floor(s / 86400), 'day'); if (s < 2592000) return f(Math.floor(s / 604800), 'week'); if (s < 31536000) return f(Math.floor(s / 2592000), 'month'); return f(Math.floor(s / 31536000), 'year'); };
  const STATUS = { new: ['New', 'wait'], confirmed: ['Confirmed', ''], done: ['Done', 'sent'], cancelled: ['Cancelled', ''] };
  // Where the booking came from: the microsite, or for the website the site that sent the visitor, the first page
  // of the visit, the page before the form, any campaign tags, and the device.
  function originHTML(b){
    if (b.origin && b.origin.label) return require('./origin').html(b.origin, esc);   // recorded with origin.js
    const o = b.origin || (b.source ? { from: b.source } : null);
    if (!o) return '<div class="sub">📍 Source not recorded (booked before sources were tracked)</div>';
    const path = u => { try { const x = new URL(u, 'https://x'); return x.pathname + x.search; } catch (e) { return u; } };
    const bits = [b.source ? 'microsite <b>' + esc(b.source) + '</b>' : o.from === 'direct' ? 'typed the address or a bookmark (no referring site)' : o.from ? 'came from <b>' + esc(o.from) + '</b>' : 'source unknown'];
    if (o.landing) bits.push('first page ' + esc(path(o.landing)));
    if (o.before && path(o.before) !== path(o.landing || '')) bits.push('then ' + esc(path(o.before)));
    if (o.utm) bits.push('campaign ' + esc(o.utm));
    if (o.device) bits.push(esc(o.device));
    return '<div class="sub">📍 ' + bits.join(' · ') + '</div>';
  }
  function adminHTML(){
    const list = readJson(bookingsFile(), []).slice().reverse(), open = list.filter(b => b.status === 'new').length;
    const rows = list.slice(0, 200).map(b => `<li><div style="flex:1;min-width:0"><strong>${esc(b.items.map(i => i.name).join(' + '))}</strong> <span class="pill ${(STATUS[b.status] || STATUS.new)[1]}">${(STATUS[b.status] || STATUS.new)[0]}</span> <span class="pill" title="${esc(when(b.at))}">⏱ ${ago(b.at)}</span>
      <div class="sub">${b.source ? '<b>via ' + esc(b.source) + '</b> · ' : ''}${esc(b.address)}, ${esc(b.postcode)} · ${b.beds === 0 ? 'studio' : b.beds + ' bed'} · <b>${money(b.total)}</b></div>
      <div class="sub">${esc(b.name)} · <a href="tel:${esc(String(b.phone).replace(/[^\d+]/g, ''))}">${esc(b.phone)}</a> · <a href="mailto:${esc(b.email)}">${esc(b.email)}</a> · access: ${esc(b.access || '—')}${b.when ? ' · wants: ' + esc(b.when) : ''} · ${esc(when(b.at))}</div>
      ${b.notes ? `<div class="msg">${esc(b.notes)}</div>` : ''}${originHTML(b)}</div>
      <div class="actions"><form method="post" action="/admin/bookings/${esc(b.id)}"><select name="status" onchange="this.form.submit()">${Object.entries(STATUS).map(([k, [l]]) => `<option value="${k}"${k === b.status ? ' selected' : ''}>${l}</option>`).join('')}</select></form></div><div class="rdraft" data-rkind="cert" data-rid="${esc(b.id)}" style="flex-basis:100%;width:100%"></div></li>`).join('');
    const prices = services();
    return `${open ? `<a class="news" href="#bookings" onclick="document.getElementById('bookings').open=true">📅 ${open} new certificate booking${open === 1 ? '' : 's'}</a>` : ''}<details class="codes" id="bookings"${open ? ' open' : ''}><summary>📅 Certificate bookings <span class="sub" style="display:inline">— ${list.length ? list.length + ' in total' + (open ? ', ' + open + ' new' : '') : 'none yet'}</span></summary>
${rows ? '<ul>' + rows + '</ul><script src="/reply-draft.js?v=3"></script>' : '<p class="sub">Bookings from the Certificates page appear here.</p>'}
<form method="post" action="/admin/cert-prices" class="newcode" style="margin-top:14px;flex-wrap:wrap">${prices.map(s => `<label class="sub" style="display:grid;gap:4px">${esc(s.name.replace('Electrical safety (EICR), ', 'EICR ').replace(' certificate (CP12)', ''))} £<input name="${s.id}" value="${s.price}" inputmode="decimal" style="max-width:110px"></label>`).join('')}<button class="btn">Save prices</button></form></details>`;
  }
  app.post('/admin/bookings/:id', requireAdmin, express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Change bookings from the reports page.');
    const all = readJson(bookingsFile(), []), b = all.find(x => x.id === String(req.params.id));
    if (b && STATUS[req.body.status]) { b.status = req.body.status; writeJson(bookingsFile(), all); }
    res.redirect(303, '/admin#bookings');
  });
  app.post('/admin/cert-prices', requireAdmin, express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
    if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Change prices from the reports page.');
    const p = {};
    SERVICES.forEach(s => { const n = Math.round(parseFloat(String((req.body || {})[s.id] || '').replace(/[£,\s]/g, '')) * 100) / 100; if (n >= 0 && n < 100000) p[s.id] = n; });
    writeJson(pricesFile(), p);
    res.redirect(303, '/admin#bookings');
  });
  return { adminHTML };
}

module.exports = { mountPublic, mountAdmin, priceOf, priceText };
