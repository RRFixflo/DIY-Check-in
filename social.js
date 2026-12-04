// Automatic Instagram posting for DIY Inventory — a small poster on /admin.
//
// It posts the brand's own images, carousels and Reels to the connected Instagram account on a schedule,
// through Instagram's official Graph API (the same approach as the Fixflow app's social.js):
//   create a media container  ->  (for a Reel) wait until it's processed  ->  publish it.
//
// Instagram only allows this for a BUSINESS / CREATOR account linked to a Facebook Page, and you grant
// access once with an access token you generate yourself (never a password). Paste the token + the
// account's numeric id on /admin → Auto-posting, or set them as env vars. Until then nothing posts.
// Dormant and safe: it posts only when connected AND switched on, at most one item a day.
//
// Honest, like the rest of the site: captions use only £29.99 (or a clerk's typical £100–£250), never VAT,
// "made to be used as evidence" (never "wins/guarantees a dispute" or "approved by"), no other company named.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FB_GRAPH = (process.env.IG_FB_GRAPH_BASE || 'https://graph.facebook.com/v21.0').replace(/\/+$/, '');

// Suggested captions for the assets shipped in public/social/. The owner edits them when adding to the queue.
const TAGS = { deposit: '#DIYInventory #Deposit #UKRentals #Renting #Tenants',
  landlord: '#DIYInventory #Landlords #UKRentals #Lettings #Deposit',
  howto: '#DIYInventory #InventoryReport #CheckIn #Renting #Deposit' };
const CAPTIONS = {
  'diy-how-it-works.mp4': `Your own inventory report — done on your phone 📱\n\nCheck-in, check-out or a mid-tenancy inspection. Walk through room by room, photograph everything (the date & time are on every photo), let the app draft your condition notes, and get it signed off — in minutes.\n\n£29.99 per report. No subscription. No VAT. Made to be used as evidence for the deposit.\n\nStart free 👉 diyinventory.co.uk\n\n${TAGS.howto}`,
  'diy-hero.jpg': `Do your own property inventory for £29.99 📋\n\nNo clerk, no appointment, no subscription. Photograph every room on your phone, add the meters and keys, sign it off — and you have a dated, professional report made to be used as evidence for your deposit.\n\n👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-01.jpg': `The deposit is decided on evidence 🧾\n\nA dated check-in, photo by photo, is the record that settles it later. Do your own on your phone for £29.99 — made to be used as evidence for the deposit.\n\n👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-02.jpg': `An inventory clerk is typically £100–£250 and needs an appointment.\n\nDo the same report yourself, on your phone, for £29.99. No subscription, no VAT.\n\n👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
  'diy-post-03.jpg': `What to photograph at check-in 📸\n\nEvery room, the meters, the keys, the front of the property — with the date and time on each shot. The app guides you through it.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.howto}`,
  'diy-post-04.jpg': `Renting? Protect your deposit from day one.\n\nDo your own check-in — a dated, signed record of how the place looked when you moved in. £29.99, on your phone.\n\n👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-05.jpg': `Landlords: a defensible check-in, without the clerk's bill.\n\nSend the tenant the link and they do it themselves — they never see a price. £29.99 a report, cheaper per report in a pack.\n\n👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
  'diy-post-06.jpg': `Check-out, side by side with the check-in ↔️\n\nStart from the check-in and the report lists what has changed, room by room. Made to be used as evidence for the deposit.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-07.jpg': `Mid-tenancy inspection, no visit needed.\n\nSend the tenant a link and they walk the property for you — photos, condition, signed off. £29.99 a report.\n\n👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
  'diy-post-08.jpg': `Moving in? Do your check-in before you unpack 📦\n\nEvery room photographed and dated, signed by both sides. Your record, for the deposit. £29.99 on your phone.\n\n👉 diyinventory.co.uk\n\n${TAGS.howto}`,
  'diy-post-09.jpg': `Moving out? Do your own check-out 🔑\n\nCompare it with the check-in and show exactly what changed — made to be used as evidence for the deposit. £29.99.\n\n👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-10.jpg': `One link for your tenant. One report. £29.99.\n\nPay once and send the tenant the link — they do their own check-in and never see a price. Packs work out cheaper per report.\n\n👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
};
function captionFor(file){ return CAPTIONS[file] || (`DIY Inventory — do your own property report for £29.99. 👉 diyinventory.co.uk\n\n${TAGS.howto}`); }
const isVideo = f => /\.(mp4|mov)$/i.test(f);

