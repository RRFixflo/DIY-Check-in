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

// Two kinds of access token work: a Facebook-login token for an Instagram account linked to a Facebook Page
// (graph.facebook.com), or an Instagram-login token ("IGAA…", made in the Meta app's "Instagram API with Instagram
// login" set-up; graph.instagram.com, no Facebook Page needed). Instagram-login tokens last 60 days and are renewed
// here every week, so posting never stops.
const IG_GRAPH = (process.env.IG_GRAPH_BASE || 'https://graph.instagram.com/v21.0').replace(/\/+$/, '');
const IG_ROOT = IG_GRAPH.replace(/\/v[0-9.]+$/, '');
const isIgTok = t => /^IG/.test(String(t || ''));
const baseFor = t => isIgTok(t) ? IG_GRAPH : FB_GRAPH;
const REPOST_GAP = 28 * 864e5;   // the queue tops itself up from the library, never the same picture within 4 weeks

// Suggested captions for the assets shipped in public/social/. The owner edits them when adding to the queue.
const TAGS = { deposit: '#DIYInventory #Deposit #UKRentals #Renting #Tenants',
  landlord: '#DIYInventory #Landlords #UKRentals #Lettings #Deposit',
  howto: '#DIYInventory #InventoryReport #CheckIn #Renting #Deposit' };
