// ISOLATED p89fm PREVIEW GATEWAY (pattern copied from the p89fm gateway). Synthetic data only. Not for any shared or production environment.
// Run with: node --experimental-transform-types gateway.mjs (it loads the PRODUCTION monitoring router, lib/router.ts, in-process).
// - Supabase-style password login for the synthetic accounts in accounts.json (/auth/v1/*)
// - /rest/v1/* passthrough to PostgREST
// - /functions/v1/emr-monitoring/* -> the unmodified production router (supabase/functions/emr-monitoring/router.ts), with
//   verifyUser = this gateway's HS256 check and rpc = PostgREST /rpc as service_role (the SQL functions re-check access).
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';

const cfg = JSON.parse(fs.readFileSync(new URL('./accounts.json', import.meta.url)));
const PORT = Number(process.env.PORT ?? 55763), REST = process.env.REST ?? 'http://127.0.0.1:55762';
const b64 = (b) => Buffer.from(b).toString('base64url');
const sign = (claims) => { const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), p = b64(JSON.stringify(claims)); return `${h}.${p}.${crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url')}`; };
const verify = (t) => { const [h, p, s] = (t ?? '').split('.'); if (!s) return null; const good = crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url'); if (s.length !== good.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return null; const c = JSON.parse(Buffer.from(p, 'base64url')); return c.exp && c.exp < Date.now() / 1000 ? null : c; };
export const ANON_KEY = sign({ role: 'anon', iss: 'p89fm-preview', iat: 1700000000, exp: 4102444800 });
const userJson = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: '2026-12-12T00:00:00Z', app_metadata: { provider: 'email' }, user_metadata: { full_name: u.full_name }, created_at: '2026-12-12T00:00:00Z' });
const SERVICE = sign({ role: 'service_role', iss: 'p89fm-preview', iat: 1700000000, exp: 4102444800 });
const { handleRequest } = await import(new URL('./lib/router.ts', import.meta.url));
const refreshes = new Map(); const attempts = new Map();
const session = (u) => { const now = Math.floor(Date.now() / 1000); const refresh = crypto.randomBytes(24).toString('base64url'); refreshes.set(refresh, u.id);
  return { access_token: sign({ aud: 'authenticated', role: 'authenticated', sub: u.id, email: u.email, iat: now, exp: now + 3600 }), token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: refresh, user: userJson(u) }; };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info, x-supabase-api-version, accept, accept-profile, content-profile, prefer, range, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': 'content-range,content-profile,x-supabase-api-version', 'access-control-max-age': '600', 'access-control-allow-private-network': 'true' };
const send = (res, code, body, extra = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors, ...extra }); res.end(body == null ? '' : JSON.stringify(body)); };
const readBody = (req, max = 262144) => new Promise((resolve, reject) => { const c = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > max) { reject(new Error('too_large')); req.destroy(); } else c.push(d); }); req.on('end', () => resolve(Buffer.concat(c))); req.on('error', reject); });

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-headers': req.headers['access-control-request-headers'] ?? cors['access-control-allow-headers'] }); return res.end(); }
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname === '/auth/v1/token' && req.method === 'POST') {
      const ip = req.headers['x-forwarded-for']?.split(',')[0] ?? req.socket.remoteAddress; const now = Date.now();
      const direct = !req.headers['x-forwarded-for'] && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress); // local scripts only; Funnel traffic carries x-forwarded-for
      const recent = (attempts.get(ip) ?? []).filter((t) => now - t < 60000); if (!direct && recent.length >= 20) return send(res, 429, { error: 'too_many_requests', error_description: 'Too many attempts' });
      attempts.set(ip, [...recent, now]);
      const body = JSON.parse((await readBody(req)).toString() || '{}'); const grant = url.searchParams.get('grant_type');
      if (grant === 'password') { const u = cfg.users.find((x) => x.email === String(body.email ?? '').toLowerCase()); const ok = u && crypto.timingSafeEqual(Buffer.from(crypto.createHash('sha256').update(u.password).digest()), Buffer.from(crypto.createHash('sha256').update(String(body.password ?? '')).digest()));
        return ok ? send(res, 200, session(u)) : send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials', code: 400, msg: 'Invalid login credentials' }); }
      if (grant === 'refresh_token') { const id = refreshes.get(body.refresh_token); const u = cfg.users.find((x) => x.id === id); if (!u) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' }); refreshes.delete(body.refresh_token); return send(res, 200, session(u)); }
      return send(res, 400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/auth/v1/user' && req.method === 'GET') { const c = verify((req.headers.authorization ?? '').replace(/^Bearer /i, '')); const u = c && cfg.users.find((x) => x.id === c.sub); return u ? send(res, 200, userJson(u)) : send(res, 401, { msg: 'invalid JWT' }); }
    if (url.pathname === '/auth/v1/logout') return send(res, 204, null);
    if (url.pathname.startsWith('/functions/v1/emr-monitoring')) {
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
      const r = await handleRequest(new Request('http://x' + url.pathname + url.search, { method: req.method, headers: { authorization: req.headers.authorization ?? '', 'content-type': req.headers['content-type'] ?? 'application/json' }, body }), {
        verifyUser: async (t) => { const c = verify(t); return c && c.role === 'authenticated' && cfg.users.some((u) => u.id === c.sub) ? c.sub : null; },
        rpc: async (name, args) => { const up = await fetch(`${REST}/rpc/${name}`, { method: 'POST', headers: { authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
          const text = await up.text(); const data = text ? JSON.parse(text) : null; return up.ok ? { data, error: null } : { data: null, error: { code: data?.code, message: data?.message } }; },
        log: (...a) => console.error(...a),
      });
      const h = {}; r.headers.forEach((v, k) => { h[k] = v; }); res.writeHead(r.status, h); return res.end(Buffer.from(await r.arrayBuffer()));
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
      const headers = {}; for (const k of ['authorization', 'content-type', 'accept', 'prefer', 'range', 'accept-profile', 'content-profile']) if (req.headers[k]) headers[k] = req.headers[k];
      if (!headers.authorization && req.headers.apikey) headers.authorization = `Bearer ${req.headers.apikey}`;
      const upstream = await fetch(REST + url.pathname.replace('/rest/v1', '') + url.search, { method: req.method, headers, body });
      const out = Buffer.from(await upstream.arrayBuffer()); const h = { ...cors }; upstream.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'connection', 'content-length'].includes(k)) h[k] = v; });
      res.writeHead(upstream.status, h); return res.end(out);
    }
    send(res, 404, { error: 'not_found' });
  } catch (e) {
    console.error('gateway error', e?.message); send(res, 500, { error: 'server_error' });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`p89fm gateway on ${PORT}; anon key:`, ANON_KEY.slice(0, 12) + '…'));
