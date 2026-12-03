'use strict';
// Writes one article for the calendar and checks it in code before it can go live. The site's settings give the facts
// the writer may use (and no others), the voice, the pages it may link to, and its own rules (banned words, which £ and
// % figures are allowed). A draft that fails is sent back once with the reasons; a second failure is not published.
const U = require('./util');
const { ask } = require('./ai');

const ALLOWED = new Set(['p', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'details', 'summary', 'br']);

// Figures the facts themselves contain are always allowed (they're true by definition); cfg.rules.money adds unit prices
// whose multiples are allowed too (12 reports × £29.99).
function figureCheck(cfg, all){
  const why = [], R = cfg.rules || {}, facts = cfg.site.facts || '';
  const factMoney = new Set([...facts.matchAll(/£\s?([0-9][0-9,]*(?:\.[0-9]{1,2})?)/g)].map(m => Number(m[1].replace(/,/g, ''))));
  const factPct = new Set([...facts.matchAll(/([0-9]+(?:\.[0-9]+)?)\s?(?:%|per ?cent)/gi)].map(m => Number(m[1])));
  const unit = (R.money || []);
  const moneyOk = v => factMoney.has(v) || unit.some(p => { const n = v / p; return Math.abs(n - Math.round(n)) < 0.005 && Math.round(n) >= 1 && Math.round(n) <= 500; });
  for (const m of all.matchAll(/£\s?([0-9][0-9,]*(?:\.[0-9]{1,2})?)(k|m)?\b/gi)) { const v = Number(m[1].replace(/,/g, '')) * (m[2] ? (/k/i.test(m[2]) ? 1e3 : 1e6) : 1); if (!moneyOk(v)) why.push('£' + m[1] + (m[2] || '') + ' is not a figure from the facts'); }
  for (const m of all.matchAll(/([0-9]+(?:\.[0-9]+)?)\s?(%|per ?cent)/gi)) if (!factPct.has(Number(m[1])) && !(R.pct || []).includes(Number(m[1]))) why.push(m[0] + ' is not a figure from the facts');
  return why;
}

