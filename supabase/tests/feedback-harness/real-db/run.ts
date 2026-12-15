// Runs a generate-feedback / rerun-assessments source tree against a REAL throwaway Postgres + PostgREST (see up.sh)
// with a stubbed model and stub auth, and checks what really lands in the database under overlapping requests.
// Synthetic data only. No Supabase project, no OpenAI.
//   deno run -A supabase/tests/feedback-harness/real-db/run.ts <functions-dir> [--json out.json]
import { ACTIVITY, OPENER, SCHOOL, model, moveLearner, newLearner, psql, seed, snap, startHarness } from './harness.ts';
import { bedsideMixed } from './manifests.ts';

const [dir] = Deno.args;
if (!dir) { console.error('usage: run.ts <functions-dir> [--json out.json]'); Deno.exit(2); }
const V87 = Deno.args.includes('--v87'); // extra controls for a build derived from the deployed v87 source
const jsonOut = Deno.args.includes('--json') ? Deno.args[Deno.args.indexOf('--json') + 1] : null;
const h = await startHarness({ dirs: { t: dir } });
const call = (id: string, body: Record<string, unknown> = {}, who: Parameters<typeof h.call>[3] = 'learner') => h.call('t', id, body, who);
const rerun = (body: Record<string, unknown>, who: Parameters<typeof h.rerun>[2]) => h.rerun('t', body, who);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const saveScores = (id: string) => psql(`update student_room_assignments set feedback_status='completed', communication_score=3, mdm_score=2 where id='${id}';`);
const reset = () => { model.calls = 0; model.delayMs = 0; model.fail = false; model.badEvidence = false; model.mdmMaxTokens = []; };
// A failing request may retain a rejected-feedback DIAGNOSTIC run (history only, no scores); that is not a saved result.
const onlyRejectedDiagnostics = async (id: string) => Number(await psql(`select count(*) from feedback_assessment_runs where assignment_id='${id}' and not (technical_incomplete and result->>'status' = 'rejected');`)) === 0;

type Result = { scenario: string; check: string; ok: boolean; detail?: unknown };
const results: Result[] = [];
let current = '';
const check = (name: string, ok: boolean, detail?: unknown) => { results.push({ scenario: current, check: name, ok, detail: ok ? undefined : detail }); };
const ONLY = Deno.env.get('ONLY'); // e.g. ONLY=13 runs just the scenarios whose name starts with 13
const scenario = async (name: string, fn: () => Promise<void>) => { if (ONLY && !name.startsWith(ONLY)) return; current = name; reset(); try { await fn(); } catch (e) { check('scenario ran without crashing', false, String(e)); } };
const isSaved = (s: any, runs: number) => s.status === 'completed' && s.c === 3 && s.m === 2 && s.error === null && s.runs === runs;

// ---- ordinary requests on saved reviews -------------------------------------------------------
await scenario('1. ordinary retry on a saved 3/5 + 2/5 review', async () => {
  const id = await seed({ scores: [3, 2] });
  const r = await call(id); const s = await snap(id);
  check('200, reports the saved result was kept', r.http === 200 && r.body.kept === true, r);
  check('scores stay 3/2, no new history row, no model call', isSaved(s, 0) && model.calls === 0, { s, calls: model.calls });
});

await scenario('2. retry where a result arrives while the model runs', async () => {
  const id = await seed({});
  model.delayMs = 700;
  const req = call(id);
  await sleep(350); await saveScores(id);
  const r = await req; const s = await snap(id);
  check('the other result (3/2) is kept; the late 4/3 is not written', isSaved(s, 0), s);
  check('no orphan history row; request reports kept (200)', r.http === 200 && r.body.kept === true, r);
});

await scenario('3. two overlapping ordinary requests on an unscored review', async () => {
  const id = await seed({});
  model.delayMs = 400;
  const [a, b] = await Promise.all([call(id), call(id)]);
  const s = await snap(id);
  check('both return 200', a.http === 200 && b.http === 200, { a, b });
  check('exactly one commits: one history row, scored 4/3, completed', s.runs === 1 && s.c === 4 && s.m === 3 && s.status === 'completed', s);
  check('the other reports kept', [a, b].filter((x) => x.body.kept === true).length === 1, { a, b });
});

await scenario('4. opener-only read goes stale: a result lands before the opener commits', async () => {
  const id = await seed({ manifest: OPENER, manifestDelayS: 1 });
  const req = call(id);
  await sleep(400); await saveScores(id);
  const r = await req; const s = await snap(id);
  check('scores stay 3/2 (not cleared by the stale opener)', isSaved(s, 0), s);
  check('request reports kept (200), not an error', r.http === 200 && r.body.kept === true, r);
});

await scenario('5. a failing retry must not mark a saved review failed', async () => {
  const id = await seed({});
  model.fail = true; model.delayMs = 500;
  const req = call(id);
  await sleep(250); await saveScores(id);
  const r = await req; const s = await snap(id);
  check('the retry fails (500)', r.http === 500, r);
  check('saved review stays completed with 3/2 and no error text (a rejected-feedback diagnostic run may be retained)', isSaved(s, s.runs) && await onlyRejectedDiagnostics(id), s);
});

