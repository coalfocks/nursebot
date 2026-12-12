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
  let keyId = null, i = 0;
  // One step = an order (new event id) or a MAR event on the latest key order. by: 'learner' (linked_record) or 'faculty' (linked_record_as, origin team).
  const step = async (stage, s) => {
    const id = `${s.by === 'faculty' ? 'team' : 'learner'}-${stage}-${++i}`;
    const args = { p_attempt: attempts[stage], p_event_id: id, p_kind: s.kind, p_event: s.event, p_subject: s.kind === 'order' ? subject : null, p_parent_event_id: s.kind === 'order' ? null : keyId, p_payload: s.kind === 'order' ? { label } : {} };
    const r = s.by === 'faculty' ? await rpc('faculty', 'linked_record_as', { ...args, p_origin: s.origin ?? 'team' }) : await rpc(L, 'linked_record', args);
    if (s.kind === 'order' && r?.recorded && s.by !== 'faculty') keyId = id; else if (s.kind === 'order' && r?.recorded && !keyId) keyId = id;
    note(`${stage}: ${s.text}`, r);
  };
  for (const s of path.A ?? []) await step('A', s);
  note('A: complete', await rpc(L, 'linked_complete_stage', { p_attempt: attempts.A }));
  note('open B', await rpc(L, 'linked_open_stage', { p_run: run, p_stage: 2 })); attempts.B = await att(2);
  for (const s of path.B ?? []) await step('B', s);
  note('B: complete', await rpc(L, 'linked_complete_stage', { p_attempt: attempts.B }));
  note('open C', await rpc(L, 'linked_open_stage', { p_run: run, p_stage: 3 })); attempts.C = await att(3);
  const contexts = {}; for (const k of ['A', 'B', 'C']) contexts[k] = await rpc(L, 'linked_stage_context', { p_attempt: attempts[k] });
  return { chain, learner: L, run_id: run, steps, attempts, contexts };
}
// ---- checks shown in the viewer (server answers, not UI claims) ----
const ctxOf = (who, att) => rpc(who, 'linked_stage_context', { p_attempt: att });
const ledgerIds = async (att) => (await db(`/linked_case_ledger?attempt_id=eq.${att}&select=event_id&order=id`)).data.map((x) => x.event_id);
async function check(name) {
  const rows = [], row = (step, got, ok, expect) => rows.push({ step, got, ok, expect });
  if (name === 'reload') {
    const d = await demo(...DEMOS['04-learner']); const reads = []; for (let i = 0; i < 3; i++) reads.push(JSON.stringify(await ctxOf(d.learner, d.attempts.C)));
    row('read C three times', reads.map((r) => crypto.createHash('sha256').update(r).digest('hex').slice(0, 16)).join(' / '), reads.every((r) => r === reads[0]), 'identical');
    return { check: name, pass: rows.every((r) => r.ok !== false), rows, extra: [{ title: 'C (04 learner path)', ctx: JSON.parse(reads[0]) }] };
  }
  if (name === 'retake') {
    const d1 = await demo(...DEMOS['04-learner']); const c1 = JSON.stringify(await ctxOf('a1', d1.attempts.C));
    const d2 = await demo('LD-04', { as: 'a1', A: [] });   // abandons run 1 (retake) and walks run 2 with no key order
    const r2A = await ctxOf('a1', d2.attempts.A), c1after = JSON.stringify(await ctxOf('a1', d1.attempts.C));
    row('run numbers', `${(await ctxOf('a1', d1.attempts.C)).run_no} -> ${r2A.run_no}`, r2A.run_no > JSON.parse(c1).run_no, 'retake is a new run');
    row('run 2 Stage A orders / carried facts', `${r2A.emr.orders.length} / ${r2A.nurse_context.carried_facts.length}`, r2A.emr.orders.length === 0 && r2A.nurse_context.carried_facts.length === 0, '0 / 0');
    row('run 2 C variant (no key order)', d2.contexts.C.variant.key, d2.contexts.C.variant.key === 'c-default', 'c-default');
    row('run 1 C context unchanged by run 2', c1 === c1after ? 'identical' : 'changed', c1 === c1after, 'identical');
    const stale = await rpc('a1', 'linked_record', { p_attempt: d1.attempts.C, p_event_id: 'stale-' + Date.now(), p_kind: 'note', p_event: 'signed', p_subject: 'n', p_payload: { label: '[PLACEHOLDER]' } });
    row('write with a stale run-1 attempt id', stale, stale.recorded === false && stale.reason === 'run_not_active', 'rejected: run_not_active');
    return { check: name, pass: rows.every((r) => r.ok !== false), rows, extra: [{ title: 'Run 1 C', ctx: JSON.parse(c1after) }, { title: 'Run 2 C', ctx: d2.contexts.C }] };
  }
  if (name === 'readonly') {
    const cid = await chainId('LD-04'), L = 'a1';
    const active = (await db(`/linked_case_runs?chain_id=eq.${cid}&learner_id=eq.${people()[L].id}&status=eq.active&select=id`)).data?.[0]; if (active) await rpc(L, 'linked_abandon_run', { p_run: active.id });
    const run = (await rpc(L, 'linked_start_run', { p_chain: cid })).run_id; const att = async (n) => (await db(`/linked_case_stage_attempts?run_id=eq.${run}&stage_index=eq.${n}&select=id`)).data[0].id;
    const A = await att(1); await rpc(L, 'linked_record', { p_attempt: A, p_event_id: 'ro-a-note', p_kind: 'note', p_event: 'signed', p_subject: 'note-a', p_payload: { label: '[PLACEHOLDER] A note' } });
    const sha0 = (await rpc(L, 'linked_complete_stage', { p_attempt: A })).frozen_sha, ids0 = await ledgerIds(A);
    await rpc(L, 'linked_open_stage', { p_run: run, p_stage: 2 }); const B = await att(2);
    row('A completed and frozen; B open', `A sha ${sha0.slice(0, 16)}, A rows ${ids0.join(',')}`, true);
    const w1 = await rpc(L, 'linked_record', { p_attempt: A, p_event_id: 'ro-late-note', p_kind: 'note', p_event: 'signed', p_subject: 'note-a2', p_payload: { label: '[PLACEHOLDER] late note' } });
    row('learner "Sign a note" aimed at completed A', w1, w1.reason === 'stage_not_open', 'rejected: stage_not_open');
    const w2 = await rpc('faculty', 'linked_record_as', { p_attempt: A, p_origin: 'team', p_event_id: 'ro-late-team', p_kind: 'order', p_event: 'ordered', p_subject: 'x', p_payload: { label: '[PLACEHOLDER]' } });
    row('team order aimed at completed A', w2, w2.reason === 'stage_not_open', 'rejected: stage_not_open');
    const bIds = await ledgerIds(B); row('nothing landed in B either', bIds.length ? bIds.join(',') : 'B has no rows', bIds.length === 0, 'B has no rows');
    const ctxA = await ctxOf(L, A), ids1 = await ledgerIds(A);
    row('A frozen sha before / after', `${sha0.slice(0, 16)} / ${ctxA.stage.frozen_sha.slice(0, 16)}`, sha0 === ctxA.stage.frozen_sha && JSON.stringify(ids0) === JSON.stringify(ids1), 'unchanged, same A rows');
    const w3 = await rpc(L, 'linked_record', { p_attempt: B, p_event_id: 'ro-b-note', p_kind: 'note', p_event: 'signed', p_subject: 'note-b', p_payload: { label: '[PLACEHOLDER] B note' } });
    row('control: the same note aimed at open B', w3, w3.recorded === true, 'recorded in B');
    await rpc(L, 'linked_abandon_run', { p_run: run });
    const w4 = await rpc(L, 'linked_record', { p_attempt: B, p_event_id: 'ro-b-abandoned', p_kind: 'note', p_event: 'signed', p_subject: 'note-b2', p_payload: { label: '[PLACEHOLDER]' } });
    row('write to B after the run is abandoned', w4, w4.reason === 'run_not_active', 'rejected: run_not_active');
    return { check: name, pass: rows.every((r) => r.ok !== false), rows, extra: [{ title: 'A (frozen)', ctx: ctxA }, { title: 'B (abandoned run)', ctx: await ctxOf(L, B) }] };
  }
  return { check: name, pass: false, rows: [{ step: 'unknown check', got: name, ok: false }] };
}
// ---- build evidence shown at the top of the viewer: file hashes + test counts (synthetic preview only) ----
const repo = new URL('../../../', import.meta.url);
const fileSha = (rel) => { try { return crypto.createHash('sha256').update(fs.readFileSync(new URL(rel, repo))).digest('hex'); } catch { return 'missing'; } };
const countIn = (rel, re) => { try { const m = fs.readFileSync(new URL(rel, repo), 'utf8').match(re); return m ? m[1] : 'n/a'; } catch { return 'n/a'; } };
const meta = () => {
  let qa = 'n/a'; try { const r = JSON.parse(fs.readFileSync(new URL('supabase/preview/linked-ld/evidence/browser-qa-fixed/results.json', repo))).results; qa = `${r.filter((x) => x.ok).length}/${r.length} passed`; } catch {}
  return {
    'data': 'SYNTHETIC ONLY. All wording and clinical rules are PLACEHOLDER until Connor\'s team supplies them.',
    'migration 20261212200000_linked_case_runs_carry_forward.sql sha256': fileSha('supabase/migrations/20261212200000_linked_case_runs_carry_forward.sql'),
    'integration suite (linked-ld-carry-forward.integration.sql) sha256': fileSha('supabase/tests/linked-ld-carry-forward.integration.sql'),
    'demo-chains.sql sha256': fileSha('supabase/preview/linked-ld/demo-chains.sql'),
    'gateway.mjs sha256': fileSha('supabase/preview/linked-ld/gateway.mjs'),
    'viewer.html sha256': fileSha('supabase/preview/linked-ld/viewer.html'),
    'SQL suite (evidence/suite-output.txt)': `${countIn('supabase/preview/linked-ld/evidence/suite-output.txt', /ok-count: (\d+)/)} ok, ${countIn('supabase/preview/linked-ld/evidence/suite-output.txt', /fail-count: (\d+)/)} failed`,
    'mutation: write guard removed (evidence/mutation-guard-removed.txt)': `${countIn('supabase/preview/linked-ld/evidence/mutation-guard-removed.txt', /fail-count: (\d+)/)} checks fail`,
    'browser QA of this page (evidence/browser-qa-fixed)': qa,
    'phase 3: opening handoff history': 'generated from THIS run\'s ledger through the last completed stage, frozen at open (sha256); per-subject PLACEHOLDER template',
    'phase 3 mutations (evidence/phase3/mutations)': (() => { try { return fs.readdirSync(new URL('supabase/preview/linked-ld/evidence/phase3/mutations/', repo)).filter((f) => f.endsWith('.txt')).map((f) => `${f.replace('.txt', '')}: ${countIn('supabase/preview/linked-ld/evidence/phase3/mutations/' + f, /fail-count: (\d+)/)} fail`).join('; '); } catch { return 'n/a'; } })(),
    'phase 3 browser QA (evidence/phase3/browser-qa)': (() => { try { const r = JSON.parse(fs.readFileSync(new URL('supabase/preview/linked-ld/evidence/phase3/browser-qa/results.json', repo))).results; return `${r.filter((x) => x.ok).length}/${r.length} passed`; } catch { return 'n/a'; } })(),
    'phase 4: concurrency-safe run transitions': 'lock order advisory(learner, chain) -> run FOR UPDATE -> attempt FOR UPDATE in start/open/record/complete/abandon; complete re-checks the run under the lock; C transition guarded (WHERE status = active + row count); closed runs immutable (linked__run_guard); abandon idempotent',
    'overlap suite (linked-ld-overlap.integration.sql) sha256': fileSha('supabase/tests/linked-ld-overlap.integration.sql'),
    'overlap runner (run-linked-ld-overlap.sh) sha256': fileSha('supabase/tests/run-linked-ld-overlap.sh'),
    'phase 4 overlap tests, two real sessions (evidence/phase4/overlap-after-fix.txt)': `${countIn('supabase/preview/linked-ld/evidence/phase4/overlap-after-fix.txt', /ok-count: (\d+)/)} ok, ${countIn('supabase/preview/linked-ld/evidence/phase4/overlap-after-fix.txt', /fail-count: (\d+)/)} failed`,
    'phase 4 same tests on 7a54b1c (evidence/phase4/overlap-before-fix-7a54b1c.txt)': `${countIn('supabase/preview/linked-ld/evidence/phase4/overlap-before-fix-7a54b1c.txt', /fail-count: (\d+)/)} fail (bug reproduced)`,
    'phase 4 mutations (evidence/phase4/mutations, overlap fail count)': (() => { try { return fs.readdirSync(new URL('supabase/preview/linked-ld/evidence/phase4/mutations/', repo)).filter((f) => f.endsWith('.txt')).map((f) => `${f.replace('.txt', '')}: ${countIn('supabase/preview/linked-ld/evidence/phase4/mutations/' + f, /fail-count: (\d+)/)} fail`).join('; '); } catch { return 'n/a'; } })(),
    'git head (at gateway start)': process.env.GIT_HEAD ?? 'n/a',
  };
};
const DEMOS = {
  '04-learner': ['LD-04', { as: 'a1', A: [{ text: 'the LEARNER places the key order', by: 'learner', kind: 'order', event: 'ordered' }] }],
  '04-team': ['LD-04', { as: 'a2', A: [{ text: 'the TEAM places the key order', by: 'faculty', origin: 'team', kind: 'order', event: 'ordered' }] }],
  '05-ordered': ['LD-05', { as: 'a1', A: [{ text: 'the learner places the key order', by: 'learner', kind: 'order', event: 'ordered' }] }],
  '05-held': ['LD-05', { as: 'a2', A: [{ text: 'the learner places the key order', by: 'learner', kind: 'order', event: 'ordered' }], B: [{ text: 'MAR: started', kind: 'mar', event: 'started' }, { text: 'MAR: held', kind: 'mar', event: 'held' }] }],
  // Connor's hosted A2 retake examples (phase 3): the opening handoff history must come from THIS run's ledger.
  '04-b-first': ['LD-04', { as: 'a2', A: [], B: [{ text: 'the LEARNER places the FIRST key order (none in A)', by: 'learner', kind: 'order', event: 'ordered' }, { text: 'the TEAM places its own key order', by: 'faculty', origin: 'team', kind: 'order', event: 'ordered' }] }],
  '05-a-start-b-hold': ['LD-05', { as: 'a2', A: [{ text: 'the learner places the key order', by: 'learner', kind: 'order', event: 'ordered' }, { text: 'MAR: started (in A)', kind: 'mar', event: 'started' }], B: [{ text: 'MAR: held (in B)', kind: 'mar', event: 'held' }] }],
};

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-headers': req.headers['access-control-request-headers'] ?? cors['access-control-allow-headers'] }); return res.end(); }
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname === '/viewer/api/meta') return send(res, 200, meta());
    if (['/', '/viewer', '/viewer/'].includes(url.pathname)) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(viewerHtml); }
    if (url.pathname.startsWith('/viewer/api/')) {
      const c = verify((req.headers.authorization ?? '').replace(/^Bearer /i, '')); const u = c && cfg.users.find((x) => x.id === c.sub);
      if (!u || u.role !== 'super_admin') return send(res, 403, { error: 'forbidden' });
      if (url.pathname === '/viewer/api/people') return send(res, 200, Object.fromEntries(Object.entries(people()).map(([k, v]) => [k, { id: v.id, email: v.email, token: tokenFor(v) }])));
      if (url.pathname === '/viewer/api/reset' && req.method === 'POST') { const r = await db('/rpc/linked_preview_reset', { method: 'POST', body: '{}' }); return send(res, r.ok ? 200 : 500, { ok: r.ok }); }
      if (url.pathname === '/viewer/api/templates' && req.method === 'GET') return send(res, 200, (await db('/linked_case_history_templates?select=subject_key,subject_label,template,no_order_text,wording,updated_at,linked_case_chains(chain_key)&order=subject_key')).data);
      if (url.pathname === '/viewer/api/templates' && req.method === 'POST') {
        const b = JSON.parse((await readBody(req, 8192)).toString() || '{}'); const cid = await chainId(String(b.chain ?? ''));
        if (!cid) return send(res, 400, { saved: false, reason: 'no_such_chain' });
        return send(res, 200, await rpc('faculty', 'linked_set_history_template', { p_chain: cid, p_subject: String(b.subject ?? ''), p_label: String(b.label ?? ''), p_template: String(b.template ?? ''), p_no_order_text: String(b.no_order_text ?? 'no order') }));
      }
      const ck = url.pathname.match(/^\/viewer\/api\/check\/(reload|retake|readonly)$/); if (ck && req.method === 'POST') return send(res, 200, await check(ck[1]));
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
