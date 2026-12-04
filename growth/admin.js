'use strict';
// The /admin/growth page: one place for the whole engine. Plain HTML (no build step), its own small stylesheet scoped
// to .gw so it sits inside any site's admin layout; every action is a POST form (owner + same-origin).
const U = require('./util');
const esc = U.esc;

const CSS = `.gw{max-width:1100px;margin:0 auto;font-size:15px;color:#0f172a}.gw *{box-sizing:border-box}
.gw nav.gn{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 18px}.gw nav.gn a{padding:7px 12px;border-radius:999px;background:#eef2f7;color:#0f172a;text-decoration:none;font-size:13.5px;font-weight:600}
.gw section{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:18px;margin:0 0 18px;overflow-wrap:anywhere}
.gw h2{margin:0 0 6px;font-size:20px}.gw h3{margin:16px 0 6px;font-size:16px}.gw .sub{color:#475569;font-size:13.5px;line-height:1.5}
.gw .chips{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}.gw .chip{padding:4px 10px;border-radius:999px;font-size:12.5px;font-weight:600;background:#eef2f7;color:#334155}.gw .chip.on{background:#dcfce7;color:#14532d}.gw .chip.offc{background:#fee2e2;color:#7f1d1d}
.gw table{width:100%;border-collapse:collapse;table-layout:fixed}.gw th,.gw td{text-align:left;padding:8px 6px;border-bottom:1px solid #eef2f7;vertical-align:top;font-size:14px;overflow-wrap:anywhere}.gw th{font-size:12px;color:#64748b;font-weight:600}
.gw button,.gw .b{display:inline-block;padding:7px 12px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font:600 13px/1.2 inherit;cursor:pointer;text-decoration:none;margin:2px 4px 2px 0}
.gw button.p,.gw .b.p{background:#0f172a;border-color:#0f172a;color:#fff}.gw form{display:inline}
.gw input,.gw select,.gw textarea{font:inherit;font-size:14px;padding:7px 9px;border:1px solid #cbd5e1;border-radius:9px;max-width:100%}
.gw .st{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:700;background:#eef2f7}.gw .st.published,.gw .st.yes{background:#dcfce7;color:#14532d}.gw .st.failed,.gw .st.no{background:#fee2e2;color:#7f1d1d}.gw .st.writing{background:#fef3c7;color:#78350f}.gw .st.skipped{background:#f1f5f9;color:#64748b}
.gw .flash{padding:10px 14px;border-radius:12px;background:#ecfeff;border:1px solid #a5f3fc;margin:0 0 14px}
.gw details{border:1px solid #e2e8f0;border-radius:12px;padding:10px 12px;margin:8px 0}.gw summary{cursor:pointer;font-weight:600}
.gw textarea{width:100%;min-height:110px}.gw .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.gw .big{font-size:30px;font-weight:800}.gw .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
.gw .card{border:1px solid #e2e8f0;border-radius:12px;padding:12px}
@media(max-width:760px){.gw table.rsp thead{display:none}.gw table.rsp tr{display:block;border-bottom:1px solid #e2e8f0;padding:8px 0}.gw table.rsp td{display:block;border:0;padding:3px 0}}`;

const COPY = `<script>document.addEventListener('click',function(e){var b=e.target.closest('[data-copy]');if(!b)return;var t=document.getElementById(b.getAttribute('data-copy'));if(!t)return;var v=t.value||t.textContent;(navigator.clipboard?navigator.clipboard.writeText(v):Promise.reject()).then(function(){b.textContent='✓ Copied'},function(){t.select&&t.select();document.execCommand('copy');b.textContent='✓ Copied'})});</script>`;