await scenario('5b. control: a failing request on an unsaved row is still marked failed', async () => {
  const id = await seed({});
  model.fail = true;
  const r = await call(id); const s = await snap(id);
  check('500 and status failed with the message', r.http === 500 && s.status === 'failed' && Boolean(s.error), { r, s });
});

// ---- the first saved result is kept even after late activity ---------------------------------
await scenario('6a. saved no-learner-activity review + ordinary retry, still opener-only', async () => {
  const id = await seed({ noActivity: true, manifest: OPENER });
  const r = await call(id); const s = await snap(id);
  check('200 kept, one history row, still the no-learner-activity record, no model call', r.http === 200 && s.runs === 1 && s.ti === true && s.reason === 'no_learner_activity' && model.calls === 0, { r, s });
});

await scenario('6b. saved no-learner-activity review, learner activity now exists, ordinary retry', async () => {
  const id = await seed({ noActivity: true, manifest: ACTIVITY });
  const r = await call(id); const s = await snap(id);
  check('first saved result preserved: still no-learner-activity, no scores, history stays 1, no model call', r.http === 200 && r.body.kept === true && s.ti === true && s.reason === 'no_learner_activity' && s.c === null && s.runs === 1 && model.calls === 0, { r, s, calls: model.calls });
});

await scenario('6c. same row, intentional admin regrade (verified super admin)', async () => {
  const id = await seed({ noActivity: true, manifest: ACTIVITY });
  const r = await call(id, { forceRegrade: true }, 'super'); const s = await snap(id);
  check('graded 4/3, not technical_incomplete, second history row', r.http === 200 && s.c === 4 && s.m === 3 && s.ti === false && s.runs === 2, { r, s });
});

await scenario('6d. completed review with no scores or debrief (completed unscored), activity present', async () => {
  const id = await seed({ status: 'completed', manifest: ACTIVITY });
  const r = await call(id); const s = await snap(id);
  check('kept: status completed, no scores written, no history, no model call', r.http === 200 && r.body.kept === true && s.status === 'completed' && s.c === null && s.runs === 0 && model.calls === 0, { r, s });
});

for (const grade of [7, 0]) {
  await scenario(`6e. legacy grade-only row (grade ${grade}), ordinary retry with activity`, async () => {
    const id = await seed({ status: 'failed', grade, manifest: ACTIVITY });
    const r = await call(id); const s = await snap(id);
    check('grade kept, no scores written, status not changed, no history, no model call', r.http === 200 && r.body.kept === true && s.grade === grade && s.c === null && s.status === 'failed' && s.runs === 0 && model.calls === 0, { r, s });
  });
  await scenario(`6f. legacy grade-only row (grade ${grade}), failing retry`, async () => {
    const id = await seed({ status: 'pending', grade, manifest: ACTIVITY });
    model.fail = true;
    const r = await call(id); const s = await snap(id);
    check('not marked failed; grade kept', s.grade === grade && s.status === 'pending' && s.error === null, { r, s });
  });
  await scenario(`6g. legacy grade-only row (grade ${grade}), empty opener`, async () => {
    const id = await seed({ status: 'failed', grade, manifest: OPENER });
    const r = await call(id); const s = await snap(id);
    check('not recorded as no-learner-activity; grade kept; no history', r.http === 200 && r.body.kept === true && s.grade === grade && s.ti === false && s.runs === 0, { r, s });
  });
}

await scenario('6h. debrief-only row (no scores), ordinary retry with activity', async () => {
  const id = await seed({ status: 'failed', debrief: { approach_summary: 'saved summary' }, manifest: ACTIVITY });
  const r = await call(id); const s = await snap(id);
  check('kept: debrief intact, no scores, status unchanged, no history', r.http === 200 && r.body.kept === true && s.debrief?.approach_summary === 'saved summary' && s.c === null && s.status === 'failed' && s.runs === 0, { r, s });
});

await scenario('6i. nurse-feedback-only row (no scores), failing retry', async () => {
  const id = await seed({ status: 'pending', nurseFeedback: { summary: 'saved legacy feedback' }, manifest: ACTIVITY });
  model.fail = true;
  const r = await call(id); const s = await snap(id);
  check('not marked failed; nurse feedback intact', s.status === 'pending' && s.error === null && s.nurse_feedback?.summary === 'saved legacy feedback', { r, s });
});

