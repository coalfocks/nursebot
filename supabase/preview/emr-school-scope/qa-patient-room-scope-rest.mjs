// REST role matrix for the attempt-orders PATIENT/ROOM scope (draft 20261215060000) on the ISOLATED p95emr preview.
// Synthetic data only. Usage: node qa-patient-room-scope-rest.mjs <label> <pre|post> [out.json]
// Signs in as real preview users through the gateway's /auth/v1/token, then INSERT/UPDATE/DELETE via /rest/v1.
// Shared L&D chart (L&D 04 A/B/C): learner A has stage A (active), stage B (active) and stage C (completed) attempts
// (patient-room-scope-preview.sql). Rows are restored (as a no-JWT maintenance session) before every actor and after
// every allowed write, so cases are independent. Prints a summary only; no credentials or tokens.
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
const restore = () => psql(fs.readFileSync(HERE + 'patient-room-scope-preview.sql'));
async function login(key) {
  const u = cfg.users.find((x) => x.email === `p95emr.${key}@example.test`);
  const r = await fetch(`${GW}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) });
  if (!r.ok) throw new Error(`login failed for ${key}: ${r.status}`);
  return (await r.json()).access_token;
}
restore();
const k = Object.fromEntries(psql(`select 'p04', patient_id::text from rooms where room_number = 'L&D 04 B'
  union all select 'r4a', id::text from rooms where room_number = 'L&D 04 A' union all select 'r4b', id::text from rooms where room_number = 'L&D 04 B'
  union all select 'r4c', id::text from rooms where room_number = 'L&D 04 C'
  union all select 'p_tu', r.patient_id::text from student_room_assignments a join rooms r on r.id = a.room_id where a.id = '16160000-0000-4000-8000-0000000000f2'
  union all select 'r_tu', a.room_id::text from student_room_assignments a where a.id = '16160000-0000-4000-8000-0000000000f2'
  union all select 'p_lb', r.patient_id::text from student_room_assignments a join rooms r on r.id = a.room_id where a.id = '95e00000-0000-4000-8000-0000000000b1'
  union all select 'r_lb', a.room_id::text from student_room_assignments a where a.id = '95e00000-0000-4000-8000-0000000000b1'`).split('\n').map((l) => l.split('|')));
const A = { a: '95e0af00-0000-4000-8000-0000000000a1', b: '95e0af00-0000-4000-8000-0000000000a2', c: '95e0af00-0000-4000-8000-0000000000a3', tu: '16160000-0000-4000-8000-0000000000f2', lb: '95e00000-0000-4000-8000-0000000000b1' };
const OWNER = { a: 'learnerA', b: 'learnerA', c: null /* completed */, tu: 'testUser', lb: 'learnerB' };
const SCHOOL = 'a0000000-0000-4000-8000-00000000000a';
const rid = (t) => `95e0af00-0000-4000-8000-0000000000${t}1`;
const TABLES = [['medical_orders', '1', 'order_name'], ['lab_results', '2', 'value'], ['imaging_studies', '3', 'report']];
const ins = (tbl, att, patient, room) => ({ patient_id: patient, school_id: SCHOOL, room_id: room === null ? null : Number(room), assignment_id: A[att], override_scope: 'assignment',
  ...(tbl === 'medical_orders' ? { order_name: 'aps-rest insert', category: 'Nursing' } : tbl === 'lab_results' ? { test_name: 'aps-rest insert', value: '1' } : { order_name: 'aps-rest insert', study_type: 'X-Ray' }) });
// [case, att, mismatch, table -> [method, path, body]]
const CASES = [];
for (const [tbl, t, col] of TABLES) {
  const C = (c, att, mm, method, path, body) => CASES.push({ c, tbl, att, mm, method, path, body });
  C('ins_right', 'b', false, 'POST', tbl, ins(tbl, 'b', k.p04, k.r4b));
  C('ins_wrong_patient', 'b', true, 'POST', tbl, ins(tbl, 'b', k.p_tu, k.r4b));
  C('ins_sibling_stage_A_on_B', 'b', true, 'POST', tbl, ins(tbl, 'b', k.p04, k.r4a));
  C('ins_null_room', 'b', true, 'POST', tbl, ins(tbl, 'b', k.p04, null));
  C('ins_stage_A_right', 'a', false, 'POST', tbl, ins(tbl, 'a', k.p04, k.r4a));
  C('ins_completed_C', 'c', false, 'POST', tbl, ins(tbl, 'c', k.p04, k.r4c));
  C('ins_tu_right', 'tu', false, 'POST', tbl, ins(tbl, 'tu', k.p_tu, k.r_tu));
  C('ins_tu_wrong_patient', 'tu', true, 'POST', tbl, ins(tbl, 'tu', k.p04, k.r_tu));
  C('ins_lb_wrong_patient', 'lb', true, 'POST', tbl, ins(tbl, 'lb', k.p04, k.r_lb));
  C('upd_value', 'b', false, 'PATCH', `${tbl}?id=eq.${rid(t)}`, { [col]: 'aps-rest edit' });
  C('upd_patient', 'b', true, 'PATCH', `${tbl}?id=eq.${rid(t)}`, { patient_id: k.p_tu });
  C('upd_stage_B_to_A', 'b', true, 'PATCH', `${tbl}?id=eq.${rid(t)}`, { room_id: Number(k.r4a) });
  C('upd_move_to_stage_A_attempt', 'b', true, 'PATCH', `${tbl}?id=eq.${rid(t)}`, { assignment_id: A.a, room_id: Number(k.r4a) });
  C('del_right', 'b', false, 'DELETE', `${tbl}?id=eq.${rid(t)}`, null);
}
CASES.push({ c: 'ver_ins_right', tbl: 'imaging_study_versions', att: 'b', mm: false, method: 'POST', path: 'imaging_study_versions', body: { study_id: rid('3'), version: 99, report: 'aps-rest insert' } });
CASES.push({ c: 'ver_upd_move', tbl: 'imaging_study_versions', att: 'b', mm: true, method: 'PATCH', path: `imaging_study_versions?id=eq.${rid('4')}`, body: { study_id: '95e0ae00-0000-4000-8000-000000030100', version: 98 } });

const ACTORS = [['adminA', 'admin.a'], ['adminB', 'admin.b'], ['super', 'superadmin'], ['learnerA', 'learner'], ['learnerB', 'student.b'], ['testUser', 'testuser'], ['anon', null], ['service', null]];
const svcTok = sign({ role: 'service_role', iss: 'p95emr-preview', iat: 1700000000, exp: 4102444800 });
const results = [];
for (const [actor, key] of ACTORS) {
  restore();
  const token = actor === 'anon' ? ANON : actor === 'service' ? svcTok : await login(key);
  const H = { apikey: ANON, authorization: `Bearer ${token}`, 'content-type': 'application/json', prefer: 'return=representation' };
  for (const x of CASES) {
    const r = await fetch(`${GW}/rest/v1/${x.path}`, { method: x.method, headers: H, body: x.body ? JSON.stringify(x.body) : undefined });
    const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch { j = null; }
    const rows = Array.isArray(j) ? j.length : null;
    const outcome = r.ok ? (rows ? 'allow' : 'noop') : 'deny';
    const msg = !r.ok && j ? `${j.code ?? ''} ${(j.message ?? '').split(':')[0]}` : '';
    results.push({ actor, c: x.c, tbl: x.tbl, op: x.method, status: r.status, rows, outcome, msg });
    if (outcome === 'allow') restore();
  }
}
restore();
if (OUT) fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
const by = {};
for (const r of results) { by[r.actor] ??= { allow: 0, deny: 0, noop: 0, codes: new Set() }; by[r.actor][r.outcome]++; if (r.outcome === 'deny') by[r.actor].codes.add(`${r.status} ${r.msg}`.trim()); }
for (const [a, v] of Object.entries(by)) console.log(`[${LABEL}] ${a}: allow ${v.allow} / deny ${v.deny} / noop ${v.noop}  ${[...v.codes].join(' | ')}`);
// Expected: writes only by Super Admin / service role / the owner of an ACTIVE attempt; after 060000 the owner's
// mismatch cases are refused (42501 ATTEMPT_ORDER_SCOPE_MISMATCH). Versions: RLS insert needs profiles.is_admin
// (Super Admin / admin A in preview data; admin A then refused by the guard), no update policy (0 rows).
const expected = (r, x) => {
  if (r.actor === 'anon') return 'deny';
  if (r.actor === 'service') return 'allow';
  if (r.tbl === 'imaging_study_versions') return r.op === 'POST' ? (r.actor === 'super' ? 'allow' : 'deny') : 'noop';
  if (r.actor === 'super') return 'allow';
  if (OWNER[x.att] === r.actor) return x.mm && PHASE === 'post' ? 'deny' : 'allow';
  return 'deny';
};
const mism = results.filter((r, i) => r.outcome !== expected(r, CASES[i % CASES.length]));
const scope = results.filter((r) => r.msg.includes('ATTEMPT_ORDER_SCOPE_MISMATCH')).length;
console.log(`[${LABEL}] cases ${results.length}; scope refusals ${scope}; mismatches vs ${PHASE} policy: ${mism.length}`);
for (const r of mism.slice(0, 40)) console.log(`  ${r.actor} ${r.op} ${r.tbl} ${r.c}: ${r.outcome} (${r.status} ${r.msg})`);
