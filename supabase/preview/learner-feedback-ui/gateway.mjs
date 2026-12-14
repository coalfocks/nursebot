// ISOLATED PREVIEW GATEWAY for the learner feedback UI (retry / ungraded sidebar / full review / print / lost response). Synthetic data only.
// Derived from the PR #86 fallback preview gateway: password login, /rest passthrough, a silent realtime, plus /functions/v1/generate-feedback
// proxied to the Deno backend (the real guarded generate-feedback) with two synthetic network faults armed from /harness.
//  - /auth/v1/*  password login for the synthetic accounts (same accounts file as the p85 preview)
//  - /rest/v1/*  passthrough to PostgREST
//  - /realtime/v1/websocket  a minimal Realtime server that is silent unless a late/other/retry example is sent from /harness
//  - a scheduler that SAVES a fixture's result after its delay (the only writer; the app under test never writes)
//  - /harness    a small page to see fixture state and re-arm a fixture
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
// `ws` is only used for the synthetic late-event example; resolve it from any app checkout's node_modules.
const { WebSocketServer } = createRequire(process.env.WS_FROM ?? '/home/skribert/clawd/worktrees/nursebot-feedback-poll/package.json')('ws');
const cfg = JSON.parse(fs.readFileSync(process.env.ACCOUNTS ?? new URL('./accounts.json', import.meta.url)));
const PORT = Number(process.env.PORT ?? 55634), REST = process.env.REST ?? 'http://127.0.0.1:55632', FN = process.env.FN ?? 'http://127.0.0.1:55633';
const chaos = new Map(); // assignment id -> 'drop' | 'deny' (consumed by the next retry)
const b64 = (b) => Buffer.from(b).toString('base64url');
const sign = (c) => { const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), p = b64(JSON.stringify(c)); return `${h}.${p}.${crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url')}`; };
const verify = (t) => { const [h, p, s] = (t ?? '').split('.'); if (!s) return null; const good = crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url'); if (s.length !== good.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return null; const c = JSON.parse(Buffer.from(p, 'base64url')); return c.exp && c.exp < Date.now() / 1000 ? null : c; };
const SERVICE = sign({ role: 'service_role', iss: 'p83-ui-preview', iat: 1700000000, exp: 4102444800 });
const userJson = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: '2026-12-12T00:00:00Z', app_metadata: { provider: 'email' }, user_metadata: { full_name: u.full_name }, created_at: '2026-12-12T00:00:00Z' });
const refreshes = new Map(), attempts = new Map();
const session = (u) => { const now = Math.floor(Date.now() / 1000), refresh = crypto.randomBytes(24).toString('base64url'); refreshes.set(refresh, u.id); return { access_token: sign({ aud: 'authenticated', role: 'authenticated', sub: u.id, email: u.email, iat: now, exp: now + 3600 }), token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: refresh, user: userJson(u) }; };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info, x-supabase-api-version, accept, accept-profile, content-profile, prefer, range, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': 'content-range,content-profile,x-supabase-api-version', 'access-control-max-age': '600', 'access-control-allow-private-network': 'true' };
const send = (res, code, body, extra = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors, ...extra }); res.end(body == null ? '' : JSON.stringify(body)); };
const readBody = (req, max = 262144) => new Promise((resolve, reject) => { const c = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > max) { reject(new Error('too_large')); req.destroy(); } else c.push(d); }); req.on('end', () => resolve(Buffer.concat(c))); req.on('error', reject); });
const db = async (path, init = {}) => { const r = await fetch(REST + path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${SERVICE}`, ...(init.headers ?? {}) } }); const t = await r.text(); return { ok: r.ok, status: r.status, data: t ? JSON.parse(t) : null }; };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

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
// The harness page's inline script lives in its own plain string (no template-literal escapes inside it) and is parse-checked
// at startup. It derives the Funnel base path by splitting on '/harness' (no regex, nothing injected from the server).
const harnessScript = String.raw`
let tok='';const base=location.pathname.split('/harness')[0];const $=(i)=>document.getElementById(i);
const esc=(v)=>String(v==null?'':v).replace(/[&<>"']/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const say=(text,ok)=>{$('msg').textContent=text;$('msg').style.color=ok?'#0a5':'#b00'};
$('go').onclick=async()=>{const r=await fetch(base+'/auth/v1/token?grant_type=password',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:$('email').value.trim(),password:$('pw').value})});const j=await r.json().catch(()=>({}));if(!j.access_token){say('Login failed',false);return}tok=j.access_token;$('login').style.display='none';load()};
const B=(label,act,id)=>'<button data-act="'+act+'" data-id="'+esc(id)+'">'+label+'</button>';
async function load(){const r=await fetch(base+'/harness/api/scenarios',{headers:{authorization:'Bearer '+tok}});const rows=await r.json().catch(()=>null);
if(!r.ok||!Array.isArray(rows)){$('out').textContent=r.status===403?'Not allowed':'Could not read scenario state from the database ('+r.status+'). Nothing shown is assumed.';return}
$('out').innerHTML='<table><tr><th>Scenario</th><th>State now (read from the database)</th><th>Actions</th></tr>'+rows.map(f=>'<tr><td><b>'+esc(f.label)+'</b><br>'+esc(f.description)+'<br><code>'+esc(f.assignment_id)+'</code></td><td>status: '+esc(f.feedback_status)+'<br>scores: '+(f.communication_score==null&&f.mdm_score==null?'none':esc(f.communication_score)+'/'+esc(f.mdm_score))+(f.technical_incomplete?'<br>ungraded (no learner activity)':'')+(f.feedback_error?'<br>error: '+esc(f.feedback_error):'')+'<br>history runs in DB: <b>'+esc(f.runs)+'</b><br>fault armed: '+esc(f.chaos||'none')+'</td><td>'+B('Reset','reset',f.assignment_id)+'<br>'+B('Arm: lose the response','drop',f.assignment_id)+B('Arm: deny the retry (synthetic 403)','deny',f.assignment_id)+B('Clear fault','clear',f.assignment_id)+'</td></tr>').join('')+'</table>'}
document.addEventListener('click',async(e)=>{const b=e.target.closest('button[data-act]');if(!b)return;b.disabled=true;let r,j={};try{r=await fetch(base+'/harness/api/'+b.dataset.act+'/'+b.dataset.id,{method:'POST',headers:{authorization:'Bearer '+tok}});j=await r.json().catch(()=>({}))}catch(err){j={message:'Request failed: '+err.message}}say(j.message||('HTTP '+(r?r.status:'error')),!!(r&&r.ok&&j.ok));load()});
setInterval(()=>{if(tok)load()},4000);
`;
new vm.Script(harnessScript, { filename: 'harness-inline.js' }); // throws at startup if the inline script would not parse

const harnessPage = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Learner feedback UI scenarios</title>
<style>body{font:14px system-ui;max-width:940px;margin:24px auto;padding:0 12px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;vertical-align:top}button{padding:4px 8px;margin:2px 2px 2px 0}code{background:#f3f3f3;padding:1px 4px}#msg{margin:8px 0;color:#0a5}</style>
<h1>Learner feedback UI: synthetic scenarios</h1><p>Synthetic data only. Sign in to the app as <b>Learner A1</b> and open the assignments below. The app calls the real guarded generate-feedback function; this page only resets scenarios and arms network faults. "Reset" puts ONE scenario back to its starting state in a single transaction (all or nothing), reads the result back, and only then re-arms its fault. A failed reset says so and changes nothing.</p>
<div id=login><input id=email placeholder="email" size=34> <input id=pw type=password placeholder="password"> <button id=go>Sign in (Super Admin)</button></div><div id=msg></div><div id=out></div>
<script>${harnessScript}</script>`;

const rpc = (fn, args = {}) => db(`/rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
const scenarioRows = async () => {
  const r = await rpc('preview_ui_scenario_list');
  if (!r.ok || !Array.isArray(r.data)) throw Object.assign(new Error(`scenario list failed (${r.status})`), { status: 502 });
  return r.data.map((x) => ({ ...x, chaos: chaos.get(x.assignment_id) ?? null }));
};
// One scenario, all or nothing: one RPC (one transaction) does both writes; then an independent read-back must confirm the
// committed state (no history runs, row equals `initial`, and it is the row this reset wrote) BEFORE any fault is re-armed.
const resetting = new Set();
async function resetScenario(id) {
  if (resetting.has(id)) return { code: 409, body: { ok: false, message: 'A reset of this scenario is already running.' } };
  resetting.add(id);
  try {
    let w;
    try { w = await rpc('preview_ui_reset_scenario', { p_assignment_id: id }); } catch (e) { w = { ok: false, status: 0, data: { message: e.message } }; }
    if (!w.ok) {
      const unknown = w.data?.code === 'P0002';
      return { code: unknown ? 404 : 502, body: { ok: false, message: unknown ? 'Unknown scenario.' : `Reset FAILED and was rolled back; the scenario was not changed and its fault was not re-armed (${w.data?.message ?? 'database unreachable'}).` } };
    }
    let v;
    try { v = await rpc('preview_ui_scenario_receipt', { p_assignment_id: id }); } catch (e) { v = { ok: false, data: null }; }
    const got = v.ok ? v.data : null;
    const verified = got && got.runs === 0 && got.row_matches_initial === true && got.updated_at === w.data?.updated_at;
    if (!verified) return { code: 502, body: { ok: false, receipt: got, message: 'Reset NOT verified: the read-back did not confirm the starting state, so no fault was re-armed. Try Reset again.' } };
    if (got.chaos) chaos.set(id, got.chaos); else chaos.delete(id);
    return { code: 200, body: { ok: true, receipt: { ...got, runs_deleted: w.data.runs_deleted }, message: `Reset verified: ${w.data.runs_deleted} history run(s) removed, ${got.runs} now in the database, row back to its starting state (${got.feedback_status}); fault ${got.chaos ? `"${got.chaos}" re-armed` : 'none'}.` } };
  } finally { resetting.delete(id); }
}

// Arm each scenario's starting fault (drop / deny) when the gateway starts; Reset re-arms it later.
(async () => { try { for (const x of (await db('/preview_ui_scenarios?select=assignment_id,chaos&chaos=not.is.null')).data ?? []) chaos.set(x.assignment_id, x.chaos); } catch (e) { console.error('chaos init', e.message); } })();

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-headers': req.headers['access-control-request-headers'] ?? cors['access-control-allow-headers'] }); return res.end(); }
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname === '/harness') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(harnessPage); }
    if (url.pathname.startsWith('/harness/api/')) {
      const c = verify((req.headers.authorization ?? '').replace(/^Bearer /i, '')); const u = c && cfg.users.find((x) => x.id === c.sub);
      if (!u || u.role !== 'super_admin') return send(res, 403, { error: 'forbidden' });
      if (url.pathname === '/harness/api/scenarios') { try { return send(res, 200, await scenarioRows()); } catch (e) { return send(res, e.status ?? 500, { error: 'scenario_state_unavailable', message: e.message }); } }
      const act = url.pathname.match(/^\/harness\/api\/(reset|drop|deny|clear)\/([0-9a-f-]{36})$/i);
      if (act && req.method === 'POST') {
        const [, kind, id] = act;
        if (kind === 'reset') { const out = await resetScenario(id); return send(res, out.code, out.body); }
        if (kind === 'clear') { chaos.delete(id); return send(res, 200, { ok: true, message: 'Fault cleared.' }); }
        chaos.set(id, kind); return send(res, 200, { ok: true, message: kind === 'drop' ? 'The next retry will be processed by the server but its response will be lost.' : 'The next retry will be refused with a synthetic 403.' });
      }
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
    if (url.pathname === '/functions/v1/generate-feedback' && req.method === 'POST') {
      const raw = await readBody(req); let id = null; try { id = JSON.parse(raw.toString() || '{}').assignmentId ?? null; } catch { /* not JSON */ }
      const armed = id ? chaos.get(id) : null;
      if (armed === 'deny') { chaos.delete(id); return send(res, 403, { error: 'You are not authorized to generate feedback for this assignment.' }); }
      const up = await fetch(FN + '/functions/v1/generate-feedback', { method: 'POST', headers: { 'content-type': 'application/json', authorization: req.headers.authorization ?? '' }, body: raw });
      const out = Buffer.from(await up.arrayBuffer());
      if (armed === 'drop') { chaos.delete(id); console.log('dropped response for', id, 'upstream', up.status); return req.socket.destroy(); } // the server already finished; the browser never hears back
      const h = { ...cors, 'content-type': up.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' };
      res.writeHead(up.status, h); return res.end(out);
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
      const headers = {}; for (const k of ['authorization', 'content-type', 'accept', 'prefer', 'range', 'accept-profile', 'content-profile']) if (req.headers[k]) headers[k] = req.headers[k];
      if (!headers.authorization && req.headers.apikey) headers.authorization = `Bearer ${req.headers.apikey}`;
      const upstream = await fetch(REST + url.pathname.replace('/rest/v1', '') + url.search, { method: req.method, headers, body });
      let out = Buffer.from(await upstream.arrayBuffer());
      const h = { ...cors }; upstream.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'connection', 'content-length'].includes(k)) h[k] = v; });
      res.writeHead(upstream.status, h); return res.end(out);
    }
    send(res, 404, { error: 'not_found' });
  } catch (e) { console.error('gateway', e?.message); send(res, 500, { error: 'server_error' }); }
}).on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'http://x').pathname === '/realtime/v1/websocket') wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  else socket.destroy();
}).listen(PORT, '127.0.0.1', () => console.log(`learner-ui gateway on ${PORT}`));
