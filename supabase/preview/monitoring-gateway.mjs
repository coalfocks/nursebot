// ISOLATED PREVIEW GATEWAY. Synthetic data only. Not for any shared or production environment.
// - Supabase-style password login for the synthetic accounts in accounts.json (/auth/v1/*)
// - /rest/v1/* passthrough to PostgREST (row-level security does the access control there)
// - /monitoring/v1/* : the monitoring API. It verifies the caller's JWT, then calls service-role-only database functions
//   with the VERIFIED user id (the functions re-check role, school and assignment). In production the same handlers
//   (src/features/emr/monitoring/server/handlers.ts) belong in an edge function.
// Build the handlers bundle first:  esbuild src/features/emr/monitoring/server/handlers.ts --bundle --platform=node --format=esm --outfile=monitoring-handlers.mjs
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { metaResponse, windowResponse, parseWindowRequest, validateConfigForSave, harnessFetalEvent } from './monitoring-handlers.mjs';

const cfg = JSON.parse(fs.readFileSync(new URL('./accounts.json', import.meta.url)));
const PORT = Number(process.env.PORT ?? 55493), REST = process.env.REST ?? 'http://127.0.0.1:55492';
const b64 = (b) => Buffer.from(b).toString('base64url');
const sign = (claims) => { const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), p = b64(JSON.stringify(claims)); return `${h}.${p}.${crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url')}`; };
const verify = (t) => { const [h, p, s] = (t ?? '').split('.'); if (!s) return null; const good = crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url'); if (s.length !== good.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return null; const c = JSON.parse(Buffer.from(p, 'base64url')); return c.exp && c.exp < Date.now() / 1000 ? null : c; };
export const ANON_KEY = sign({ role: 'anon', iss: 'p85-preview', iat: 1700000000, exp: 4102444800 });
const SERVICE_KEY = sign({ role: 'service_role', iss: 'p85-preview', iat: 1700000000, exp: 4102444800 });
const userJson = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: '2026-12-12T00:00:00Z', app_metadata: { provider: 'email' }, user_metadata: { full_name: u.full_name }, created_at: '2026-12-12T00:00:00Z' });
const refreshes = new Map(); const attempts = new Map();
const session = (u) => { const now = Math.floor(Date.now() / 1000); const refresh = crypto.randomBytes(24).toString('base64url'); refreshes.set(refresh, u.id);
  return { access_token: sign({ aud: 'authenticated', role: 'authenticated', sub: u.id, email: u.email, iat: now, exp: now + 3600 }), token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: refresh, user: userJson(u) }; };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info, x-supabase-api-version, accept, accept-profile, content-profile, prefer, range, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': 'content-range,content-profile,x-supabase-api-version', 'access-control-max-age': '600', 'access-control-allow-private-network': 'true' };
const send = (res, code, body, extra = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors, ...extra }); res.end(body == null ? '' : JSON.stringify(body)); };
const readBody = (req, max = 262144) => new Promise((resolve, reject) => { const c = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > max) { reject(new Error('too_large')); req.destroy(); } else c.push(d); }); req.on('end', () => resolve(Buffer.concat(c))); req.on('error', reject); });

