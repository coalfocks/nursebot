// ISOLATED PREVIEW ONLY (synthetic). API-level QA for the harness page + transactional reset + the five learner scenarios.
// Talks to the preview gateway and, for fault injection / independent read-back, to the throwaway p83ui-db container only.
// Usage: ACCOUNTS=<accounts.json> node harness-reset-qa.mjs <gateway-url> [<public-harness-url>]
//   optional env: DEAD_GW=<same gateway pointed at a dead REST>   OLD_GW=<previous gateway build, to show the old false success>
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
const [GW, PUBLIC_HARNESS] = process.argv.slice(2);
const accounts = JSON.parse(fs.readFileSync(process.env.ACCOUNTS));
const cred = (needle) => accounts.users.find((u) => u.email.includes(needle));
const IDS = [1, 2, 3, 4, 5].map((n) => `c3000000-0000-4000-8000-00000000000${n}`);
const results = []; const check = (name, ok, detail) => { results.push({ name, ok, detail: ok ? undefined : detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  -> ' + JSON.stringify(detail).slice(0, 600)}`); };
const sql = (q) => execFileSync('docker', ['exec', '-i', '-e', 'PGOPTIONS=-c client_min_messages=warning', 'p83ui-db', 'psql', '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
const login = async (gw, u) => (await (await fetch(gw + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) })).json()).access_token;
const admin = await login(GW, cred('superadmin')), learner = await login(GW, cred('learner.a1'));
const harness = async (gw, path, tok = admin) => { const r = await fetch(gw + '/harness/api/' + path, { method: path === 'scenarios' ? 'GET' : 'POST', headers: { authorization: 'Bearer ' + tok } }); return { status: r.status, body: await r.json().catch(() => null) }; };
const reset = (id, gw = GW, tok = admin) => harness(gw, `reset/${id}`, tok);
// Independent read-back straight from the database: the full assignment row + its history-run count.
const snap = (id) => sql(`select jsonb_build_object('row', to_jsonb(a), 'runs', (select count(*) from feedback_assessment_runs f where f.assignment_id = a.id)) from student_room_assignments a where a.id = '${id}'`);
const dbState = (id) => JSON.parse(sql(`select public.preview_ui_scenario_receipt('${id}')`));
const faultOf = async (id) => (await harness(GW, 'scenarios')).body?.find((x) => x.assignment_id === id)?.chaos ?? null;
const retry = (id) => fetch(GW + '/functions/v1/generate-feedback', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + learner }, body: JSON.stringify({ assignmentId: id }) })
  .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }), (e) => ({ status: 0, error: e.cause?.code ?? e.message }));
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
const row = (id) => JSON.parse(sql(`select jsonb_build_object('status', feedback_status, 'comm', communication_score, 'mdm', mdm_score, 'ti', technical_incomplete, 'err', feedback_error) from student_room_assignments where id = '${id}'`));
const inject = (which, id) => sql(`
  create or replace function public.qa_fail_writes() returns trigger language plpgsql as $$ begin raise exception 'qa injected write failure on %', tg_table_name; end $$;
  ${which.includes('runs') ? `create trigger qa_fail_runs before delete on public.feedback_assessment_runs for each row when (old.assignment_id = '${id}') execute function public.qa_fail_writes();` : ''}
  ${which.includes('row') ? `create trigger qa_fail_row before update on public.student_room_assignments for each row when (old.id = '${id}') execute function public.qa_fail_writes();` : ''}`);
const uninject = () => sql(`drop trigger if exists qa_fail_runs on public.feedback_assessment_runs; drop trigger if exists qa_fail_row on public.student_room_assignments; drop function if exists public.qa_fail_writes();`);