function check(cfg, o, ctx){
  const why = [], R = cfg.rules || {};
  if (!o || typeof o !== 'object') return ['the answer was not JSON'];
  const title = String(o.title || '').trim(), desc = String(o.desc || '').trim(), body = String(o.body || '').trim();
  if (title.length < 30 || title.length > 70) why.push('title must be 30–70 characters (was ' + title.length + ')');
  if (desc.length < 110 || desc.length > 165) why.push('description must be 110–165 characters (was ' + desc.length + ')');
  for (const m of body.matchAll(/<\/?([a-z0-9]+)([^>]*)>/gi)) {
    const tag = m[1].toLowerCase(), attrs = m[2].trim().replace(/\/$/, '').trim();
    if (!ALLOWED.has(tag)) { why.push('tag <' + tag + '> is not allowed'); continue; }
    if (attrs && !(tag === 'a' && /^href="[^"]+"$/.test(attrs))) why.push('attributes are only allowed as href on <a> (found <' + tag + ' ' + attrs.slice(0, 40) + '>)');
  }
  const links = [...body.matchAll(/<a href="([^"]+)"/g)].map(m => m[1]), known = new Set(ctx.paths);
  links.forEach(h => { if (!known.has(h.split('#')[0])) why.push('link ' + h + ' is not a page on the site'); });
  if (links.length < 3) why.push('needs at least 3 links to pages on the site');
  if ((R.mustLink || []).length && !links.some(h => R.mustLink.some(p => h === p || h.startsWith(p + '#') || h.startsWith(p + '?')))) why.push('must link to one of ' + R.mustLink.join(', '));
  const n = U.textOf(body).split(' ').length, [lo, hi] = R.words || [700, 1800];
  if (n < lo || n > hi) why.push('body must be ' + lo + '–' + hi + ' words (was ' + n + ')');
  if (!/<h2>Questions<\/h2>/.test(body)) why.push('must end with <h2>Questions</h2>');
  const qs = (body.split('<h2>Questions</h2>')[1] || '').match(/<details><summary>[^<]+<\/summary><p>[\s\S]*?<\/p><\/details>/g) || [];
  if (qs.length < 3) why.push('needs at least 3 questions as <details><summary>…</summary><p>…</p></details>');
  const all = title + ' ' + desc + ' ' + U.textOf(body);
  (R.banned || []).forEach(([re, w]) => { const m = re.exec(all); if (m) why.push(w + ' ("' + m[0] + '")'); });
  why.push(...figureCheck(cfg, all));
  const mine = U.shingles(body);
  if (mine.size) for (const g of ctx.guides) {
    const theirs = U.shingles(g.body || ''); let k = 0; mine.forEach(x => { if (theirs.has(x)) k++; });
    if (k / mine.size > 0.15) why.push('shares ' + Math.round(100 * k / mine.size) + '% of its phrases with “' + g.title + '”');
  }
  return [...new Set(why)].slice(0, 25);
}

function linkChoices(cfg, entry, ctx){
  const want = (cfg.rules.mustLink || []).concat(cfg.site.keyPages || []);
  const scored = ctx.pages.filter(p => p.title).map(p => ({ p, s: U.overlap(entry.keyword + ' ' + entry.title, p.title) })).sort((a, b) => b.s - a.s).slice(0, 30).map(x => x.p.path);
  return [...new Set(want.concat(scored))].filter(p => ctx.paths.includes(p.split('#')[0])).slice(0, 45);
}

async function write(cfg, ai, entry, ctx, feedback){
  const S = cfg.site, today = new Date();
  const system = `You write practical articles for ${S.name} (${S.host}). ${S.audience}
Write in plain British English, warm and direct, short paragraphs, specific and useful; never salesy filler. Today is ${today.toISOString().slice(0, 10)}.

Facts you may use about the site and its service (use no other facts about it, and invent no statistics, studies, quotes, prices, laws or company names):
${S.facts}

Rules:
- Output only a JSON object: {"title": "...", "desc": "...", "body": "..."}.
- title: 30–70 characters, written for the search below; desc: 110–165 characters.
- body: HTML using only p, h2, h3, ul, ol, li, strong, em, a, table/thead/tbody/tr/th/td, details, summary. No attributes except href on a. No h1, images, classes or styles.
- ${(cfg.rules.words || [700, 1800]).map(String).join('–')} words (aim for the middle). Open with a short paragraph that answers the search straight away. Use h2 sections; a checklist or table where it helps.
- Link to 3–8 of these pages with relative links, exact paths only: ${linkChoices(cfg, entry, ctx).join(', ')}.
${(cfg.rules.mustLink || []).length ? '- Link to one of ' + cfg.rules.mustLink.join(' or ') + ' at least once, where it genuinely helps the reader.\n' : ''}- £ figures and percentages: only ones that appear in the facts above${(cfg.rules.money || []).length ? ', or a count times one of these prices: ' + cfg.rules.money.map(p => '£' + p).join(', ') : ''}.
${(S.writerRules || []).map(r => '- ' + r).join('\n')}
- If you mention law, say it is general information as at ${today.toLocaleString('en-GB', { month: 'long', year: 'numeric' })}, not legal advice, and keep to well-established rules.
- End with <h2>Questions</h2> and 3–5 questions, each exactly <details><summary>Question?</summary><p>Answer.</p></details>.
- Say something different from the site's existing articles: ${ctx.guides.slice(-60).map(g => g.title).join('; ')}.`;
  const user = `Search to write for: ${entry.keyword}\nWorking title: ${entry.title}\nBrief: ${entry.brief || '—'}\nURL will be /guides/${entry.slug}` + (feedback ? '\n\nYour previous draft was rejected for these reasons; fix every one:\n- ' + feedback.join('\n- ') : '');
  return (await ask(ai, { system, user, effort: 'medium', maxTokens: 16000 })).json;
}

async function writeChecked(cfg, ai, entry, ctx, log){
  let out = await write(cfg, ai, entry, ctx), why = check(cfg, out, ctx);
  if (why.length) { log(entry.slug + ': first draft sent back — ' + why.slice(0, 4).join('; ')); out = await write(cfg, ai, entry, ctx, why); why = check(cfg, out, ctx); }
  return { out, why };
}
module.exports = { writeChecked, check, ALLOWED, figureCheck };
