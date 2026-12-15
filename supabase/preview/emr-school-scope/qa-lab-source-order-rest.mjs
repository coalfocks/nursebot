// REST role matrix for lab_results SOURCE-ORDER scope (draft 20261215070000) on the ISOLATED p95emr preview.
// Synthetic data only. Usage: node qa-lab-source-order-rest.mjs <label> <pre|post> [out.json]
// Signs in as real preview users through the gateway's /auth/v1/token, then INSERT/UPDATE/DELETE lab_results via
// /rest/v1. Rows are restored (no-JWT maintenance session: patient-room-scope-preview.sql + lab-source-order-preview.sql)
// before every actor and after every allowed write, so cases are independent. Prints a summary only; no credentials.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
const [LABEL = 'run', PHASE = 'post', OUT] = process.argv.slice(2);
const GW = 'http://127.0.0.1:55863';
const HERE = new URL('.', import.meta.url).pathname;
const cfg = JSON.parse(fs.readFileSync(process.env.HOME + '/p95emr-backend/accounts.json'));
const ANON = fs.readFileSync(process.env.HOME + '/p95emr-backend/anon.key', 'utf8').trim();
const b64 = (s) => Buffer.from(s).toString('base64url');
const sign = (c) => { const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), p = b64(JSON.stringify(c)); return `${h}.${p}.${crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url')}`; };
const psql = (sql) => execFileSync('docker', ['exec', '-i', 'emr95-db', 'psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim();
const restore = () => { psql(fs.readFileSync(HERE + 'patient-room-scope-preview.sql')); psql(fs.readFileSync(HERE + 'lab-source-order-preview.sql')); };
async function login(key) {
  const u = cfg.users.find((x) => x.email === `p95emr.${key}@example.test`);
  const r = await fetch(`${GW}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) });
  if (!r.ok) throw new Error(`login failed for ${key}: ${r.status}`);
  return (await r.json()).access_token;
}
restore();
const k = Object.fromEntries(psql(`select 'p04', patient_id::text from rooms where room_number = 'L&D 04 B'
  union all select 'r4a', id::text from rooms where room_number = 'L&D 04 A' union all select 'r4b', id::text from rooms where room_number = 'L&D 04 B'
  union all select 'p_tu', r.patient_id::text from student_room_assignments a join rooms r on r.id = a.room_id where a.id = '16160000-0000-4000-8000-0000000000f2'
  union all select 'r_tu', a.room_id::text from student_room_assignments a where a.id = '16160000-0000-4000-8000-0000000000f2'
  union all select 'p_lb', r.patient_id::text from student_room_assignments a join rooms r on r.id = a.room_id where a.id = '95e00000-0000-4000-8000-0000000000b1'
  union all select 'r_lb', a.room_id::text from student_room_assignments a where a.id = '95e00000-0000-4000-8000-0000000000b1'`).split('\n').map((l) => l.split('|')));
const A = { a: '95e0af00-0000-4000-8000-0000000000a1', b: '95e0af00-0000-4000-8000-0000000000a2', tu: '16160000-0000-4000-8000-0000000000f2', lb: '95e00000-0000-4000-8000-0000000000b1' };
const OWNER = { a: 'learnerA', b: 'learnerA', tu: 'testUser', lb: 'learnerB' };
const SCHOOL = 'a0000000-0000-4000-8000-00000000000a';
const Q = (n) => `95e0b000-0000-4000-8000-0000000000${n}`;
const OWN_B = '95e0af00-0000-4000-8000-000000000011'; // QA L&D B order on attempt a2
const lab = (att, patient, room, src, test = 'als-rest insert') => ({ patient_id: patient, school_id: SCHOOL, room_id: room === null ? null : Number(room), assignment_id: A[att], override_scope: 'assignment', test_name: test, value: '1', status: 'Normal', source_order_id: src });
// [case, att, owner outcome pre, owner outcome post, privileged outcome, method, path, body]
const CASES = [
  ['ins_src_own_attempt_order', 'b', 'allow', 'allow', 'allow', 'POST', 'lab_results', lab('b', k.p04, k.r4b, OWN_B)],
  ['ins_src_sibling_stage_case', 'b', 'allow', 'deny', 'allow', 'POST', 'lab_results', lab('b', k.p04, k.r4b, Q('03'))],
  ['ins_src_same_stage_case', 'b', 'allow', 'allow', 'allow', 'POST', 'lab_results', lab('b', k.p04, k.r4b, Q('02'))],
  ['ins_src_chart_baseline', 'b', 'allow', 'allow', 'allow', 'POST', 'lab_results', lab('b', k.p04, k.r4b, Q('01'))],
  ['ins_src_null', 'b', 'allow', 'allow', 'allow', 'POST', 'lab_results', lab('b', k.p04, k.r4b, null)],
  ['ins_src_other_attempt_order', 'b', 'deny', 'deny', 'allow', 'POST', 'lab_results', lab('b', k.p04, k.r4b, Q('04'))],
  ['ins_dup_same_order_test', 'b', 'deny', 'deny', 'deny', 'POST', 'lab_results', lab('b', k.p04, k.r4b, Q('05'), 'Sodium')],
  ['ins_repeat_panel_other_order', 'b', 'allow', 'allow', 'allow', 'POST', 'lab_results', lab('b', k.p04, k.r4b, OWN_B, 'Sodium')],
  ['ins_stageA_src_stageB_case', 'a', 'allow', 'deny', 'allow', 'POST', 'lab_results', lab('a', k.p04, k.r4a, Q('02'))],
  ['ins_stageA_src_stageA_case', 'a', 'allow', 'allow', 'allow', 'POST', 'lab_results', lab('a', k.p04, k.r4a, Q('03'))],
  ['ins_tu_src_null', 'tu', 'allow', 'allow', 'allow', 'POST', 'lab_results', lab('tu', k.p_tu, k.r_tu, null)],
  ['ins_lb_src_null', 'lb', 'allow', 'allow', 'allow', 'POST', 'lab_results', lab('lb', k.p_lb, k.r_lb, null)],
  ['upd_set_src_sibling_case', 'b', 'allow', 'deny', 'allow', 'PATCH', `lab_results?id=eq.${Q('21')}`, { source_order_id: Q('03') }],
  ['upd_set_src_same_stage_case', 'b', 'allow', 'allow', 'allow', 'PATCH', `lab_results?id=eq.${Q('21')}`, { source_order_id: Q('02') }],
  ['upd_legacy_null_room_status', 'b', 'allow', 'allow', 'allow', 'PATCH', `lab_results?id=eq.${Q('22')}`, { status: 'Abnormal' }],
  ['upd_value_keep_src', 'b', 'allow', 'allow', 'allow', 'PATCH', `lab_results?id=eq.${Q('21')}`, { value: '140' }],
  ['del_own_result', 'b', 'allow', 'allow', 'allow', 'DELETE', `lab_results?id=eq.${Q('21')}`, null],
];
const ACTORS = [['adminA', 'admin.a'], ['adminB', 'admin.b'], ['super', 'superadmin'], ['learnerA', 'learner'], ['learnerB', 'student.b'], ['testUser', 'testuser'], ['anon', null], ['service', null]];
const svcTok = sign({ role: 'service_role', iss: 'p95emr-preview', iat: 1700000000, exp: 4102444800 });
const results = [];
for (const [actor, key] of ACTORS) {
  restore();
  const token = actor === 'anon' ? ANON : actor === 'service' ? svcTok : await login(key);
  const H = { apikey: ANON, authorization: `Bearer ${token}`, 'content-type': 'application/json', prefer: 'return=representation' };
  for (const [c, att, ownPre, ownPost, priv, method, path, body] of CASES) {
    const r = await fetch(`${GW}/rest/v1/${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
    const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch { j = null; }
    const rows = Array.isArray(j) ? j.length : null;
    const outcome = r.ok ? (rows ? 'allow' : 'noop') : 'deny';
    const msg = !r.ok && j ? `${j.code ?? ''} ${(j.message ?? '').split(':')[0]}` : '';
    const exp = actor === 'anon' ? 'deny' : ['service', 'super'].includes(actor) ? priv : OWNER[att] === actor ? (PHASE === 'post' ? ownPost : ownPre) : 'deny';
    results.push({ actor, c, op: method, status: r.status, rows, outcome, exp, msg });
    if (outcome === 'allow') restore();
  }
}
restore();
if (OUT) fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
const by = {};
for (const r of results) { by[r.actor] ??= { allow: 0, deny: 0, noop: 0, codes: new Set() }; by[r.actor][r.outcome]++; if (r.outcome !== 'allow') by[r.actor].codes.add(`${r.status} ${r.msg}`.trim()); }
for (const [a, v] of Object.entries(by)) console.log(`[${LABEL}] ${a}: allow ${v.allow} / deny ${v.deny} / noop ${v.noop}  ${[...v.codes].join(' | ')}`);
// Non-owners: refused by RLS/guard (deny) or the row is not visible to them (noop) - both mean no write.
const mism = results.filter((r) => !(r.outcome === r.exp || (r.exp === 'deny' && r.outcome === 'noop' && r.op !== 'POST')));
const scope = results.filter((r) => r.msg.includes('ATTEMPT_ORDER_SCOPE_MISMATCH')).length;
console.log(`[${LABEL}] cases ${results.length}; scope refusals ${scope}; mismatches vs ${PHASE} policy: ${mism.length}`);
for (const r of mism.slice(0, 30)) console.log(`  ${r.actor} ${r.op} ${r.c}: ${r.outcome} exp ${r.exp} (${r.status} ${r.msg})`);