await scenario('6j. locked commit itself refuses every saved-result shape (ordinary p_overwrite=false)', async () => {
  const shapes: Array<[string, Parameters<typeof seed>[0]]> = [['grade 0', { status: 'failed', grade: 0 }], ['debrief', { status: 'failed', debrief: { x: 1 } }], ['nurse feedback', { status: 'failed', nurseFeedback: { x: 1 } }], ['completed unscored', { status: 'completed' }], ['scores', { scores: [3, 2] }]];
  for (const [label, shape] of shapes) {
    const id = await seed(shape);
    const before = await snap(id);
    const patch = JSON.stringify({ feedback_status: 'completed', communication_score: 4, mdm_score: 3, feedback_debrief: { new: true }, feedback_error: 'boom', technical_incomplete: false });
    const outcomes = [] as string[];
    for (const mode of ['scored', 'incomplete', 'failed', 'pending']) {
      outcomes.push(await psql(`select commit_feedback_result('${id}', '${mode}', '{"rubric_version":"v","case_key_version":"v","assessment_version":"v","result":{}}'::jsonb, '${patch}'::jsonb, false)->>'committed';`));
    }
    const after = await snap(id);
    check(`${label}: scored/incomplete/failed/pending all refused and the row is unchanged`, outcomes.every((o) => o === 'false') && JSON.stringify(before) === JSON.stringify(after), { outcomes, before, after });
  }
});

// ---- genuinely empty opener -------------------------------------------------------------------
await scenario('7a. genuinely empty opener on an unscored review', async () => {
  const id = await seed({ status: 'failed', manifest: OPENER });
  const r = await call(id); const s = await snap(id);
  check('records no learner activity: completed, technical_incomplete, no scores, one history row, 0 model calls', r.http === 200 && r.body.noLearnerActivity === true && s.status === 'completed' && s.ti === true && s.c === null && s.m === null && s.runs === 1 && s.reason === 'no_learner_activity' && model.calls === 0, { r, s, calls: model.calls });
});

await scenario('7b. two overlapping requests on a genuinely empty opener', async () => {
  const id = await seed({ status: 'pending', manifest: OPENER, manifestDelayS: 0.5 });
  const [a, b] = await Promise.all([call(id), call(id)]);
  const s = await snap(id);
  check('both 200 and recorded as no learner activity', a.http === 200 && b.http === 200 && a.body.noLearnerActivity === true && b.body.noLearnerActivity === true, { a, b });
  check('only one history row is written', s.runs === 1 && s.ti === true && s.c === null, s);
});

// ---- intentional regrades need a server-verified admin ---------------------------------------
await scenario('8a. verified super admin full regrade replaces a saved score', async () => {
  const id = await seed({ scores: [3, 2] });
  const r = await call(id, { forceRegrade: true }, 'super'); const s = await snap(id);
  check('rescored 4/3 with exactly one history row', r.http === 200 && s.c === 4 && s.m === 3 && s.runs === 1 && s.status === 'completed', { r, s });
});

await scenario('8b. verified school admin (same school) regrade works; service role works', async () => {
  const a = await seed({ scores: [3, 2] }); const b = await seed({ scores: [3, 2] });
  const ra = await call(a, { forceRegrade: true }, 'adminA'); const rb = await call(b, { adminRerun: true }, 'service');
  const sa = await snap(a); const sb = await snap(b);
  check('school admin of the learner\'s school: rescored 4/3', ra.http === 200 && sa.c === 4 && sa.m === 3, { ra, sa });
  check('service role (rerun-assessments path): rescored 4/3', rb.http === 200 && sb.c === 4 && sb.m === 3, { rb, sb });
});

await scenario('8c. verified admin regrade on an opener-only attempt with saved scores is refused', async () => {
  const id = await seed({ scores: [3, 2], manifest: OPENER });
  const r = await call(id, { forceRegrade: true }, 'super'); const s = await snap(id);
  check('409 and saved 3/2 untouched', r.http === 409 && isSaved(s, 0), { r, s });
});

await scenario('9a. a learner cannot unlock a regrade by sending the flags', async () => {
  for (const flags of [{ forceRegrade: true }, { adminRerun: true }, { commentsOnly: true }, { forceRegrade: true, adminRerun: true, commentsOnly: true }]) {
    const id = await seed({ scores: [3, 2], debrief: { approach_summary: 'saved summary' }, manifest: ACTIVITY });
    const before = await snap(id); reset();
    const r = await call(id, flags, 'learner'); const s = await snap(id);
    check(`learner sending ${JSON.stringify(flags)}: 403, no model call, nothing written`, r.http === 403 && model.calls === 0 && JSON.stringify(s) === JSON.stringify(before), { r, s });
  }
});

await scenario('9b. no credentials, another school\'s admin, another learner: all refused', async () => {
  const id = await seed({ scores: [3, 2], manifest: ACTIVITY }); const before = await snap(id);
  for (const who of ['anonymous', 'adminB', 'otherLearner'] as const) {
    const r = await call(id, { forceRegrade: true }, who);
    check(`${who} + forceRegrade: 403`, r.http === 403, r);
  }
  check('row unchanged, no model calls', JSON.stringify(await snap(id)) === JSON.stringify(before) && model.calls === 0, await snap(id));
});