function page(o){
  const { cfg, req, indexing, state, settings, calendar, guides, keywords, refresh, visibility, outreach, social, titles, gsc, ai, busy, base } = o, S = cfg.site;
  const job = n => { const j = (state.jobs || {})[n]; return j ? 'last run ' + U.fmt(j.at) + (j.error ? ' · <b>failed:</b> ' + esc(j.error) : '') : 'not run yet'; };
  const run = (n, label, dis) => `<form method="post" action="/admin/growth/run"><input type="hidden" name="job" value="${n}"><button class="p"${dis ? ' disabled title="' + esc(dis) + '"' : ''}>${label}</button></form>`;
  const catName = k => (cfg.cats.find(c => c[0] === k) || [, k])[1];
  const m = req.query && req.query.m ? `<div class="flash">${esc(String(req.query.m).slice(0, 300))}</div>` : '';

  /* calendar */
  const cal = calendar.slice().sort((a, b) => (a.status === 'published') - (b.status === 'published') || String(a.date).localeCompare(String(b.date)));
  const up = cal.filter(e => e.status !== 'published'), done = cal.filter(e => e.status === 'published').reverse().slice(0, 40);
  const g = slug => guides.find(x => x.slug === slug);
  const act = (e, d, l, extra) => `<form method="post" action="/admin/growth/cal/${esc(e.id)}"><input type="hidden" name="do" value="${d}">${extra || ''}<button>${l}</button></form>`;
  const calRow = e => `<tr><td>${esc(e.date || '')}</td><td><b>${esc(e.title)}</b><div class="sub">Search: “${esc(e.keyword)}” · ${esc(catName(e.cat))}${e.brief ? '<br>' + esc(e.brief) : ''}${e.why ? '<br><b>Not published:</b> ' + esc(e.why) : ''}</div></td>
    <td><span class="st ${esc(e.status)}">${esc(e.status)}</span></td><td>${e.status === 'published' ? `<a class="b" href="/guides/${esc(e.slug)}" target="_blank" rel="noopener">View</a>${g(e.slug) && g(e.slug).hidden ? act(e, 'show', 'Put back') : act(e, 'hide', 'Take down')}`
      : e.status === 'skipped' ? act(e, 'restore', 'Restore') + act(e, 'delete', 'Delete')
      : (ai ? act(e, 'write', 'Write it now') : '') + act(e, 'skip', 'Skip') + (e.status === 'failed' ? act(e, 'restore', 'Try again on its date') : '') + act(e, 'date', 'Move', `<input type="date" name="date" value="${esc(e.date)}" style="width:150px"> `)}</td></tr>`;

  /* keywords */
  const kws = keywords ? keywords.items.filter(k => !k.used && !k.covered).slice(0, 50) : [], covered = keywords ? keywords.items.filter(k => !k.used && k.covered).slice(0, 80) : [];
  const kwRow = k => `<tr><td><b>${esc(k.kw)}</b>${k.covered ? `<div class="sub">Probably answered by <a href="${esc(k.covered)}" target="_blank">${esc(k.covered)}</a></div>` : ''}</td><td>${k.score}</td><td class="sub">${esc(k.sources.join(', '))}${k.gsc ? `<br>${k.gsc.impr} impressions, position ${k.gsc.pos}` : ''}</td>
    <td><form method="post" action="/admin/growth/kw"><input type="hidden" name="kw" value="${esc(k.kw)}"><button>Add to calendar</button></form></td></tr>`;

  /* refresh */
  const R = refresh ? refresh.items.filter(i => i.status !== 'dismissed').slice().reverse() : [];
  const rItem = i => `<div class="card"><b><a href="${esc(i.path)}" target="_blank">${esc(i.path)}</a></b> <span class="st">${esc(i.status)}</span>
    <div class="sub">${i.impr} impressions, ${i.clicks} clicks, average position ${i.pos} (last 28 days)<br>Searches: ${i.queries.slice(0, 6).map(q => esc(q.q) + ' (' + q.pos + ')').join(', ')}</div>
    ${i.suggest.title ? `<h3>Better title</h3><div class="sub">Now: ${esc(i.current.title)}<br><b>Suggested: ${esc(i.suggest.title)}</b><br>${esc(i.suggest.desc)}</div>
      ${titles[i.path] ? `<form method="post" action="/admin/growth/refresh/${esc(i.id)}"><input type="hidden" name="do" value="untitle"><button>Undo: old title back</button></form>` : `<form method="post" action="/admin/growth/refresh/${esc(i.id)}"><input type="hidden" name="do" value="title"><button class="p">Use this title</button></form>`}` : ''}
    ${i.suggest.sections.length ? `<h3>Missing sections</h3><ul class="sub">${i.suggest.sections.map(s => `<li><b>${esc(s.heading)}</b> — ${esc(s.why)}</li>`).join('')}</ul>
      ${i.own ? `<form method="post" action="/admin/growth/refresh/${esc(i.id)}"><input type="hidden" name="do" value="sections"><button class="p">Write and add these sections</button></form>` : '<div class="sub">Add these by hand: this page isn’t one of the engine’s articles.</div>'}` : ''}
    ${i.suggest.note ? `<div class="sub" style="margin-top:6px">${esc(i.suggest.note)}</div>` : ''}
    <form method="post" action="/admin/growth/refresh/${esc(i.id)}"><input type="hidden" name="do" value="dismiss"><button>Dismiss</button></form></div>`;

  /* visibility */
  const runs = visibility.runs || [], last = runs[runs.length - 1];
  const trend = k => runs.slice(-8).map(r => r.engines[k] && r.engines[k].score != null ? r.engines[k].score + '%' : '—').join(' → ');
  const vis = last ? Object.entries(last.engines).map(([k, e]) => `<div class="card"><div class="sub">${esc(e.name)}</div><div class="big">${e.score == null ? '—' : e.score + '%'}</div><div class="sub">of answers mention ${esc(S.name)}<br>Trend: ${esc(trend(k))}</div>
    ${e.top.length ? `<div class="sub" style="margin-top:6px">Cited instead: ${e.top.map(([h, n]) => esc(h) + ' (' + n + ')').join(', ')}</div>` : ''}</div>`).join('') : '';
  const visRows = last ? Object.values(last.engines).map(e => `<details><summary>${esc(e.name)}: each question</summary><table class="rsp"><thead><tr><th style="width:40%">Question</th><th style="width:14%">Mentioned?</th><th>Sites cited</th></tr></thead><tbody>${e.rows.map(r => `<tr><td>${esc(r.q)}${r.excerpt ? `<details><summary class="sub">The answer</summary><div class="sub">${esc(r.excerpt)}…</div></details>` : ''}</td><td>${r.error ? '<span class="st no">error</span><div class="sub">' + esc(r.error) + '</div>' : r.mentioned ? '<span class="st yes">yes</span>' + (r.cited ? ' <span class="sub">cited</span>' : '') : '<span class="st no">no</span>'}</td><td class="sub">${esc((r.sites || []).join(', '))}</td></tr>`).join('')}</tbody></table></details>`).join('') : '';

  /* outreach */
  const OI = outreach.items.slice().reverse().filter(p => p.status !== 'skip').slice(0, 60);
  const mailto = p => p.contactType === 'email' && /@/.test(p.contact) ? 'mailto:' + encodeURIComponent(p.contact).replace('%40', '@') + '?subject=' + encodeURIComponent(p.draft.subject || '') + '&body=' + encodeURIComponent(p.draft.body || '') : '';
  const oItem = p => `<div class="card"><b><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.title || p.url)}</a></b> <span class="st">${esc(p.status)}</span>
    <div class="sub">${esc(p.publisher)}${p.author ? ' · by ' + esc(p.author) : ''} · found for “${esc(p.query)}” on ${U.fmt(p.at)}<br>Recommends: ${esc(p.mentions.join(', ') || '—')}<br>${esc(p.angle)}<br>Contact: ${p.contactType === 'page' ? `<a href="${esc(p.contact)}" target="_blank" rel="noopener noreferrer">${esc(p.contact)}</a>` : esc(p.contact || 'none found')}</div>
    ${p.draft && p.draft.body ? `<details><summary>Drafted email</summary><div class="sub"><b>${esc(p.draft.subject)}</b></div><textarea id="o-${esc(p.id)}" readonly>${esc(p.draft.body)}</textarea><div class="row"><button type="button" data-copy="o-${esc(p.id)}">📋 Copy</button>${mailto(p) ? `<a class="b p" href="${esc(mailto(p))}">✉ Open in my email</a>` : ''}</div></details>` : ''}
    <form method="post" action="/admin/growth/out/${esc(p.id)}" class="row"><select name="status">${['new', 'sent', 'replied', 'added', 'skip'].map(s => `<option value="${s}"${p.status === s ? ' selected' : ''}>${{ new: 'Not sent yet', sent: 'Sent', replied: 'They replied', added: 'They added us 🎉', skip: 'Skip' }[s]}</option>`).join('')}</select><button>Save</button></form></div>`;

  /* social */
  const soc = social.slice().reverse().slice(0, 20).map((s, n) => `<details><summary>${esc(s.title)} <span class="sub">· ${U.fmt(s.at)}</span></summary>
    ${[['LinkedIn post', s.linkedin], ['Medium: ' + s.mediumTitle, s.medium], ['Short video script', s.video], ['Voiceover', s.voiceover]].filter(x => x[1]).map(([h, t], k) => `<h3>${esc(h)}</h3><textarea id="s-${n}-${k}" readonly>${esc(t)}</textarea><button type="button" data-copy="s-${n}-${k}">📋 Copy</button>`).join('')}
    <div class="row" style="margin-top:8px"><a class="b" href="https://www.linkedin.com/feed/?shareActive=true" target="_blank" rel="noopener">Open LinkedIn</a><a class="b" href="https://medium.com/new-story" target="_blank" rel="noopener">Open Medium</a></div></details>`).join('');

  const st = settings, keysNote = [['Claude', !!ai], ['Search Console', gsc.on()], ['Perplexity', !!process.env.PERPLEXITY_API_KEY], ['ChatGPT', !!process.env.OPENAI_API_KEY]];
  return `<style>${CSS}</style><div class="gw">${m}
<nav class="gn"><a href="#indexing">🗂 In Google</a><a href="#calendar">📅 Calendar</a><a href="#keywords">🔎 Keywords</a><a href="#refresh">♻️ Refresh</a><a href="#visibility">🤖 AI visibility</a><a href="#outreach">🔗 Outreach</a><a href="#social">📣 Social</a><a href="#log">📝 Activity</a><a href="${esc(cfg.adminHome || '/admin')}">← Admin</a></nav>
<section><h2>Growth engine · ${esc(S.name)}</h2><p class="sub">Finds what people search for, plans and writes articles, links them together, checks whether AI assistants recommend the site, finds articles to pitch to, and turns each article into social posts. ${o.off ? '<b>Automatic runs are off (GROWTH_AUTO).</b> ' : ''}${busy ? '<b>Working on: ' + esc(busy) + '</b>' : ''}</p>
<div class="chips">${keysNote.map(([n, on]) => `<span class="chip ${on ? 'on' : 'offc'}">${on ? '✓' : '✗'} ${n}</span>`).join('')}</div>
${gsc.on() ? '' : `<p class="sub"><b>Connect Search Console</b> for the best keyword ideas and the Refresh section: in Google Cloud make a service account with a JSON key, add its email as a user (Restricted) of the Search Console property for ${esc(S.host)}, then paste the whole key into Railway → Variables as <code>GSC_SERVICE_ACCOUNT</code>.</p>`}</section>

${(() => {
  const IX = require('./indexing'), P = Object.entries((indexing && indexing.pages) || {}).filter(([, p]) => p.checkedAt), base = o.base, yes = P.filter(([, p]) => IX.indexed(p)).length;
  const insp = path => 'https://search.google.com/search-console/inspect?resource_id=' + encodeURIComponent(gsc.site()) + '&id=' + encodeURIComponent(base + path);
  const not = P.filter(([, p]) => !IX.indexed(p)).sort(([, a], [, b]) => (b.demand || 0) - (a.demand || 0) || (a.rank || 0) - (b.rank || 0));
  const row = ([path, p]) => `<tr><td><a href="${esc(path)}" target="_blank" rel="noopener">${esc(p.title || path)}</a><div class="sub">${esc(path)}${p.why ? ' · ' + esc(p.why) : ''}</div></td><td>${IX.indexed(p) ? '<span class="st yes">in Google</span>' : '<span class="st no">not yet</span>'}<div class="sub">${esc(p.state || '')}</div></td><td class="sub">${p.lastCrawl ? 'crawled ' + U.fmt(p.lastCrawl) : 'never crawled'}${p.pingedAt ? '<br>IndexNow ' + U.fmt(p.pingedAt) : ''}</td><td>${IX.indexed(p) ? '' : `<a class="b" href="${esc(insp(path))}" target="_blank" rel="noopener">Request indexing ↗</a>`}</td></tr>`;
  return `<section id="indexing"><h2>🗂 In Google</h2><p class="sub">Every day the engine asks Google whether the site's important pages are indexed and when they were last crawled, sends the ones Google hasn't got to IndexNow again${cfg.site.popularNote ? ', ' + esc(cfg.site.popularNote) : ''}, and resubmits the sitemap weekly (${esc((indexing && indexing.sitemapNote) || 'not yet')}). You get an alert when pages make it in. Google doesn't let software press “Request indexing”, so that button stays yours: optional, about 10 a day, most wanted first. ${job('indexing')}.</p>
<div class="row">${run('indexing', 'Check now', gsc.on() ? '' : 'Connect Search Console first')}</div>
${P.length ? `<div class="grid" style="margin-top:10px"><div class="card"><div class="sub">Important pages in Google</div><div class="big">${yes} <span class="sub">of ${P.length}</span></div></div></div>
${not.length ? `<h3>Today's 10 to request (optional)</h3><table class="rsp"><thead><tr><th>Page</th><th style="width:110px">Status</th><th style="width:150px">Last crawl</th><th style="width:170px"></th></tr></thead><tbody>${not.slice(0, 10).map(row).join('')}</tbody></table>` : '<p class="sub">Every important page is in Google. 🎉</p>'}
<details><summary>All ${P.length} watched pages</summary><table class="rsp"><tbody>${P.sort(([, a], [, b]) => (a.rank || 0) - (b.rank || 0)).map(row).join('')}</tbody></table></details>` : '<p class="sub">Not checked yet.</p>'}</section>`;
})()}

