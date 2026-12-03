'use strict';
// One way to ask Claude for every part of the engine. ai = { client (the official Anthropic SDK), model, extra } from the
// site: extra carries output_config / betas / fallbacks as the site already sends them. Server tools (web search, web
// fetch) run on Anthropic's side; a long search can stop with pause_turn, and the turn is sent back to carry on.
const U = require('./util');

const WEB_SEARCH = n => ({ type: 'web_search_20260209', name: 'web_search', max_uses: n || 4, user_location: { type: 'approximate', country: 'GB' } });
const WEB_FETCH = n => ({ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: n || 4 });

async function ask(ai, { system, user, effort, maxTokens, tools }){
  if (!ai) throw new Error('AI is off (no ANTHROPIC_API_KEY)');
  const extra = Object.assign({}, ai.extra || {});
  if (extra.output_config && effort) extra.output_config = Object.assign({}, extra.output_config, { effort });
  const messages = [{ role: 'user', content: user }], blocks = [];
  let r;
  for (let i = 0; i < 6; i++) {
    r = await ai.client.beta.messages.create({ model: ai.model, max_tokens: maxTokens || 16000, system, messages, ...(tools ? { tools } : {}), ...extra });
    blocks.push(...(r.content || []));
    if (r.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: r.content });
  }
  if (r.stop_reason === 'refusal') throw new Error('Claude declined this request');
  const text = (r.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  // What the answer cited, and every page the searches turned up.
  const cited = [], found = [];
  for (const b of blocks) {
    if (b.type === 'text' && Array.isArray(b.citations)) b.citations.forEach(c => { if (c && c.url) cited.push(c.url); });
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) b.content.forEach(x => { if (x && x.url) found.push(x.url); });
  }
  return { text, json: U.json(text), cited: [...new Set(cited)], found: [...new Set(found)], stop: r.stop_reason };
}
module.exports = { ask, WEB_SEARCH, WEB_FETCH };
