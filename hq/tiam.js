'use strict';
// Tiam London (@tiamlondon, the owner's café and restaurant): automatic Instagram posting, three a day. Runs inside this
// server so the café needs no Railway project of its own (the owner, 15 Dec 2026: "trying to save cost"). Nothing about
// the café appears on the Local Estate Agents website; its pages are /admin/tiam (owner only) and /tiam-media/<file>
// (the made pictures and Reels, for Instagram to fetch).
//
//   Library   the café's own Instagram photos (IMAGE posts and carousel pictures, 900 px wide or more), copied to
//             DATA_DIR/tiam/lib and each checked once by Claude: kept only when it clearly shows food, a drink, a dessert
//             or the café itself — no faces, no other brands, no flyers, events or politics — and matched to a dish on
//             the menu (content/tiam-menu.json, read from the café's Uber Eats page; no prices or deals kept).
//   Posts     12:45 and 16:30 a designed picture post, 19:30 a Reel (London time), a Story at 13:30. Each uses the café photo used least
//             recently; Claude writes about what that photo shows, from the menu's own wording, checked in code:
//             no prices, deals or offers, never the address or "visit us" (the owner), no superlatives, no other
//             companies' names, "Order on Uber Eats" as the call to action, no headline used before.
//   Account   TIAM_IG_TOKEN (Facebook-login token from the Meta app "Tiam poster", portfolio Tiam London) and
//             TIAM_IG_USER_ID. TIAM_AUTO=on starts the daily posting (off by default: nothing goes out until then).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GRAPH = (process.env.TIAM_GRAPH_BASE || 'https://graph.facebook.com/v21.0').replace(/\/+$/, '');
const SLOTS = [{ k: 'lunch', h: 12, m: 45, kind: 'post' }, { k: 'afternoon', h: 16, m: 30, kind: 'post' }, { k: 'evening', h: 19, m: 30, kind: 'reel' }];
const TAGS = '#tiamlondon #tiam #londonfood #londoneats #halalfood #bubbletea';
const BANNED = [
  [/£|\$|€|\d+\s?p\b|\bprices?\b|\bdeals?\b|\boffers?\b|discount|\bfree\b|half[- ]price|bogo|buy one|buy 1|% off|\bsale\b/i, 'mentions a price, deal or offer'],
  [/harper|se1\b|\bse1\s|borough|elephant|southwark|visit us|come (in|down|by|and see)|pop in|drop in|our (shop|address)|find us/i, 'mentions the address or visiting (the owner: never)'],
  [/\bbest\b|#1\b|number one|\bfinest\b|world[- ]famous|award/i, 'a superlative or award claim'],
  [/filet-o-fish|zinger|mcdonald|kfc|burger king|starbucks|costa\b/i, 'another company or its trademark'],
  [/healthy|guilt[- ]free|superfood|cures?\b/i, 'a health claim'],
  [/\bai\b|artificial intelligence|generated/i, 'mentions AI']];

const storyLib = () => { try { return require('../story'); } catch (e) { return require('./story'); } };
const HAND_POSTED = ['17923510156878142'];
function mount(app, { dataDir, isAdmin, sameOrigin, notify, ai, layout, route = '/admin/tiam', media = '/tiam-media', signIn = '/admin', base, maker: makerFile = './social-make', fonts = path.join(__dirname, 'fonts') }){
  const R = route, MEDIA = media, BASE = (base || process.env.TIAM_MEDIA_BASE || 'https://localestateagents.co.uk').replace(/\/+$/, '');
  const DIR = path.join(dataDir, 'tiam'), FILE = path.join(DIR, 'state.json'), LIB = path.join(DIR, 'lib');
  const MENU = (() => { try { return require(path.join(__dirname, '..', 'content', 'tiam-menu.json')).items || []; } catch (e) { return []; } })();
  const say = (t, m) => { try { if (notify) notify(t, m); } catch (e) {} };
  const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return { lib: {}, done: {}, posts: [], log: [], headlines: [], queue: [] }; } };
  const write = s => { try { fs.mkdirSync(DIR, { recursive: true }); const t = FILE + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(s)); fs.renameSync(t, FILE); } catch (e) { console.error('tiam: state not saved:', e.message); } };
  const logLine = (s, text) => { (s.log = s.log || []).push({ at: new Date().toISOString(), text }); s.log = s.log.slice(-80); console.log('tiam: ' + text); };
  const tok = () => (process.env.TIAM_IG_TOKEN || '').trim(), uid = () => (process.env.TIAM_IG_USER_ID || '17841439619902047').trim();
  const sharp = () => require('sharp');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const london = () => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).map(x => [x.type, x.value])); return { day: `${p.year}-${p.month}-${p.day}`, mins: (+p.hour % 24) * 60 + +p.minute }; };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const g = async (p, opts) => { const r = await fetch(GRAPH + p + (p.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(tok()), Object.assign({ signal: AbortSignal.timeout(60000) }, opts || {})); const j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw new Error((j.error && j.error.message) || 'HTTP ' + r.status); return j; };

  // ---- Library: the café's own photos from its Instagram ----------------------------------------------------------
  async function syncLibrary(max){
    if (!tok()) return 0;
    const s = read(); s.lib = s.lib || {}; fs.mkdirSync(LIB, { recursive: true });
    let url = `/${uid()}/media?fields=id,media_type,media_url,timestamp,children{id,media_type,media_url}&limit=100`, added = 0;
    for (let page = 0; page < 15 && url && added < (max || 150); page++) {
      const j = await g(url); url = j.paging && j.paging.next ? j.paging.next.replace(/^https?:\/\/[^/]+\/v[\d.]+/, '').replace(/([?&])access_token=[^&]*&?/, '$1').replace(/[?&]$/, '') : null;   // the next page, without host, version or token (g() adds them)
      for (const m of j.data || []) {
        const pics = m.media_type === 'IMAGE' ? [{ id: m.id, url: m.media_url }] : m.media_type === 'CAROUSEL_ALBUM' ? ((m.children && m.children.data) || []).filter(c => c.media_type === 'IMAGE').map(c => ({ id: c.id, url: c.media_url })) : [];
        for (const p of pics) {
          if (!/^\d+$/.test(p.id) || s.lib[p.id] || !p.url || added >= (max || 150)) continue;
          try {
            const buf = Buffer.from(await (await fetch(p.url, { signal: AbortSignal.timeout(30000) })).arrayBuffer());
            const md = await sharp()(buf).metadata();
            if (!md.width || md.width < 900) { s.lib[p.id] = { ok: false, why: 'too small (' + md.width + ' px)' }; continue; }
            await sharp()(buf).rotate().jpeg({ quality: 90 }).toFile(path.join(LIB, p.id + '.jpg'));
            s.lib[p.id] = { at: m.timestamp, w: md.width, h: md.height }; added++;
          } catch (e) { s.lib[p.id] = { ok: false, why: 'download failed' }; }
        }
      }
      write(s);   // progress kept page by page
    }
    s.syncedAt = new Date().toISOString(); if (added) logLine(s, `Library: ${added} new photos from Instagram`); write(s); return added;
  }

  const CHECK_SCHEMA = { type: 'object', additionalProperties: false, required: ['photos'], properties: { photos: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['n', 'ok', 'kind', 'dish', 'what', 'why'], properties: {
    n: { type: 'integer' }, ok: { type: 'boolean' }, kind: { type: 'string', enum: ['food', 'drink', 'dessert', 'cafe', 'other'] }, dish: { type: 'string' }, what: { type: 'string' }, why: { type: 'string' } } } } } };
  async function claude(content, schema, max){
    const extra = Object.assign({}, ai.extra || {}); extra.output_config = Object.assign({}, extra.output_config || {}, { format: { type: 'json_schema', schema } });
    const r = await ai.client.beta.messages.create(Object.assign({ model: ai.model, max_tokens: max || 4000, messages: [{ role: 'user', content }] }, extra));
    if (r.stop_reason === 'refusal') throw new Error('Claude declined');
    return JSON.parse((r.content || []).filter(x => x.type === 'text').map(x => x.text).join(''));
  }
  const small = async (file, px) => (await sharp()(file).resize(px || 512, px || 512, { fit: 'inside' }).jpeg({ quality: 70 }).toBuffer()).toString('base64');
  const menuList = () => MENU.map(i => '- ' + i.name + ' (' + i.section + ')').join('\n');
  // Colour sanity gate (the owner, 28 Dec 2026: a coffee photo went out captioned as "Matcha Gold").
  // A matcha drink is unmistakably green and blue matcha unmistakably blue. If a photo tagged as one
  // isn't that colour the match is wrong, so we drop the dish name and the caption stays general rather
  // than describing the wrong drink. Dishes with no signature colour (burgers, coffee, most teas) are
  // trusted as tagged — this only guards the few that a wrong guess would make obviously false.
  const avgRGB = async file => { try { const { channels } = await sharp()(file).resize(48, 48, { fit: 'cover' }).removeAlpha().stats(); return { r: channels[0].mean, g: channels[1].mean, b: channels[2].mean }; } catch (e) { return null; } };
  const dishColour = name => { const n = String(name || '').toLowerCase(); if (/blue\s*matcha/.test(n)) return 'blue'; if (/matcha|green\s*tea/.test(n)) return 'green'; return ''; };
  async function verifiedDish(photoId, dishName){
    if (!dishName || !MENU.some(m => m.name === dishName)) return '';
    const want = dishColour(dishName); if (!want) return dishName;              // no signature colour → trust the tag
    const c = await avgRGB(path.join(LIB, photoId + '.jpg')); if (!c) return dishName;
    const ok = want === 'green' ? (c.g + 6 >= c.r && c.g + 6 >= c.b) : (c.b + 4 >= c.r && c.b + 4 >= c.g);
    return ok ? dishName : '';                                                   // wrong colour → caption stays general
  }
  // Each photo checked once, 6 at a time.
  async function checkLibrary(maxBatches){
    if (!ai) return 0;
    let n = 0;
    for (let b = 0; b < (maxBatches || 5); b++) {
      const s = read(), todo = Object.entries(s.lib || {}).filter(([id, v]) => v.w && v.ok === undefined && fs.existsSync(path.join(LIB, id + '.jpg'))).slice(0, 6);
      if (!todo.length) break;
      const content = [];
      for (let i = 0; i < todo.length; i++) content.push({ type: 'text', text: 'Photo ' + (i + 1) + ':' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await small(path.join(LIB, todo[i][0] + '.jpg')) } });
      content.push({ type: 'text', text: `These are photos from the Instagram of Tiam, a London café (bubble tea, coffee, smash burgers, desserts, waffles). We want to reuse some in new Instagram posts. For each photo (n = its number) say whether it can be used (ok): only when it clearly and appetisingly shows food, a drink, a dessert, or the café's own counter, room or shopfront interior. NOT ok: any photo that already has words, graphics, a designed layout, stickers or a border added on it (we add our own text), people's faces, children, other brands' logos or packaging as the main subject, flyers, events, sports kits, politics, blurry or dark photos, screenshots. kind: food / drink / dessert / cafe / other. dish: the exact name from this menu when you're confident the photo shows that item, else "". what: up to 12 words on what it shows. why: if not ok, the reason in a few words, else "".\n\nMENU:\n${menuList()}` });
      let out; try { out = await claude(content, CHECK_SCHEMA); } catch (e) { const s2 = read(); logLine(s2, 'Photo check failed: ' + e.message); write(s2); break; }
      const s2 = read();
      for (const p of out.photos || []) { const t = todo[p.n - 1]; if (!t || !s2.lib[t[0]]) continue; const dish = await verifiedDish(t[0], p.dish); Object.assign(s2.lib[t[0]], { ok: !!p.ok && p.kind !== 'other', kind: p.kind, dish, what: String(p.what || '').slice(0, 120), why: String(p.why || '').slice(0, 80) }); n++; }
      for (const [id] of todo) if (s2.lib[id] && s2.lib[id].ok === undefined) s2.lib[id].ok = false;
      write(s2);
    }
    return n;
  }
  const usable = s => Object.entries(s.lib || {}).filter(([id, v]) => v.ok && fs.existsSync(path.join(LIB, id + '.jpg'))).map(([id, v]) => Object.assign({ id }, v));
  // Never post a photo twice (the owner, 28 Dec 2026: "no photo should reappear twice"): once a photo is
  // used it drops out of the pool until EVERY usable photo has been posted, then the oldest-used come round
  // again. A monotonic counter orders them — two picks never tie, which is what collapsed the old
  // timestamp version onto one image. The library keeps growing (new café posts are copied in), so fresh
  // photos keep arriving and a repeat is rare in practice. A Reel takes four of one kind when it can.
  function pick(s, count, kind){
    const used = s.used || {};
    for (const id of HAND_POSTED) if (!(id in used)) used[id] = 0;                         // posted by hand → already used
    const seq = id => (id in used ? (typeof used[id] === 'number' ? used[id] : 1) : -1);   // -1 = never posted; legacy ISO → 1
    const all = usable(s).sort((a, b) => seq(a.id) - seq(b.id) || (b.dish ? 1 : 0) - (a.dish ? 1 : 0) || a.id.localeCompare(b.id));
    let list = kind ? all.filter(p => p.kind === kind) : all; if (list.length < count) list = all;
    const out = list.slice(0, count);                                                      // never-posted first, then oldest-used
    s.photoSeq = (s.photoSeq || 0) + 1; out.forEach(p => { used[p.id] = s.photoSeq; }); s.used = used; return out;
  }

  // ---- Writing, checked in code -----------------------------------------------------------------------------------
  // A rotating creative angle per post, so every caption is shaped differently (the owner: "every single post should be unique in its own way").
  const ANGLES = [
    'Open with one vivid sensory detail - a texture, colour, aroma or sound - then say what it is.',
    'Open with a short, friendly question to the reader.',
    'Describe the moment of the first sip, bite or pour.',
    'Write it as a warm, personal recommendation from the Tiam team ("we love...").',
    'Keep it short and punchy: two or three tight lines, no filler.',
    'Lead on what goes into it, using the menu\'s own wording.',
    'Take a light, playful tone with a bit of character.',
    'Name the mood or moment it suits (a treat, a pick-me-up, something to share).',
    'Lead with the single best thing about it, then stop.',
    'Write it as if telling a friend why they have to try it.',
    'Paint the little ritual around it (the unwrapping, the stir, that first look).',
    'Go straight in with the dish by name, then one honest line on why people come back for it.'
  ];
  function pickAngle(s){
    const seen = (s.angles || []).slice(-6);
    const pool = ANGLES.filter(a => !seen.includes(a));
    const src = pool.length ? pool : ANGLES;
    const a = src[Math.floor(Math.random() * src.length)];
    s.angles = (s.angles || []).concat(a).slice(-20);
    return a;
  }
  const lcase = x => String(x == null ? '' : x).toLowerCase().trim();
  // First sentence of a caption, emoji stripped, lowercased - used to stop two posts opening the same way.
  const openerOf = cap => lcase(String(cap || '').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}\uFE0F]/gu, '').trim().split(/(?<=[.!?])\s+/)[0] || '').slice(0, 60);
  function check(o, recent, kind){
    const why = [], all = kind === 'reel' ? [o.caption, o.voiceover].concat((o.slides || []).map(x => x.text)) : [o.kicker, o.headline, o.sub, o.caption];
    for (const t of all) for (const [re, w] of BANNED) { const m = String(t || '').replace(/order on uber eats/ig, '').match(re); if (m) { why.push(w + ': remove the words "' + m[0] + '"'); break; } }
    if (kind === 'reel') {
      if (!Array.isArray(o.slides) || o.slides.length !== 4) why.push('needs exactly 4 slides');
      else o.slides.forEach((x, i) => { if (!x.text || x.text.length > 56) why.push('slide ' + (i + 1) + ' must be 1-56 characters'); });
      const w = String(o.voiceover || '').split(/\s+/).filter(Boolean).length; if (w < 22 || w > 42) why.push('voiceover must be 22-42 words');
      if (recent.heads.includes(lcase(o.slides && o.slides[0] && o.slides[0].text))) why.push('first slide used before - write a different opening line');
      if (recent.openers.includes(openerOf(o.caption))) why.push('caption opens like a recent one - start it differently');
    } else {
      if (!o.kicker || o.kicker.length > 26) why.push('kicker 1-26 characters');
      if (!o.headline || o.headline.length < 8 || o.headline.length > 46) why.push('headline 8-46 characters');
      if (!o.sub || o.sub.length > 84) why.push('sub line up to 84 characters');
      if (recent.heads.includes(lcase(o.headline))) why.push('headline used before');
      if (recent.kickers.includes(lcase(o.kicker))) why.push('kicker used before - write a different one');
      if (recent.openers.includes(openerOf(o.caption))) why.push('caption opens like a recent one - start it differently');
    }
    const c = String(o.caption || ''); if (c.length < 60 || c.length > 650) why.push('caption 60-650 characters'); if (/#/.test(c)) why.push('no hashtags in the caption');
    if (!/order on uber eats/i.test(c)) why.push('caption must end with "Order on Uber Eats"');
    return why;
  }
  const RULES = `RULES: British English, warm and appetising, plain words, no hype. Write ONLY about what the photo(s) show; use the menu's own wording for a dish (never invent ingredients, dishes or flavours). Never mention prices, money, deals, offers, discounts or anything free. Never mention the café's address, street, area or postcode, and never say "visit us", "pop in", "come down" or similar (the owner's rule). No superlatives (best, finest, number one), no awards, no health claims, no other companies' names. Write as the café talking about its own food and drinks: never mention "the photo", "the picture", "in the shot" or what can be "spotted". Never mention days, times of day (morning, breakfast time, late night), opening hours or weekends. Only name a dish you can clearly see; anything else in the picture is left out rather than guessed. The call to action is always ordering on Uber Eats: the caption's last line is exactly "Order on Uber Eats 👉 link in bio". 1-3 emoji in the caption, no hashtags.`;
  async function writePost(photo, recent, angle){
    const dish = await verifiedDish(photo.id, photo.dish);
    const item = MENU.find(m => m.name === dish);
    const content = [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await small(path.join(LIB, photo.id + '.jpg'), 768) } },
      { type: 'text', text: `Write one Instagram post for Tiam (@tiamlondon), a London café and restaurant: bubble tea, specialty coffee and lattes, halal smash burgers, milk cakes and waffles.\nThe post uses this photo. ${item ? `It shows "${item.name}" from the menu: ${item.desc}` : 'It shows: ' + (photo.what || 'something from the menu') + '. If you can\'t tell exactly which menu item it is, describe it generally (e.g. "our bubble teas") rather than naming one.'}\n\nAngle for THIS post - shape the whole caption around it so it reads differently from recent posts: ${angle}\n\n${RULES}\nWrite a fresh caption in your own words; do not reuse the structure, opening line or phrasing of recent posts.\nAvoid these recent headlines:\n${recent.heads.slice(-40).map(h => '- ' + h).join('\n') || '- (none)'}\nAvoid these recent kickers - write a clearly different one:\n${recent.kickers.slice(-20).map(h => '- ' + h).join('\n') || '- (none)'}\nDo not open the caption like any of these recent openings:\n${recent.openers.slice(-20).map(h => '- ' + h).join('\n') || '- (none)'}\n\nReply as JSON: {"kicker":"2-4 words in capitals that suit this post, different from the recent kickers above","headline":"8-46 characters, the big line","sub":"one line up to 84 characters","caption":"50-110 words, following the angle above, ending with the line Order on Uber Eats 👉 link in bio"}` }];
    const schema = { type: 'object', additionalProperties: false, required: ['kicker', 'headline', 'sub', 'caption'], properties: { kicker: { type: 'string' }, headline: { type: 'string' }, sub: { type: 'string' }, caption: { type: 'string' } } };
    let o = await claude(content, schema), why = check(o, recent, 'post');
    if (why.length) { content.push({ type: 'text', text: 'Your last reply was refused: ' + why.join('; ') + '. Fix every point.' }); o = await claude(content, schema); why = check(o, recent, 'post'); }
    if (why.length) { o = trimCaption(o); why = check(o, recent, 'post'); }
    if (why.length) throw new Error('refused: ' + why.slice(0, 3).join('; '));
    return o;
  }
  // Last resort after the retry: drop the caption's sentences that break a rule (never the headline or slides).
  function trimCaption(o){
    const c = String(o.caption || ''), tail = (c.match(/Order on Uber Eats[\s\S]*$/i) || [''])[0], body = c.slice(0, c.length - tail.length);
    const keep = body.split(/(?<=[.!?])\s+/).filter(x => !BANNED.some(([re]) => re.test(x)));
    return Object.assign({}, o, { caption: (keep.join(' ').trim() + '\n\n' + (tail || 'Order on Uber Eats 👉 link in bio')).trim() });
  }
  async function writeReel(photos, recent, angle){
    const content = [];
    for (let i = 0; i < photos.length; i++) { const dish = await verifiedDish(photos[i].id, photos[i].dish); const it = MENU.find(m => m.name === dish); content.push({ type: 'text', text: `Slide ${i + 1} photo${it ? ` (menu: "${it.name}": ${it.desc})` : photos[i].what ? ' (' + photos[i].what + ')' : ''}:` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await small(path.join(LIB, photos[i].id + '.jpg')) } }); }
    content.push({ type: 'text', text: `Write a short 4-slide Instagram Reel for Tiam (@tiamlondon), a London café: bubble tea, coffee and lattes, halal smash burgers, desserts. Slide n is shown over photo n and its words must be about photo n only (a dish named on a slide must be the one in that slide's photo; if unsure, describe it generally, e.g. "Our milk teas"). Slide 1 is a hook about photo 1, slides 2-3 are about photos 2-3, slide 4 closes with "Order on Uber Eats".\n\nAngle for THIS reel - shape it so it reads differently from recent ones: ${angle}\n\n${RULES}\nWrite fresh wording; do not reuse the structure, opening line or phrasing of recent reels.\nAvoid these recent first lines:\n${recent.heads.slice(-40).map(h => '- ' + h).join('\n') || '- (none)'}\nDo not open the caption like any of these recent openings:\n${recent.openers.slice(-20).map(h => '- ' + h).join('\n') || '- (none)'}\n\nReply as JSON: {"slides":[{"text":"up to 56 characters"} x4],"voiceover":"22-42 spoken words, warm and natural, no emoji, ending by saying they can order on Uber Eats","caption":"40-100 words ending with the line Order on Uber Eats 👉 link in bio"}` });
    const schema = { type: 'object', additionalProperties: false, required: ['slides', 'voiceover', 'caption'], properties: { slides: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } } } }, voiceover: { type: 'string' }, caption: { type: 'string' } } };
    let o = await claude(content, schema), why = check(o, recent, 'reel');
    if (why.length) { content.push({ type: 'text', text: 'Your last reply was refused: ' + why.join('; ') + '. Fix every point.' }); o = await claude(content, schema); why = check(o, recent, 'reel'); }
    if (why.length) { o = trimCaption(o); why = check(o, recent, 'reel'); }
    if (why.length) throw new Error('refused: ' + why.slice(0, 3).join('; '));
    return o;
  }

  // ---- Drawing: the shared maker (social-make.js) in Tiam's look ----------------------------------------------------
  const NAVY = '#0f2347', NAVY2 = '#16306a', SKY = '#9fb8e8', CREAM = '#f3ead8';
  const BRAND = { ink: NAVY, pillBg: '#ffffff', pillFg: NAVY, kicker: SKY, domain: '@tiamlondon',
    logo: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60" viewBox="0 0 60 60"><circle cx="30" cy="30" r="29" fill="#0f2347" stroke="#ffffff" stroke-width="2"/><text x="30" y="35" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="13" letter-spacing="2" fill="#ffffff">TIAM</text></svg>' };
  const maker = files => require(makerFile).create({ dataDir: DIR, ai, brand: BRAND, photos: files, pills: ['Order on Uber Eats'], name: 'Tiam', domain: '@tiamlondon', voice: 'coral',
    voiceStyle: 'Warm, upbeat and friendly, a British English speaker, natural pace, like recommending a favourite café to a friend.' });
  // Tiam's own picture posts, in navy (the owner, 15 Dec 2026: "a blue navy colour… make it much better"), two layouts in turn:
  //   0  the photo across the top two thirds, a solid navy panel below with the words and the Uber Eats button;
  //   1  a navy card: the photo inset with rounded corners and a thin light frame, the words underneath.
  const FONTS = fonts;
  const xe = t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  async function txt(str, { file = 'PlusJakartaSans-800.ttf', family = 'Plus Jakarta Sans', size = 64, width = 948, color = '#ffffff', letter = 0, spacing = 0 }){
    const buf = await sharp()({ text: { text: `<span foreground="${color}"${letter ? ` letter_spacing="${letter * 1024}"` : ''}>${xe(str)}</span>`, font: family + ' ' + size, fontfile: path.join(FONTS, file), width, dpi: 72, rgba: true, wrap: 'word', spacing } }).png().toBuffer();
    const md = await sharp()(buf).metadata(); return { buf, w: md.width, h: md.height };
  }
  const rect = (w, h, fill, r, extra) => Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${r || 0}" fill="${fill}" ${extra || ''}/></svg>`);
  async function drawPost(photo, o, layout, file){
    const W = 1080, H = 1350, L = [];
    const kick = await txt(String(o.kicker).toUpperCase(), { file: 'Inter-600.ttf', family: 'Inter', size: 26, color: SKY, letter: 8, width: 900 });
    const head = await txt(o.headline, { size: 66, width: 948, spacing: -4 });
    const sub = await txt(o.sub, { file: 'Inter-500.ttf', family: 'Inter', size: 31, color: '#d6e0f5', width: 948 });
    const pillT = await txt('Order on Uber Eats', { size: 32, color: NAVY, width: 600 }), pw = pillT.w + 64, ph = pillT.h + 30;
    const handle = await txt('@tiamlondon', { file: 'Inter-600.ttf', family: 'Inter', size: 30, color: '#ffffff', width: 400 });
    const badge = await sharp()(Buffer.from(BRAND.logo.replace(/width="60"/, 'width="84"').replace(/height="60"/, 'height="84"'))).png().toBuffer();
    let base;
    if (layout === 0) {
      const PH = 820;
      const pic = await sharp()(photo).resize(W, PH, { fit: 'cover', position: 'attention' }).modulate({ saturation: 1.08 }).toBuffer();
      base = sharp()({ create: { width: W, height: H, channels: 3, background: NAVY } });
      L.push({ input: pic, left: 0, top: 0 });
      L.push({ input: Buffer.from(`<svg width="${W}" height="220"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${NAVY}" stop-opacity="0"/><stop offset="1" stop-color="${NAVY}" stop-opacity="1"/></linearGradient></defs><rect width="${W}" height="220" fill="url(#g)"/></svg>`), left: 0, top: PH - 220 });
      L.push({ input: badge, left: 56, top: 56 });
      let y = PH + 18;
      L.push({ input: rect(64, 4, SKY, 2), left: 66, top: y }); y += 26;
      L.push({ input: kick.buf, left: 66, top: y }); y += kick.h + 16;
      L.push({ input: head.buf, left: 66, top: y }); y += head.h + 24;
      L.push({ input: sub.buf, left: 66, top: y });
    } else {
      const PW = 952, PH = 720, px = 64, py = 120;
      const mask = rect(PW, PH, '#fff', 36);
      const pic = await sharp()(photo).resize(PW, PH, { fit: 'cover', position: 'attention' }).modulate({ saturation: 1.08 }).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
      base = sharp()({ create: { width: W, height: H, channels: 3, background: NAVY } }).composite([{ input: Buffer.from(`<svg width="${W}" height="${H}"><defs><radialGradient id="r" cx=".85" cy=".05" r="1"><stop offset="0" stop-color="${NAVY2}"/><stop offset="1" stop-color="${NAVY}"/></radialGradient></defs><rect width="${W}" height="${H}" fill="url(#r)"/></svg>`), left: 0, top: 0 }]);
      base = sharp()(await base.png().toBuffer());
      L.push({ input: badge, left: 56, top: 22 });
      L.push({ input: kick.buf, left: 160, top: 64 - Math.round(kick.h / 2) });
      L.push({ input: rect(PW + 8, PH + 8, 'none', 40, `stroke="${SKY}" stroke-opacity=".55" stroke-width="2"`), left: px - 4, top: py - 4 });
      L.push({ input: pic, left: px, top: py });
      let y = py + PH + 40;
      L.push({ input: head.buf, left: 66, top: y }); y += head.h + 24;
      L.push({ input: sub.buf, left: 66, top: y });
    }
    const by = H - 60 - ph;
    L.push({ input: rect(pw, ph, '#ffffff', ph / 2), left: 66, top: by }, { input: pillT.buf, left: 98, top: by + 15 }, { input: handle.buf, left: 66 + pw + 28, top: by + Math.round((ph - handle.h) / 2) });
    await base.composite(L).jpeg({ quality: 90, mozjpeg: true }).toFile(file);
  }

  async function make(kind){
    if (!ai) throw new Error('the AI is off (ANTHROPIC_API_KEY)');
    const s = read();
    const recent = { heads: (s.headlines || []).map(lcase), kickers: (s.kickers || []).map(lcase), openers: (s.openers || []).map(lcase) };
    const angle = pickAngle(s);
    const id = new Date().toISOString().slice(0, 10) + '-' + crypto.randomBytes(3).toString('hex');
    if (kind === 'reel') {
      const kinds = ['drink', 'dessert', 'food'], k = kinds[(s.reelTurn || 0) % 3]; s.reelTurn = (s.reelTurn || 0) + 1;
      const photos = pick(s, 4, k); if (photos.length < 4) throw new Error('not enough checked photos yet');
      const o = await writeReel(photos, recent, angle), m = maker(photos.map(p => path.join(LIB, p.id + '.jpg')));
      fs.mkdirSync(m.DIR, { recursive: true });
      let voice = null; try { voice = await m.speak(o.voiceover); } catch (e) { s.voiceError = e.message; }
      const order = { photoUsed: Object.fromEntries(photos.map((p, i) => [path.join(LIB, p.id + '.jpg'), new Date(Date.UTC(2000, 0, 1 + i)).toISOString()])) };   // slide n gets photo n (the maker takes the least recently used first)
      await m.renderReel({ slides: o.slides.map(x => ({ text: x.text, pill: 'Order on Uber Eats' })), voice }, order, path.join(m.DIR, id + '.mp4'));
      s.headlines = (s.headlines || []).concat(o.slides[0].text).slice(-120);
      s.openers = (s.openers || []).concat(openerOf(o.caption)).slice(-60); write(s);
      return { kind, media: id + '.mp4', cover: id + '-cover.jpg', caption: o.caption.trim() + (voice ? '\n\nVoiceover: AI-generated voice.' : '') + '\n\n' + TAGS, headline: o.slides[0].text, photos: photos.map(p => p.id) };
    }
    const [photo] = pick(s, 1); if (!photo) throw new Error('no checked photos yet');
    const o = await writePost(photo, recent, angle), m = maker([path.join(LIB, photo.id + '.jpg')]);
    fs.mkdirSync(m.DIR, { recursive: true });
    s.layout = ((s.layout || 0) + 1) % 2;
    await drawPost(path.join(LIB, photo.id + '.jpg'), o, s.layout, path.join(m.DIR, id + '.jpg'));
    s.headlines = (s.headlines || []).concat(o.headline).slice(-120);
    s.kickers = (s.kickers || []).concat(o.kicker).slice(-40);
    s.openers = (s.openers || []).concat(openerOf(o.caption)).slice(-60); write(s);
    return { kind, media: id + '.jpg', caption: o.caption.trim() + '\n\n' + TAGS, headline: o.headline, photos: [photo.id] };
  }
  const MADE = path.join(DIR, 'social', 'made');
  app.get(MEDIA + '/:f', (req, res) => { const f = String(req.params.f); if (!/^[\w-]+\.(jpg|mp4)$/.test(f) || !fs.existsSync(path.join(MADE, f))) return res.status(404).end(); res.set('Cache-Control', 'public, max-age=604800').sendFile(path.join(MADE, f)); });

  // ---- Publishing --------------------------------------------------------------------------------------------------
  async function publish(item){
    const isReel = item.kind === 'reel', url = BASE + MEDIA + '/' + item.media;
    const body = new URLSearchParams(isReel ? { media_type: 'REELS', video_url: url, cover_url: BASE + MEDIA + '/' + item.cover, thumb_offset: '400', share_to_feed: 'true', caption: item.caption } : { image_url: url, caption: item.caption });
    const c = await g(`/${uid()}/media`, { method: 'POST', body });
    for (let i = 0; i < (isReel ? 40 : 10); i++) { const st = await g(`/${c.id}?fields=status_code`); if (st.status_code === 'FINISHED') break; if (st.status_code === 'ERROR') throw new Error('Instagram could not process the ' + (isReel ? 'video' : 'picture')); await sleep(isReel ? 6000 : 2000); }
    const p = await g(`/${uid()}/media_publish`, { method: 'POST', body: new URLSearchParams({ creation_id: c.id }) });
    let link = ''; try { link = (await g(`/${p.id}?fields=permalink`)).permalink || ''; } catch (e) {}
    return { id: p.id, link };
  }
  async function postNow(item, s){
    const r = await publish(item); item.postedAt = new Date().toISOString(); item.link = r.link; item.igId = r.id;
    s.posts = [item].concat(s.posts || []).slice(0, 300); logLine(s, `Posted ${item.kind}: "${item.headline}" ${r.link}`); write(s);
    return r;
  }

  // ---- The daily slots -----------------------------------------------------------------------------------------------
  let busy = false;
  async function tick(){
    if (busy || !tok()) return; busy = true;
    try {
      const t = london(); let s = read();
      if (!s.syncedAt || Date.now() - Date.parse(s.syncedAt) > 24 * 3600e3) { await syncLibrary(150).catch(e => { const x = read(); logLine(x, 'Library sync failed: ' + e.message); write(x); }); }
      await checkLibrary(4);
      s = read(); const on = process.env.TIAM_AUTO === 'on' || (s.enabled && process.env.TIAM_AUTO !== 'off');
      // Before posting is switched on: one post and one Reel made for the owner to look at on /admin/tiam (once).
      if (s.design !== 2) { s.design = 2; s.queue = []; s.previewed = ''; write(s); }   // the navy look: earlier previews are replaced
      if (!on && !s.previewed && ai && usable(s).length >= 8) {
        s.previewed = new Date().toISOString(); write(s);
        for (const k of ['post', 'reel']) { try { const it = await make(k); const x = read(); x.queue = [it].concat(x.queue || []).slice(0, 10); write(x); } catch (e) { const x = read(); x.previewed = ''; logLine(x, 'Preview ' + k + ' not made: ' + e.message); write(x); } }
        say('Tiam: first Instagram posts ready to check', 'Have a look before anything is posted: ' + BASE + R);
      }
      if (!on) return;
      s.done = s.done || {};
      for (const sl of SLOTS) {
        const at = sl.h * 60 + sl.m, key = t.day + ':' + sl.k;
        if (t.mins < at || t.mins > at + 180 || s.done[key]) continue;
        if (s.failAt && Date.now() - Date.parse(s.failAt) < 30 * 60e3) break;
        s.done[key] = 'started'; write(s);
        try { const item = await make(sl.kind); s = read(); s.done[key] = 'posted'; await postNow(item, s); s = read(); s.failAt = ''; write(s); }
        catch (e) { s = read(); s.done[key] = ''; s.failAt = new Date().toISOString(); logLine(s, `${sl.k} ${sl.kind} not posted: ${e.message}`); write(s); say('Tiam: post failed', e.message); }
        break;
      }
      // A Story every day at 13:30 (the owner, 15 Dec 2026: "stories posted everyday for all projects"): the newest
      // picture post, framed 1080×1920 (../story.js; the whole picture over a blurred copy of itself), no caption.
      const sk = t.day + ':story', last = (s.posts || []).find(x => x.kind === 'post' && x.media);
      if (t.mins >= 13 * 60 + 30 && !s.done[sk] && last) {
        s.done[sk] = 'started'; write(s);
        try {
          const name = path.basename(last.media, '.jpg') + '-story.jpg';
          await storyLib().frame(path.join(MADE, last.media), path.join(MADE, name));
          const c = await g(`/${uid()}/media`, { method: 'POST', body: new URLSearchParams({ media_type: 'STORIES', image_url: BASE + MEDIA + '/' + name }) });
          for (let i = 0; i < 10; i++) { const st = await g(`/${c.id}?fields=status_code`); if (st.status_code === 'FINISHED') break; await new Promise(r => setTimeout(r, 3000)); }
          await g(`/${uid()}/media_publish`, { method: 'POST', body: new URLSearchParams({ creation_id: c.id }) });
          s = read(); s.done[sk] = 'posted'; logLine(s, `Story posted ("${last.headline}")`); write(s);
        } catch (e) { s = read(); s.done[sk] = 'failed'; logLine(s, 'Story not posted: ' + e.message); write(s); }
      }
      const keep = Object.keys(s.done).filter(k => k >= new Date(Date.now() - 4 * 864e5).toISOString().slice(0, 10)); s = read(); s.done = Object.fromEntries(keep.map(k => [k, s.done[k]])); write(s);
    } catch (e) { console.error('tiam:', e.message); } finally { busy = false; }
  }
  if (process.env.TIAM_AUTO !== 'off') { setTimeout(tick, 70e3).unref(); setInterval(tick, 5 * 60e3).unref(); }

  // ---- /admin/tiam ---------------------------------------------------------------------------------------------------
  const form = require('express').urlencoded({ extended: false, limit: '20kb' });
  const guard = (req, res) => { if (!isAdmin(req)) { res.redirect(303, signIn); return false; } if (req.method === 'POST' && !sameOrigin(req)) { res.status(403).send('Forbidden'); return false; } return true; };
  const back = (res, m) => res.redirect(303, R + '?m=' + encodeURIComponent(m));
  app.post(R + '/make', form, async (req, res) => { if (!guard(req, res)) return; try { const it = await make(req.body.kind === 'reel' ? 'reel' : 'post'); const s = read(); s.queue = [it].concat(s.queue || []).slice(0, 10); write(s); back(res, 'Made — check it below, then Post it now or Delete.'); } catch (e) { back(res, 'Not made: ' + e.message); } });
  app.post(R + '/q/:n/post', form, async (req, res) => { if (!guard(req, res)) return; const s = read(), n = +req.params.n, it = (s.queue || [])[n]; if (!it) return back(res, 'Not found.'); try { s.queue.splice(n, 1); write(s); await postNow(it, read()); back(res, 'Posted.'); } catch (e) { back(res, 'Not posted: ' + e.message); } });
  app.post(R + '/q/:n/delete', form, (req, res) => { if (!guard(req, res)) return; const s = read(); (s.queue || []).splice(+req.params.n, 1); write(s); back(res, 'Deleted.'); });
  app.post(R + '/toggle', form, (req, res) => { if (!guard(req, res)) return; const s = read(); s.enabled = !s.enabled; logLine(s, 'Daily posting ' + (s.enabled ? 'switched on' : 'switched off')); write(s); back(res, s.enabled ? 'Daily posting is on.' : 'Daily posting is off.'); });
  app.post(R + '/sync', form, async (req, res) => { if (!guard(req, res)) return; try { const n = await syncLibrary(150); const c = await checkLibrary(6); back(res, `${n} new photos, ${c} checked.`); } catch (e) { back(res, 'Sync failed: ' + e.message); } });
  app.get(R + '', (req, res) => {
    if (!guard(req, res)) return;
    res.set({ 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
    const s = read(), lib = Object.values(s.lib || {}), ok = usable(s), on = process.env.TIAM_AUTO === 'on' || (s.enabled && process.env.TIAM_AUTO !== 'off');
    const media = it => it.kind === 'reel' ? `<video src="${MEDIA}/${esc(it.media)}" controls playsinline style="width:100%;max-width:280px;border-radius:10px"></video>` : `<img src="${MEDIA}/${esc(it.media)}" style="width:100%;max-width:280px;border-radius:10px">`;
    const btn = (action, label, extra) => `<form method="post" action="${action}" style="display:inline">${extra || ''}<button class="btn sm${/Post|Make/.test(label) ? '' : ' line'}">${label}</button></form>`;
    const html = `${req.query.m ? `<div class="flash">${esc(String(req.query.m).slice(0, 200))}</div>` : ''}
<p>Automatic Instagram posting for <b>@tiamlondon</b>: a picture post at 12:45 and 16:30, a Story at 13:30 and a Reel at 19:30 (London time), each made from the café's own photos with the wording from its Uber Eats menu. Never prices, deals or the address.</p>
<p><b>Account:</b> ${tok() ? 'connected' : 'not connected (TIAM_IG_TOKEN not set)'} · <b>Daily posting:</b> ${on ? 'on' : 'off'} ${process.env.TIAM_AUTO ? '(set by TIAM_AUTO)' : btn(R + '/toggle', on ? 'Switch off' : 'Switch on')} · <b>Photos:</b> ${ok.length} usable of ${lib.filter(x => x.w).length} copied (${lib.filter(x => x.w && x.ok === undefined).length} still to check) ${btn(R + '/sync', 'Get and check photos now')}</p>
<p>${btn(R + '/make', '🖼 Make a post now', '<input type="hidden" name="kind" value="post">')} ${btn(R + '/make', '🎬 Make a Reel now', '<input type="hidden" name="kind" value="reel">')} <span class="meta">Made into the list below, not posted, so you can look first.</span></p>
<h2>Waiting for you (${(s.queue || []).length})</h2><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px">${(s.queue || []).map((it, n) => `<div class="lbox">${media(it)}<p><b>${esc(it.headline)}</b></p><p class="meta" style="white-space:pre-wrap">${esc(it.caption)}</p>${btn(R + '/q/' + n + '/post', 'Post it now')} ${btn(R + '/q/' + n + '/delete', 'Delete')}</div>`).join('') || '<p class="meta">Nothing waiting.</p>'}</div>
<h2>Posted</h2><ul>${(s.posts || []).slice(0, 30).map(p => `<li>${esc(new Date(p.postedAt).toLocaleString('en-GB', { timeZone: 'Europe/London' }))} · ${esc(p.kind)} · ${p.link ? `<a href="${esc(p.link)}" target="_blank" rel="noopener">${esc(p.headline)}</a>` : esc(p.headline)}</li>`).join('') || '<li class="meta">None yet.</li>'}</ul>
<h2>Activity</h2><ul class="meta">${(s.log || []).slice(-25).reverse().map(l => `<li>${esc(new Date(l.at).toLocaleString('en-GB', { timeZone: 'Europe/London' }))} · ${esc(l.text)}</li>`).join('')}</ul>`;
    res.send(layout(req, { title: 'Tiam London: Instagram', html }));
  });
  return { tick, make, syncLibrary, checkLibrary, publish, check, read };
}
module.exports = { mount, BANNED };
