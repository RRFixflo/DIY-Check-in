'use strict';
// Small helpers shared by the growth engine's parts. No site-specific code here: the same growth/ folder runs in every
// project (DIY Inventory, Local Estate Agents…), each giving its own settings in growth.config.js.
const fs = require('fs');
const path = require('path');

const readJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const writeJ = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const textOf = h => String(h || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
const slugify = s => String(s || '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');
const STOP = new Set('a an and the of for to in on at with your you i my me is are be do does how what when why which who can should need it its this that or if from by as vs uk'.split(' '));
const words = s => String(s || '').toLowerCase().replace(/[^a-z0-9£ ]/g, ' ').split(/\s+/).filter(w => w && !STOP.has(w));
const stem = w => w.replace(/(ies)$/, 'y').replace(/(es|s)$/, '');
const terms = s => new Set(words(s).map(stem));
const overlap = (a, b) => { const A = terms(a), B = terms(b); if (!A.size || !B.size) return 0; let n = 0; A.forEach(x => { if (B.has(x)) n++; }); return n / Math.min(A.size, B.size); };
const jaccard = (a, b) => { const A = terms(a), B = terms(b); if (!A.size || !B.size) return 0; let n = 0; A.forEach(x => { if (B.has(x)) n++; }); return n / (A.size + B.size - n); };
const shingles = t => { const w = textOf(t).toLowerCase().replace(/[^a-z0-9£ ]/g, ' ').split(/\s+/).filter(Boolean), s = new Set(); for (let i = 0; i + 5 <= w.length; i++) s.add(w.slice(i, i + 5).join(' ')); return s; };
const londonHour = () => Number(new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Europe/London' }));
const londonDay = (t = Date.now()) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });   // YYYY-MM-DD
const daysAgo = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const fmt = t => t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' }) : '—';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const id = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function json(text){
  const s = String(text || ''), a = s.search(/[[{]/); if (a < 0) return null;
  const close = s[a] === '{' ? '}' : ']', b = s.lastIndexOf(close); if (b < a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
}
const hostOf = u => { try { return new URL(u).host.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; } };

module.exports = { readJ, writeJ, esc, textOf, slugify, words, terms, overlap, jaccard, shingles, londonHour, londonDay, daysAgo, fmt, sleep, id, json, hostOf };
