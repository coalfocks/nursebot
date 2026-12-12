// Interactive preview for PR #83: pick a synthetic starting review, an attempt, who is calling, a request and a
// mid-flight event; run it against the real generate-feedback / rerun-assessments source on a THROWAWAY Postgres
// (see up.sh) and see the database rows before/after. Runs the pre-fix build (PR head 87b8c49) side by side.
// Synthetic data only: stubbed model and auth, no Supabase/OpenAI, no secrets, nothing persistent.
//   deno run -A supabase/tests/feedback-harness/real-db/lab.ts <fixed-functions-dir> <before-functions-dir> [port]
import { ACTIVITY, OPENER, SCHOOL, model, moveLearner, newLearner, psql, seed, snap, startHarness, type Who } from './harness.ts';

const [afterDir, beforeDir, portArg] = Deno.args;
if (!afterDir || !beforeDir) { console.error('usage: lab.ts <fixed-functions-dir> <before-functions-dir> [port]'); Deno.exit(2); }
const html = await Deno.readTextFile(new URL('./lab.html', import.meta.url));
const lock = { busy: false };

type Params = { which: 'fixed' | 'before'; start: 'saved' | 'unscored' | 'failed' | 'no_activity' | 'grade_only' | 'grade_zero' | 'debrief_only'; attempt: 'activity' | 'opener'; caller: Who; request: 'ordinary' | 'force_regrade' | 'comments_only' | 'rerun_assessments'; midflight: 'none' | 'other_result' | 'second_request'; model: 'ok' | 'fails'; transferred?: boolean };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const h = await startHarness({
  dirs: { fixed: afterDir, before: beforeDir },
  port: Number(portArg ?? 55613),
  extra: async (req) => {
    const url = new URL(req.url);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    if (req.method === 'POST' && url.pathname === '/api/run') {
      const json = (d: unknown, status = 200) => new Response(JSON.stringify(d, null, 2), { status, headers: { 'content-type': 'application/json' } });
      if (lock.busy) return json({ error: 'another run is in progress, try again in a few seconds' }, 429);
      lock.busy = true;
      try { return json(await runScenario(await req.json())); } catch (e) { return json({ error: String(e) }, 500); } finally { lock.busy = false; }
    }
    return null;
  },
});
console.log(`lab on ${h.base}`);

async function runScenario(p: Params) {
  model.calls = 0; model.fail = p.model === 'fails'; model.delayMs = p.attempt === 'activity' ? 700 : 0;
  const manifestDelayS = p.attempt === 'opener' && p.midflight !== 'none' ? 1 : 0;
  const seeds = {
    saved: { scores: [3, 2] as [number, number], debrief: { approach_summary: 'saved summary' } },
    unscored: {}, failed: { status: 'failed' as const }, no_activity: { noActivity: true },
    grade_only: { status: 'failed' as const, grade: 7 }, grade_zero: { status: 'failed' as const, grade: 0 },
    debrief_only: { status: 'failed' as const, debrief: { approach_summary: 'saved summary' } },
  };
  // The assignment is always in school A. "Transferred" moves the learner's CURRENT profile to school B afterwards.
  const learner = await newLearner(SCHOOL.A);
  const id = await seed({ ...seeds[p.start], studentId: learner, schoolId: SCHOOL.A, manifest: p.attempt === 'opener' ? OPENER : ACTIVITY, manifestDelayS });
  if (p.transferred) await moveLearner(learner, SCHOOL.B);
  const before = await snap(id);
  const flags = p.request === 'force_regrade' ? { forceRegrade: true } : p.request === 'comments_only' ? { commentsOnly: true } : {};
  const send = () => p.request === 'rerun_assessments' ? h.rerun(p.which, { assignment_ids: [id] }, p.caller) : h.call(p.which, id, flags, p.caller);
  const reqs = [send()];
  let midNote = 'nothing else happens';
  if (p.midflight === 'second_request') { reqs.push(send()); midNote = 'a second identical request started at the same moment'; }
  if (p.midflight === 'other_result') {
    await sleep(p.attempt === 'opener' ? 400 : 350);
    await psql(`update student_room_assignments set feedback_status='completed', communication_score=3, mdm_score=2 where id='${id}';`);
    midNote = 'another request saved scores 3/5 + 2/5 while this one was running';
  }
  const responses = await Promise.all(reqs);
  const after = await snap(id);
  const fields = (r: any) => JSON.stringify([r.status, r.c, r.m, r.grade, r.debrief, r.nurse_feedback, r.error]);
  const hadSaved = before.c != null || before.m != null || before.grade != null || before.status === 'completed' || before.debrief != null || before.nurse_feedback != null || p.midflight === 'other_result';
  const refused = responses.every((r) => r.http === 401 || r.http === 403);
  const verdict: string[] = [];
  if (refused) verdict.push(`Refused (HTTP ${responses[0].http}): the caller is not a verified administrator for this assignment and learner (school admins need both the assignment's school and the learner's current school to match theirs). Nothing was written (${fields(before) === fields(after) && before.runs === after.runs ? 'row and history unchanged' : 'ROW CHANGED'}).`);
  else if (p.request === 'ordinary' && hadSaved) {
    const mid = p.midflight === 'other_result' ? { ...before, status: 'completed', c: 3, m: 2 } : before;
    verdict.push(fields(mid) === fields(after) ? 'Saved result preserved exactly as it was.' : 'The saved result was changed by an ordinary request.');
    if (after.runs > before.runs) verdict.push('A new history row was added.');
  } else if (p.request !== 'ordinary') verdict.push('Verified administrator: the intentional rerun is allowed to replace the saved result.');
  else verdict.push('Nothing saved yet, so the request is allowed to write the first result.');
  return { id, which: p.which, midflight: midNote, before, after, responses: responses.map((r) => ({ http: r.http, body: r.body })), model_calls: model.calls, verdict };
}
