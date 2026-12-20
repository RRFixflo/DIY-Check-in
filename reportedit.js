'use strict';
// Edit a finished report even when its online backup is gone (the owner: "I should always be able to edit it").
//
// Editing normally rebuilds a report from its online backup; once that backup has been deleted (older than the
// retention window, or evicted), /admin/reports/:id/edit shows "This report can't be edited". This module sits
// IN FRONT of that route: when there is no backup but the report still has its stored room-by-room data
// (<id>.photos/data.json) and its full-size photos, it reconstructs an editable copy from them, writes it as a
// fresh draft backup, and hands it to the app's normal owner-edit flow (/app?ownerEdit=<key>). Finishing the edit
// then replaces the original in place, exactly as editing a backup-made report already does.
//
// Self-contained: it reads only reports.js's exported REPORTS_DIR / isOwner and the files on disk, and writes only
// a new draft under REPORTS_DIR/drafts. It never changes an existing report until the owner finishes the edit.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function mount(app){
  const reports = require('./reports');
  const REPORTS_DIR = reports.REPORTS_DIR;
  const isOwner = req => { try { return reports.isOwner(req); } catch (e) { return false; } };
  const DRAFTS = path.join(REPORTS_DIR, 'drafts');
  const photoDir = id => path.join(REPORTS_DIR, id + '.photos');
  const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };

  // Is this report already covered by an online backup? If anything plausibly matches, defer to reports.js so the
  // real backup (which also carries the signature) is used, and we never bypass it.
  function hasBackup(r){
    let keys = [];
    try { keys = fs.readdirSync(DRAFTS).filter(k => /^[a-f0-9]{32}$/.test(k)); } catch (e) { return false; }
    for (const k of keys){
      const s = readJson(path.join(DRAFTS, k, 'state.json'));
      if (!s) continue;
      if (s._serverReportId === r.id || s.submittedId === r.id || s.unpaidId === r.id) return true;
      if (r.photoKey && s.photoKey === r.photoKey) return true;
      if (r.ref && s.meta && s.meta.ref === r.ref) return true;
    }
    return false;
  }

  // Reconstruct an editable app state from the stored report (data.json numbers + <n>.jpg photos), write it as a
  // draft backup under REPORTS_DIR/drafts/<key>, and return the key. Returns null if there is nothing to rebuild.
  function rebuild(r){
    const dir = photoDir(r.id);
    const data = readJson(path.join(dir, 'data.json'));
    if (!data || !Array.isArray(data.rooms)) return null;
    const index = readJson(path.join(dir, 'index.json')) || {};
    const key = crypto.randomBytes(16).toString('hex');
    const pdir = path.join(DRAFTS, key, 'photos');
    fs.mkdirSync(pdir, { recursive: true });

    // A photo number -> a photo object { id, ts }, copying <n>.jpg into the draft as p<n>.jpg (each number once).
    const seen = new Map();
    const photoOf = n => {
      n = Number(n);
      if (!Number.isInteger(n) || n < 1) return null;
      if (seen.has(n)) return seen.get(n);
      const src = path.join(dir, n + '.jpg');
      if (!fs.existsSync(src)) { seen.set(n, null); return null; }
      const id = 'p' + n;
      try { fs.copyFileSync(src, path.join(pdir, id + '.jpg')); } catch (e) { seen.set(n, null); return null; }
      const o = { id, ts: (index[n] && index[n].ts) || '', aiCheck: null };
      seen.set(n, o);
      return o;
    };
    const photos = arr => (Array.isArray(arr) ? arr : []).map(photoOf).filter(Boolean);

    const state = {
      meta: {
        address: data.address || '', inspectionType: data.type || 'Check-In', inspectorName: data.inspectorName || '',
        signedBy: data.signedBy || '', moveInDateTime: '', date: data.date || '', createdAt: data.createdAt || '',
        country: data.country || '', bedrooms: data.bedrooms, bathrooms: data.bathrooms, furnishing: data.furnishing,
        managingAgent: data.managingAgent || '', ref: data.ref || r.ref || '', copyEmail: ''
      },
      rooms: (data.rooms || []).map(rm => ({
        name: rm.name || 'Room', type: rm.type || 'other', notes: rm.notes || '',
        condition: (rm.condition && typeof rm.condition === 'object') ? rm.condition : { cleanliness: '', hasDamage: false, damageNotes: '' },
        extraPhotos: photos(rm.extra),
        items: (rm.items || []).map(it => ({
          label: it.label || '', custom: !!it.custom, mandatory: !!it.mandatory, notApplicable: !!it.notApplicable,
          naReason: it.naReason || '', condition: it.condition || '', conditionNote: it.conditionNote || '',
          desc: it.desc || '', defects: Array.isArray(it.defects) ? it.defects : [], clean: it.clean || '',
          working: it.working || '', qty: it.qty || '', photos: photos(it.photos)
        }))
      })),
      property: {
        exterior: { photos: photos(data.exterior) },
        cleaning: { photos: photos(data.cleaning) },
        keys: (data.keys || []).map(k => ({ desc: k.desc || '', action: k.action || 'Released to tenant', photos: photos(k.photos) })),
        meters: Object.fromEntries(Object.entries(data.meters || {}).map(([k, v]) => [k, {
          na: !!v.na, reading: v.reading || '', serial: v.serial || '', location: v.location || '', photos: photos(v.photos)
        }]))
      },
      signatureDataUrl: null,            // the signature is only in the finished PDF, not the data — re-signed on finishing
      declarationAccepted: true,
      finalizedAt: data.finalizedAt || r.finalizedAt || new Date().toISOString(),
      photoKey: r.photoKey || '',
      // Links the finished edit back to this exact report, so storeReport replaces it in place rather than duplicating.
      _serverReportId: r.id,
      _rebuiltForEdit: true,
      _savedAt: new Date().toISOString()
    };
    if (data.basedOn) state.earlier = { id: data.basedOn.id, ref: data.basedOn.ref || '', type: data.basedOn.type || '' };

    fs.writeFileSync(path.join(DRAFTS, key, 'state.json'), JSON.stringify(state));
    return key;
  }

  // In front of reports.js's edit route: only act in the one case it can't — no backup, but stored data exists.
  app.get('/admin/reports/:id/edit', (req, res, next) => {
    if (!isOwner(req)) return next();
    const id = String(req.params.id || '');
    if (!ID_RE.test(id)) return next();
    const r = readJson(path.join(REPORTS_DIR, id + '.json'));
    if (!r) return next();                                                   // unknown → reports.js answers
    if (hasBackup(r)) return next();                                         // real backup → reports.js uses it
    if (!fs.existsSync(path.join(photoDir(id), 'data.json'))) return next(); // PDF-only → reports.js shows "can't edit"
    let key = null;
    try { key = rebuild(r); } catch (e) { console.error('report rebuild-for-edit failed: ' + id + ' — ' + e.message); }
    if (!key) return next();
    console.log('report rebuilt for editing (backup gone): ' + id + ' (' + (r.address || '') + ') → draft ' + key);
    res.redirect(302, '/app?ownerEdit=' + key);
  });
}

module.exports = { mount };