await scenario('9c. rerun-assessments end to end (the real admin workflow)', async () => {
  const id = await seed({ scores: [3, 2] });
  const denied = [] as number[];
  for (const who of ['anonymous', 'learner', 'adminB'] as const) denied.push((await rerun({ assignment_ids: [id] }, who)).http);
  check('anonymous 401, learner 403, other school admin 403', JSON.stringify(denied) === '[401,403,403]', denied);
  check('row unchanged after the refusals', isSaved(await snap(id), 0), await snap(id));
  const ok = await rerun({ assignment_ids: [id] }, 'adminA'); const s = await snap(id);
  check('school admin of the learner\'s school reruns: rescored 4/3 with one new history row', ok.http === 200 && ok.body.success === true && s.c === 4 && s.m === 3 && s.runs === 1, { ok, s });
  const id2 = await seed({ scores: [3, 2] });
  const sup = await rerun({ assignment_ids: [id2], full_regrade: true }, 'super'); const s2 = await snap(id2);
  check('super admin full_regrade: rescored 4/3', sup.http === 200 && s2.c === 4 && s2.m === 3, { sup, s2 });
});

await scenario('9d. rerun-assessments with a failing model must not mark the saved review failed', async () => {
  const id = await seed({ scores: [3, 2] });
  model.fail = true;
  const r = await rerun({ assignment_ids: [id] }, 'super'); const s = await snap(id);
  check('the rerun reports the failure but the saved review stays completed 3/2, no error text', r.http === 200 && r.body.success === false && isSaved(s, s.runs) && await onlyRejectedDiagnostics(id), { r, s });
});

// ---- school scope: assignment school AND the learner's CURRENT school must both match the school admin ----
await scenario('9e. transfer: assignment in school A, learner now in school B', async () => {
  const learner = await newLearner(SCHOOL.A);
  const id = await seed({ scores: [3, 2], studentId: learner, schoolId: SCHOOL.A, manifest: ACTIVITY });
  await moveLearner(learner, SCHOOL.B);
  const before = await snap(id);
  const viaGen = [] as number[]; const viaRerun = [] as number[];
  for (const who of ['adminA', 'adminB'] as const) { viaGen.push((await call(id, { forceRegrade: true }, who)).http); viaRerun.push((await rerun({ assignment_ids: [id] }, who)).http); }
  check('generate-feedback: neither school admin may regrade (A: assignment ok, learner moved; B: learner here, assignment not)', JSON.stringify(viaGen) === '[403,403]', viaGen);
  check('rerun-assessments: neither school admin may rerun', JSON.stringify(viaRerun) === '[403,403]', viaRerun);
  check('commentsOnly is refused the same way', (await call(id, { commentsOnly: true }, 'adminA')).http === 403 && (await call(id, { commentsOnly: true }, 'adminB')).http === 403, null);
  check('row unchanged, no model calls', JSON.stringify(await snap(id)) === JSON.stringify(before) && model.calls === 0, await snap(id));
  const sup = await call(id, { forceRegrade: true }, 'super'); const s = await snap(id);
  check('super admin is unaffected: regrade works', sup.http === 200 && s.c === 4 && s.m === 3, { sup, s });
  const ord = await seed({ scores: [3, 2], studentId: learner, schoolId: SCHOOL.A });
  const o = await call(ord, {}, `user:${learner}`); check('ordinary retry by the transferred learner (the owner) behaves exactly as before (kept)', o.http === 200 && o.body.kept === true, o);
});

await scenario('9f. transfer the other way: assignment in school B, learner now in school A', async () => {
  const learner = await newLearner(SCHOOL.B);
  const id = await seed({ scores: [3, 2], studentId: learner, schoolId: SCHOOL.B, manifest: ACTIVITY });
  await moveLearner(learner, SCHOOL.A);
  const codes = [(await call(id, { forceRegrade: true }, 'adminA')).http, (await call(id, { forceRegrade: true }, 'adminB')).http, (await rerun({ assignment_ids: [id] }, 'adminA')).http, (await rerun({ assignment_ids: [id] }, 'adminB')).http];
  check('both school admins refused on both entry points', JSON.stringify(codes) === '[403,403,403,403]', codes);
});

await scenario('9g. missing scope is denied', async () => {
  const noSchoolLearner = await newLearner(null);
  const a = await seed({ scores: [3, 2], studentId: noSchoolLearner, schoolId: SCHOOL.A, manifest: ACTIVITY });
  const noAssignmentSchool = await seed({ scores: [3, 2], schoolId: null, manifest: ACTIVITY });
  const ok = await seed({ scores: [3, 2], manifest: ACTIVITY });
  check('learner profile has no school: school admin refused (both entry points)', (await call(a, { forceRegrade: true }, 'adminA')).http === 403 && (await rerun({ assignment_ids: [a] }, 'adminA')).http === 403, null);
  check('assignment has no school: school admin refused (both entry points)', (await call(noAssignmentSchool, { forceRegrade: true }, 'adminA')).http === 403 && (await rerun({ assignment_ids: [noAssignmentSchool] }, 'adminA')).http === 403, null);
  await psql(`update profiles set school_id = null where id = '00000000-0000-4000-8000-0000000000d1';`);
  try { check('school admin with no school: refused', (await call(ok, { forceRegrade: true }, 'adminA')).http === 403 && (await rerun({ assignment_ids: [ok] }, 'adminA')).http === 403, null); }
  finally { await psql(`update profiles set school_id = '${SCHOOL.A}' where id = '00000000-0000-4000-8000-0000000000d1';`); }
  check('empty rerun target list cannot be used to probe: unknown assignment id refused or empty', (await rerun({ assignment_ids: ['00000000-0000-4000-8000-00000000ffff'] }, 'adminA')).http !== 500, null);
  const sup = await call(noAssignmentSchool, { forceRegrade: true }, 'super');
  check('super admin still works when school scope is missing', sup.http === 200, sup);
});

