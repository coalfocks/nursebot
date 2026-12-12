// ISOLATED PREVIEW GATEWAY for the feedback-status fallback fixtures. Synthetic data only.
//  - /auth/v1/*  password login for the synthetic accounts (same accounts file as the p85 preview)
//  - /rest/v1/*  passthrough to PostgREST
//  - /realtime/v1/websocket  a minimal Realtime server that is silent unless a late/other/retry example is sent from /harness
//  - a scheduler that SAVES a fixture's result after its delay (the only writer; the app under test never writes)
//  - /harness    a small page to see fixture state and re-arm a fixture
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
// `ws` is only used for the synthetic late-event example; resolve it from any app checkout's node_modules.
const { WebSocketServer } = createRequire(process.env.WS_FROM ?? '/home/skribert/clawd/worktrees/nursebot-feedback-poll/package.json')('ws');
const cfg = JSON.parse(fs.readFileSync(process.env.ACCOUNTS ?? new URL('./accounts.json', import.meta.url)));
const PORT = Number(process.env.PORT ?? 55494), REST = process.env.REST ?? 'http://127.0.0.1:55492';
const b64 = (b) => Buffer.from(b).toString('base64url');
const sign = (c) => { const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), p = b64(JSON.stringify(c)); return `${h}.${p}.${crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url')}`; };
const verify = (t) => { const [h, p, s] = (t ?? '').split('.'); if (!s) return null; const good = crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url'); if (s.length !== good.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return null; const c = JSON.parse(Buffer.from(p, 'base64url')); return c.exp && c.exp < Date.now() / 1000 ? null : c; };
const SERVICE = sign({ role: 'service_role', iss: 'p86-preview', iat: 1700000000, exp: 4102444800 });
const userJson = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: '2026-12-12T00:00:00Z', app_metadata: { provider: 'email' }, user_metadata: { full_name: u.full_name }, created_at: '2026-12-12T00:00:00Z' });
const refreshes = new Map(), attempts = new Map();
const session = (u) => { const now = Math.floor(Date.now() / 1000), refresh = crypto.randomBytes(24).toString('base64url'); refreshes.set(refresh, u.id); return { access_token: sign({ aud: 'authenticated', role: 'authenticated', sub: u.id, email: u.email, iat: now, exp: now + 3600 }), token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: refresh, user: userJson(u) }; };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info, x-supabase-api-version, accept, accept-profile, content-profile, prefer, range, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': 'content-range,content-profile,x-supabase-api-version', 'access-control-max-age': '600', 'access-control-allow-private-network': 'true' };
const send = (res, code, body, extra = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors, ...extra }); res.end(body == null ? '' : JSON.stringify(body)); };
const readBody = (req, max = 262144) => new Promise((resolve, reject) => { const c = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > max) { reject(new Error('too_large')); req.destroy(); } else c.push(d); }); req.on('end', () => resolve(Buffer.concat(c))); req.on('error', reject); });
const db = async (path, init = {}) => { const r = await fetch(REST + path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${SERVICE}`, ...(init.headers ?? {}) } }); const t = await r.text(); return { ok: r.ok, status: r.status, data: t ? JSON.parse(t) : null }; };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// ---- fixture timing ----
// Throttle only: the real once-only guarantee is in the database (armed_at is null). Nothing here survives a re-arm.
const lastArmCheck = new Map();
async function arm(assignmentId) {
  // First time the OWNER loads the assignment: start its delay clock (idempotent in the database).
  const r = await db(`/preview_feedback_fixtures?assignment_id=eq.${assignmentId}&armed_at=is.null&delay_sec=not.is.null`, { method: 'PATCH', headers: { prefer: 'return=representation' }, body: JSON.stringify({ armed_at: new Date().toISOString() }) });
  if (r.ok && r.data?.length) { const f = r.data[0]; await db(`/preview_feedback_fixtures?assignment_id=eq.${assignmentId}`, { method: 'PATCH', body: JSON.stringify({ save_at: new Date(Date.now() + f.delay_sec * 1000).toISOString() }) }); console.log('armed', assignmentId, f.delay_sec + 's'); }
}
async function tick() {
  const due = await db(`/preview_feedback_fixtures?saved_at=is.null&save_at=lte.${new Date().toISOString()}&select=assignment_id,label,delay_sec,result_status,armed_at,save_at,saved_at`);
  for (const f of due.data ?? []) {
    const now = new Date().toISOString();
    const patch = f.result_status === 'failed'
      ? { feedback_status: 'failed', feedback_error: 'Synthetic preview failure (fixture).', updated_at: now }
      : { feedback_status: 'completed', communication_score: 4, mdm_score: 3, feedback_generated_at: now, feedback_error: null, updated_at: now };
    const w = await db(`/student_room_assignments?id=eq.${f.assignment_id}`, { method: 'PATCH', body: JSON.stringify(patch) });
    if (w.ok) { await db(`/preview_feedback_fixtures?assignment_id=eq.${f.assignment_id}`, { method: 'PATCH', body: JSON.stringify({ saved_at: now }) }); console.log('saved', f.assignment_id, f.result_status); }
  }
}
setInterval(() => tick().catch((e) => console.error('tick', e.message)), 1000);

async function rearm(id) {
  const f = (await db(`/preview_feedback_fixtures?assignment_id=eq.${id}&select=assignment_id,label,delay_sec,result_status,armed_at,save_at,saved_at`)).data?.[0]; if (!f) return false;
  const initial = id.endsWith('4') ? 'completed' : id.endsWith('1') ? 'pending' : 'processing';
  const scores = initial === 'completed' ? { communication_score: 4, mdm_score: 3 } : { communication_score: null, mdm_score: null };
  await db(`/student_room_assignments?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ feedback_status: initial, feedback_error: null, feedback_generated_at: null, ...scores, updated_at: new Date().toISOString() }) });
  await db(`/preview_feedback_fixtures?assignment_id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ armed_at: null, save_at: null, saved_at: null }) });
  lastArmCheck.delete(id);
  return true;
}

// ---- minimal Realtime (Phoenix v1 JSON) so a "late event" can be delivered on demand. It NEVER emits on its own. ----
const wss = new WebSocketServer({ noServer: true });
const subs = new Map(); // topic -> Set of { ws, serverId }
let nextBindingId = 1000;
wss.on('connection', (ws) => {
  const mine = new Set();
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    const reply = (payload) => ws.send(JSON.stringify({ topic: m.topic, event: 'phx_reply', payload, ref: m.ref, join_ref: m.join_ref }));
    if (m.event === 'heartbeat') return reply({ status: 'ok', response: {} });
    if (m.event === 'phx_join') {
      const bindings = (m.payload?.config?.postgres_changes ?? []).map((b) => ({ ...b, id: ++nextBindingId }));
      (subs.get(m.topic) ?? subs.set(m.topic, new Set()).get(m.topic)).add({ ws, ids: bindings.map((b) => b.id) }); mine.add(m.topic);
      reply({ status: 'ok', response: { postgres_changes: bindings } });
      ws.send(JSON.stringify({ topic: m.topic, event: 'system', payload: { message: 'Subscribed to PostgreSQL', status: 'ok', extension: 'postgres_changes', channel: m.topic.replace(/^realtime:/, '') }, ref: null }));
      return;
    }
    if (m.event === 'phx_leave') { for (const e of subs.get(m.topic) ?? []) if (e.ws === ws) subs.get(m.topic).delete(e); return reply({ status: 'ok', response: {} }); }
  });
  ws.on('close', () => { for (const t of mine) for (const e of subs.get(t) ?? []) if (e.ws === ws) subs.get(t).delete(e); });
});
function pushChange(assignmentId, record) {
  let n = 0;
  for (const e of subs.get(`realtime:assignment:${assignmentId}`) ?? []) {
    e.ws.send(JSON.stringify({ topic: `realtime:assignment:${assignmentId}`, event: 'postgres_changes', payload: { ids: e.ids, data: { schema: 'public', table: 'student_room_assignments', commit_timestamp: record.updated_at, type: 'UPDATE', record, old_record: { id: record.id }, columns: [], errors: null } }, ref: null }));
    n++;
  }
  return n;
}
// Synthetic late / mismatched / retry events, built from the row as it is saved right now.
async function sendExample(id, kind) {
  const row = (await db(`/student_room_assignments?id=eq.${id}&select=*`)).data?.[0]; if (!row) return { ok: false, message: 'not found' };
  const base = Date.parse(row.updated_at ?? '') || Date.now();
  const at = (secs) => new Date(base + secs * 1000).toISOString();
  const working = { ...row, feedback_status: 'processing', communication_score: null, mdm_score: null };
  if (kind === 'late') return { ok: true, delivered: pushChange(id, { ...working, updated_at: at(-10) }), message: 'Sent a processing update dated 10s BEFORE the saved result (a delayed message).' };
  if (kind === 'wrong-status') return { ok: true, delivered: pushChange(id, { ...working, status: 'in_progress', updated_at: at(+30) }), message: 'Sent a newer update that says the completed case is IN PROGRESS.' };
  if (kind === 'wrong-status-read') { tamperUntil.set(id, Date.now() + 10000); return { ok: true, message: 'For the next 10s the learner\'s fallback READ of this attempt returns the same row marked in_progress.' }; }
  if (kind === 'other-attempt') return { ok: true, delivered: pushChange(id, { ...working, id: '00000000-0000-4000-8000-0000000000aa', updated_at: at(+30) }), message: 'Sent a processing update for a different attempt on this channel.' };
  if (kind === 'other-owner') return { ok: true, delivered: pushChange(id, { ...working, student_id: acc2(), updated_at: at(+30) }), message: 'Sent a newer processing update that belongs to a different owner.' };
  if (kind === 'retry') {
    const now = new Date().toISOString();
    await db(`/student_room_assignments?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ feedback_status: 'processing', communication_score: null, mdm_score: null, updated_at: now }) });
    await db(`/preview_feedback_fixtures?assignment_id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ saved_at: null, save_at: new Date(Date.now() + 15000).toISOString(), delay_sec: 15 }) });
    return { ok: true, delivered: pushChange(id, { ...working, updated_at: now }), message: 'Started a genuine retry: the row is processing again (newer than the saved result) and will be saved again in 15s.' };
  }
  return { ok: false, message: 'unknown kind' };
}
const tamperUntil = new Map(); // assignment id -> expiry: the owner-filtered fallback read returns the row marked in_progress
const acc2 = () => cfg.users.find((u) => u.email.includes('learner.a2'))?.id;

const harnessPage = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Feedback fallback fixtures</title>
<style>body{font:14px system-ui;max-width:860px;margin:24px auto;padding:0 12px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;vertical-align:top}button{padding:4px 8px;margin:2px 2px 2px 0}code{background:#f3f3f3;padding:1px 4px}#msg{margin:8px 0;color:#0a5}</style>
<h1>Feedback fallback: test fixtures</h1><p>Synthetic data only. Open an assignment as <b>Learner A1</b>: its delay starts when you first load it and the result is then saved on the server. Realtime is connected but silent: it only sends what you press here. "Re-arm" puts a fixture back to waiting.</p>
<div id=login><input id=email placeholder="email" size=34> <input id=pw type=password placeholder="password"> <button id=go>Sign in (Super Admin)</button></div><div id=msg></div><div id=out></div>
<script>
let tok='';const base=location.pathname.replace(/\\/harness.*/,'');const $=(i)=>document.getElementById(i);
$('go').onclick=async()=>{const r=await fetch(base+'/auth/v1/token?grant_type=password',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:$('email').value,password:$('pw').value})});const j=await r.json();if(!r.ok){$('out').textContent='Login failed';return}tok=j.access_token;$('login').style.display='none';load();setInterval(load,2000)};
const B=(label,act,id)=>'<button data-act="'+act+'" data-id="'+id+'">'+label+'</button>';
async function load(){const r=await fetch(base+'/harness/api/fixtures',{headers:{authorization:'Bearer '+tok}});if(!r.ok){$('out').textContent='Not allowed';return}const rows=await r.json();
$('out').innerHTML='<table><tr><th>Fixture</th><th>State</th><th>Actions</th></tr>'+rows.map(f=>'<tr><td>'+f.label+'<br><code>'+f.assignment_id+'</code></td><td>'+f.feedback_status+(f.armed_at&&!f.saved_at&&f.save_at?'<br>saves in '+Math.max(0,Math.round((new Date(f.save_at)-Date.now())/1000))+'s':'')+(f.saved_at?'<br>saved '+new Date(f.saved_at).toLocaleTimeString():'')+(f.delay_sec!=null&&!f.armed_at?'<br>waiting for you to open it':'')+'</td><td>'+B('Re-arm','rearm',f.assignment_id)+'<br>'+B('Send LATE processing event','late',f.assignment_id)+B('Other attempt event','other-attempt',f.assignment_id)+B('Other owner event','other-owner',f.assignment_id)+B('Genuine retry','retry',f.assignment_id)+'<br>'+B('Send IN-PROGRESS realtime event','wrong-status',f.assignment_id)+B('Next reads return IN-PROGRESS (10s)','wrong-status-read',f.assignment_id)+'</td></tr>').join('')+'</table>'}
document.addEventListener('click',async(e)=>{const b=e.target.closest('button[data-act]');if(!b)return;const act=b.dataset.act,id=b.dataset.id;const url=act==='rearm'?base+'/harness/api/rearm/'+id:base+'/harness/api/event/'+id+'/'+act;const r=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+tok}});const j=await r.json().catch(()=>({}));$('msg').textContent=act==='rearm'?'Re-armed.':(j.message||'')+(j.delivered!=null?' Delivered to '+j.delivered+' open page(s).':'');load()});
</script>`;

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-headers': req.headers['access-control-request-headers'] ?? cors['access-control-allow-headers'] }); return res.end(); }
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname === '/harness') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(harnessPage); }
    if (url.pathname.startsWith('/harness/api/')) {
      const c = verify((req.headers.authorization ?? '').replace(/^Bearer /i, '')); const u = c && cfg.users.find((x) => x.id === c.sub);
      if (!u || u.role !== 'super_admin') return send(res, 403, { error: 'forbidden' });
      if (url.pathname === '/harness/api/fixtures') { const f = (await db('/preview_feedback_fixtures?select=assignment_id,label,delay_sec,result_status,armed_at,save_at,saved_at&order=label')).data ?? []; const a = (await db('/student_room_assignments?select=id,feedback_status&id=in.(' + f.map((x) => x.assignment_id).join(',') + ')')).data ?? []; return send(res, 200, f.map((x) => ({ ...x, feedback_status: a.find((y) => y.id === x.assignment_id)?.feedback_status }))); }
      const ev = url.pathname.match(/^\/harness\/api\/event\/([0-9a-f-]{36})\/(late|other-attempt|other-owner|retry|wrong-status|wrong-status-read)$/i); if (ev && req.method === 'POST') return send(res, 200, await sendExample(ev[1], ev[2]));
      const m = url.pathname.match(/^\/harness\/api\/rearm\/([0-9a-f-]{36})$/i); if (m && req.method === 'POST') return send(res, (await rearm(m[1])) ? 200 : 404, { ok: true });
      return send(res, 404, { error: 'not_found' });
    }
    if (url.pathname === '/auth/v1/token' && req.method === 'POST') {
      const ip = req.headers['x-forwarded-for']?.split(',')[0] ?? req.socket.remoteAddress, now = Date.now();
      const direct = !req.headers['x-forwarded-for'] && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      const recent = (attempts.get(ip) ?? []).filter((t) => now - t < 60000); if (!direct && recent.length >= 20) return send(res, 429, { error: 'too_many_requests' });
      attempts.set(ip, [...recent, now]);
      const body = JSON.parse((await readBody(req)).toString() || '{}'); const grant = url.searchParams.get('grant_type');
      if (grant === 'password') { const u = cfg.users.find((x) => x.email === String(body.email ?? '').toLowerCase()); const ok = u && crypto.timingSafeEqual(Buffer.from(crypto.createHash('sha256').update(u.password).digest()), Buffer.from(crypto.createHash('sha256').update(String(body.password ?? '')).digest())); return ok ? send(res, 200, session(u)) : send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials', code: 400, msg: 'Invalid login credentials' }); }
      if (grant === 'refresh_token') { const id = refreshes.get(body.refresh_token); const u = cfg.users.find((x) => x.id === id); if (!u) return send(res, 400, { error: 'invalid_grant' }); refreshes.delete(body.refresh_token); return send(res, 200, session(u)); }
      return send(res, 400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/auth/v1/user' && req.method === 'GET') { const c = verify((req.headers.authorization ?? '').replace(/^Bearer /i, '')); const u = c && cfg.users.find((x) => x.id === c.sub); return u ? send(res, 200, userJson(u)) : send(res, 401, { msg: 'invalid JWT' }); }
    if (url.pathname === '/auth/v1/logout') return send(res, 204, null);
    if (url.pathname.startsWith('/rest/v1/')) {
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
      const headers = {}; for (const k of ['authorization', 'content-type', 'accept', 'prefer', 'range', 'accept-profile', 'content-profile']) if (req.headers[k]) headers[k] = req.headers[k];
      if (!headers.authorization && req.headers.apikey) headers.authorization = `Bearer ${req.headers.apikey}`;
      // Start a fixture's delay the first time its OWNER reads the assignment (never for anyone else, never from a write).
      if (req.method === 'GET' && url.pathname === '/rest/v1/student_room_assignments') { const m = url.search.match(UUID); const c = verify((headers.authorization ?? '').replace(/^Bearer /i, '')); if (m && c?.sub && Date.now() - (lastArmCheck.get(m[0]) ?? 0) > 1500) { lastArmCheck.set(m[0], Date.now()); const owner = (await db(`/student_room_assignments?id=eq.${m[0]}&select=student_id`)).data?.[0]; if (owner?.student_id === c.sub) arm(m[0]).catch(() => {}); } }
      const upstream = await fetch(REST + url.pathname.replace('/rest/v1', '') + url.search, { method: req.method, headers, body });
      let out = Buffer.from(await upstream.arrayBuffer());
      // Synthetic example only: the owner-filtered fallback read (has student_id=eq.) can be made to return an in_progress row.
      if (req.method === 'GET' && url.pathname === '/rest/v1/student_room_assignments' && /student_id=eq\./.test(url.search)) {
        const id = url.search.match(UUID)?.[0]; if (id && (tamperUntil.get(id) ?? 0) > Date.now()) { try { const j = JSON.parse(out.toString()); const fix = (r) => (r && r.id === id ? { ...r, status: 'in_progress' } : r); out = Buffer.from(JSON.stringify(Array.isArray(j) ? j.map(fix) : fix(j))); } catch { /* leave as is */ } }
      }
      const h = { ...cors }; upstream.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'connection', 'content-length'].includes(k)) h[k] = v; });
      res.writeHead(upstream.status, h); return res.end(out);
    }
    send(res, 404, { error: 'not_found' });
  } catch (e) { console.error('gateway', e?.message); send(res, 500, { error: 'server_error' }); }
}).on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'http://x').pathname === '/realtime/v1/websocket') wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  else socket.destroy();
}).listen(PORT, '127.0.0.1', () => console.log(`p86 gateway on ${PORT}`));
