'use strict';
// Google Search Console (read only), shared by every site: GSC_SERVICE_ACCOUNT = the service account's JSON key, whose
// email is added as a user of the property; GSC_SITE optional (default sc-domain:<the site's host>).
// GSC_TOKEN_URL / GSC_API_BASE point it at a mock in tests.
const crypto = require('crypto');

function create(hostFn){
  const key = () => { try { const k = JSON.parse(process.env.GSC_SERVICE_ACCOUNT || ''); return k.client_email && k.private_key ? k : null; } catch (e) { return null; } };
  const site = () => process.env.GSC_SITE || (hostFn() ? 'sc-domain:' + hostFn() : '');
  let tok = null;
  async function token(){
    if (tok && tok.exp > Date.now() + 60000) return tok.value;
    const k = key(), now = Math.floor(Date.now() / 1000), b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/webmasters.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
    const jwt = unsigned + '.' + crypto.createSign('RSA-SHA256').update(unsigned).sign(k.private_key).toString('base64url');
    const r = await fetch(process.env.GSC_TOKEN_URL || 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
      body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + jwt });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error('Search Console sign-in failed: ' + (j.error_description || j.error || 'HTTP ' + r.status));
    tok = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 }; return tok.value;
  }
  // rows(start, end) → [{ page, query, clicks, impr, pos }] by page and search.
  async function rows(start, end){
    const r = await fetch((process.env.GSC_API_BASE || 'https://www.googleapis.com/webmasters/v3') + '/sites/' + encodeURIComponent(site()) + '/searchAnalytics/query', { method: 'POST', signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' }, body: JSON.stringify({ startDate: start, endDate: end, dimensions: ['page', 'query'], rowLimit: 25000 }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Search Console query failed: ' + ((j.error && j.error.message) || 'HTTP ' + r.status));
    return (j.rows || []).map(x => ({ page: x.keys[0], query: x.keys[1], clicks: x.clicks, impr: x.impressions, pos: x.position }));
  }
  const pathOf = u => { try { const x = new URL(u); return x.host.replace(/^www\./, '') === hostFn() ? x.pathname.replace(/\/+$/, '') || '/' : null; } catch (e) { return null; } };
  return { on: () => !!key(), site, rows, pathOf };
}
module.exports = { create };