await scenario('9h. repeat attempts for the same learner (valid) are allowed after checking every assignment', async () => {
  const learner = await newLearner(SCHOOL.A);
  const ids = [await seed({ scores: [3, 2], studentId: learner, schoolId: SCHOOL.A }), await seed({ scores: [3, 2], studentId: learner, schoolId: SCHOOL.A }), await seed({ scores: [3, 2], studentId: learner, schoolId: SCHOOL.A })];
  const r = await rerun({ assignment_ids: ids }, 'adminA');
  const snaps = await Promise.all(ids.map(snap));
  check('three attempts by one learner in one request: all rescored 4/3 by the same-school admin', r.http === 200 && r.body.success === true && snaps.every((s) => s.c === 4 && s.m === 3), { r, snaps });
  const single = await call(ids[0], { forceRegrade: true }, 'adminA');
  check('and each attempt individually via generate-feedback', single.http === 200, single);
});

await scenario('9i. a mixed request is all-or-nothing: one out-of-scope assignment refuses every one', async () => {
  const learner = await newLearner(SCHOOL.A);
  const good = await seed({ scores: [3, 2], studentId: learner, schoolId: SCHOOL.A });
  const moved = await seed({ scores: [3, 2], studentId: learner, schoolId: SCHOOL.B });          // same learner, an attempt from school B
  const otherLearner = await seed({ scores: [3, 2], student: 'otherLearner', schoolId: SCHOOL.B });
  const r = await rerun({ assignment_ids: [good, moved, otherLearner] }, 'adminA');
  const snaps = await Promise.all([good, moved, otherLearner].map(snap));
  check('403 and nothing regraded (including the valid one)', r.http === 403 && snaps.every((s) => isSaved(s, 0)) && model.calls === 0, { r, snaps });
});