const CAPTIONS = {
  'diy-how-it-works.mp4': `Your own inventory report, done on your phone 📱\n\nCheck-in, check-out or a mid-tenancy inspection. Walk round room by room, photograph everything (the date and time are on every photo), add the meters and keys, and get it signed off.\n\n£29.99 per report. No subscription. Made to be used as evidence for the deposit.\n\nStart free 👉 diyinventory.co.uk\n\n${TAGS.howto}`,
  'diy-hero.jpg': `Your own property inventory, on your phone 📋\n\nCheck-in, check-out and inspections. Every photo dated and time-stamped, signed off by your tenant, and made to be used as evidence for your deposit.\n\n£29.99, no subscription.\n\nStart free 👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-01.jpg': `Do your own inventory, on your phone 📸\n\nThe app walks you round every room and tells you what to photograph next. The date and time go on every photo, and you finish with a PDF report.\n\n£29.99, no subscription.\n\n👉 diyinventory.co.uk\n\n${TAGS.howto}`,
  'diy-post-02.jpg': `Moving in? Photograph everything first 🔑\n\nBefore a single box comes through the door, record how the place looks: every room, the meters and the keys, each photo dated.\n\n£29.99, start free 👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-03.jpg': `Your check-in, done yourself ✅\n\nDated photos of every room, each item's condition, and signed off by your tenant. No clerk, no appointment.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
  'diy-post-04.jpg': `Check-in, check-out and inspections 🏠\n\nAll from your phone, nothing to install. It runs in your phone's browser.\n\n£29.99 a report, no subscription 👉 diyinventory.co.uk\n\n${TAGS.howto}`,
  'diy-post-05.jpg': `A report both sides sign, from their phone ✍️\n\nSend the link and the other side checks each room, adds comments if they want, and signs with a finger. The signed copy is kept with the report.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
  'diy-post-06.jpg': `No appointment. No clerk visit.\n\nDo your whole inventory from your phone, whenever suits you. An inventory clerk is typically £100–£250; this is £29.99.\n\n👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
  'diy-post-07.jpg': `Moving out? Do your own check-out 📦\n\nPhotograph every room before you hand back the keys, each photo dated. Start it from the check-in and the report shows what has changed, made to be used as evidence for your deposit.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-08.jpg': `Record it before you move your things in 🪟\n\nEvery room, the meter readings and the keys, dated and signed. Much easier in an empty room.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.howto}`,
  'diy-post-09.jpg': `Got the keys? Get it on record first 🔑\n\nA dated check-in before you unpack a single box: your record of how the place looked on day one.\n\n£29.99, start free 👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-10.jpg': `Do your check-in together 🤝\n\nWalk round, photograph each room and finish with a professional PDF report that both of you sign.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
  'diy-post-11.jpg': `Sealant, grout, limescale 🛁\n\nBathrooms are where small marks turn into deposit questions. Photograph them on day one, with the date and time on every photo.\n\n£29.99, start free 👉 diyinventory.co.uk\n\n${TAGS.howto}`,
  'diy-post-12.jpg': `Every room, item by item 🛏️\n\nThe app walks you round each room's checklist and tells you what to photograph next, so nothing gets missed.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.howto}`,
  'diy-post-13.jpg': `Furnished? Record the furniture too 🛋️\n\nSofa, carpets, curtains: each one photographed with its condition, so the check-out has something to compare with.\n\n£29.99, start free 👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
  'diy-post-14.jpg': `Oven, hob, fridge, worktops 🍳\n\nPhotograph the kitchen before you cook in it. Every photo dated, every item given its condition.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-15.jpg': `Letting your own flat? Do the check-in yourself 🔑\n\nOr send your tenant the link: they do it on their phone and sign it there. No clerk, no appointment, no subscription.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
  'diy-post-16.jpg': `A full PDF report, every photo dated 📄\n\nRoom by room, item by item, ready the moment it's signed. Made to be used as evidence for the deposit.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-17.jpg': `Check-in, check-out, mid-term inspection 🏠\n\n£29.99 each, no subscription. Free to start; you only pay when the report is finished.\n\n👉 diyinventory.co.uk\n\n${TAGS.howto}`,
  'diy-post-18.jpg': `The date and time are on every photo 🕒\n\nBurned into the picture itself, not just a caption, so it's clear when each photo was taken.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-19.jpg': `Before you unpack, photograph these 3 things 📸\n\n1. The meter readings\n2. Every set of keys\n3. Marks on walls and floors\n\nYour check-in, on your phone, £29.99 👉 diyinventory.co.uk\n\n${TAGS.howto}`,
  'diy-post-20.jpg': `Moving out? Your check-out in 3 steps 📦\n\n1. Start it from your check-in\n2. Photograph each room again\n3. See what changed, side by side\n\nMade to be used as evidence for your deposit. £29.99 👉 diyinventory.co.uk\n\n${TAGS.deposit}`,
  'diy-post-21.jpg': `The maths 🧮\n\nAn inventory clerk is typically £100–£250 a visit. Doing it yourself on your phone: £29.99, no subscription.\n\n👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
  'diy-post-22.jpg': `Landlords: send your tenant one link 🔗\n\nThey do the check-in on their phone, they never see a price, and you get the signed report.\n\n£29.99 👉 diyinventory.co.uk\n\n${TAGS.landlord}`,
};
function captionFor(file){ return CAPTIONS[file] || (`DIY Inventory — do your own property report for £29.99. 👉 diyinventory.co.uk\n\n${TAGS.howto}`); }
const isVideo = f => /\.(mp4|mov)$/i.test(f);

function mount(app, ctx){
  const { REPORTS_DIR, isOwner, notify, addAdminSection, PUBLIC_BASE, esc } = ctx;
  const AI = ctx.ai || null, DOMAIN = 'diyinventory.co.uk';
  const BANNED = [[/\bVAT\b/i, 'mentions VAT'], [/guarantee/i, 'says guarantee'], [/\bwins?\b[^.]{0,20}\bdisputes?\b|\bproves?\b/i, 'claims it wins disputes'], [/approved|accepted by|endorsed/i, 'claims approval'], [/\bcheapest\b|\bbest\b|#1|number one/i, 'superlative'], [/\bA\.?I\.?\b|artificial intelligence/i, 'mentions AI'], [/\b(studies|survey|research)\b/i, 'quotes studies']];
  const say = (title, message) => { if (notify) notify({ title, message, tags: ['camera'], click: (PUBLIC_BASE || '') + '/admin#autopost' }); };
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
  // retired.json: pictures already posted (by hand or before this poster), never used again.
  const retired = () => { try { return new Set(JSON.parse(fs.readFileSync(path.join(LIBDIR, 'retired.json'), 'utf8'))); } catch (e) { return new Set(); } };
  const library = () => { try { const r = retired(); return fs.readdirSync(LIBDIR).filter(f => /\.(jpe?g|mp4|mov)$/i.test(f) && !r.has(f)).sort(); } catch (e) { return []; } };
  const mediaUrl = f => (PUBLIC_BASE || '') + '/social/' + String(f).split('/').map(encodeURIComponent).join('/');

  // ---- Instagram Graph API ----------------------------------------------------------------
  // Account: { tok (sealed), uid, username, at }. A system-user token never expires; a user token is long-lived (~60 days).
  function account(){ const s = read(); const a = s.acct || (process.env.IG_USER_ID && process.env.IG_ACCESS_TOKEN ? { tok: seal(process.env.IG_ACCESS_TOKEN), uid: process.env.IG_USER_ID, username: '', env: true } : null); return a; }
  async function jfetch(url, opt){ const r = await fetch(url, Object.assign({ signal: AbortSignal.timeout(60000) }, opt)); const txt = await r.text(); let j = {}; try { j = txt ? JSON.parse(txt) : {}; } catch (e) {} if (!r.ok || (j && j.error)) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status) || 'request failed'); return j; }
  const post = (u, body) => jfetch(u, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  const get = u => jfetch(u);

  // Confirm a token + account id, returning the @username (used by connect, and before each post).
  async function verify(tok, uid){ const d = await get(baseFor(tok) + '/' + encodeURIComponent(uid) + '?fields=username&access_token=' + encodeURIComponent(tok)); if (!d.username) throw new Error('that account id didn’t return a username'); return d.username; }
  // Best-effort: find the Instagram business account id from a token alone.
  async function discover(tok){ const T = encodeURIComponent(tok);
    if (isIgTok(tok)) { try { const d = await get(IG_GRAPH + '/me?fields=user_id,username&access_token=' + T); if (d.user_id || d.id) return { uid: String(d.user_id || d.id), username: d.username || '' }; } catch (e) {} return null; }
    for (const u of [FB_GRAPH + '/me/accounts?fields=instagram_business_account{id,username},connected_instagram_account{id,username}&access_token=' + T,
                     FB_GRAPH + '/me/instagram_accounts?fields=id,username&access_token=' + T]) {
      try { const d = await get(u); for (const x of (d.data || [])) { const ig = x.instagram_business_account || x.connected_instagram_account || x; if (ig && ig.id) return { uid: ig.id, username: ig.username || '' }; } } catch (e) {}
    }
    return null;
  }

  async function waitReady(tok, cid){ for (let i = 0; i < 40; i++) { const s = await get(baseFor(tok) + '/' + cid + '?fields=status_code,status&access_token=' + encodeURIComponent(tok)); if (s.status_code === 'FINISHED') return; if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error('Instagram couldn’t process the media: ' + (s.status || s.status_code)); await sleep(3000); } throw new Error('the Reel was still processing after 2 minutes'); }

  // Publish one queue item. Returns { link }. Throws with Instagram's own message on failure.
  async function publish(item){
    const a = account(); if (!a) throw new Error('not connected to Instagram');
    const tok = a.env ? unseal(a.tok) : unseal(a.tok); const uid = a.uid;
    const U = baseFor(tok) + '/' + encodeURIComponent(uid), cap = String(item.caption || '').slice(0, 2200);
    const files = (item.media || []).filter(Boolean);
    if (!files.length) throw new Error('no media on this item');
    let cid;
    if (isVideo(files[0])) {
      cid = (await post(U + '/media', Object.assign({ media_type: 'REELS', video_url: mediaUrl(files[0]), caption: cap, share_to_feed: 'true', access_token: tok, thumb_offset: '400' }, /^made\//.test(files[0]) && fs.existsSync(path.join(DIR, files[0].replace(/\.mp4$/, '-cover.jpg'))) ? { cover_url: mediaUrl(files[0].replace(/\.mp4$/, '-cover.jpg')) } : {}))).id;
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
      item.status = 'posted'; item.postedAt = new Date().toISOString(); item.link = r.link || ''; item.err = ''; (s.lastPosted = s.lastPosted || {})[item.media[0]] = item.postedAt;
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


  // ---- Keeping it going by itself ------------------------------------------------------------
  // renew(): an Instagram-login token is swapped for a fresh 60-day one once a week (tokens from env vars too: the
  // renewed one is kept in the state file and used from then on).
  async function renew(s){
    const cur = s.acct || account(); if (!cur) return;
    const tok = unseal(cur.tok); if (!isIgTok(tok)) return;
    if (!cur.env && Date.now() - new Date(cur.renewedAt || cur.at || 0).getTime() < 7 * 864e5) return;
    if (s.renewFailAt && Date.now() - new Date(s.renewFailAt).getTime() < 864e5) return;
    try {
      const d = await get(IG_ROOT + '/refresh_access_token?grant_type=ig_refresh_token&access_token=' + encodeURIComponent(tok));
      if (!d.access_token) throw new Error('Instagram returned no token');
      s.acct = Object.assign({}, cur, { tok: seal(d.access_token), env: false, at: cur.at || new Date().toISOString(), renewedAt: new Date().toISOString(), expiresAt: d.expires_in ? new Date(Date.now() + d.expires_in * 1000).toISOString() : '' });
      if (!s.acct.username) { try { s.acct.username = await verify(d.access_token, cur.uid); } catch (e) {} }
      s.renewFailAt = ''; logLine(s, 'Instagram access renewed' + (s.acct.expiresAt ? ' (good until ' + fmt(s.acct.expiresAt) + ')' : '')); write(s);
    } catch (e) {
      s.renewFailAt = new Date().toISOString(); logLine(s, 'Couldn’t renew the Instagram access: ' + e.message); write(s);
      say('⚠ Instagram access not renewed', e.message + ' — reconnect on the auto-posting page before it runs out.');
    }
  }
  // refill(): when the queue is empty, the picture from the library that was posted longest ago (never-posted first,
  // none within 4 weeks) goes back in, with its caption rewritten by Claude when the AI is on (checked in code:
  // same facts and £ figures as the stored caption, the site's address kept, nothing on the banned list).
  async function refill(s, kind){
    if (s.refill === false) return null;
    const lib = library().filter(f => !kind || (kind === 'reel') === isVideo(f)); if (!lib.length) return null;
    const last = Object.assign({}, s.lastPosted || {});
    (s.items || []).forEach(x => { const f = x.media && x.media[0], t = x.postedAt || (x.status === 'error' ? x.at : ''); if (f && t && (!last[f] || last[f] < t)) last[f] = t; });   // one Instagram refused waits 4 weeks too
    const pick = lib.filter(f => !last[f]).sort((a, b) => String(last[a] || '').localeCompare(String(last[b] || '')) || a.localeCompare(b))[0];
    if (!pick) return null;
    let caption = captionFor(pick), fresh = false;
    if (last[pick] && AI) { try { const c = await rewrite(caption); if (c) { caption = c; fresh = true; } } catch (e) { logLine(s, 'Caption writer: ' + e.message); } }
    const it = { id: crypto.randomBytes(8).toString('hex'), media: [pick], caption, status: 'queued', at: new Date().toISOString(), auto: true };
    s.items.unshift(it);
    const posted = s.items.filter(x => x.status === 'posted'); if (posted.length > 150) { const drop = new Set(posted.slice(150).map(x => x.id)); s.items = s.items.filter(x => !drop.has(x.id)); }
    logLine(s, 'Queue topped up: ' + pick + (fresh ? ' with a freshly written caption' : '')); write(s);
    return it;
  }
  async function rewrite(base){
    const r = await AI.client.beta.messages.create(Object.assign({ model: AI.model, max_tokens: 4000, messages: [{ role: 'user', content:
      'Rewrite this Instagram caption so it reads fresh for a repost of the same picture. Keep the same meaning and facts. Add no new facts, figures, prices, percentages, claims or company names. Keep the web address line and the hashtag line exactly as they are. British English, friendly and plain, 30 to 90 words before the hashtags, at most two emoji. Reply with the caption only.\n\n' + base }] }, AI.extra || {}));
    const out = ((r.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim()).replace(/^["“]|["”]$/g, '');
    const money = t => (t.match(/£\s?[0-9][0-9,]*(?:\.[0-9]+)?/g) || []).map(x => x.replace(/[\s,]/g, ''));
    const allowed = money(base);
    const why = !out ? 'empty' : out.length > 2200 ? 'too long' : !out.includes(DOMAIN) ? 'lost the web address' : money(out).some(x => !allowed.includes(x)) ? 'a new £ figure' : /\d+\s?%/.test(out) && !/\d+\s?%/.test(base) ? 'a new percentage' : (BANNED.find(([re]) => re.test(out)) || [])[1] || '';
    if (why) throw new Error('rewritten caption refused (' + why + '), kept the original');
    return out;
  }

  // ---- Never repost what is already on the account ------------------------------------------
  // Before posting, the account's own recent posts are read back from Instagram and compared picture by picture with
  // the library (a 16×20 grey thumbnail, mean difference; a match must also be clearly closer than the next-best
  // picture), so anything already there in the last 4 weeks, posted from here or by hand, isn't posted again.
  const JPEG = require('jpeg-js');
  const thumb16 = buf => { const im = JPEG.decode(buf, { useTArray: true, maxMemoryUsageInMB: 512, formatAsRGBA: true }); const W = 16, H = 20, out = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let sum = 0, n = 0; const x0 = Math.floor(x * im.width / W), x1 = Math.floor((x + 1) * im.width / W), y0 = Math.floor(y * im.height / H), y1 = Math.floor((y + 1) * im.height / H);
      for (let yy = y0; yy < y1; yy += 2) for (let xx = x0; xx < x1; xx += 2) { const i = (yy * im.width + xx) * 4; sum += 0.299 * im.data[i] + 0.587 * im.data[i + 1] + 0.114 * im.data[i + 2]; n++; }
      out.push(n ? Math.round(sum / n) : 0); }
    return out; };
  const libSigs = {};
  const libSig = f => { if (!(f in libSigs)) { try { libSigs[f] = thumb16(fs.readFileSync(path.join(LIBDIR, f))); } catch (e) { libSigs[f] = null; } } return libSigs[f]; };
  const dist = (a, b) => { let t = 0; for (let i = 0; i < a.length; i++) t += Math.abs(a[i] - b[i]); return t / a.length; };
  const recent = t => !!t && Date.now() - new Date(t).getTime() < REPOST_GAP;
  async function syncFromInstagram(s){
    const a = s.acct || account(); if (!a) return;
    const tok = unseal(a.tok);
    const d = await get(baseFor(tok) + '/' + encodeURIComponent(a.uid) + '/media?fields=id,media_type,media_url,thumbnail_url,timestamp&limit=50&access_token=' + encodeURIComponent(tok));
    const media = d.data || [], imgs = library().filter(f => !isVideo(f) && libSig(f));
    s.igSigs = s.igSigs || {}; s.lastPosted = s.lastPosted || {};
    for (const m of media) {
      if (!recent(m.timestamp)) continue;
      if (!(m.id in s.igSigs)) { let sig = null; const u = m.media_type === 'VIDEO' ? m.thumbnail_url : m.media_url;
        if (u) { try { const r = await fetch(u, { signal: AbortSignal.timeout(30000) }); sig = thumb16(Buffer.from(await r.arrayBuffer())); } catch (e) {} }
        s.igSigs[m.id] = sig; }
      const sig = s.igSigs[m.id]; if (!sig) continue;
      const best = imgs.map(f => [f, dist(sig, libSig(f))]).sort((p, q) => p[1] - q[1]);
      if (best[0] && best[0][1] < 26 && (!best[1] || best[0][1] < best[1][1] * 0.8)) { const f = best[0][0], t = new Date(m.timestamp).toISOString(); if (!s.lastPosted[f] || s.lastPosted[f] < t) s.lastPosted[f] = t; }
    }
    const ids = new Set(media.map(m => m.id)); Object.keys(s.igSigs).forEach(k => { if (!ids.has(k)) delete s.igSigs[k]; });
    (s.items || []).forEach(x => { const f = x.media && x.media[0], t = f && s.lastPosted[f];
      if ((x.status === 'queued' || x.status === 'error') && recent(t) && (!x.postedAt || x.postedAt < t)) { x.status = 'posted'; x.postedAt = t; x.already = true; x.err = ''; logLine(s, 'Already on Instagram (' + fmt(t) + '), so not posted again: ' + f); } });
  }

  // Today's new post and Reel (social-make.js), written from these facts only.
  const MAKER = AI ? require('./social-make').create({ dataDir: REPORTS_DIR, ai: AI, name: 'DIY Inventory', domain: DOMAIN, spoken: 'D I Y inventory dot co dot uk', voice: 'coral',
    audience: 'tenants moving in or out, landlords who let their own property, and small letting agents in the UK',
    facts: [
      'DIY Inventory: do your own property inventory, check-in, check-out or mid-term inspection report on your phone, in the browser; nothing to install.',
      'Price: £29.99 per report. No subscription. Free to start; you pay when the report is finished.',
      'Packs for landlords and agents with several properties: 10 reports for £249, 25 for £549, 50 for £999. Reports never expire.',
      'An inventory clerk typically charges £100–£250 per visit and needs an appointment.',
      'The in-app camera walks you round each room’s checklist and says what to photograph next; at least 8 photos per room.',
      'The date and time are burned into every photo.',
      'Gas, electricity and water meter readings with a photo of each meter; every set of keys recorded.',
      'Each item gets a condition (like new, good, worn, poor); items not in the property can be marked as such.',
      'The other side (tenant or landlord) checks the report and signs it on their own phone from a link.',
      'A check-out started from the check-in shows what has changed, room by room, with photos side by side.',
      'The finished report is a PDF, ready as soon as it is signed. It is made to be used as evidence for the deposit.',
      'Landlords can pay and send the tenant a link: the tenant does the check-in and never sees a price.',
      'The report is backed up online as you go, so nothing is lost if the phone dies.'
    ].join('\n'),
    rules: 'Never mention VAT. Never say it wins, proves or guarantees anything, or that any scheme, court or body approves or accepts it; say "made to be used as evidence". Never name another company. Never mention AI. No figures except those in the facts.',
    banned: BANNED, pills: ['£29.99 · start free', '£29.99 · no subscription', 'Start free'], hashtags: '#DIYInventory #InventoryReport #Renting #Landlords #Tenants #Deposit',
    photos: ['bathroom.webp', 'bedroom.webp', 'living.webp', 'kitchen.webp', 'hero-flat.webp', 'hero-home-uk.webp', 'cam-1.webp', 'cam-2.webp', 'cam-3.webp', 'cam-4.webp'].map(f => path.join(__dirname, 'public', 'img', f)),
    brand: { ink: '#1B2B4B', pillBg: '#F1E4CF', pillFg: '#1B2B4B', kicker: '#F1E4CF', domain: DOMAIN,
      logo: '<svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="#F1E4CF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11 12 3.5 21 11"/><path d="M5 9.5V20h14V9.5"/><path d="m9 14 2.2 2.2L15.5 12"/></svg>' } }) : null;
  app.use('/social/made', require('express').static(path.join(DIR, 'made'), { maxAge: '7d' }));

  // ---- Daily schedule ---------------------------------------------------------------------
  const londonDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const londonHour = () => parseInt(new Date().toLocaleString('en-GB', { timeZone: 'Europe/London', hour12: false, hour: '2-digit' }), 10) || 0;
  // Every day: a post at s.hour (11:00) and a Reel at s.reelHour (18:00). For each: anything queued by hand first, then a
  // library picture never posted before, then a brand-new one made today (social-make.js). SOCIAL_AUTO=off stops it,
  // =on runs it even if the page's switch is off.
  async function makeToday(s, kind){
    if (!MAKER) return null;
    if (s.makeFailAt && Date.now() - new Date(s.makeFailAt).getTime() < 3 * 3600e3) return null;
    try {
      const m = await MAKER.makeDaily(s, [kind]), it = m[kind];
      const item = { id: crypto.randomBytes(8).toString('hex'), media: [it.media], caption: it.caption, status: 'queued', at: new Date().toISOString(), made: true, headline: it.headline };
      s.items.unshift(item); s.makeFailAt = '';
      logLine(s, 'Made today’s ' + (kind === 'reel' ? 'Reel' : 'post') + ': “' + it.headline + '”'); write(s);
      return item;
    } catch (e) { s.makeFailAt = new Date().toISOString(); logLine(s, 'Couldn’t make today’s ' + kind + ': ' + e.message); write(s); return null; }
  }
  // A Story every day (the owner, 15 Dec 2026: "I want stories posted everyday for all projects"), at s.storyHour (13:00,
  // after the day's post): the newest picture post, framed 1080×1920 by story.js (whole picture over a blurred copy of
  // itself) and posted as a Story. Stories have no caption. Kept in DIR/made/<id>-story.jpg, served at /social/made/.
  async function postStory(s, today){
    s.lastStoryDay = today; write(s);                      // claim the day first (no double Story on a slow publish)
    try {
      const St = require('./story'), a = account(); if (!a) return;
      const it = St.pick(s.items); const f = it && it.media[0];
      if (!f) { logLine(s, 'No picture post yet for today’s Story'); write(s); return; }
      const src = /^made\//.test(f) ? path.join(DIR, f) : path.join(LIBDIR, f);
      const name = 'made/' + crypto.randomBytes(6).toString('hex') + '-story.jpg';
      fs.mkdirSync(path.join(DIR, 'made'), { recursive: true });
      await St.frame(src, path.join(DIR, name));
      const tok = unseal(a.tok);
      await St.publish({ base: baseFor(tok), uid: a.uid, tok, imageUrl: mediaUrl(name) });
      s.stories = [{ at: new Date().toISOString(), from: f }].concat(s.stories || []).slice(0, 60);
      logLine(s, 'Story posted (from ' + f + ')');
    } catch (e) { logLine(s, 'Couldn’t post today’s Story: ' + e.message); }
    write(s);
  }
  async function tick(){
    if (process.env.SOCIAL_AUTO === 'off') return;
    const s = read();
    await renew(s);
    if (!(s.enabled || process.env.SOCIAL_AUTO === 'on') || !account()) return;
    const hour = londonHour(), today = londonDay(), due = [];
    if (hour >= (s.hour || 11) && s.lastDay !== today) due.push('post');
    if (hour >= (s.reelHour || 18) && s.lastReelDay !== today) due.push('reel');
    if (hour >= (s.storyHour || 13) && s.lastStoryDay !== today) due.push('story');
    if (!due.length) return;
    const gone = retired(); (s.items || []).forEach(x => { if (x.status === 'queued' && !x.made && gone.has((x.media || [])[0])) { x.status = 'posted'; x.already = true; x.postedAt = x.postedAt || new Date().toISOString(); logLine(s, 'Already posted by hand, so not posted again: ' + x.media[0]); } });
    try { await syncFromInstagram(s); write(s); } catch (e) { logLine(s, 'Couldn’t read the account’s posts, so nothing posted: ' + e.message); write(s); return; }
    for (const kind of due) {
      if (kind === 'story') { await postStory(s, today); continue; }
      const isK = x => (kind === 'reel') === isVideo((x.media || [])[0] || '');
      let next = s.items.find(x => x.status === 'queued' && isK(x));
      if (!next) next = await refill(s, kind);
      if (!next) next = await makeToday(s, kind);
      if (!next) continue;
      if (kind === 'reel') s.lastReelDay = today; else s.lastDay = today;
      write(s);                                              // claim the slot before posting (no double-post on a slow publish)
      await postItem(s, next, 'Auto-posted');
      write(s);
    }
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
  // Make a new post or Reel now and put it at the top of the queue (not posted: the owner watches it, then Post now).
  app.post('/admin/social/make', form, async (req, res) => {
    if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.');
    const s = read(), kind = (req.body || {}).kind === 'reel' ? 'reel' : 'post';
    if (!MAKER) { logLine(s, 'Can’t make one: the AI is off (ANTHROPIC_API_KEY).'); write(s); return back(res); }
    s.makeFailAt = ''; const it = await makeToday(s, kind); if (it) logLine(s, 'Made on request, waiting in the queue: ' + it.media[0]);
    write(s); back(res);
  });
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
    if (it && !it.made && retired().has((it.media || [])[0])) { it.status = 'posted'; it.already = true; logLine(s, 'Already posted by hand, so not posted again: ' + it.media[0]); write(s); } else if (it) { try { await syncFromInstagram(s); } catch (e) {} if (it.status === 'posted') write(s); else { await postItem(s, it, 'Posted now'); write(s); } }
    back(res);
  });
  app.post('/admin/social/:id/delete', form, (req, res) => { if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.'); const s = read(); s.items = s.items.filter(x => x.id !== req.params.id); write(s); back(res); });
  app.post('/admin/social/:id/requeue', form, (req, res) => { if (!ownerOk(req)) return res.status(403).type('text/plain').send('Not allowed.'); const s = read(); const it = s.items.find(x => x.id === req.params.id); if (it) { it.status = 'queued'; it.err = ''; } write(s); back(res); });

  // ---- Admin section ----------------------------------------------------------------------
  if (addAdminSection) addAdminSection(req => {
    const s = read(), a = s.acct || account(), lib = library();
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
          <p class="sub" style="margin:6px 0">Business/Creator account linked to a Facebook Page. Generate a long-lived or system-user access token (with <code>instagram_content_publish</code> (or an Instagram-login token, “IGAA…”, from the Meta app’s Instagram API set-up, which needs no Facebook Page and renews itself here)) and paste it below with the account’s numeric id. Nothing posts until this is done.</p>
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
      <p class="sub">Posts your images, carousels and Reels to Instagram automatically — through Instagram’s official API. One a day, in the order below. When the queue is empty it tops itself up from the picture library (none repeated within 4 weeks, captions freshly reworded), and an Instagram-login token renews itself every week. Honest captions only (£29.99, no other brand). Switch it off any time, or test one with <b>Post now</b>.</p>
      ${connCard}
      ${settings}
      ${libCard}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0">${MAKER ? `<form method="post" action="/admin/social/make"><input type="hidden" name="kind" value="reel"><button class="btn">🎬 Make a Reel now</button></form><form method="post" action="/admin/social/make"><input type="hidden" name="kind" value="post"><button class="btn">🖼 Make a post now</button></form><span class="sub" style="align-self:center">Added to the queue for you to check first (takes about a minute). A new post goes out at ${s.hour || 11}:00 and a new Reel at ${s.reelHour || 18}:00 every day.</span>` : ''}</div>
      ${queued.length ? '<h3 style="margin:14px 0 6px">Queue (' + queued.length + ')</h3>' + queued.map(card).join('') : '<p class="sub">Queue is empty — add a post above.</p>'}
      ${errored.length ? '<h3 style="margin:14px 0 6px">Didn’t post</h3>' + errored.map(card).join('') : ''}
      ${posted.length ? `<details style="margin-top:12px"><summary class="btn" style="display:inline-block">✅ Posted (${posted.length})</summary>${posted.slice(0, 30).map(card).join('')}</details>` : ''}
      ${(s.log || []).length ? '<h3 style="margin:16px 0 6px">Recent activity</h3><ul>' + s.log.slice(-10).reverse().map(l => `<li><div class="sub">${esc(fmt(l.at))} · ${esc(l.text)}</div></li>`).join('') + '</ul>' : ''}
      <p class="sub" style="margin-top:10px">Set-up help: switch the Instagram account to Business/Creator and link a Facebook Page, then generate an access token with <code>instagram_content_publish</code> (or an Instagram-login token, “IGAA…”, from the Meta app’s Instagram API set-up, which needs no Facebook Page and renews itself here). You can also set <code>IG_USER_ID</code> and <code>IG_ACCESS_TOKEN</code> in Railway instead of pasting here.</p>
    </details>`;
  });

  // Seed the queue once with the Reel + hero, so there is something to test straight away.
  try { const s = read(); if (!s.seeded && (!s.items || !s.items.length)) { const lib = library(); const seed = ['diy-how-it-works.mp4', 'diy-hero.jpg'].filter(f => lib.includes(f)); s.items = seed.map(f => ({ id: crypto.randomBytes(8).toString('hex'), media: [f], caption: captionFor(f), status: 'queued', at: new Date().toISOString() })); s.seeded = true; write(s); } } catch (e) {}

  return { tick, publish, sync: syncFromInstagram, read };
}
module.exports = { mount };
