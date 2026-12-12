// ISOLATED TEST VIEWER GATEWAY for linked L&D stays (04 A->B->C, 05 A->B->C). Synthetic data only; placeholder wording.
//  - /auth/v1/token            password login for the synthetic accounts (same accounts file as the p85 preview)
//  - /rest/v1/*                passthrough to PostgREST (the viewer calls the linked_* RPCs as the acting user)
//  - /viewer                   the test viewer page; /viewer/api/*  Super Admin helpers: act as a synthetic learner, run scripted demos, reset
// Nothing here is part of the app. The rules under test live in the database (migration 20261212200000).
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
const cfg = JSON.parse(fs.readFileSync(process.env.ACCOUNTS ?? new URL('./accounts.json', import.meta.url)));
const PORT = Number(process.env.PORT ?? 55664), REST = process.env.REST ?? 'http://127.0.0.1:55662';
const b64 = (b) => Buffer.from(b).toString('base64url');
const sign = (c) => { const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), p = b64(JSON.stringify(c)); return `${h}.${p}.${crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url')}`; };
const verify = (t) => { const [h, p, s] = (t ?? '').split('.'); if (!s) return null; const good = crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url'); if (s.length !== good.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return null; const c = JSON.parse(Buffer.from(p, 'base64url')); return c.exp && c.exp < Date.now() / 1000 ? null : c; };
const SERVICE = sign({ role: 'service_role', iss: 'ld-preview', iat: 1700000000, exp: 4102444800 });
const userJson = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: '2026-12-12T00:00:00Z', app_metadata: { provider: 'email' }, user_metadata: { full_name: u.full_name }, created_at: '2026-12-12T00:00:00Z' });
const refreshes = new Map(), attempts = new Map();
const session = (u) => { const now = Math.floor(Date.now() / 1000), refresh = crypto.randomBytes(24).toString('base64url'); refreshes.set(refresh, u.id); return { access_token: sign({ aud: 'authenticated', role: 'authenticated', sub: u.id, email: u.email, iat: now, exp: now + 3600 }), token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: refresh, user: userJson(u) }; };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info, x-supabase-api-version, accept, accept-profile, content-profile, prefer, range, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': 'content-range,content-profile,x-supabase-api-version', 'access-control-max-age': '600', 'access-control-allow-private-network': 'true' };
const send = (res, code, body, extra = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors, ...extra }); res.end(body == null ? '' : JSON.stringify(body)); };
const readBody = (req, max = 262144) => new Promise((resolve, reject) => { const c = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > max) { reject(new Error('too_large')); req.destroy(); } else c.push(d); }); req.on('end', () => resolve(Buffer.concat(c))); req.on('error', reject); });
const db = async (path, init = {}) => { const r = await fetch(REST + path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${SERVICE}`, ...(init.headers ?? {}) } }); const t = await r.text(); return { ok: r.ok, status: r.status, data: t ? JSON.parse(t) : null }; };
const refreshes2 = refreshes;
const viewerHtml = fs.readFileSync(new URL('./viewer.html', import.meta.url), 'utf8');
const people = () => ({ a1: cfg.users.find((u) => u.email.includes('learner.a1')), a2: cfg.users.find((u) => u.email.includes('learner.a2')), faculty: cfg.users.find((u) => u.role === 'super_admin') });
const tokenFor = (u) => sign({ aud: 'authenticated', role: 'authenticated', sub: u.id, email: u.email, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
const rpc = async (who, fn, args = {}) => {
  const r = await fetch(`${REST}/rpc/${fn}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenFor(people()[who])}` }, body: JSON.stringify(args) });
  const t = await r.text(); return t ? JSON.parse(t) : null;
};
const chainId = async (key) => (await db(`/linked_case_chains?chain_key=eq.${key}&select=id`)).data?.[0]?.id;

// ---- scripted demos: every step goes through the same RPCs the viewer buttons use, as the real acting user ----
const KEY = { 'LD-04': 'ld04-key-order', 'LD-05': 'ld05-key-order' };
async function demo(chain, path) {
  const cid = await chainId(chain), subject = KEY[chain], steps = [], note = (step, result) => steps.push({ step, result });
  const who = path.learner ? 'a1' : path.who ?? 'a1';
  // learner A1 or A2 as chosen by the demo definition
  const L = path.as;
  const active = (await db(`/linked_case_runs?chain_id=eq.${cid}&learner_id=eq.${people()[L].id}&status=eq.active&select=id`)).data?.[0];
  if (active) note('abandon the previous active run (retake)', await rpc(L, 'linked_abandon_run', { p_run: active.id }));
  const started = await rpc(L, 'linked_start_run', { p_chain: cid }); note('start run', started);
  const run = started.run_id, attempts = {};
  const att = async (n) => (await db(`/linked_case_stage_attempts?run_id=eq.${run}&stage_index=eq.${n}&select=id`)).data?.[0]?.id;
  attempts.A = await att(1);
  const label = chain === 'LD-04' ? '[Placeholder] Key order 04' : '[Placeholder] Key order 05';
  for (const s of path.A ?? []) note('A: ' + s.text, s.by === 'faculty' ? await rpc('faculty', 'linked_record_as', { p_attempt: attempts.A, p_origin: s.origin, p_subject: subject, p_kind: s.kind, p_event: s.event, p_payload: { label } }) : await rpc(L, 'linked_record', { p_attempt: attempts.A, p_subject: subject, p_kind: s.kind, p_event: s.event, p_payload: s.kind === 'order' ? { label } : {}, p_event_seq: s.seq ?? 1 }));
  note('A: complete', await rpc(L, 'linked_complete_stage', { p_attempt: attempts.A }));
  note('open B', await rpc(L, 'linked_open_stage', { p_run: run, p_stage: 2 })); attempts.B = await att(2);
  for (const s of path.B ?? []) note('B: ' + s.text, await rpc(L, 'linked_record', { p_attempt: attempts.B, p_subject: subject, p_kind: s.kind, p_event: s.event, p_payload: s.kind === 'order' ? { label } : {}, p_event_seq: s.seq ?? 1 }));
  note('B: complete', await rpc(L, 'linked_complete_stage', { p_attempt: attempts.B }));
  note('open C', await rpc(L, 'linked_open_stage', { p_run: run, p_stage: 3 })); attempts.C = await att(3);
  const contexts = {}; for (const k of ['A', 'B', 'C']) contexts[k] = await rpc(L, 'linked_stage_context', { p_attempt: attempts[k] });
  return { chain, learner: L, run_id: run, steps, attempts, contexts };
}
const DEMOS = {
  '04-learner': ['LD-04', { as: 'a1', A: [{ text: 'the LEARNER places the key order', by: 'learner', kind: 'order', event: 'ordered' }] }],
  '04-team': ['LD-04', { as: 'a2', A: [{ text: 'the TEAM places the key order', by: 'faculty', origin: 'team', kind: 'order', event: 'ordered' }, { text: 'the learner then tries to place the same order', by: 'learner', kind: 'order', event: 'ordered' }] }],
  '05-ordered': ['LD-05', { as: 'a1', A: [{ text: 'the learner places the key order', by: 'learner', kind: 'order', event: 'ordered' }] }],
  '05-held': ['LD-05', { as: 'a2', A: [{ text: 'the learner places the key order', by: 'learner', kind: 'order', event: 'ordered' }], B: [{ text: 'MAR: started', kind: 'mar', event: 'started' }, { text: 'MAR: held', kind: 'mar', event: 'held' }] }],
};

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-headers': req.headers['access-control-request-headers'] ?? cors['access-control-allow-headers'] }); return res.end(); }
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname === '/viewer') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(viewerHtml); }
    if (url.pathname.startsWith('/viewer/api/')) {
      const c = verify((req.headers.authorization ?? '').replace(/^Bearer /i, '')); const u = c && cfg.users.find((x) => x.id === c.sub);
      if (!u || u.role !== 'super_admin') return send(res, 403, { error: 'forbidden' });
      if (url.pathname === '/viewer/api/people') return send(res, 200, Object.fromEntries(Object.entries(people()).map(([k, v]) => [k, { id: v.id, email: v.email, token: tokenFor(v) }])));
      if (url.pathname === '/viewer/api/reset' && req.method === 'POST') { const r = await db('/rpc/linked_preview_reset', { method: 'POST', body: '{}' }); return send(res, r.ok ? 200 : 500, { ok: r.ok }); }
      const d = url.pathname.match(/^\/viewer\/api\/demo\/([a-z0-9-]+)$/); if (d && req.method === 'POST' && DEMOS[d[1]]) return send(res, 200, await demo(DEMOS[d[1]][0], DEMOS[d[1]][1]));
      return send(res, 404, { error: 'not_found' });
    }
    if (url.pathname === '/auth/v1/token' && req.method === 'POST') {
      const ip = req.headers['x-forwarded-for']?.split(',')[0] ?? req.socket.remoteAddress, now = Date.now();
      const direct = !req.headers['x-forwarded-for'] && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      const recent = (attempts.get(ip) ?? []).filter((t) => now - t < 60000); if (!direct && recent.length >= 20) return send(res, 429, { error: 'too_many_requests' });
      attempts.set(ip, [...recent, now]);
      const body = JSON.parse((await readBody(req)).toString() || '{}'); const grant = url.searchParams.get('grant_type');
      if (grant === 'password') { const u = cfg.users.find((x) => x.email === String(body.email ?? '').toLowerCase()); const ok = u && crypto.timingSafeEqual(Buffer.from(crypto.createHash('sha256').update(u.password).digest()), Buffer.from(crypto.createHash('sha256').update(String(body.password ?? '')).digest())); return ok ? send(res, 200, session(u)) : send(res, 400, { error: 'invalid_grant', msg: 'Invalid login credentials' }); }
      return send(res, 400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
      const headers = {}; for (const k of ['authorization', 'content-type', 'accept', 'prefer', 'range']) if (req.headers[k]) headers[k] = req.headers[k];
      const upstream = await fetch(REST + url.pathname.replace('/rest/v1', '') + url.search, { method: req.method, headers, body });
      const out = Buffer.from(await upstream.arrayBuffer());
      const h = { ...cors }; upstream.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'connection', 'content-length'].includes(k)) h[k] = v; });
      res.writeHead(upstream.status, h); return res.end(out);
    }
    send(res, 404, { error: 'not_found' });
  } catch (e) { console.error('gateway', e?.message); send(res, 500, { error: 'server_error' }); }
}).listen(PORT, '127.0.0.1', () => console.log(`linked-ld viewer gateway on ${PORT}`));