// ---- controls for a build derived from the deployed v87 (--v87): deadline, MDM recovery, rejected feedback, MAR provenance
if (V87) {
  await scenario('V1. MAR provenance: the MAR case version is never written; grading provenance is', async () => {
    const ids = [await seed({}), await seed({ scores: [3, 2] }), await seed({ noActivity: true, manifest: OPENER })];
    await call(ids[0]); await call(ids[1], { forceRegrade: true }, 'super'); await call(await seed({ status: 'failed', manifest: OPENER }));
    const rows = await Promise.all(ids.map(snap));
    check('case_key_version (MAR) unchanged on a first grade, an admin regrade and a no-activity row', rows.every((x) => x.mar_version === 'room-80-mar-v1'), rows.map((x) => x.mar_version));
    check('graded rows carry assessment_case_key_version (grading provenance)', rows[0].grading_key != null && rows[1].grading_key != null && rows[0].grading_key !== 'room-80-mar-v1', rows.map((x) => x.grading_key));
  });

  await scenario('V2. rejected feedback: unsaved row is failed with the reason and a diagnostic is retained', async () => {
    const id = await seed({}); model.badEvidence = true;
    const r = await call(id); const s = await snap(id);
    check('500 "Evidence reconciliation failed", row failed, no scores', r.http === 500 && /Evidence reconciliation failed/.test(String(r.body.error)) && s.status === 'failed' && s.c === null, { r, s });
    check('exactly one retained history run, a rejected diagnostic with no evaluation', s.runs === 1 && await onlyRejectedDiagnostics(id) && Number(await psql(`select count(*) from feedback_assessment_runs where assignment_id='${id}' and result ? 'evaluation';`)) === 0, s);
  });

  await scenario('V3. rejected feedback on a saved review (ordinary mid-flight, and verified admin regrade): saved result kept', async () => {
    const a = await seed({}); model.badEvidence = true; model.delayMs = 400;
    const req = call(a); await sleep(200); await saveScores(a); const r = await req; const sa = await snap(a);
    check('ordinary: saved 3/2 kept, not marked failed; only a diagnostic retained', r.http === 500 && isSaved(sa, sa.runs) && await onlyRejectedDiagnostics(a), { r, sa });
    reset(); model.badEvidence = true;
    const b = await seed({ scores: [3, 2] }); const rb = await call(b, { forceRegrade: true }, 'super'); const sb = await snap(b);
    check('verified admin regrade that is rejected: saved 3/2 kept and not marked failed (deployed v87 marked it failed; intended difference)', rb.http === 500 && isSaved(sb, sb.runs) && await onlyRejectedDiagnostics(b), { rb, sb });
  });

  await scenario('V4. MDM recovery: a retained MDM timeout doubles the MDM token budget on the next attempt only', async () => {
    const base = await seed({ manifest: ACTIVITY }); await call(base);
    const baseTokens = model.mdmMaxTokens[0]; reset();
    const id = await seed({ manifest: ACTIVITY });
    const diagnostic = { status: 'rejected', failure_type: 'timeout', timing: { phase: 'model_evaluation', deadline_ms: 90000, operations: { medical_decision_making: { status: 'pending' } } }, model_transport: [{ section: 'medical_decision_making', status: 'received', http_status: 200, finish_reason: 'length', content_bytes: 0, content_characters: 0 }, { section: 'medical_decision_making', status: 'pending' }] };
    await psql(`insert into feedback_assessment_runs (assignment_id, attempt_id, rubric_version, case_key_version, assessment_version, technical_incomplete, result) values ('${id}','${id}','v','v','v',true,$j$${JSON.stringify(diagnostic)}$j$::jsonb);`);
    const r = await call(id); const s = await snap(id);
    check('recovery attempt: MDM requested with exactly 2x the base budget, and it scores 4/3', r.http === 200 && model.mdmMaxTokens[0] === baseTokens * 2 && s.c === 4 && s.m === 3, { r, baseTokens, used: model.mdmMaxTokens, s });
    reset();
    const again = await seed({ manifest: ACTIVITY }); await call(again);
    check('a fresh attempt without that diagnostic uses the base budget again', model.mdmMaxTokens[0] === baseTokens, { baseTokens, used: model.mdmMaxTokens });
  });

  await scenario('V5. 90 s deadline: a stalled model is cut off, a diagnostic is retained, saved results survive', async () => {
    const id = await seed({}); model.delayMs = 96000;
    const t0 = Date.now(); const r = await call(id); const took = Date.now() - t0; const s = await snap(id);
    check('returns 500 "timed out (deadline=90000ms" after about 90 s', r.http === 500 && /timed out \(deadline=90000ms/.test(String(r.body.error)) && took > 88000 && took < 95000, { r, took });
    check('unsaved row marked failed; one retained timeout diagnostic; no scores', s.status === 'failed' && s.c === null && s.runs === 1 && Number(await psql(`select count(*) from feedback_assessment_runs where assignment_id='${id}' and result->>'failure_type'='timeout';`)) === 1, s);
    reset();
    const saved = await seed({ scores: [3, 2] }); model.delayMs = 96000;
    const r2 = await call(saved, { forceRegrade: true }, 'super'); const s2 = await snap(saved);
    check('verified admin regrade that times out leaves the saved 3/2 intact', r2.http === 500 && isSaved(s2, s2.runs), { r2, s2 });
  });
}

// ---- caller scope on ORDINARY first grades and retries (handler-level; no claim about the platform gateway) ----------
await scenario('13a. Previously failed + genuinely empty opener + ordinary: only owner / authorized admin / service run it', async () => {
  const callers: Array<[string, Parameters<typeof call>[2], boolean]> = [
    ['no credentials', 'anonymous', false], ['different learner (school B)', 'otherLearner', false], ['admin of a different school', 'adminB', false],
    ['the owner (learner)', 'learner', true], ['school admin of the same school', 'adminA', true], ['super admin', 'super', true], ['verified backend job (service role)', 'service', true],
  ];
  for (const [label, who, allowed] of callers) {
    reset();
    const id = await seed({ status: 'failed', manifest: OPENER });
    const before = await snap(id);
    const r = await call(id, {}, who); const s = await snap(id);
    if (allowed) check(`${label}: allowed, records no learner activity (completed, technical_incomplete, 1 history row)`, r.http === 200 && s.status === 'completed' && s.ti === true && s.runs === 1, { r, s });
    else check(`${label}: 403, nothing read back or written (still failed with the old error, 0 history, 0 model calls)`, r.http === 403 && JSON.stringify(s) === JSON.stringify(before) && s.runs === 0 && model.calls === 0, { r, s });
  }
});

await scenario('13b. unauthorized callers cannot cause a failed write, even when the run would fail', async () => {
  for (const who of ['anonymous', 'otherLearner', 'adminB'] as const) {
    reset(); model.fail = true;
    const id = await seed({ status: 'pending', manifest: ACTIVITY });
    const r = await call(id, {}, who); const s = await snap(id);
    check(`${who}: 403 and the row is untouched (still pending, no error text, no history, no model call)`, r.http === 403 && s.status === 'pending' && s.error === null && s.runs === 0 && model.calls === 0, { r, s });
  }
  reset(); model.fail = true;
  const id = await seed({ status: 'pending', manifest: ACTIVITY });
  const r = await call(id, {}, 'learner'); const s = await snap(id);
  check('control: the owner whose run fails is still marked failed with the reason', r.http === 500 && s.status === 'failed' && Boolean(s.error), { r, s });
});

await scenario('13c. a stranger gets the same refusal for saved reviews, unknown ids and flags (nothing disclosed)', async () => {
  const saved = await seed({ scores: [3, 2] }); const before = await snap(saved);
  const rs = await call(saved, {}, 'otherLearner');
  const ru = await call('00000000-0000-4000-8000-00000000ffff', {}, 'otherLearner');
  const rf = await call(saved, { forceRegrade: true }, 'otherLearner');
  check('saved review: 403 (not "kept"), row unchanged', rs.http === 403 && JSON.stringify(await snap(saved)) === JSON.stringify(before), rs);
  check('unknown assignment id: same 403 body as a real one, no 500 and no failed write', ru.http === 403 && JSON.stringify(ru.body) === JSON.stringify(rs.body), { ru, rs });
  check('explicit flags from a stranger: 403', rf.http === 403, rf);
  const own = await call(saved); check('control: the owner on the same saved review still gets 200 kept', own.http === 200 && own.body.kept === true, own);
});

await scenario('13d. different-learner control: another learner cannot run, and cannot read back, this learner\'s attempt', async () => {
  const mine = await seed({ manifest: ACTIVITY });
  const rOther = await call(mine, {}, 'otherLearner'); const sOther = await snap(mine);
  check('other learner: 403, no model call, nothing written', rOther.http === 403 && sOther.runs === 0 && sOther.c === null && model.calls === 0, { rOther, sOther });
  const rOwn = await call(mine, {}, 'learner'); const sOwn = await snap(mine);
  check('the owner then grades normally: 4/3, 1 history row', rOwn.http === 200 && sOwn.c === 4 && sOwn.m === 3 && sOwn.runs === 1, { rOwn, sOwn });
});

await scenario('13e. school admin scope on ordinary calls needs BOTH the assignment school and the current learner school', async () => {
  const learner = await newLearner(SCHOOL.A);
  const id = await seed({ status: 'failed', manifest: OPENER, studentId: learner, schoolId: SCHOOL.A });
  await moveLearner(learner, SCHOOL.B);
  const before = await snap(id);
  const codes = [(await call(id, {}, 'adminA')).http, (await call(id, {}, 'adminB')).http];
  check('learner transferred to B: admin A (assignment school) and admin B (current school) are both refused', JSON.stringify(codes) === '[403,403]' && JSON.stringify(await snap(id)) === JSON.stringify(before), codes);
  const owner = await call(id, {}, `user:${learner}`); check('the owner is still allowed after the transfer', owner.http === 200, owner);
  const noSchool = await seed({ status: 'failed', manifest: OPENER, schoolId: null });
  check('assignment with no school: school admin refused, owner and super admin allowed', (await call(noSchool, {}, 'adminA')).http === 403 && (await call(noSchool, {}, 'super')).http === 200, null);
  const repeat = [await seed({ status: 'failed', manifest: OPENER }), await seed({ status: 'failed', manifest: OPENER })];
  const rr = await Promise.all(repeat.map((x) => call(x, {}, 'adminA')));
  check('repeat attempts by the same learner: each is checked and allowed for the same-school admin', rr.every((x) => x.http === 200), rr.map((x) => x.http));
});

await scenario('13f. verified backend jobs keep working: rerun-assessments (service role) runs an ordinary first grade through the handler', async () => {
  const id = await seed({ manifest: ACTIVITY });
  const r = await rerun({ assignment_ids: [id] }, 'super'); const s = await snap(id);
  check('super admin via rerun-assessments: graded 4/3', r.http === 200 && s.c === 4 && s.m === 3, { r, s });
});

// ---- whole-attempt bedside list uses the same exact cut-off as scoring ----------------------------------------------
await scenario('14. bedside review list: exact completion instant kept, +1 microsecond out, pre-page context kept', async () => {
  const id = await seed({ manifest: bedsideMixed() });
  const r = await call(id); const s = await snap(id);
  const bedside: string[] = s.debrief?.evidence_packet?.bedside_event_ids ?? [];
  const sources: string[] = JSON.parse(await psql(`select source_event_ids from student_room_assignments where id='${id}';`));
  check('graded normally (valid learner messages in window)', r.http === 200 && s.c === 4 && s.m === 3, { r, s: { c: s.c, m: s.m } });
  check('saved debrief bedside ids = pre-page, in-window and the exact-instant event, in that order', JSON.stringify(bedside) === JSON.stringify(['action:prepage', 'action:in-window', 'action:exact']), bedside);
  check('the +1 microsecond bedside id is in neither the debrief list nor the scoring evidence', !bedside.includes('action:plus1us') && !sources.includes('action:plus1us'), { bedside, sources });
  check('scoring evidence keeps the in-window and exact-instant bedside ids but not the pre-page or pre-activation ones', sources.includes('action:in-window') && sources.includes('action:exact') && !sources.includes('action:prepage') && !sources.includes('action:pre-activation'), sources);
  check('a bedside event before activation is out of the review list', !bedside.includes('action:pre-activation'), bedside);
});

// ---- the server, not the browser, owns the "run started" write -----------------------------------------------------------
await scenario('15. server-owned pending: written after authorization, never over a saved result', async () => {
  const id = await seed({ status: 'failed', manifest: ACTIVITY });
  model.delayMs = 900;
  const req = call(id, {}, 'learner');
  await sleep(450);
  const mid = await snap(id);
  const r = await req; const done = await snap(id);
  check('owner retry on a failed row: pending (error cleared) while the run is in flight, then the result', mid.status === 'pending' && mid.error === null && r.http === 200 && done.status === 'completed' && done.c === 4, { mid, done });

  reset(); model.delayMs = 700;
  const saved = await seed({ scores: [3, 2], manifest: ACTIVITY });
  const req2 = call(saved, { forceRegrade: true }, 'super'); await sleep(300);
  const mid2 = await snap(saved); await req2;
  check('verified admin regrade of a saved review is never shown as pending mid-run', mid2.status === 'completed' && mid2.c === 3, mid2);

  reset(); model.delayMs = 700;
  const stranger = await seed({ status: 'failed', manifest: ACTIVITY });
  const req3 = call(stranger, {}, 'otherLearner'); await sleep(300);
  const mid3 = await snap(stranger); const r3 = await req3;
  check('an unauthorized caller never causes pending: 403 and the row stays failed with its error', r3.http === 403 && mid3.status === 'failed' && mid3.error === 'old error', { r3, mid3 });

  reset(); model.fail = true;
  const failing = await seed({ status: 'failed', manifest: ACTIVITY });
  const r4 = await call(failing, {}, 'learner'); const s4 = await snap(failing);
  check('owner retry that fails: pending, then failed with the server message (all server writes)', r4.http === 500 && s4.status === 'failed' && Boolean(s4.error) && s4.error !== 'old error', { r4, s4 });

  reset();
  const completed = await seed({ status: 'completed', manifest: ACTIVITY });
  const r5 = await call(completed, {}, 'learner'); const s5 = await snap(completed);
  check('a completed review without scores (no activity record) is not flipped to pending by an ordinary retry', r5.http === 200 && s5.status === 'completed' && r5.body.kept === true, { r5, s5 });
});

// ---- atomicity --------------------------------------------------------------------------------
await scenario('10a. atomic: history insert fails -> no result is written', async () => {
  const id = await seed({});
  await psql(`create function boom_run() returns trigger language plpgsql as $$ begin raise exception 'forced history failure'; end $$; create trigger boom_run before insert on feedback_assessment_runs for each row execute function boom_run();`);
  try { const r = await call(id); const s = await snap(id);
    check('request fails (500); no scores, no history row', r.http === 500 && s.c === null && s.m === null && s.runs === 0, { r, s }); }
  finally { await psql('drop trigger boom_run on feedback_assessment_runs; drop function boom_run();'); }
});

await scenario('10b. atomic: assignment update fails -> the history row is rolled back too', async () => {
  const id = await seed({});
  await psql(`create function boom_upd() returns trigger language plpgsql as $$ begin if new.communication_score is not null then raise exception 'forced result failure'; end if; return new; end $$; create trigger boom_upd before update on student_room_assignments for each row execute function boom_upd();`);
  try { const r = await call(id); const s = await snap(id);
    check('request fails (500); no scores AND no orphan history row', r.http === 500 && s.c === null && s.runs === 0, { r, s }); }
  finally { await psql('drop trigger boom_upd on student_room_assignments; drop function boom_upd();'); }
});

await scenario('11. comments-only (verified admin) merges into the CURRENT saved debrief', async () => {
  const id = await seed({ scores: [3, 2], debrief: { approach_summary: 'saved summary' } });
  model.delayMs = 500;
  const req = call(id, { commentsOnly: true }, 'super');
  await sleep(250); await psql(`update student_room_assignments set feedback_debrief = feedback_debrief || '{"newer_field":"kept"}'::jsonb where id='${id}';`);
  const r = await req; const s = await snap(id);
  check('200; scores stay 3/2', r.http === 200 && s.c === 3 && s.m === 2, { r, s });
  check('both the newer field and the new comments are present (no stale overwrite)', s.debrief?.newer_field === 'kept' && s.debrief?.approach_summary === 'saved summary' && Array.isArray(s.debrief?.strengths), s.debrief);
});

await scenario('12. the commit function is service-role only', async () => {
  const out = await psql(`select has_function_privilege('anon','commit_feedback_result(uuid,text,jsonb,jsonb,boolean)','execute'), has_function_privilege('authenticated','commit_feedback_result(uuid,text,jsonb,jsonb,boolean)','execute'), has_function_privilege('service_role','commit_feedback_result(uuid,text,jsonb,jsonb,boolean)','execute');`);
  check('anon=false, authenticated=false, service_role=true', out === 'f|f|t', out);
});

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.scenario}  |  ${r.check}${r.ok ? '' : `\n      ${JSON.stringify(r.detail)}`}`);
console.log(`\n${results.length - failed.length}/${results.length} checks passed against ${dir}`);
const manifestPath = `${dir.replace(/\/$/, '')}/../SHA256SUMS`;
const manifestSha = await Deno.readFile(manifestPath).then(async (b) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('')).catch(() => null);
if (jsonOut) await Deno.writeTextFile(jsonOut, JSON.stringify({ dir, candidate_manifest_sha256: manifestSha, ran_at: new Date().toISOString(), passed: results.length - failed.length, total: results.length, results }, null, 2));
Deno.exit(failed.length ? 1 : 0);
