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

  // Find the online backup that produced a given stored report (by server-report id, photo key, or reference),
  // returning its { dir, state } or null. Used to rebuild a COPY from the backup of the report it was copied from.
  function backupStateFor(meta){
    if (!meta) return null;
    let keys = [];
    try { keys = fs.readdirSync(DRAFTS).filter(k => /^[a-f0-9]{32}$/.test(k)); } catch (e) { return null; }
    for (const k of keys){
      const s = readJson(path.join(DRAFTS, k, 'state.json'));
      if (!s) continue;
      const match = s._serverReportId === meta.id || s.submittedId === meta.id || s.unpaidId === meta.id
        || (meta.photoKey && s.photoKey === meta.photoKey)
        || (meta.ref && s.meta && s.meta.ref === meta.ref);
      if (match) return { dir: path.join(DRAFTS, k, 'photos'), state: s };
    }
    return null;
  }

  // A copy (made on /admin → "Make a copy as another type") has its own photos + index.json but no data.json and no
  // backup of its own: copyAs() builds it from the ORIGINAL report's backup and stores it directly. To edit the copy
  // we reproduce exactly that: clone the original's backup state, re-apply the copy's type / reference / photo key
  // (as copyAs does), copy the backup's photos into a fresh draft, and hand it to the owner-edit flow. The original's
  // signature rides along in the backup state, so — unlike a data.json rebuild — a copy keeps its signature.
  function rebuildFromCopy(r){
    if (!r.copiedFrom || !ID_RE.test(String(r.copiedFrom))) return null;
    const orig = readJson(path.join(REPORTS_DIR, r.copiedFrom + '.json'));
    const src = backupStateFor(orig);                     // the backup the copy was built from
    if (!src) return null;
    const s = JSON.parse(JSON.stringify(src.state));
    // Drop the source's server-only bookkeeping, mirroring copyAs(), so this becomes a clean editable draft.
    Object.keys(s).forEach(k => { if (k[0] === '_') delete s[k]; });
    ['submittedId', 'unpaidId', 'sentAt', 'editOf', 'editedAt', 'pendingReplace', 'photosUploaded', 'dataUploaded', 'cloudSent'].forEach(k => delete s[k]);
    s.meta = Object.assign({}, s.meta, { inspectionType: r.inspectionType || (s.meta && s.meta.inspectionType) || 'Check-In', ref: r.ref || (s.meta && s.meta.ref) || '', copyEmail: '' });
    if ((r.inspectionType || '') === 'Check-In') s.earlier = null;   // a check-in isn't compared with an earlier report
    s.photoKey = r.photoKey || s.photoKey || '';
    s.finalizedAt = r.finalizedAt || s.finalizedAt || new Date().toISOString();
    s.declarationAccepted = true;
    s._serverReportId = r.id;        // links the finished edit back to this copy, so storeReport replaces it in place
    s._rebuiltForEdit = true;
    s._savedAt = new Date().toISOString();

    const key = crypto.randomBytes(16).toString('hex');
    const pdir = path.join(DRAFTS, key, 'photos');
    fs.mkdirSync(pdir, { recursive: true });
    try { for (const f of fs.readdirSync(src.dir)) fs.copyFileSync(path.join(src.dir, f), path.join(pdir, f)); }
    catch (e) { return null; }
    fs.writeFileSync(path.join(DRAFTS, key, 'state.json'), JSON.stringify(s));
    return key;
  }

  // In front of reports.js's edit route: only act in the cases it can't — no backup, but the report is rebuildable.
  app.get('/admin/reports/:id/edit', (req, res, next) => {
    if (!isOwner(req)) return next();
    const id = String(req.params.id || '');
    if (!ID_RE.test(id)) return next();
    const r = readJson(path.join(REPORTS_DIR, id + '.json'));
    if (!r) return next();                                                   // unknown → reports.js answers
    if (hasBackup(r)) return next();                                         // real backup → reports.js uses it
    const hasData = fs.existsSync(path.join(photoDir(id), 'data.json'));
    if (!hasData && !r.copiedFrom) return next();                            // PDF-only, nothing to rebuild from
    let key = null;
    try { key = hasData ? rebuild(r) : rebuildFromCopy(r); }
    catch (e) { console.error('report rebuild-for-edit failed: ' + id + ' — ' + e.message); }
    if (!key) return next();
    console.log('report rebuilt for editing (backup gone): ' + id + ' (' + (r.address || '') + ') → draft ' + key);
    res.redirect(302, '/app?ownerEdit=' + key);
  });
}

module.exports = { mount };
