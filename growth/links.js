'use strict';
// Automatic internal links (step 3): when an article is shown, the first natural mention of another article's subject
// (or of one of the site's key pages, from growth.config.js linkTargets) in a paragraph or list item becomes a link to
// it. At most 3 added per page, never inside an existing link, heading, question or table, never to the page itself or
// to a page it already links to. Done when the page is shown, so new articles link into older ones straight away and
// nothing in the stored articles changes.
const LEAD = /^(how (to|do|does|much|long|often)|what (is|are|does|should)|when (to|do|should)|why|can (i|a|you)|do (i|you)|should (i|you)|is (a|an|it)|who (does|pays))\s+/;
const TAIL = /\s+(uk|explained|guide|meaning|example|template|cost|checklist|rules)$/;
function phrasesOf(kw){
  let p = String(kw || '').toLowerCase().replace(/[?!.]/g, '').trim(), out = new Set([p]);
  for (let i = 0; i < 3; i++) { p = p.replace(LEAD, '').replace(/^(do|doing|make|write|get|find|choose|carry out|complete|fill in)\s+/, '').replace(/^(a|an|the|my|your)\s+/, '').replace(TAIL, '').trim(); out.add(p); }
  return [...out].filter(x => x.split(' ').length >= 2 && x.length >= 8);
}
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// targets: [{ path, phrases: [...] }]
function linkify(html, self, targets, max){
  if (!html || !targets || !targets.length) return html;
  max = max == null ? 3 : max;
  const have = new Set([...String(html).matchAll(/<a\s[^>]*href="([^"#?]+)/g)].map(m => m[1]));
  const todo = targets.filter(t => t.path !== self && !have.has(t.path)).map(t => ({ path: t.path, res: t.phrases.slice().sort((a, b) => b.length - a.length).map(p => new RegExp('\\b(' + reEsc(p) + ')\\b', 'i')) }));
  if (!todo.length) return html;
  const parts = String(html).split(/(<[^>]+>)/), stack = []; let added = 0;
  const blocked = () => stack.some(t => /^(a|h1|h2|h3|h4|summary|th|button|script|style|code)$/.test(t));
  const inside = () => stack.some(t => t === 'p' || t === 'li' || t === 'td');
  for (let i = 0; i < parts.length && added < max; i++) {
    const s = parts[i];
    if (s.startsWith('<')) {
      const m = /^<(\/)?([a-z0-9]+)/i.exec(s); if (!m || /\/>$/.test(s)) continue;
      const tag = m[2].toLowerCase(); if (/^(br|img|hr|input|meta|link)$/.test(tag)) continue;
      if (m[1]) { const k = stack.lastIndexOf(tag); if (k >= 0) stack.splice(k); } else stack.push(tag);
      continue;
    }
    if (!s.trim() || blocked() || !inside()) continue;
    for (let j = 0; j < todo.length && added < max; j++) {
      const t = todo[j], re = t.res.find(r => r.test(parts[i])); if (!re) continue;
      const m = re.exec(parts[i]), before = parts[i].slice(0, m.index), after = parts[i].slice(m.index + m[1].length);
      parts.splice(i, 1, before, '<a href="' + t.path + '">', m[1], '</a>', after);
      todo.splice(j, 1); added++;
      i += 4; j = -1;   // carry on in the text after the new link, trying every target again
    }
  }
  return parts.join('');
}
module.exports = { linkify, phrasesOf };
