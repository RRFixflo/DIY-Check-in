'use strict';
// Daily Instagram Stories (Dec 2026; the owner: "I want stories posted everyday for all projects").
// The same file is copied into every project (DIY Inventory, Local Estate Agents, Rentwick, Residential Realtors);
// change it in one and copy it to the others. Each project's poster calls it once a day:
//   frame(src, out)  turns a feed picture (a file or a Buffer, any size) into a 1080×1920 Story picture: the picture whole in the middle,
//                    over a blurred, darkened copy of itself filling the screen (nothing cropped, no text added); without `out` it returns the JPEG
//   publish({ base, uid, tok, imageUrl })  posts it as a Story through Instagram's official API (media_type STORIES)
//   pick(items)      the newest picture post in a poster's list (posted first, then queued), or null
const W = 1080, H = 1920;

async function frame(src, out){
  const sharp = require('sharp');
  const img = sharp(src).rotate();
  const meta = await img.metadata();
  const bg = await sharp(src).rotate().resize(W, H, { fit: 'cover' }).blur(40).modulate({ brightness: 0.55 }).toBuffer();
  const maxW = W - 96, maxH = H - 420;                       // keep clear of Instagram's own top and bottom bars
  const scale = Math.min(maxW / (meta.width || maxW), maxH / (meta.height || maxH));
  const w = Math.round((meta.width || maxW) * scale), h = Math.round((meta.height || maxH) * scale);
  const pic = await sharp(src).rotate().resize(w, h).toBuffer();
  const r = 28, mask = Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${r}" ry="${r}" fill="#fff"/></svg>`);
  const rounded = await sharp(pic).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  const shadow = await sharp({ create: { width: w + 60, height: h + 60, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: Buffer.from(`<svg width="${w + 60}" height="${h + 60}"><rect x="30" y="38" width="${w}" height="${h}" rx="${r}" fill="#000" fill-opacity=".45"/></svg>`) }])
    .blur(14).png().toBuffer();
  const left = Math.round((W - w) / 2), top = Math.round((H - h) / 2);
  const done = sharp(bg).composite([{ input: shadow, left: left - 30, top: top - 30 }, { input: rounded, left, top }]).jpeg({ quality: 90, mozjpeg: true });
  if (!out) return done.toBuffer();                         // no file given: the JPEG itself
  await done.toFile(out);
  return out;
}

async function call(url, body){
  const r = await fetch(url, body ? { method: 'POST', body: new URLSearchParams(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
  return j;
}

// base: 'https://graph.facebook.com/v21.0' (Facebook-login token) or 'https://graph.instagram.com/v21.0' (IGAA… token)
async function publish({ base, uid, tok, imageUrl }){
  const B = String(base).replace(/\/+$/, '');
  const c = await call(B + '/' + encodeURIComponent(uid) + '/media', { media_type: 'STORIES', image_url: imageUrl, access_token: tok });
  for (let i = 0; i < 30; i++) {
    const s = await call(B + '/' + c.id + '?fields=status_code&access_token=' + encodeURIComponent(tok));
    if (s.status_code === 'FINISHED') break;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error('Instagram could not process the Story picture');
    await new Promise(r => setTimeout(r, 3000));
  }
  const p = await call(B + '/' + encodeURIComponent(uid) + '/media_publish', { creation_id: c.id, access_token: tok });
  return { id: p.id };
}

const isPic = f => /\.(jpe?g|png)$/i.test(String(f || ''));
function pick(items){
  const list = (items || []).filter(x => x && isPic((x.media || [])[0] || x.media || x.file));
  const ts = x => Date.parse(x.postedAt || x.at || 0) || 0;
  const posted = list.filter(x => x.status === 'posted').sort((a, b) => ts(b) - ts(a));
  const queued = list.filter(x => x.status === 'queued').sort((a, b) => ts(b) - ts(a));
  return posted[0] || queued[0] || null;
}

module.exports = { frame, publish, pick, W, H };