try {
  // ---- the harness page itself
  for (const [where, url] of [['local', GW + '/harness'], ...(PUBLIC_HARNESS ? [['public Funnel', PUBLIC_HARNESS]] : [])]) {
    const html = await (await fetch(url)).text(); const js = html.match(/<script>([\s\S]*)<\/script>/)?.[1] ?? '';
    let err = null; try { new vm.Script(js); } catch (e) { err = e.message; }
    check(`harness page (${where}) inline script parses`, js.length > 200 && !err, err);
    check(`harness page (${where}) splits the base path safely (no regex / injected path)`, js.includes("location.pathname.split('/harness')[0]") && !/replace\(\/\//.test(js), js.slice(0, 120));
  }
  check('harness API refuses a learner token (403)', (await harness(GW, 'scenarios', learner)).status === 403);

  // ---- real history counts
  const list = await harness(GW, 'scenarios');
  const direct = Object.fromEntries(sql(`select assignment_id || '=' || (select count(*) from feedback_assessment_runs f where f.assignment_id = s.assignment_id) from preview_ui_scenarios s`).split('\n').map((l) => l.split('=')));
  check('history counts on the page equal live DB counts', list.status === 200 && list.body.length === 5 && list.body.every((x) => String(x.runs) === direct[x.assignment_id]), { page: list.body?.map((x) => x.runs), direct });

  // ---- S1: failed opener -> Retry -> ungraded; then Reset rolls it back to the failed opener (verified)
  let r = await reset(IDS[0]);
  check('S1 reset verified (200, receipt runs=0, row == initial)', r.status === 200 && r.body.ok && r.body.receipt.runs === 0 && r.body.receipt.row_matches_initial, r);
  check('S1 starts failed with no scores', same(row(IDS[0]), { status: 'failed', comm: null, mdm: null, ti: false, err: 'Edge Function returned a non-2xx status code' }), row(IDS[0]));
  const s1 = await retry(IDS[0]);
  check('S1 Retry succeeds and the server records ungraded (completed, no scores, technical_incomplete)', s1.status === 200 && same(row(IDS[0]), { status: 'completed', comm: null, mdm: null, ti: true, err: null }), { s1, row: row(IDS[0]) });
  const s1runs = dbState(IDS[0]).runs;
  check('S1 Retry wrote a history run (count read from DB, shown on page)', s1runs >= 1 && (await harness(GW, 'scenarios')).body.find((x) => x.assignment_id === IDS[0]).runs === s1runs, s1runs);

  // ---- rollback: the second write fails inside the transaction -> the first write (run delete) is undone, fixture unchanged
  let before = snap(IDS[0]); inject(['row'], IDS[0]);
  r = await reset(IDS[0]); uninject();
  check('rollback: reset with a failing row update reports FAILURE (502, ok:false)', r.status === 502 && r.body.ok === false && /FAILED and was rolled back/.test(r.body.message), r);
  check('rollback: fixture unchanged byte-for-byte (row + history runs) after the failed reset', snap(IDS[0]) === before, { before, after: snap(IDS[0]) });

  // ---- both writes fail -> failure, unchanged
  before = snap(IDS[0]); inject(['runs', 'row'], IDS[0]);
  r = await reset(IDS[0]);
  check('both writes fail: reset reports FAILURE (502, ok:false), never success', r.status === 502 && r.body.ok === false, r);
  check('both writes fail: fixture unchanged', snap(IDS[0]) === before, { before, after: snap(IDS[0]) });
  if (process.env.OLD_GW) {
    const oldAdmin = await login(process.env.OLD_GW, cred('superadmin'));
    const old = await reset(IDS[0], process.env.OLD_GW, oldAdmin);
    check('(before the fix) the previous gateway reported success for the same both-writes-fail reset', old.status === 200 && old.body?.message === 'Reset.' && snap(IDS[0]) === before, old);
  }
  uninject();

  // ---- database unreachable -> failure (not a generic 500 / not success)
  if (process.env.DEAD_GW) {
    const dead = await reset(IDS[0], process.env.DEAD_GW, await login(process.env.DEAD_GW, cred('superadmin')));
    check('database unreachable: reset reports FAILURE (502, ok:false)', dead.status === 502 && dead.body?.ok === false, dead);
    const deadList = await harness(process.env.DEAD_GW, 'scenarios', await login(process.env.DEAD_GW, cred('superadmin')));
    check('database unreachable: the page gets an error, not assumed "none / 0 runs"', deadList.status >= 500 && !Array.isArray(deadList.body), deadList);
  }

  // ---- a failed reset never re-arms a fault; a verified one does (S3 default fault = drop)
  await harness(GW, `clear/${IDS[2]}`); inject(['row'], IDS[2]);
  r = await reset(IDS[2]); uninject();
  check('failed reset of S3 did NOT re-arm its fault', r.status === 502 && (await faultOf(IDS[2])) === null, { r, fault: await faultOf(IDS[2]) });
  r = await reset(IDS[2]);
  check('verified reset of S3 re-armed "drop" only after the read-back', r.status === 200 && r.body.receipt.row_matches_initial && (await faultOf(IDS[2])) === 'drop', r);

  // ---- S1 again: Reset after Retry rolls the scenario back to its starting state
  r = await reset(IDS[0]);
  check('S1 reset after Retry: verified, runs back to 0, failed opener restored', r.status === 200 && r.body.receipt.runs_deleted >= 1 && dbState(IDS[0]).runs === 0 && row(IDS[0]).status === 'failed', r);

  // ---- S2: genuine 0/5 (saved zeros) vs S1 ungraded (no score)
  r = await reset(IDS[1]);
  const z = row(IDS[1]);
  check('S2 genuine zeros are stored as 0/0 (not null), not technical_incomplete', r.status === 200 && z.status === 'completed' && z.comm === 0 && z.mdm === 0 && z.ti === false, z);
  const s2 = await retry(IDS[1]);
  check('S2 Retry keeps the saved 0/0 review', same(row(IDS[1]), z), { s2, row: row(IDS[1]) });
  await reset(IDS[1]);

  // ---- S3: the response is lost but the server saved the result
  const s3 = await retry(IDS[2]);
  check('S3 the reply is lost (connection dropped, no HTTP response)', s3.status === 0, s3);
  const r3 = row(IDS[2]);
  check('S3 the server saved 4/3 anyway (completed)', r3.status === 'completed' && r3.comm === 4 && r3.mdm === 3, r3);
  check('S3 the drop fault was consumed', (await faultOf(IDS[2])) === null);
  r = await reset(IDS[2]);
  check('S3 reset verified and drop re-armed', r.status === 200 && (await faultOf(IDS[2])) === 'drop' && row(IDS[2]).status === 'failed', r);

  // ---- S4: denied retry (synthetic 403), nothing changes
  r = await reset(IDS[3]); before = snap(IDS[3]);
  const s4 = await retry(IDS[3]);
  check('S4 retry is denied with a synthetic 403', r.status === 200 && s4.status === 403, s4);
  check('S4 row and history unchanged after the denial', snap(IDS[3]) === before, { before, after: snap(IDS[3]) });
  r = await reset(IDS[3]);
  check('S4 reset verified and deny re-armed', r.status === 200 && (await faultOf(IDS[3])) === 'deny', r);

  // ---- S5: saved 4/3 control
  r = await reset(IDS[4]); const c = row(IDS[4]);
  check('S5 control is saved 4/3', r.status === 200 && c.status === 'completed' && c.comm === 4 && c.mdm === 3 && c.ti === false, c);
  const s5 = await retry(IDS[4]);
  check('S5 Retry keeps the saved 4/3', same(row(IDS[4]), c), { s5, row: row(IDS[4]) });

  // ---- leave every scenario fresh
  for (const id of IDS) { r = await reset(id); if (r.status !== 200) check(`final reset ${id}`, false, r); }
  const fin = (await harness(GW, 'scenarios')).body;
  check('all five scenarios end fresh (0 runs, default faults armed)', fin.every((x) => x.runs === 0 && (x.chaos ?? null) === (x.default_fault ?? null)) && IDS.every((id) => dbState(id).row_matches_initial), fin.map((x) => [x.position, x.runs, x.chaos]));
} finally { try { uninject(); } catch { /* already clean */ } }
const failed = results.filter((x) => !x.ok); console.log(`\n${results.length - failed.length}/${results.length} harness checks passed`);
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(results, null, 1));
process.exit(failed.length ? 1 : 0);