function mount(app, ctx){
  const { REPORTS_DIR, isOwner, notify, addAdminSection, PUBLIC_BASE, esc } = ctx;
  const DIR = path.join(REPORTS_DIR, 'social'), FILE = path.join(DIR, 'state.json');
  const LIBDIR = path.join(__dirname, 'public', 'social');
  const KEY = crypto.createHash('sha256').update('diy-social|' + (process.env.ADMIN_PASSWORD || '')).digest();

  const seal = t => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv); const o = Buffer.concat([c.update(String(t), 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), o]).toString('base64'); };
  const unseal = b => { try { const raw = Buffer.from(String(b), 'base64'), iv = raw.subarray(0, 12), tag = raw.subarray(12, 28), d = crypto.createDecipheriv('aes-256-gcm', KEY, iv); d.setAuthTag(tag); return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'); } catch (e) { return ''; } };

  const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return { acct: null, items: [], log: [], enabled: false, hour: 11, lastDay: '' }; } };
  const write = s => { try { fs.mkdirSync(DIR, { recursive: true }); const t = FILE + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(s)); fs.renameSync(t, FILE); } catch (e) { console.error('social write failed:', e.message); } };
  const logLine = (s, text) => { (s.log = s.log || []).push({ at: new Date().toISOString(), text }); if (s.log.length > 60) s.log = s.log.slice(-60); };
  const fmt = t => { try { return new Date(t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }); } catch (e) { return ''; } };
  const ownerOk = req => isOwner(req) && (() => { const o = String(req.get('origin') || req.get('referer') || ''); try { return !o || new URL(o).host === req.get('host'); } catch (x) { return false; } })();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const library = () => { try { return fs.readdirSync(LIBDIR).filter(f => /\.(jpe?g|mp4|mov)$/i.test(f)).sort(); } catch (e) { return []; } };
  const mediaUrl = f => (PUBLIC_BASE || '') + '/social/' + encodeURIComponent(f);

  // ---- Instagram Graph API ----------------------------------------------------------------
  // Account: { tok (sealed), uid, username, at }. A system-user token never expires; a user token is long-lived (~60 days).
  function account(){ const s = read(); const a = s.acct || (process.env.IG_USER_ID && process.env.IG_ACCESS_TOKEN ? { tok: seal(process.env.IG_ACCESS_TOKEN), uid: process.env.IG_USER_ID, username: '', env: true } : null); return a; }
  async function jfetch(url, opt){ const r = await fetch(url, Object.assign({ signal: AbortSignal.timeout(60000) }, opt)); const txt = await r.text(); let j = {}; try { j = txt ? JSON.parse(txt) : {}; } catch (e) {} if (!r.ok || (j && j.error)) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status) || 'request failed'); return j; }
  const post = (u, body) => jfetch(u, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  const get = u => jfetch(u);

  // Confirm a token + account id, returning the @username (used by connect, and before each post).
  async function verify(tok, uid){ const d = await get(FB_GRAPH + '/' + encodeURIComponent(uid) + '?fields=username&access_token=' + encodeURIComponent(tok)); if (!d.username) throw new Error('that account id didn’t return a username'); return d.username; }
  // Best-effort: find the Instagram business account id from a token alone.
  async function discover(tok){ const T = encodeURIComponent(tok);
    for (const u of [FB_GRAPH + '/me/accounts?fields=instagram_business_account{id,username},connected_instagram_account{id,username}&access_token=' + T,
                     FB_GRAPH + '/me/instagram_accounts?fields=id,username&access_token=' + T]) {
      try { const d = await get(u); for (const x of (d.data || [])) { const ig = x.instagram_business_account || x.connected_instagram_account || x; if (ig && ig.id) return { uid: ig.id, username: ig.username || '' }; } } catch (e) {}
    }
    return null;
  }

  async function waitReady(tok, cid){ for (let i = 0; i < 40; i++) { const s = await get(FB_GRAPH + '/' + cid + '?fields=status_code,status&access_token=' + encodeURIComponent(tok)); if (s.status_code === 'FINISHED') return; if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error('Instagram couldn’t process the media: ' + (s.status || s.status_code)); await sleep(3000); } throw new Error('the Reel was still processing after 2 minutes'); }

  // Publish one queue item. Returns { link }. Throws with Instagram's own message on failure.
  async function publish(item){
    const a = account(); if (!a) throw new Error('not connected to Instagram');
    const tok = a.env ? unseal(a.tok) : unseal(a.tok); const uid = a.uid;
    const U = FB_GRAPH + '/' + encodeURIComponent(uid), cap = String(item.caption || '').slice(0, 2200);
    const files = (item.media || []).filter(Boolean);
    if (!files.length) throw new Error('no media on this item');
    let cid;
    if (isVideo(files[0])) {
      cid = (await post(U + '/media', { media_type: 'REELS', video_url: mediaUrl(files[0]), caption: cap, share_to_feed: 'true', access_token: tok })).id;
      await waitReady(tok, cid);
    } else if (files.length === 1) {
      cid = (await post(U + '/media', { image_url: mediaUrl(files[0]), caption: cap, access_token: tok })).id;
    } else {
      const kids = [];
      for (const f of files.slice(0, 10)) kids.push((await post(U + '/media', { image_url: mediaUrl(f), is_carousel_item: 'true', access_token: tok })).id);
      cid = (await post(U + '/media', { media_type: 'CAROUSEL', children: kids.join(','), caption: cap, access_token: tok })).id;
    }
    const pub = await post(U + '/media_publish', { creation_id: cid, access_token: tok });
    let link = ''; try { link = (await get(U.replace('/' + uid, '') + '/' + pub.id + '?fields=permalink&access_token=' + encodeURIComponent(tok))).permalink || ''; } catch (e) {}
    return { id: pub.id, link };
  }

  async function postItem(s, item, how){
    try {
      const r = await publish(item);
      item.status = 'posted'; item.postedAt = new Date().toISOString(); item.link = r.link || ''; item.err = '';
      logLine(s, (how || 'Posted') + ' to Instagram: ' + (item.media[0] || '') + (r.link ? ' — ' + r.link : ''));
      if (notify) notify({ title: 'Posted to Instagram', message: (item.media[0] || '') + (r.link ? '\n' + r.link : ''), tags: ['camera'], click: r.link || ((PUBLIC_BASE || '') + '/admin#autopost') });
      return { ok: true, link: r.link };
    } catch (e) {
      item.status = 'error'; item.err = e.message; item.tries = (item.tries || 0) + 1;
      logLine(s, 'Instagram refused ' + (item.media[0] || '') + ': ' + e.message);
      if (notify) notify({ title: 'Instagram post failed', message: e.message, tags: ['warning'], click: (PUBLIC_BASE || '') + '/admin#autopost' });
      return { ok: false, error: e.message };
    }
  }

  // ---- Daily schedule ---------------------------------------------------------------------
  const londonDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const londonHour = () => parseInt(new Date().toLocaleString('en-GB', { timeZone: 'Europe/London', hour12: false, hour: '2-digit' }), 10) || 0;
  async function tick(){
    if (process.env.SOCIAL_AUTO === 'off') return;
    const s = read();
    if (!s.enabled || !account()) return;
    if (londonHour() < (s.hour || 11)) return;
    if (s.lastDay === londonDay()) return;                 // one a day
    const next = s.items.find(x => x.status === 'queued');
    if (!next) return;
    s.lastDay = londonDay(); write(s);                      // claim the day before posting (no double-post on a slow publish)
    await postItem(s, next, 'Auto-posted');
    write(s);
  }
  setTimeout(() => tick().catch(e => console.error('social tick:', e.message)), 4 * 60 * 1000).unref();
  setInterval(() => tick().catch(e => console.error('social tick:', e.message)), 30 * 60 * 1000).unref();

  // ---- Admin routes -----------------------------------------------------------------------
  const form = require('express').urlencoded({ extended: false, limit: '32kb' });
  const back = res => res.redirect(303, '/admin#autopost');

  app.post('/admin/social/connect', form, async (req, res) => {
    if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.');
    const s = read(); const tok = String((req.body || {}).token || '').trim(); let uid = String((req.body || {}).uid || '').trim().replace(/[^0-9]/g, '');
    if (!tok) { logLine(s, 'Connect: no token given'); write(s); return back(res); }
    try {
      if (!uid) { const d = await discover(tok); if (d) uid = d.uid; }
      if (!uid) throw new Error('couldn’t work out the account id from the token — paste the Instagram account’s numeric id too');
      const username = await verify(tok, uid);
      s.acct = { tok: seal(tok), uid, username, at: new Date().toISOString() };
      logLine(s, 'Connected to Instagram @' + username);
    } catch (e) { s.acct = null; logLine(s, 'Connect failed: ' + e.message); }
    write(s); back(res);
  });
  app.post('/admin/social/disconnect', form, (req, res) => { if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.'); const s = read(); s.acct = null; logLine(s, 'Disconnected'); write(s); back(res); });
  app.post('/admin/social/settings', form, (req, res) => { if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.'); const s = read(); s.enabled = !!(req.body || {}).enabled; const h = parseInt((req.body || {}).hour, 10); if (h >= 0 && h <= 23) s.hour = h; logLine(s, s.enabled ? 'Auto-posting switched ON (daily ' + (s.hour || 11) + ':00)' : 'Auto-posting switched OFF'); write(s); back(res); });
  app.post('/admin/social/add', form, (req, res) => {
    if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.');
    const s = read(); const b = req.body || {};
    let files = b.files; if (!Array.isArray(files)) files = files ? [files] : [];
    const lib = library(); files = files.filter(f => lib.includes(f)).slice(0, 10);
    if (files.length) {
      if (files.some(isVideo)) files = [files.find(isVideo)];       // a Reel is one video on its own
      s.items.unshift({ id: crypto.randomBytes(8).toString('hex'), media: files, caption: String(b.caption || captionFor(files[0])).slice(0, 2200), status: 'queued', at: new Date().toISOString() });
      logLine(s, 'Added to the queue: ' + files.join(', '));
    }
    write(s); back(res);
  });
  app.post('/admin/social/:id/postnow', form, async (req, res) => {
    if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.');
    const s = read(); const it = s.items.find(x => x.id === req.params.id);
    if (it) { await postItem(s, it, 'Posted now'); write(s); }
    back(res);
  });
  app.post('/admin/social/:id/delete', form, (req, res) => { if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.'); const s = read(); s.items = s.items.filter(x => x.id !== req.params.id); write(s); back(res); });
  app.post('/admin/social/:id/requeue', form, (req, res) => { if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.'); const s = read(); const it = s.items.find(x => x.id === req.params.id); if (it) { it.status = 'queued'; it.err = ''; } write(s); back(res); });

  // ---- Admin section ----------------------------------------------------------------------
  if (addAdminSection) addAdminSection(req => {
    const s = read(), a = s.acct, lib = library();
    const queued = s.items.filter(x => x.status === 'queued'), posted = s.items.filter(x => x.status === 'posted'), errored = s.items.filter(x => x.status === 'error');
    const connected = !!a;
    const thumb = f => isVideo(f)
      ? `<video src="/social/${esc(f)}" muted style="width:70px;height:88px;object-fit:cover;border-radius:8px;background:#000"></video>`
      : `<img src="/social/${esc(f)}" alt="" loading="lazy" style="width:70px;height:88px;object-fit:cover;border-radius:8px">`;
    const open = (queued.length || errored.length || !connected) ? ' open' : '';

    const connCard = connected
      ? `<div style="background:var(--bg);border-radius:12px;padding:12px;margin:8px 0"><b>✅ Connected</b> — posting to <b>@${esc(a.username || '(account ' + String(a.uid).slice(-4) + ')')}</b>${a.env ? ' <span class="sub">(from env vars)</span>' : ''}<form method="post" action="/admin/social/disconnect" style="display:inline;margin-left:10px" onsubmit="return confirm('Disconnect Instagram?')"><button class="btn danger">Disconnect</button></form></div>`
      : `<div style="background:var(--bg);border-radius:12px;padding:12px;margin:8px 0">
          <b>Connect your Instagram account</b>
          <p class="sub" style="margin:6px 0">Business/Creator account linked to a Facebook Page. Generate a long-lived or system-user access token (with <code>instagram_content_publish</code>) and paste it below with the account’s numeric id. Nothing posts until this is done.</p>
          <form method="post" action="/admin/social/connect">
            <input name="token" placeholder="Instagram access token" autocomplete="off" style="width:100%;font:inherit;padding:9px;border-radius:9px;border:0;box-shadow:inset 0 0 0 1px var(--line);background:var(--card,#fff);color:var(--ink);margin:4px 0">
            <input name="uid" placeholder="Instagram account id (numbers) — leave blank to auto-detect" autocomplete="off" style="width:100%;font:inherit;padding:9px;border-radius:9px;border:0;box-shadow:inset 0 0 0 1px var(--line);background:var(--card,#fff);color:var(--ink);margin:4px 0">
            <button class="btn primary" style="margin-top:4px">Connect</button>
          </form></div>`;

    const settings = `<form method="post" action="/admin/social/settings" style="background:var(--bg);border-radius:12px;padding:12px;margin:8px 0;display:flex;gap:14px;align-items:center;flex-wrap:wrap">
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="enabled" value="1"${s.enabled ? ' checked' : ''}> <b>Post automatically</b> — one queued item a day</label>
        <label style="display:flex;gap:6px;align-items:center" class="sub">at <input name="hour" type="number" min="0" max="23" value="${s.hour || 11}" style="width:60px;font:inherit;padding:6px;border-radius:8px;border:0;box-shadow:inset 0 0 0 1px var(--line);background:var(--card,#fff);color:var(--ink)">:00 London</label>
        <button class="btn">Save</button>${!connected ? ' <span class="sub">Connect first.</span>' : ''}</form>`;

    const libCard = lib.length ? `<details style="margin:8px 0"><summary class="btn" style="display:inline-block">➕ Add a post to the queue (${lib.length} in the library)</summary>
        <form method="post" action="/admin/social/add" style="margin-top:8px">
          <p class="sub" style="margin:4px 0">Tick one image (single post), several images (carousel), or one video (Reel). Edit the caption, then add it to the queue.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;max-height:260px;overflow:auto;padding:4px 0">
            ${lib.map(f => `<label style="position:relative;cursor:pointer" title="${esc(f)}"><input type="checkbox" name="files" value="${esc(f)}" style="position:absolute;top:4px;left:4px;z-index:2">${thumb(f)}</label>`).join('')}
          </div>
          <textarea name="caption" rows="6" placeholder="Caption (leave blank to use the suggested one for the first item)" style="width:100%;font:inherit;padding:10px;border-radius:10px;border:0;box-shadow:inset 0 0 0 1px var(--line);background:var(--card,#fff);color:var(--ink);resize:vertical;margin-top:6px"></textarea>
          <div style="margin-top:6px"><button class="btn primary">Add to the queue</button></div>
        </form></details>` : '<p class="sub">No media in <code>public/social/</code> yet.</p>';

    const card = it => { const f = it.media[0] || '';
      return `<div style="border:1px solid var(--line);border-radius:12px;padding:10px;margin:8px 0;display:flex;gap:10px${it.status === 'posted' ? ';opacity:.65' : ''}">
        ${thumb(f)}
        <div style="flex:1;min-width:0">
          <div class="sub" style="margin-bottom:4px">${it.media.length > 1 ? '🖼️ carousel · ' + it.media.length + ' images' : isVideo(f) ? '🎬 Reel' : '📝 post'} · ${it.status === 'posted' ? '✅ posted ' + esc(fmt(it.postedAt)) + (it.link ? ' · <a href="' + esc(it.link) + '" target="_blank" rel="noopener">view ↗</a>' : '') : it.status === 'error' ? '<span style="color:#B42318">⚠ ' + esc(it.err || 'failed') + '</span>' : '⏳ queued'}</div>
          <div style="white-space:pre-wrap;font-size:13px;max-height:88px;overflow:auto">${esc(String(it.caption || '').slice(0, 400))}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
            ${it.status !== 'posted' ? `<form method="post" action="/admin/social/${esc(it.id)}/postnow" style="display:inline" onsubmit="return confirm('Post this to Instagram now?')"><button class="btn"${connected ? '' : ' disabled'}>📤 Post now</button></form>` : ''}
            ${it.status === 'error' ? `<form method="post" action="/admin/social/${esc(it.id)}/requeue" style="display:inline"><button class="btn">↩ Back to queue</button></form>` : ''}
            <form method="post" action="/admin/social/${esc(it.id)}/delete" style="display:inline" onsubmit="return confirm('Remove from the queue?')"><button class="btn danger">✕</button></form>
          </div>
        </div></div>`; };

    return `<details id="autopost"${open}><summary>📸 Auto-posting (Instagram) ${queued.length ? '(' + queued.length + ' queued)' : connected ? '' : '— not connected'}</summary>
      <p class="sub">Posts your images, carousels and Reels to Instagram automatically — through Instagram’s official API. One a day, in the order below. Honest captions only (£29.99, no VAT, no other brand). Switch it off any time, or test one with <b>Post now</b>.</p>
      ${connCard}
      ${settings}
      ${libCard}
      ${queued.length ? '<h3 style="margin:14px 0 6px">Queue (' + queued.length + ')</h3>' + queued.map(card).join('') : '<p class="sub">Queue is empty — add a post above.</p>'}
      ${errored.length ? '<h3 style="margin:14px 0 6px">Didn’t post</h3>' + errored.map(card).join('') : ''}
      ${posted.length ? `<details style="margin-top:12px"><summary class="btn" style="display:inline-block">✅ Posted (${posted.length})</summary>${posted.slice(0, 30).map(card).join('')}</details>` : ''}
      ${(s.log || []).length ? '<h3 style="margin:16px 0 6px">Recent activity</h3><ul>' + s.log.slice(-10).reverse().map(l => `<li><div class="sub">${esc(fmt(l.at))} · ${esc(l.text)}</div></li>`).join('') + '</ul>' : ''}
      <p class="sub" style="margin-top:10px">Set-up help: switch the Instagram account to Business/Creator and link a Facebook Page, then generate an access token with <code>instagram_content_publish</code>. You can also set <code>IG_USER_ID</code> and <code>IG_ACCESS_TOKEN</code> in Railway instead of pasting here.</p>
    </details>`;
  });

  // Seed the queue once with the Reel + hero, so there is something to test straight away.
  try { const s = read(); if (!s.seeded && (!s.items || !s.items.length)) { const lib = library(); const seed = ['diy-how-it-works.mp4', 'diy-hero.jpg'].filter(f => lib.includes(f)); s.items = seed.map(f => ({ id: crypto.randomBytes(8).toString('hex'), media: [f], caption: captionFor(f), status: 'queued', at: new Date().toISOString() })); s.seeded = true; write(s); } } catch (e) {}

  return { tick, publish };
}
module.exports = { mount };
