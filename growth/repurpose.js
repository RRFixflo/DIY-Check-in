'use strict';
// Each published article becomes social content (step 6): a LinkedIn post, a version for Medium (republished with a
// line pointing back to the original, so the article on the site stays the original), and a 30–45 second video script
// with a clean voiceover line. Kept on /admin/growth with Copy buttons; nothing is posted automatically.
const { ask } = require('./ai');

async function make(cfg, ai, g, url){
  const S = cfg.site;
  const system = `You turn one article from ${S.name} (${S.host}) into social content. ${S.audience}
Facts you may use (no others): ${S.facts}
${(S.writerRules || []).map(r => '- ' + r).join('\n')}
Output only JSON: {"linkedin":"a LinkedIn post, 90–180 words, plain text, a strong first line, 3 short takeaways, ends with the article link","medium_title":"","medium":"the article rewritten for Medium in Markdown, 400–700 words, different wording from the original, ending with the line: First published on ${S.name}: ${url}","video":"a 30–45 second vertical video script: numbered scenes, each with ON SCREEN: text and SAY: line","voiceover":"only the spoken lines, as one paragraph"}`;
  const r = await ask(ai, { system, user: 'Article URL: ' + url + '\nTitle: ' + g.title + '\n\n' + require('./util').textOf(g.body).slice(0, 12000), effort: 'low', maxTokens: 12000 });
  const o = r.json || {}, bad = (S.banned || []).concat((cfg.rules || {}).banned || []).find(([re]) => re.test(JSON.stringify(o)));
  if (bad) throw new Error('social version not kept: ' + bad[1]);
  return { linkedin: String(o.linkedin || ''), mediumTitle: String(o.medium_title || g.title), medium: String(o.medium || ''), video: String(o.video || ''), voiceover: String(o.voiceover || '') };
}
module.exports = { make };
