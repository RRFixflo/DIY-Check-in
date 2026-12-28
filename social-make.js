'use strict';
// A new Instagram post and a new Reel every day, made on the server (the owner: "make a reel and a post every day for
// both projects"). Shared by DIY Inventory and Local Estate Agents: the same file is in both repos, each passes its own
// brand, photos, facts and rules. social.js asks for today's pair when its queue has nothing new to post.
//
//   write()   Claude writes the post (kicker, headline, sub line, caption) and a 4-slide Reel (hook, two points, a
//             closing line, caption) from the site's own facts, avoiding recent headlines. Checked in code before use:
//             lengths, the site's banned words, £ figures and percentages only from the facts, the web address in the
//             caption, no headline used before. One retry with the reasons.
//   renderPost()  1080×1350 JPEG: a site photo (the least recently used) under a navy fade, the kicker with the logo,
//             the headline, the sub line, the pill and the web address (sharp; text drawn with the fonts in fonts/).
//   renderReel()  1080×1920 MP4, about 14 s: four slides, each a slow zoom with a fade (ffmpeg-static), H.264 + a
//             silent AAC track (Instagram's Reel format).
// Files go to <dataDir>/social/made/ and are served at /social/made/<file> for Instagram to fetch.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const FONTS = path.join(__dirname, 'fonts');
const HEAD = path.join(FONTS, 'PlusJakartaSans-800.ttf'), BODY = path.join(FONTS, 'Inter-600.ttf'), BODY5 = path.join(FONTS, 'Inter-500.ttf');
const xe = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function create(cfg){
  const sharp = require('sharp');
  const DIR = path.join(cfg.dataDir, 'social', 'made');
  const b = cfg.brand;

  // Text as a transparent PNG (Pango through sharp), with the given font file.
  async function text(str, { file = HEAD, family = 'Plus Jakarta Sans', size = 80, width = 948, color = '#ffffff', spacing = 0, letter = 0 }){
    const markup = `<span foreground="${color}"${letter ? ` letter_spacing="${letter * 1024}"` : ''}>${xe(str)}</span>`;
    const buf = await sharp({ text: { text: markup, font: family + ' ' + size, fontfile: file, width, dpi: 72, rgba: true, spacing, wrap: 'word' } }).png().toBuffer();
    const m = await sharp(buf).metadata();
    return { buf, w: m.width, h: m.height };
  }
  const fade = (W, H, from) => Buffer.from(`<svg width="${W}" height="${H}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".3"/><stop offset=".2" stop-color="#000" stop-opacity="0"/><stop offset="${from}" stop-color="${b.ink}" stop-opacity="0"/><stop offset="${Math.min(.98, from + .26)}" stop-color="${b.ink}" stop-opacity=".93"/><stop offset="1" stop-color="${b.ink}" stop-opacity="1"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#g)"/></svg>`);
  const pillSvg = (w, h) => Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${h / 2}" fill="${b.pillBg}"/></svg>`);
  const logo = size => sharp(Buffer.from(b.logo.replace(/width="\d+"/, `width="${size}"`).replace(/height="\d+"/, `height="${size}"`))).png().toBuffer();

  async function kickerRow(kick){ const t = await text(kick.toUpperCase(), { file: BODY, family: 'Inter', size: 27, color: b.kicker || '#ffffff', letter: 9, width: 860 }); return t; }
  async function ctaRow(pill){
    const pt = await text(pill, { size: 34, color: b.pillFg, width: 600 }), dom = await text(b.domain, { file: BODY, family: 'Inter', size: 34, width: 600 });
    const ph = pt.h + 34, pw = pt.w + 68;
    return { ph, pw, pt, dom };
  }

  // The photo used least recently (photos: absolute paths of the site's own pictures). Kept in a strict order by a
  // monotonic counter, NOT an ISO timestamp. The timestamp version collided whenever two picks landed in the same
  // second/millisecond (every slide of a Reel, or two posts close together), and the tie then fell back to alphabetical
  // order — so it pinned every pick to the first photo and the account showed the same image. The counter can't tie:
  // never-used first (−1), then oldest count, and the just-used photo goes to the back, so the pool genuinely cycles.
  function photoFor(state){
    const used = state.photoUsed || {};
    const list = cfg.photos.filter(p => fs.existsSync(p));
    if (!list.length) return null;
    const seq = p => (typeof used[p] === 'number' ? used[p] : -1);   // legacy ISO strings count as never-used (−1)
    list.sort((x, y) => seq(x) - seq(y) || x.localeCompare(y));
    const p = list[0];
    state.photoSeq = (state.photoSeq || 0) + 1; used[p] = state.photoSeq; state.photoUsed = used;
    return p;
  }

  async function renderPost(spec, state, file){
    const W = 1080, H = 1350, photo = photoFor(state);
    const layers = [];
    const base = photo ? sharp(photo).resize(W, H, { fit: 'cover' }) : sharp({ create: { width: W, height: H, channels: 3, background: b.ink } });
    layers.push({ input: fade(W, H, .4), left: 0, top: 0 });
    layers.push({ input: await logo(60), left: 66, top: 60 });
    const k = await kickerRow(spec.kicker); layers.push({ input: k.buf, left: 150, top: 90 - Math.round(k.h / 2) });
    const cta = await ctaRow(spec.pill);
    let y = H - 66 - cta.ph;
    layers.push({ input: pillSvg(cta.pw, cta.ph), left: 66, top: y }, { input: cta.pt.buf, left: 66 + 34, top: y + 17 }, { input: cta.dom.buf, left: 66 + cta.pw + 26, top: y + Math.round((cta.ph - cta.dom.h) / 2) });
    const sub = await text(spec.sub, { file: BODY5, family: 'Inter', size: 32, color: '#ffffffEB', width: 948 });
    y -= 40 + sub.h; layers.push({ input: sub.buf, left: 66, top: y });
    const h1 = await text(spec.headline, { size: 82, width: 948, spacing: -6 });
    y -= 18 + h1.h; layers.push({ input: h1.buf, left: 66, top: y });
    await base.composite(layers).jpeg({ quality: 88 }).toFile(file);
  }

  async function slide(s, i, n, photo, file){
    const W = 1080, H = 1920, layers = [];
    const base = photo ? sharp(photo).resize(W, H, { fit: 'cover' }) : sharp({ create: { width: W, height: H, channels: 3, background: b.ink } });
    layers.push({ input: fade(W, H, .32), left: 0, top: 0 });
    layers.push({ input: await logo(60), left: 66, top: 120 });
    const k = await kickerRow(i === n - 1 ? b.domain : (i + 1) + ' / ' + n); layers.push({ input: k.buf, left: 150, top: 150 - Math.round(k.h / 2) });
    let y = H - 260;
    if (i === n - 1) {
      const cta = await ctaRow(s.pill || cfg.pills[0]);
      y = H - 230 - cta.ph;
      layers.push({ input: pillSvg(cta.pw, cta.ph), left: 66, top: y }, { input: cta.pt.buf, left: 100, top: y + 17 }, { input: cta.dom.buf, left: 66 + cta.pw + 26, top: y + Math.round((cta.ph - cta.dom.h) / 2) });
      y -= 50;
    }
    const t = await text(s.text, { size: i === 0 ? 96 : 84, width: 948, spacing: -6 });
    layers.push({ input: t.buf, left: 66, top: y - t.h });
    await base.composite(layers).jpeg({ quality: 90 }).toFile(file);
  }

  // Run ffmpeg at the lowest OS priority so a long encode can never starve the web server. A full-tilt render on
  // this shared-CPU container pegged every core, Node couldn't accept connections, and the Railway proxy returned
  // 502 "connection dial timeout" for the whole render — Googlebot saw it as a Server error (5xx) (Search Console,
  // 8 Dec 2026). `nice` lets Node preempt the encode and keep serving; we fall back to a plain run where it's absent.
  function ffmpeg(args){
    const bin = require('ffmpeg-static'), opts = { timeout: 180000, maxBuffer: 8 << 20 };
    const fail = (e, se) => new Error('ffmpeg: ' + String(se || (e && e.message) || 'failed').split('\n').filter(Boolean).slice(-2).join(' '));
    return new Promise((res, rej) => {
      execFile('nice', ['-n', '19', bin, ...args], opts, (e, so, se) => {
        if (e && e.code === 'ENOENT') return execFile(bin, args, opts, (e2, so2, se2) => e2 ? rej(fail(e2, se2)) : res());
        return e ? rej(fail(e, se)) : res();
      });
    });
  }

  async function renderReel(spec, state, file){
    const tmp = file + '.d'; fs.mkdirSync(tmp, { recursive: true });
    const slides = spec.slides, n = slides.length;
    let voice = '', secs = 0;
    if (spec.voice) { voice = path.join(tmp, 'voice.mp3'); fs.writeFileSync(voice, spec.voice); secs = await duration(voice); if (!secs) voice = ''; }
    const D = Math.max(3.6, Math.min(12, voice ? (secs + 1.4 + (n - 1) * 0.5) / n : 3.6)), frames = Math.round(D * 30);   // long enough for the whole voiceover after the cross-fades
    try {
      for (let i = 0; i < n; i++) await slide(slides[i], i, n, photoFor(state), path.join(tmp, i + '.jpg'));
      fs.copyFileSync(path.join(tmp, '0.jpg'), file.replace(/\.mp4$/, '-cover.jpg'));   // the Reel's cover on Instagram: its first slide, never a blank frame
      // Cap filter threads too, so even without `nice` the render leaves CPU for the web server.
      const args = ['-y', '-filter_complex_threads', '2'];
      for (let i = 0; i < n; i++) args.push('-i', path.join(tmp, i + '.jpg'));   // one picture each; zoompan makes the frames
      if (voice) args.push('-i', voice); else args.push('-f', 'lavfi', '-t', String(n * D), '-i', 'anullsrc=r=48000:cl=stereo');
      // Smooth motion: each slide is zoomed on a 3× copy (zoompan works in whole pixels, so zooming the full-size slide
      // jitters), a gentle 6% push in or out (alternating), then the slides cross-fade into each other (XF seconds).
      const XF = 0.5, total = n * D - (n - 1) * XF;
      const f = slides.map((_, i) => `[${i}:v]scale=3240:5760:flags=lanczos,zoompan=z='${i % 2 ? `1.06-0.06*on/${frames}` : `1+0.06*on/${frames}`}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1080x1920:fps=30,setsar=1,format=yuv420p[v${i}]`).join(';')
        + ';' + slides.slice(1).map((_, k) => `${k ? `[x${k}]` : '[v0]'}[v${k + 1}]xfade=transition=fade:duration=${XF}:offset=${((k + 1) * (D - XF)).toFixed(3)}${k === n - 2 ? `,fade=t=out:st=${(total - 0.4).toFixed(3)}:d=0.4[v]` : `[x${k + 1}]`}`).join(';')
        + (voice ? `;[${n}:a]adelay=400|400,apad,aresample=48000,aformat=channel_layouts=stereo,atrim=0:${total.toFixed(3)}[a]` : '');
      args.push('-filter_complex', f, '-map', '[v]', '-map', voice ? '[a]' : n + ':a', '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', '30', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', file);
      await ffmpeg(args);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  // ---- Voice ------------------------------------------------------------------------------------------
  // The Reel's voiceover, as MP3: ElevenLabs when ELEVENLABS_API_KEY is set, else OpenAI's speech API (OPENAI_API_KEY).
  // Captions say it is an AI-generated voice. null when neither is set or the service fails (the Reel goes out silent).
  async function speak(textIn){
    const el = (process.env.ELEVENLABS_API_KEY || '').trim(), oa = (process.env.OPENAI_API_KEY || '').trim();
    if (el) {
      const base = (process.env.ELEVENLABS_API_BASE || 'https://api.elevenlabs.io').replace(/\/+$/, '');
      const r = await fetch(base + '/v1/text-to-speech/' + encodeURIComponent(process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM') + '?output_format=mp3_44100_128', { method: 'POST', headers: { 'xi-api-key': el, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify({ text: textIn, model_id: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2' }), signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error('ElevenLabs HTTP ' + r.status + ': ' + (await r.text()).slice(0, 160));
      return Buffer.from(await r.arrayBuffer());
    }
    if (oa) {
      const base = (process.env.OPENAI_API_BASE || 'https://api.openai.com').replace(/\/+$/, '');
      const r = await fetch(base + '/v1/audio/speech', { method: 'POST', headers: { Authorization: 'Bearer ' + oa, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: process.env.OPENAI_TTS_MODEL || 'gpt-4o-mini-tts', voice: cfg.voice || 'coral', input: textIn, response_format: 'mp3',
          instructions: cfg.voiceStyle || 'Warm, friendly and clear, a British English speaker, natural pace, like telling a friend a useful tip.' }), signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error('OpenAI speech HTTP ' + r.status + ': ' + (await r.text()).slice(0, 160));
      return Buffer.from(await r.arrayBuffer());
    }
    return null;
  }
  // Length of an audio file in seconds, from ffmpeg's own report.
  function duration(file){ return new Promise(res => execFile(require('ffmpeg-static'), ['-i', file], { timeout: 30000 }, (e, so, se) => { const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(String(se)); res(m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0); })); }

  // ---- Writing ---------------------------------------------------------------------------------------
  const money = t => (String(t).match(/£\s?[0-9][0-9,]*(?:\.[0-9]+)?/g) || []).map(x => x.replace(/[\s,]/g, ''));
  const pcts = t => (String(t).match(/[0-9]+(?:\.[0-9]+)?\s?%/g) || []).map(x => x.replace(/\s/g, ''));
  function check(o, recent){
    const why = [], all = [];
    const p = o && o.post, r = o && o.reel;
    if (!p || !r || !Array.isArray(r.slides)) return ['the reply was not in the asked shape'];
    const len = (v, lo, hi, name) => { const s = String(v || '').trim(); if (s.length < lo || s.length > hi) why.push(name + ' must be ' + lo + '–' + hi + ' characters'); all.push(s); };
    len(p.kicker, 3, 22, 'post.kicker'); len(p.headline, 12, 64, 'post.headline'); len(p.sub, 12, 80, 'post.sub'); len(p.caption, 120, 900, 'post.caption');
    if (r.slides.length !== 4) why.push('the reel needs exactly 4 slides');
    r.slides.forEach((s, i) => len(s && s.text, 6, i === 0 ? 48 : 60, 'reel slide ' + (i + 1)));
    len(r.caption, 100, 900, 'reel.caption');
    len(r.voiceover, 120, 320, 'reel.voiceover');
    if (!String(p.caption || '').includes(cfg.domain)) why.push('post.caption must name ' + cfg.domain);
    if (!String(r.caption || '').includes(cfg.domain)) why.push('reel.caption must name ' + cfg.domain);
    if (/#/.test(String(p.caption) + String(r.caption))) why.push('no hashtags in the captions (they are added)');
    const text = all.join('\n');
    (cfg.banned || []).forEach(([re, w]) => { const m = re.exec(text); if (m) why.push(w + ' ("' + m[0] + '")'); });
    const okMoney = new Set(money(cfg.facts)); money(text).forEach(x => { if (!okMoney.has(x)) why.push('the figure ' + x + ' is not in the facts'); });
    const okPct = new Set(pcts(cfg.facts)); pcts(text).forEach(x => { if (!okPct.has(x)) why.push('the percentage ' + x + ' is not in the facts'); });
    const seen = new Set((recent || []).map(h => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()));
    [p.headline, r.slides[0] && r.slides[0].text].forEach(h => { if (h && seen.has(String(h).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())) why.push('"' + h + '" was used before'); });
    return why;
  }
  async function ask(prompt){
    const r = await cfg.ai.client.beta.messages.create(Object.assign({ model: cfg.ai.model, max_tokens: 8000, messages: [{ role: 'user', content: prompt }] }, cfg.ai.extra || {}));
    const t = (r.content || []).filter(x => x.type === 'text').map(x => x.text).join('');
    const m = /\{[\s\S]*\}/.exec(t); if (!m) throw new Error('no JSON in the reply');
    return JSON.parse(m[0]);
  }
  async function write(recent){
    const prompt = `You write one Instagram post and one short Reel a day for ${cfg.name} (${cfg.domain}). Audience: ${cfg.audience}.

FACTS (use nothing else; no other figures, prices, percentages, claims or company names):
${cfg.facts}

RULES: ${cfg.rules}
British English, plain and friendly, no hype. Write about one useful idea for the audience, a different angle from these recent headlines:
${(recent || []).slice(-40).map(h => '- ' + h).join('\n') || '- (none yet)'}

Reply with JSON only:
{"post":{"kicker":"2-3 words, e.g. MOVING IN?","headline":"12-64 characters, the big line","sub":"12-80 characters, one supporting line","caption":"40-110 words, a short opening line, the useful point, then a line with 👉 ${cfg.domain}; no hashtags"},
 "reel":{"slides":[{"text":"hook, 6-48 characters"},{"text":"point, up to 60 characters"},{"text":"point, up to 60 characters"},{"text":"closing line, up to 60 characters"}],"voiceover":"what a warm, natural voice says over the Reel: 28-45 words in plain spoken sentences, no emoji, saying the web address once as ${cfg.spoken || cfg.domain}","caption":"30-90 words ending with a line 👉 ${cfg.domain}; no hashtags"}}`;
    let o = await ask(prompt), why = check(o, recent);
    if (why.length) { o = await ask(prompt + '\n\nYour last reply was refused because: ' + why.join('; ') + '. Fix every point.'); why = check(o, recent); }
    if (why.length) throw new Error('refused: ' + why.slice(0, 4).join('; '));
    return o;
  }

  // Today's pair: { post: { media, caption, headline }, reel: { media, caption, headline } }.
  async function makeDaily(state, kinds){
    kinds = kinds || ['post', 'reel'];
    if (!cfg.ai) throw new Error('the AI is off (ANTHROPIC_API_KEY)');
    fs.mkdirSync(DIR, { recursive: true });
    const o = await write(state.madeHeadlines || []);
    const id = new Date().toISOString().slice(0, 10) + '-' + crypto.randomBytes(3).toString('hex');
    const pill = cfg.pills[Math.floor(Math.random() * cfg.pills.length)];
    if (kinds.includes('post')) await renderPost({ kicker: o.post.kicker, headline: o.post.headline, sub: o.post.sub, pill }, state, path.join(DIR, id + '.jpg'));
    let voiced = false;
    if (kinds.includes('reel')) {
      let voice = null; try { voice = await speak(o.reel.voiceover); } catch (e) { state.voiceError = e.message; }
      if (voice) state.voiceError = '';
      voiced = !!voice;
      await renderReel({ slides: o.reel.slides.map(s => ({ text: s.text, pill })), voice }, state, path.join(DIR, id + '.mp4'));
    }
    const tags = '\n\n' + cfg.hashtags;
    state.madeHeadlines = (state.madeHeadlines || []).concat(kinds.includes('post') ? [o.post.headline] : [], kinds.includes('reel') ? [o.reel.slides[0].text] : []).slice(-80);
    // made files older than 60 days are removed
    try { for (const f of fs.readdirSync(DIR)) { const p = path.join(DIR, f); if (Date.now() - fs.statSync(p).mtimeMs > 60 * 864e5) fs.rmSync(p, { recursive: true, force: true }); } } catch (e) {}
    return { post: { media: 'made/' + id + '.jpg', caption: o.post.caption.trim() + tags, headline: o.post.headline },
             reel: { media: 'made/' + id + '.mp4', caption: o.reel.caption.trim() + (voiced ? '\n\nVoiceover: AI-generated voice.' : '') + tags, headline: o.reel.slides[0].text, voiced, voiceError: state.voiceError || '' } };
  }
  return { makeDaily, renderPost, renderReel, check, speak, DIR };
}
module.exports = { create };