<section id="calendar"><h2>📅 Content calendar</h2><p class="sub">Articles planned from the keyword research, written and checked on their dates (after 9am, at most one a day). ${job('publish')}.</p>
<form method="post" action="/admin/growth/settings" class="row"><label>Articles a week <input type="number" name="perWeek" min="0" max="7" value="${st.perWeek}" style="width:70px"></label><label><input type="checkbox" name="auto" value="1"${st.auto ? ' checked' : ''}> Publish automatically on the date</label><button>Save</button></form>
<div class="row" style="margin-top:8px">${run('plan', 'Plan more articles', ai ? '' : 'AI is off')}<span class="sub">${job('plan')}</span></div>
${up.length ? `<h3>Coming up</h3><table class="rsp"><thead><tr><th style="width:110px">Date</th><th>Article</th><th style="width:90px">Status</th><th style="width:34%"></th></tr></thead><tbody>${up.map(calRow).join('')}</tbody></table>` : '<p class="sub">Nothing planned yet. Run keyword research, then Plan more articles.</p>'}
${done.length ? `<h3>Published</h3><table class="rsp"><thead><tr><th style="width:110px">Date</th><th>Article</th><th style="width:90px">Status</th><th style="width:34%"></th></tr></thead><tbody>${done.map(calRow).join('')}</tbody></table>` : ''}</section>

