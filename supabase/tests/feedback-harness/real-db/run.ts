// Runs a generate-feedback source tree against a REAL throwaway Postgres + PostgREST (see up.sh)
// with a stubbed model, and checks what really lands in the database under overlapping requests.
// Synthetic data only. No Supabase project, no OpenAI.
//   deno run -A supabase/tests/feedback-harness/real-db/run.ts <functions-dir> [--json out.json]
import { CONTROL, OPENER_ONLY } from '../fixtures.ts';

const [dir] = Deno.args;
if (!dir) { console.error('usage: run.ts <functions-dir> [--json out.json]'); Deno.exit(2); }
const jsonOut = Deno.args.includes('--json') ? Deno.args[Deno.args.indexOf('--json') + 1] : null;

const b64 = (b: Uint8Array | string) => btoa(typeof b === 'string' ? b : String.fromCharCode(...b)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const secret = (await Deno.readTextFile('/tmp/pgg-jwt-secret')).trim();
const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
const signingInput = `${b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64(JSON.stringify({ role: 'service_role', exp: 4102444800 }))}`;
const serviceJwt = `${signingInput}.${b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput))))}`;

const psql = async (sql: string): Promise<string> => {
  const out = await new Deno.Command('docker', { args: ['exec', '-i', 'pgg-db', 'psql', '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], stdin: 'piped', stdout: 'piped', stderr: 'piped' }).spawn();
  const w = out.stdin.getWriter(); await w.write(new TextEncoder().encode(sql)); await w.close();
  const r = await out.output();
  if (!r.success) throw new Error(`psql failed: ${new TextDecoder().decode(r.stderr)}`);
  return new TextDecoder().decode(r.stdout).trim();
};

// ---- stubbed model -------------------------------------------------------------------------
const model = { calls: 0, delayMs: 0, fail: false };
const learnerIds = CONTROL.events.filter((e) => e.event_type === 'student_message').map((e) => e.event_id);
const component = (score: number | null, feedback: string, evidence: string[], reason: string | null = null) => ({ score, feedback, evidence_event_ids: evidence, not_scored_reason: reason });
const modelContent = (user: string) => {
  if (user.includes('COMMUNICATION SECTION')) return { communication_breakdown: { focused_information_gathering: component(2, 'Asked for vitals and glucose.', [learnerIds[0]]), closed_loop_team_communication: component(2, 'Asked to be called with the recheck.', [learnerIds[1]]), efficiency_deduction: component(0, 'No deduction.', []) }, learning_objectives: 'Recognized and treated hypoglycemia.' };
  if (user.includes('MEDICAL DECISION-MAKING SECTION')) return { clinical_reasoning_breakdown: { orders_monitoring_quality: component(2, 'Treated and planned a recheck.', [learnerIds[1]]), clinical_reasoning_documentation: component(1, 'Brief note.', [learnerIds[1]]), safety_deduction: component(0, 'No safety concern.', []) }, safety_result: { level: 'none', action: 'none', rationale: 'No unsafe action recorded.', evidence_event_ids: [] }, recommendations: ['Reassess after treatment.'] };
  return { strengths: [{ text: 'Checked glucose before treating.', evidence_event_ids: [learnerIds[0]] }, { text: 'Treated promptly with dextrose.', evidence_event_ids: [learnerIds[1]] }], improvements: [{ text: 'State a monitoring plan explicitly.', evidence_event_ids: [learnerIds[1]] }, { text: 'Document the reassessment time.', evidence_event_ids: [learnerIds[1]] }] };
};

const server = Deno.serve({ port: 0, onListen: () => {} }, async (req) => {
  const url = new URL(req.url);
  if (url.pathname.endsWith('/chat/completions')) {
    model.calls++;
    const body = await req.json();
    if (model.delayMs) await new Promise((r) => setTimeout(r, model.delayMs));
    if (model.fail) return new Response(JSON.stringify({ error: { message: 'stub model failure' } }), { status: 500, headers: { 'content-type': 'application/json' } });
    const content = JSON.stringify(modelContent(String(body.messages?.at(-1)?.content ?? '')));
    return new Response(JSON.stringify({ id: 'stub', object: 'chat.completion', created: 0, model: 'stub', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { headers: { 'content-type': 'application/json' } });
  }
  if (url.pathname.startsWith('/rest/v1/')) {
    const headers = new Headers(req.headers); headers.delete('apikey'); headers.delete('host'); headers.set('authorization', `Bearer ${serviceJwt}`);
    const res = await fetch(`http://127.0.0.1:55612/${url.pathname.slice('/rest/v1/'.length)}${url.search}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.text() });
    return new Response(res.body, { status: res.status, headers: res.headers });
  }
  return new Response('not found', { status: 404 });
});
const base = `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`;
Deno.env.set('SUPABASE_URL', base); Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', serviceJwt); Deno.env.set('OPENAI_API_KEY', 'stub'); Deno.env.set('OPENAI_BASE_URL', `${base}/v1`);
Deno.env.set('DENO_SERVE_ADDRESS', 'tcp:127.0.0.1:8138');
await import(new URL(`${dir.replace(/\/$/, '')}/generate-feedback/index.ts`, `file://${Deno.cwd()}/`).href);
await new Promise((r) => setTimeout(r, 300));

// ---- helpers --------------------------------------------------------------------------------
type Seed = { scores?: [number, number]; status?: 'pending' | 'failed' | 'completed'; manifest?: unknown; manifestDelayS?: number; noActivity?: boolean; debrief?: Record<string, unknown> };
const seed = async (s: Seed = {}): Promise<string> => {
  const completed = s.status === 'completed' || Boolean(s.scores);
  const id = await psql(`insert into student_room_assignments (room_id, status, student_progress_note, rubric_version, assessment_case_key_version, assessment_version, feedback_status, feedback_error, communication_score, mdm_score, technical_incomplete, feedback_debrief)
    values (80, 'completed', '', 'seed-rubric', 'seed-key', 'seed-assessment', '${s.status ?? (s.scores ? 'completed' : 'pending')}', ${s.status === 'failed' ? `'old error'` : 'null'}, ${s.scores?.[0] ?? 'null'}, ${s.scores?.[1] ?? 'null'}, ${s.noActivity ? 'true' : 'false'},
    ${s.debrief ? `$j$${JSON.stringify(s.debrief)}$j$::jsonb` : s.noActivity ? `'{"technical_incomplete":true,"reason":"no_learner_activity"}'::jsonb` : 'null'}) returning id;`);
  void completed;
  const first = id.split('\n')[0];
  await psql(`insert into fixture_manifest values ('${first}', $j$${JSON.stringify(s.manifest ?? CONTROL)}$j$::jsonb, ${s.manifestDelayS ?? 0});`);
  return first;
};
const snap = async (id: string) => JSON.parse(await psql(`select row_to_json(t) from (select feedback_status, feedback_error, communication_score::float c, mdm_score::float m, technical_incomplete ti, feedback_debrief->>'reason' reason, feedback_debrief as debrief, (select count(*)::int from feedback_assessment_runs r where r.assignment_id = a.id) runs from student_room_assignments a where id = '${id}') t;`));
const call = async (id: string, body: Record<string, unknown> = {}) => {
  const res = await fetch('http://127.0.0.1:8138/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ assignmentId: id, ...body }) });
  return { http: res.status, body: await res.json() as Record<string, any> };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reset = () => { model.calls = 0; model.delayMs = 0; model.fail = false; };

type Result = { scenario: string; check: string; ok: boolean; detail?: unknown };
const results: Result[] = [];
let current = '';
const check = (name: string, ok: boolean, detail?: unknown) => { results.push({ scenario: current, check: name, ok, detail: ok ? undefined : detail }); };
const scenario = async (name: string, fn: () => Promise<void>) => { current = name; reset(); try { await fn(); } catch (e) { check('scenario ran without crashing', false, String(e)); } };
const SAVED = { feedback_status: 'completed', c: 3, m: 2 };
const isSaved = (s: any, runs: number) => s.feedback_status === 'completed' && s.c === 3 && s.m === 2 && s.feedback_error === null && s.runs === runs;

// ---- scenarios ------------------------------------------------------------------------------
await scenario('1. ordinary retry on a saved 3/5 + 2/5 review', async () => {
  const id = await seed({ scores: [3, 2] });
  const r = await call(id);
  const s = await snap(id);
  check('request succeeds (200) and reports the saved result was kept', r.http === 200 && r.body.kept === true, r);
  check('scores stay 3/2, status completed, no new history row, no model call', isSaved(s, 0) && model.calls === 0, { s, calls: model.calls });
});

await scenario('2. retry where a result arrives while the model runs', async () => {
  const id = await seed({});
  model.delayMs = 700;
  const req = call(id);
  await sleep(350); await psql(`update student_room_assignments set feedback_status='completed', communication_score=3, mdm_score=2 where id='${id}';`);
  const r = await req; const s = await snap(id);
  check('the other result (3/2) is kept; the late 4/3 is not written', isSaved(s, 0), s);
  check('no orphan history row and the request reports kept (200)', r.http === 200 && r.body.kept === true, r);
});

await scenario('3. two overlapping ordinary requests on an unscored review', async () => {
  const id = await seed({});
  model.delayMs = 400;
  const [a, b] = await Promise.all([call(id), call(id)]);
  const s = await snap(id);
  check('both return 200', a.http === 200 && b.http === 200, { a, b });
  check('exactly one commits: one history row, scored 4/3, completed', s.runs === 1 && s.c === 4 && s.m === 3 && s.feedback_status === 'completed', s);
  check('the other reports kept', [a, b].filter((x) => x.body.kept === true).length === 1, { a, b });
});

await scenario('4. opener-only read goes stale: a result lands before the opener commits', async () => {
  const id = await seed({ manifest: OPENER_ONLY, manifestDelayS: 1 });
  const req = call(id);
  await sleep(400); await psql(`update student_room_assignments set feedback_status='completed', communication_score=3, mdm_score=2 where id='${id}';`);
  const r = await req; const s = await snap(id);
  check('scores stay 3/2 (not cleared by the stale opener)', isSaved(s, 0), s);
  check('the request reports kept (200), not an error', r.http === 200 && r.body.kept === true, r);
});

await scenario('5. a failing retry must not mark a saved review failed', async () => {
  const id = await seed({});
  model.fail = true; model.delayMs = 500;
  const req = call(id);
  await sleep(250); await psql(`update student_room_assignments set feedback_status='completed', communication_score=3, mdm_score=2 where id='${id}';`);
  const r = await req; const s = await snap(id);
  check('the retry fails (500)', r.http === 500, r);
  check('saved review stays completed with 3/2 and no error text', isSaved(s, 0), s);
});

await scenario('5b. control: a failing request on an unsaved row is still marked failed', async () => {
  const id = await seed({});
  model.fail = true;
  const r = await call(id); const s = await snap(id);
  check('500 and status failed with the message', r.http === 500 && s.feedback_status === 'failed' && Boolean(s.feedback_error), { r, s });
});

await scenario('6a. saved no-learner-activity review + ordinary retry, still opener-only', async () => {
  const id = await seed({ status: 'completed', noActivity: true, manifest: OPENER_ONLY });
  await psql(`insert into feedback_assessment_runs (assignment_id, attempt_id, rubric_version, case_key_version, assessment_version, technical_incomplete, result) values ('${id}','${id}','v','v','v',true,'{"reason":"no_learner_activity"}');`);
  const r = await call(id); const s = await snap(id);
  check('200, no second history row, still the no-learner-activity record, no model call', r.http === 200 && s.runs === 1 && s.ti === true && s.reason === 'no_learner_activity' && model.calls === 0, { r, s });
});

await scenario('6b. saved no-learner-activity review, learner activity now exists', async () => {
  const id = await seed({ status: 'completed', noActivity: true, manifest: CONTROL });
  const r = await call(id); const s = await snap(id);
  check('graded normally: scored 4/3, completed, not technical_incomplete, one history row', r.http === 200 && s.c === 4 && s.m === 3 && s.ti === false && s.runs === 1, { r, s });
});

await scenario('7a. genuinely empty opener on an unscored review', async () => {
  const id = await seed({ status: 'failed', manifest: OPENER_ONLY });
  const r = await call(id); const s = await snap(id);
  check('records no learner activity: completed, technical_incomplete, no scores, one history row, 0 model calls', r.http === 200 && r.body.noLearnerActivity === true && s.feedback_status === 'completed' && s.ti === true && s.c === null && s.m === null && s.runs === 1 && s.reason === 'no_learner_activity' && model.calls === 0, { r, s, calls: model.calls });
});

await scenario('7b. two overlapping requests on a genuinely empty opener', async () => {
  const id = await seed({ status: 'pending', manifest: OPENER_ONLY, manifestDelayS: 0.5 });
  const [a, b] = await Promise.all([call(id), call(id)]);
  const s = await snap(id);
  check('both 200 and recorded as no learner activity', a.http === 200 && b.http === 200 && a.body.noLearnerActivity === true && b.body.noLearnerActivity === true, { a, b });
  check('only one history row is written', s.runs === 1 && s.ti === true && s.c === null, s);
});

await scenario('8a. explicit admin full regrade replaces a saved score', async () => {
  const id = await seed({ scores: [3, 2] });
  const r = await call(id, { forceRegrade: true }); const s = await snap(id);
  check('rescored 4/3 with exactly one history row', r.http === 200 && s.c === 4 && s.m === 3 && s.runs === 1 && s.feedback_status === 'completed', { r, s });
});

await scenario('8b. rerun-assessments style request (adminRerun) replaces a saved score', async () => {
  const id = await seed({ scores: [3, 2] });
  const r = await call(id, { adminRerun: true, forceRegrade: false, commentsOnly: false }); const s = await snap(id);
  check('rescored 4/3 with one history row', r.http === 200 && s.c === 4 && s.m === 3 && s.runs === 1, { r, s });
});

await scenario('8c. explicit admin regrade on an opener-only attempt with saved scores is refused', async () => {
  const id = await seed({ scores: [3, 2], manifest: OPENER_ONLY });
  const r = await call(id, { forceRegrade: true }); const s = await snap(id);
  check('409 and saved 3/2 untouched', r.http === 409 && isSaved(s, 0), { r, s });
});

await scenario('9a. atomic: history insert fails -> no result is written', async () => {
  const id = await seed({});
  await psql(`create function boom_run() returns trigger language plpgsql as $$ begin raise exception 'forced history failure'; end $$; create trigger boom_run before insert on feedback_assessment_runs for each row execute function boom_run();`);
  try { const r = await call(id); const s = await snap(id);
    check('request fails (500); no scores, no history row', r.http === 500 && s.c === null && s.m === null && s.runs === 0, { r, s }); }
  finally { await psql('drop trigger boom_run on feedback_assessment_runs; drop function boom_run();'); }
});

await scenario('9b. atomic: assignment update fails -> the history row is rolled back too', async () => {
  const id = await seed({});
  await psql(`create function boom_upd() returns trigger language plpgsql as $$ begin if new.communication_score is not null then raise exception 'forced result failure'; end if; return new; end $$; create trigger boom_upd before update on student_room_assignments for each row execute function boom_upd();`);
  try { const r = await call(id); const s = await snap(id);
    check('request fails (500); no scores AND no orphan history row', r.http === 500 && s.c === null && s.runs === 0, { r, s }); }
  finally { await psql('drop trigger boom_upd on student_room_assignments; drop function boom_upd();'); }
});

await scenario('10. comments-only merges into the CURRENT saved debrief', async () => {
  const id = await seed({ scores: [3, 2], debrief: { approach_summary: 'saved summary' } });
  model.delayMs = 500;
  const req = call(id, { commentsOnly: true, adminRerun: true });
  await sleep(250); await psql(`update student_room_assignments set feedback_debrief = feedback_debrief || '{"newer_field":"kept"}'::jsonb where id='${id}';`);
  const r = await req; const s = await snap(id);
  check('200; scores stay 3/2', r.http === 200 && s.c === 3 && s.m === 2, { r, s });
  check('both the newer field and the new comments are present (no stale overwrite)', s.debrief?.newer_field === 'kept' && s.debrief?.approach_summary === 'saved summary' && Array.isArray(s.debrief?.strengths), s.debrief);
});

await scenario('11. the commit function is service-role only', async () => {
  const out = await psql(`select has_function_privilege('anon','commit_feedback_result(uuid,text,jsonb,jsonb,boolean)','execute'), has_function_privilege('authenticated','commit_feedback_result(uuid,text,jsonb,jsonb,boolean)','execute'), has_function_privilege('service_role','commit_feedback_result(uuid,text,jsonb,jsonb,boolean)','execute');`);
  check('anon=false, authenticated=false, service_role=true', out === 'f|f|t', out);
});

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.scenario}  |  ${r.check}${r.ok ? '' : `\n      ${JSON.stringify(r.detail)}`}`);
console.log(`\n${results.length - failed.length}/${results.length} checks passed against ${dir}`);
void SAVED;
if (jsonOut) await Deno.writeTextFile(jsonOut, JSON.stringify({ dir, passed: results.length - failed.length, total: results.length, results }, null, 2));
Deno.exit(failed.length ? 1 : 0);
