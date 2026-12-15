// REST role matrix for attempt-level order rows on the ISOLATED p95emr preview (synthetic data only).
// Usage: node qa-attempt-orders-rest.mjs <label> [out.json]   Signs in as real preview users through the gateway's
// /auth/v1/token, then INSERT/UPDATE/DELETE via /rest/v1 on medical_orders, lab_results, imaging_studies,
// imaging_study_versions for 4 attempts. Before every actor the QA rows are restored (attempt-orders-preview.sql, as a
// no-JWT maintenance session) so cases are independent. Prints a summary only; no credentials or tokens.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
const [LABEL = 'run', OUT] = process.argv.slice(2);
const GW = 'http://127.0.0.1:55863';
const HERE = new URL('.', import.meta.url).pathname;
const cfg = JSON.parse(fs.readFileSync(process.env.HOME + '/p95emr-backend/accounts.json'));
const ANON = fs.readFileSync(process.env.HOME + '/p95emr-backend/anon.key', 'utf8').trim();
const b64 = (s) => Buffer.from(s).toString('base64url');
const sign = (c) => { const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), p = b64(JSON.stringify(c)); return `${h}.${p}.${crypto.createHmac('sha256', cfg.jwt_secret).update(`${h}.${p}`).digest('base64url')}`; };
const restore = () => execFileSync('docker', ['exec', '-i', 'emr95-db', 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], { input: fs.readFileSync(HERE + 'attempt-orders-preview.sql'), stdio: ['pipe', 'ignore', 'inherit'] });
async function login(key) {
  const u = cfg.users.find((x) => x.email === `p95emr.${key}@example.test`);
  const r = await fetch(`${GW}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) });
  if (!r.ok) throw new Error(`login failed for ${key}: ${r.status}`);
  return (await r.json()).access_token;
}
const ACTORS = [['adminA', 'admin.a'], ['adminB', 'admin.b'], ['super', 'superadmin'], ['learnerA', 'learner'], ['learnerB', 'student.b'], ['testUser', 'testuser'], ['anon', null], ['service', null]];
const ATTEMPTS = { 1: 'A-active', 2: 'A-completed', 3: 'B-active', 4: 'testUser-sandbox' };
const OWN = { learnerA: ['1'], learnerB: ['3'], testUser: ['4'] };
const TABLES = [['medical_orders', '1', { order_name: 'QA attempt order (ao)' }], ['lab_results', '2', { value: '141' }], ['imaging_studies', '3', { report: 'QA report (ao)' }], ['imaging_study_versions', '4', { report: 'QA v1 (ao)' }]];
const rid = (t, n) => `95e0ae00-0000-4000-8000-0000000${t}0${n}00`;
const results = [];
for (const [actor, key] of ACTORS) {
  restore();
  const token = actor === 'anon' ? ANON : actor === 'service' ? sign({ role: 'service_role', iss: 'p95emr-preview', iat: 1700000000, exp: 4102444800 }) : await login(key);
  const H = { apikey: ANON, authorization: `Bearer ${token}`, 'content-type': 'application/json', prefer: 'return=representation' };
  const svc = { apikey: ANON, authorization: `Bearer ${sign({ role: 'service_role', iss: 'p95emr-preview', iat: 1700000000, exp: 4102444800 })}` };
  for (const n of Object.keys(ATTEMPTS)) {
    for (const [tbl, t, patch] of TABLES) {
      const id = rid(t, n);
      const src = (await (await fetch(`${GW}/rest/v1/${tbl}?id=eq.${id}`, { headers: svc })).json())[0];
      const body = tbl === 'imaging_study_versions' ? { study_id: rid('3', n), version: 99, report: 'ao-rest insert' }
        : { patient_id: src.patient_id, school_id: src.school_id, room_id: src.room_id, assignment_id: src.assignment_id, override_scope: 'assignment',
            ...(tbl === 'medical_orders' ? { order_name: 'ao-rest insert', category: 'Nursing' } : tbl === 'lab_results' ? { test_name: 'ao-rest insert', value: '1' } : { order_name: 'ao-rest insert', study_type: 'X-Ray' }) };
      for (const [op, method, url, payload] of [['UPDATE', 'PATCH', `${tbl}?id=eq.${id}`, patch], ['DELETE', 'DELETE', `${tbl}?id=eq.${id}`, null], ['INSERT', 'POST', tbl, body]]) {
        const r = await fetch(`${GW}/rest/v1/${url}`, { method, headers: H, body: payload ? JSON.stringify(payload) : undefined });
        const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch { j = null; }
        const rows = Array.isArray(j) ? j.length : null;
        const outcome = r.ok ? (rows ? 'allow' : 'noop') : 'deny';
        const msg = !r.ok && j ? `${j.code ?? ''} ${(j.message ?? '').split(':')[0]}` : '';
        results.push({ actor, attempt: ATTEMPTS[n], tbl, op, status: r.status, rows, outcome, msg });
        if (op === 'DELETE' && outcome === 'allow') restore(); // so INSERT reads/uses the restored row for the next case
      }
    }
  }
}
restore();
if (OUT) fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
const by = {};
for (const r of results) { const k = r.actor; by[k] ??= { allow: 0, deny: 0, noop: 0, codes: new Set() }; by[k][r.outcome]++; if (r.outcome === 'deny') by[k].codes.add(`${r.status} ${r.msg}`.trim()); }
for (const [k, v] of Object.entries(by)) console.log(`[${LABEL}] ${k}: allow ${v.allow} / deny ${v.deny} / noop ${v.noop}  ${[...v.codes].join(' | ')}`);
// Expected AFTER the migration: writes only by Super Admin / service role / the learner owning an ACTIVE attempt.
const isvInsertAllowed = (a) => ['super', 'service', 'adminA'].includes(a); // RLS: profiles.is_admin (preview data) or service role
const expectedAfter = (r) => {
  if (r.actor === 'anon') return 'deny';
  const trusted = r.actor === 'super' || r.actor === 'service';
  const own = (OWN[r.actor] ?? []).some((n) => ATTEMPTS[n] === r.attempt);
  if (r.tbl === 'imaging_study_versions') {
    if (r.op === 'INSERT') return (trusted || own) && isvInsertAllowed(r.actor) ? 'allow' : 'deny';
    return r.actor === 'service' ? 'allow' : 'noop'; // no update/delete policy: RLS filters to 0 rows
  }
  return trusted || own ? 'allow' : 'deny';
};
const mism = results.filter((r) => r.outcome !== expectedAfter(r));
console.log(`[${LABEL}] cases ${results.length}; mismatches vs AFTER-migration policy: ${mism.length}`);
for (const r of mism.slice(0, 60)) console.log(`  ${r.actor} ${r.op} ${r.tbl}@${r.attempt}: ${r.outcome} (${r.status} ${r.msg})`);