// ---- database calls (service role, verified user id passed explicitly) ----
class DbError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
async function rpc(name, args) {
  const r = await fetch(`${REST}/rpc/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${SERVICE_KEY}` }, body: JSON.stringify(args) });
  const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* leave null */ }
  if (!r.ok) {
    const code = data?.code ?? '';
    if (code === '42501') throw new DbError(403, 'forbidden', 'Not allowed.');
    if (data?.message === 'version_conflict') throw new DbError(409, 'version_conflict', 'This room was changed by someone else. Reload and try again.');
    if (data?.message === 'attempt_ended') throw new DbError(409, 'attempt_ended', 'The case is completed, so this attempt takes no more events.');
    if (data?.message === 'room_not_found') throw new DbError(404, 'not_found', 'Not found.');
    if (code === '22023') throw new DbError(400, 'invalid_config', 'Invalid config.');
    console.error('rpc failed', name, r.status, code, data?.message);
    throw new DbError(500, 'server_error', 'Something went wrong.');
  }
  return data;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function monitoring(req, res, url) {
  const claims = verify((req.headers.authorization ?? '').replace(/^Bearer /i, ''));
  if (!claims || claims.role !== 'authenticated' || !UUID.test(claims.sub ?? '')) return send(res, 401, { error: 'unauthorized' });
  const user = claims.sub;
  const parts = url.pathname.replace(/^\/monitoring\/v1\//, '').split('/').filter(Boolean);
  let body = null;
  if (!['GET', 'HEAD'].includes(req.method)) { try { const raw = await readBody(req); body = raw.length ? JSON.parse(raw.toString()) : {}; } catch (e) { return send(res, e.message === 'too_large' ? 413 : 400, { error: 'bad_request' }); } }

  // Learner: /assignments/:id/meta and /assignments/:id/window
  if (parts[0] === 'assignments' && UUID.test(parts[1] ?? '') && ['meta', 'window'].includes(parts[2]) && req.method === 'POST') {
    const ctx = await rpc('emr_monitoring_open_attempt', { p_user: user, p_assignment: parts[1] });
    if (parts[2] === 'meta') return send(res, 200, metaResponse(ctx));
    const parsed = parseWindowRequest(body);
    if (!parsed.ok) return send(res, 400, { error: parsed.error });
    return send(res, 200, windowResponse(ctx, parsed));
  }
  // Super Admin authoring
  if (parts[0] === 'rooms' && parts.length === 1 && req.method === 'GET') return send(res, 200, await rpc('emr_monitoring_list_rooms', { p_user: user }));
  if (parts[0] === 'rooms' && /^\d+$/.test(parts[1] ?? '') && parts[2] === 'config') {
    const roomId = Number(parts[1]);
    if (req.method === 'GET') return send(res, 200, await rpc('emr_monitoring_get_config', { p_user: user, p_room_id: roomId }));
    if (req.method === 'PUT') {
      // Authorize first, then validate: a caller who may not save learns nothing from validation messages.
      if ((await rpc('emr_monitoring_is_super_admin', { p_user: user })) !== true) throw new DbError(403, 'forbidden', 'Not allowed.');
      const errors = validateConfigForSave(body?.config);
      if (errors.length) return send(res, 422, { error: 'invalid_config', errors });
      const version = await rpc('emr_monitoring_save_config', { p_user: user, p_room_id: roomId, p_config: body.config, p_expected_version: Number(body.expectedVersion ?? 0) });
      return send(res, 200, { version });
    }
  }
  // Test harness (Super Admin): fetal events for a learner's attempt
  if (parts[0] === 'harness' && parts[1] === 'attempts' && req.method === 'GET') return send(res, 200, await rpc('emr_monitoring_harness_list', { p_user: user }));
  if (parts[0] === 'harness' && parts[1] === 'assignments' && UUID.test(parts[2] ?? '')) {
    const state = await rpc('emr_monitoring_harness_state', { p_user: user, p_assignment: parts[2] });
    if (!state) return send(res, 404, { error: 'attempt_not_started', message: 'The learner has not opened Monitoring for this assignment yet.' });
    if (req.method === 'GET') return send(res, 200, { fetalState: state.fetalState, elapsedSec: state.elapsedSec, ended: state.ended, fetalStart: state.config.fetalStart ?? 'connected', fetalChannelsEnabled: state.config.fetalChannelsEnabled });
    if (req.method === 'POST' && parts[3] === 'fetal-event') {
      const r = harnessFetalEvent(state, String(body?.event ?? ''));
      if (!r.ok) return send(res, 400, { error: 'bad_request', message: r.message });
      let applied = r.applied;
      if (applied) applied = await rpc('emr_monitoring_harness_cas_fetal', { p_user: user, p_assignment: parts[2], p_from: r.from, p_to: r.to });
      return send(res, 200, { applied, message: applied ? r.message : r.applied ? 'Already recorded.' : r.message });
    }
  }
  return send(res, 404, { error: 'not_found' });
}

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
    if (url.pathname.startsWith('/monitoring/v1/')) return await monitoring(req, res, url);
    if (url.pathname.startsWith('/rest/v1/')) {
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
      const headers = {}; for (const k of ['authorization', 'content-type', 'accept', 'prefer', 'range', 'accept-profile', 'content-profile']) if (req.headers[k]) headers[k] = req.headers[k];
      if (!headers.authorization && req.headers.apikey) headers.authorization = `Bearer ${req.headers.apikey}`;
      // Defence in depth: the monitoring tables and functions are not reachable through the public REST surface for any user key.
      const upstream = await fetch(REST + url.pathname.replace('/rest/v1', '') + url.search, { method: req.method, headers, body });
      const out = Buffer.from(await upstream.arrayBuffer()); const h = { ...cors }; upstream.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'connection', 'content-length'].includes(k)) h[k] = v; });
      res.writeHead(upstream.status, h); return res.end(out);
    }
    send(res, 404, { error: 'not_found' });
  } catch (e) {
    if (e instanceof DbError) return send(res, e.status, { error: e.code, message: e.message });
    console.error('gateway error', e?.message); send(res, 500, { error: 'server_error' });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`p85 gateway on ${PORT}; anon key:`, ANON_KEY.slice(0, 12) + '…'));