<section id="keywords"><h2>🔎 Keyword ideas</h2><p class="sub">From Google’s search suggestions${gsc.on() ? ' and Search Console' : ''}, scored, with ones the site already answers marked. ${job('keywords')}.</p>
<div class="row">${run('keywords', 'Run keyword research now')}</div>
<form method="post" action="/admin/growth/kw" class="row" style="margin-top:10px"><input name="kw" placeholder="Add your own search to the calendar" style="flex:1 1 260px"><select name="cat">${cfg.cats.map(c => `<option value="${esc(c[0])}">${esc(c[1])}</option>`).join('')}</select><button>Add</button></form>
${kws.length ? `<table class="rsp" style="margin-top:10px"><thead><tr><th>Search</th><th style="width:60px">Score</th><th style="width:28%">From</th><th style="width:150px"></th></tr></thead><tbody>${kws.map(kwRow).join('')}</tbody></table>` : (keywords ? '<p class="sub">No new ideas: everything found is already answered by a page.</p>' : '')}
${covered.length ? `<details><summary>${covered.length} searches the site probably already answers</summary><table class="rsp"><tbody>${covered.map(kwRow).join('')}</tbody></table></details>` : ''}</section>

<section id="refresh"><h2>♻️ Refresh pages close to the top</h2><p class="sub">Pages Google shows on page 1–2 for real searches: a title written for those searches, and sections they ask about that the page is missing. ${job('refresh')}.</p>
<div class="row">${run('refresh', 'Look again now', gsc.on() ? (ai ? '' : 'AI is off') : 'Connect Search Console first')}</div>
${R.length ? `<div class="grid" style="margin-top:10px">${R.map(rItem).join('')}</div>` : `<p class="sub">${gsc.on() ? 'Nothing yet.' : 'Needs Search Console (see above).'}</p>`}</section>

