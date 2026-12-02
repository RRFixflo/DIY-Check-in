'use strict';
// An email-sized copy of a report PDF (the owner: "when a report is finished, also email them the report in PDF").
// Emails carry the PDF itself up to MAX_ATTACH; a bigger report (many photos: 48 MB was seen) used to get only a link.
// This makes a lighter copy for the email by re-saving the photos inside the PDF smaller (jpeg-js, no native modules):
// same pages, same text, same links to the full-size photos, just lighter pictures. Kept beside the report as
// <id>.email.pdf and remade when the report changes. Returns null when even the lightest copy is too big.
const fs = require('fs');

function shrinkJpeg(bytes, maxDim, quality){
  const jpeg = require('jpeg-js');
  const img = jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 512, formatAsRGBA: true });
  const { width: w, height: h } = img;
  const k = Math.min(1, maxDim / Math.max(w, h));
  const W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
  let data = img.data;
  if (k < 1) {   // box filter: each new pixel is the average of the block it covers
    const out = new Uint8Array(W * H * 4), sx = w / W, sy = h / H;
    for (let y = 0; y < H; y++) {
      const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
      for (let x = 0; x < W; x++) {
        const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
        let r = 0, g = 0, b = 0, n = 0;
        for (let yy = y0; yy < y1 && yy < h; yy++) for (let xx = x0; xx < x1 && xx < w; xx++) { const i = (yy * w + xx) * 4; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
        const o = (y * W + x) * 4; out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
      }
    }
    data = out;
  }
  return { bytes: Buffer.from(jpeg.encode({ data, width: W, height: H }, quality).data), W, H };
}

async function lighter(buf, maxDim, quality){
  const { PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFArray } = require('pdf-lib');
  const doc = await PDFDocument.load(buf, { updateMetadata: false });
  const ctx = doc.context;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (d.get(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    let f = d.get(PDFName.of('Filter'));
    if (f instanceof PDFArray) f = f.size() === 1 ? f.get(0) : null;
    if (f !== PDFName.of('DCTDecode')) continue;
    try {
      const s = shrinkJpeg(obj.contents, maxDim, quality);
      if (s.bytes.length >= obj.contents.length) continue;
      const nd = d.clone(ctx);
      nd.set(PDFName.of('Width'), PDFNumber.of(s.W));
      nd.set(PDFName.of('Height'), PDFNumber.of(s.H));
      nd.set(PDFName.of('Length'), PDFNumber.of(s.bytes.length));
      nd.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
      nd.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
      nd.delete(PDFName.of('DecodeParms'));
      ctx.assign(ref, PDFRawStream.of(nd, s.bytes));
    } catch (e) { /* a picture jpeg-js can't read stays as it is */ }
  }
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

// file: the report's PDF; cache: where the email copy is kept; limit: the most an email can carry.
async function emailable(file, cache, limit){
  const st = fs.statSync(file);
  if (st.size <= limit) return fs.readFileSync(file);
  try { const c = fs.statSync(cache); if (c.mtimeMs >= st.mtimeMs && c.size <= limit) return fs.readFileSync(cache); } catch (e) {}
  const buf = fs.readFileSync(file);
  for (const [dim, q] of [[1100, 62], [800, 52], [600, 45]]) {
    const out = await lighter(buf, dim, q);
    console.log('email copy of ' + require('path').basename(file) + ': ' + Math.round(buf.length / 1048576) + ' MB → ' + Math.round(out.length / 1048576) + ' MB (' + dim + ' px)');
    if (out.length <= limit) { try { fs.writeFileSync(cache, out); } catch (e) {} return out; }
  }
  return null;
}

module.exports = { emailable, _lighter: lighter };
