'use strict';
// What a report in progress still needs, read from its online backup: the same rules as the app's whatsLeft()
// (public/index.html), in plain words, each with where it is in the app ("go"), so /admin can show it and a
// reminder email can link straight to it (/continue/<key>?go=<go> → /app?resume=<key>&go=<go> → goLeft()).
// go is "<roomId>.<anchor>" for the rooms screen, "details" for Keys & meters, "review.<anchor>" for Review & sign.
const MIN_PHOTOS = 8;
const GO_RE = /^(review|details|[\w-]{1,40})(\.[\w-]{1,80})?$/;

function leftItems(s){
  const out = [], P = (s && s.property) || {}, rooms = (s && s.rooms) || [];
  try {
    if (!((P.exterior || {}).photos || []).length) out.push({ room: 'Outside', t: 'Photograph the front of the property', go: ((rooms[0] || {}).id || '') + '.exteriorCard' });
    rooms.forEach(r => {
      const items = (r.items || []).filter(i => !i.notApplicable);
      items.forEach(i => {
        if (!(i.photos || []).length) out.push({ room: r.name, t: 'Photograph the ' + i.label + (i.mandatory ? '' : ' (or tap “Not in this property”)'), go: r.id + '.item-' + i.id });
        else if (!i.condition) out.push({ room: r.name, t: 'Choose the condition of the ' + i.label, go: r.id + '.item-' + i.id });
      });
      const total = items.reduce((n, i) => n + (i.photos || []).length, 0) + (r.extraPhotos || []).length;
      const short = Math.max(items.length, MIN_PHOTOS) - total, noPhoto = items.filter(i => !(i.photos || []).length).length;
      if (short > noPhoto) out.push({ room: r.name, t: 'Take ' + (short - noPhoto) + ' more photo' + (short - noPhoto === 1 ? '' : 's') + ' of the room (general views)', go: r.id + '.extra-' + r.id });
      const c = r.condition || {};
      if (!c.cleanliness) out.push({ room: r.name, t: 'Choose how clean the room is', go: r.id + '.cond-' + r.id });
      else if (c.hasDamage && !String(c.damageNotes || '').trim()) out.push({ room: r.name, t: 'Describe the damage in the room', go: r.id + '.cond-' + r.id });
    });
    if (!s.declarationAccepted) out.push({ room: 'Review & sign', t: 'Confirm the declaration', go: 'review.declarationCheck' });
    if (!s.signatureDataUrl) out.push({ room: 'Review & sign', t: 'Sign with your finger', go: 'review.sigCanvas' });
  } catch (e) {}
  return out;
}
const validGo = g => GO_RE.test(String(g || ''));
module.exports = { leftItems, validGo };