<section id="visibility"><h2>🤖 AI visibility</h2><p class="sub">Each week these questions are put to AI assistants that search the web, and we check whether the answer mentions or cites ${esc(S.name)}: ${(S.aiPrompts || []).map(q => '“' + esc(q) + '”').join(', ')}. ${job('visibility')}. ${process.env.PERPLEXITY_API_KEY ? '' : 'Add <code>PERPLEXITY_API_KEY</code> for Perplexity. '}${process.env.OPENAI_API_KEY ? '' : 'Add <code>OPENAI_API_KEY</code> for ChatGPT.'}</p>
<div class="row">${run('visibility', 'Check now', ai || process.env.PERPLEXITY_API_KEY || process.env.OPENAI_API_KEY ? '' : 'No AI keys')}</div>
${vis ? `<div class="grid" style="margin-top:10px">${vis}</div>${visRows}` : '<p class="sub">No checks yet.</p>'}</section>

<section id="outreach"><h2>🔗 Link outreach</h2><p class="sub">Articles that recommend services like ours but don’t mention ${esc(S.name)}, with a public contact and a drafted email for you to send. Nothing is sent for you, and no links are ever paid for or swapped (that breaks Google’s rules). ${job('outreach')}.</p>
<div class="row">${run('outreach', 'Find more now', ai ? '' : 'AI is off')}</div>
${OI.length ? `<div class="grid" style="margin-top:10px">${OI.map(oItem).join('')}</div>` : '<p class="sub">No prospects yet.</p>'}</section>

<section id="social"><h2>📣 Social versions</h2><p class="sub">Every new article as a LinkedIn post, a Medium version (pointing back to the original) and a short video script. Copy, then post.</p>${soc || '<p class="sub">Made as each article is published.</p>'}</section>

<section id="log"><h2>📝 Activity</h2>${(state.log || []).length ? '<ul class="sub">' + state.log.slice(-40).reverse().map(l => `<li>${U.fmt(l.at)} ${new Date(l.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })} · ${esc(l.text)}</li>`).join('') + '</ul>' : '<p class="sub">Nothing yet.</p>'}</section>
</div>${COPY}`;
}
module.exports = { page, CSS };
