'use strict';
// Which checklist item does each photo show? (the owner: "you should automatically move the photos in the right
// place", then "make a bot check this for everyone"). The server-side twin of the app's sortRoomPhotos(): small
// copies of a room's photos, 8 at a time, with the room's checklist; Claude names the item each one mainly shows (or
// General views) and how sure it is. planMoves() turns the sure answers into moves; applyMoves() makes them on a
// backup's rooms. Needs ANTHROPIC_API_KEY; without it nothing is checked.
const { small } = require('./orient-ai');

const MODEL = (process.env.ANTHROPIC_MODEL || '').trim() || 'claude-opus-5-5';
let client = null;
function ai(){
  if (client !== null) return client || null;
  const key = (process.env.ANTHROPIC_API_KEY || '').trim();
  if (!key) { client = false; return null; }
  const Anthropic = require('@anthropic-ai/sdk'); client = new Anthropic({ apiKey: key });
  return client;
}

const SYSTEM = [
  'You sort photographs taken for a residential property inventory into the checklist item each one shows.',
  'You are given one room, its checklist items, and numbered photos taken in that room.',
  'For each photo, choose the ONE checklist item it mainly shows, written exactly as in the list, or "General views" when it is a wide shot of the whole room or several things with no main subject.',
  'Confidence: "high" only when the main subject is unmistakable (e.g. clearly a floor, clearly a ceiling light, clearly a wardrobe); "medium" when it could reasonably be filed under another item too; "low" when unsure.',
  'Ignore the date and time stamp burned into the corner. Do not guess from the order of the photos.',
  'Reply with a single JSON object and nothing else: {"photos":[{"n":1,"item":"Flooring","confidence":"high"}]} with one entry per photo, in order.'
].join('\n');

// bufs: JPEG buffers (up to 8). Returns [{ item, confidence } | null] in the same order; throws on an API error.
async function itemsFor(roomName, labels, bufs){
  const c = ai(); if (!c) return bufs.map(() => null);
  const content = [{ type: 'text', text: 'Room: ' + String(roomName || 'Unknown').slice(0, 80) + '\nChecklist items:\n' + labels.map(l => '- ' + l).join('\n') + '\n- General views' }], idx = [];
  for (let n = 0; n < bufs.length; n++) {
    await new Promise(r => setImmediate(r));
    let s; try { s = small(bufs[n], 512); } catch (e) { continue; }
    idx.push(n); content.push({ type: 'text', text: 'Photo ' + idx.length + ':' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(s).toString('base64') } });
  }
  const res = bufs.map(() => null);
  if (!idx.length) return res;
  const r = await c.messages.create({ model: MODEL, max_tokens: 4000, system: SYSTEM, messages: [{ role: 'user', content }],
    ...(/^claude-(opus|sonnet|fable|haiku)-5/.test(MODEL) ? { output_config: { effort: 'low' } } : {}) });
  const text = (r.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  let out = null; try { out = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch (e) {}
  const ok = new Set(labels.concat(['General views']));
  for (const p of (out && Array.isArray(out.photos) ? out.photos : [])) {
    const n = idx[(parseInt(p && p.n, 10) || 0) - 1];
    if (n != null && ok.has(p.item)) res[n] = { item: p.item, confidence: ['high', 'medium', 'low'].includes(p.confidence) ? p.confidence : 'low' };
  }
  return res;
}

const active = room => (room.items || []).filter(i => !i.notApplicable);

// A room's photos not yet checked: [{ id, itemId ('_extra' for general views), label }].
function unchecked(room){
  const out = [];
  active(room).forEach(i => (i.photos || []).forEach(p => { if (p && p.id && !p.sortChecked) out.push({ id: p.id, itemId: i.id, label: i.label }); }));
  (room.extraPhotos || []).forEach(p => { if (p && p.id && !p.sortChecked) out.push({ id: p.id, itemId: '_extra', label: 'General views' }); });
  return out;
}

// Moves the AI is sure about, made on the room in place; marks every checked photo. Never empties the front door.
function applyMoves(room, answers){
  const moves = [];
  // An AI that wants to move a large share of a room is more likely confused than right: leave that room alone.
  const total = active(room).reduce((n, i) => n + (i.photos || []).length, 0) + (room.extraPhotos || []).length;
  const wants = answers.filter(a => a.confidence === 'high' && (() => { const from = active(room).find(i => (i.photos || []).some(p => p.id === a.id)); return from ? from.label !== a.item : a.item !== 'General views'; })()).length;
  if (wants > Math.max(3, Math.ceil(total * 0.3))) { answers.forEach(a => { for (const i of active(room)) { const p = (i.photos || []).find(x => x.id === a.id); if (p) p.sortChecked = true; } const e = (room.extraPhotos || []).find(x => x.id === a.id); if (e) e.sortChecked = true; }); return moves; }
  for (const { id, item, confidence } of answers) {
    let fromItem = null, list = null;
    for (const i of active(room)) if ((i.photos || []).some(p => p.id === id)) { fromItem = i; list = i.photos; }
    if (!list && (room.extraPhotos || []).some(p => p.id === id)) list = room.extraPhotos;
    if (!list) continue;
    const ph = list.find(p => p.id === id); if (ph) ph.sortChecked = true;
    if (confidence !== 'high') continue;
    const toItem = item === 'General views' ? null : active(room).find(i => i.label === item);
    if (!toItem && item !== 'General views') continue;
    if ((fromItem && toItem && fromItem.id === toItem.id) || (!fromItem && !toItem)) continue;
    if (fromItem && list.length === 1) continue;   // never leave an item of a finished report without a photo
    const at = list.findIndex(p => p.id === id), [photo] = list.splice(at, 1);
    if (photo.aiCheck && photo.aiCheck.condition) {   // that verdict described the old item
      photo.aiCheck = { status: 'ok', note: '' };
      if (fromItem && fromItem.aiObservation) { fromItem.condition = ''; fromItem.aiObservation = ''; }
    }
    if (toItem) (toItem.photos = toItem.photos || []).push(photo); else (room.extraPhotos = room.extraPhotos || []).push(photo);
    moves.push({ id, room: room.name, from: fromItem ? fromItem.label : 'General views', to: toItem ? toItem.label : 'General views' });
  }
  // A room whose item lost the photo its condition came from keeps the next AI verdict it has, if any.
  active(room).forEach(i => { if (!i.condition) { const p = (i.photos || []).find(x => x.aiCheck && x.aiCheck.condition); if (p) { i.condition = p.aiCheck.condition; i.aiObservation = p.aiCheck.observation || ''; } } });
  return moves;
}

module.exports = { itemsFor, unchecked, applyMoves, enabled: () => !!ai(), _setClient: c => { client = c; } };
