'use strict';
// Google Search Console (read only), shared by every site: GSC_SERVICE_ACCOUNT = the service account's JSON key, whose
// email is added as a user of the property; GSC_SITE optional (default sc-domain:<the site's host>).
// GSC_TOKEN_URL / GSC_API_BASE point it at a mock in tests.
const crypto = require('crypto');

function create(hostFn){
  const key = () => { try { const k = JSON.parse(process.env.GSC_SERVICE_ACCOUNT || ''); return k.client_email && k.private_key ? k : null; } catch (e) { return null; } };
  const site = () => process.env.GSC_SITE || (hostFn() ? 'sc-domain:' + hostFn() : '');
  const toks = {};
  async function token(full){
    const scope = 'https://www.googleapis.com/auth/webmasters' + (full ? '' : '.readonly'), tok = toks[scope];
    if (tok && tok.exp > Date.now() + 60000) return tok.value;
    const k = key(), now = Math.floor(Date.now() / 1000), b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: k.client_email, scope, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
    const jwt = unsigned + '.' + crypto.createSign('RSA-SHA256').update(unsigned).sign(k.private_key).toString('base64url');
    const r = await fetch(process.env.GSC_TOKEN_URL || 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
      body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + jwt });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error('Search Console sign-in failed: ' + (j.error_description || j.error || 'HTTP ' + r.status));
    toks[scope] = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 }; return j.access_token;
  }
  // rows(start, end) → [{ page, query, clicks, impr, pos }] by page and search.
  async function rows(start, end){
    const r = await fetch((process.env.GSC_API_BASE || 'https://www.googleapis.com/webmasters/v3') + '/sites/' + encodeURIComponent(site()) + '/searchAnalytics/query', { method: 'POST', signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + await token(false), 'Content-Type': 'application/json' }, body: JSON.stringify({ startDate: start, endDate: end, dimensions: ['page', 'query'], rowLimit: 25000 }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Search Console query failed: ' + ((j.error && j.error.message) || 'HTTP ' + r.status));
    return (j.rows || []).map(x => ({ page: x.keys[0], query: x.keys[1], clicks: x.clicks, impr: x.impressions, pos: x.position }));
  }
  // Whether Google has a page in its index, and when it last crawled it (URL Inspection; about 2,000 a day allowed).
  async function inspect(url){
    const r = await fetch((process.env.GSC_INSPECT_BASE || 'https://searchconsole.googleapis.com') + '/v1/urlInspection/index:inspect', { method: 'POST', signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' }, body: JSON.stringify({ inspectionUrl: url, siteUrl: site() }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('URL inspection failed: ' + ((j.error && j.error.message) || 'HTTP ' + r.status));
    const x = (j.inspectionResult || {}).indexStatusResult || {};
    return { verdict: x.verdict || '', state: x.coverageState || '', lastCrawl: x.lastCrawlTime || null, canonical: x.googleCanonical || null };
  }
  // Sends the sitemap to Google again. Needs the service account to have Full (not Restricted) permission.
  async function submitSitemap(url){
    const r = await fetch((process.env.GSC_API_BASE || 'https://www.googleapis.com/webmasters/v3') + '/sites/' + encodeURIComponent(site()) + '/sitemaps/' + encodeURIComponent(url), { method: 'PUT', signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + await token(true) } });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error((j.error && j.error.message) || 'HTTP ' + r.status); }
    return true;
  }
  const pathOf = u => { try { const x = new URL(u); return x.host.replace(/^www\./, '') === hostFn() ? x.pathname.replace(/\/+$/, '') || '/' : null; } catch (e) { return null; } };
  return { on: () => !!key(), site, rows, pathOf, inspect, submitSitemap };
}
module.exports = { create };
