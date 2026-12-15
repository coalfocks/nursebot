// Interactive preview for PR #83: pick a synthetic starting review, an attempt, who is calling, a request and a
// mid-flight event; run it against the real generate-feedback / rerun-assessments source on a THROWAWAY Postgres
// (see up.sh) and see the database rows before/after. Runs the pre-fix build (PR head 87b8c49) side by side.
// Synthetic data only: stubbed model and auth, no Supabase/OpenAI, no secrets, nothing persistent.
//   deno run -A supabase/tests/feedback-harness/real-db/lab.ts <candidate-dir> <deployed-functions-dir> [port] [evidence.json]
// <candidate-dir> holds functions/ (the guarded v87 scorer + paired rerun handler), the migration and a SHA256SUMS manifest.
import { LAB_ATTEMPTS, LAB_COMPLETION_NOTE } from './manifests.ts';
import { ACTIVITY, OPENER, SCHOOL, model, moveLearner, newLearner, psql, seed, snap, startHarness, type Who } from './harness.ts';

const [candidateDir, beforeDir, portArg, evidencePath] = Deno.args;
if (!candidateDir || !beforeDir) { console.error('usage: lab.ts <candidate-dir> <deployed-functions-dir> [port] [evidence.json]'); Deno.exit(2); }
const afterDir = `${candidateDir.replace(/\/$/, '')}/functions`;
const sha256 = async (path: string) => { const d = await crypto.subtle.digest('SHA-256', await Deno.readFile(path)); return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''); };
// Verify the files this lab actually loads against the candidate manifest, and hash the deployed copy for comparison.
const manifest = Object.fromEntries((await Deno.readTextFile(`${candidateDir}/SHA256SUMS`)).trim().split('\n').map((l) => { const [h, p] = l.split(/\s+/); return [p.replace(/^\.\//, ''), h]; }));
const mismatches: string[] = [];
for (const [p, h] of Object.entries(manifest)) if (await sha256(`${candidateDir}/${p}`) !== h) mismatches.push(p);
if (mismatches.length) { console.error('candidate does not match its manifest:', mismatches); Deno.exit(3); }
const info = {
  candidate: { files_verified: Object.keys(manifest).length, manifest_mismatches: mismatches, hashes: manifest },
  deployed_read_only_copy: { generate_feedback_v87: await sha256(`${beforeDir}/generate-feedback/index.ts`), rerun_assessments_v11: await sha256(`${beforeDir}/rerun-assessments/index.ts`) },
  suite: evidencePath ? JSON.parse(await Deno.readTextFile(evidencePath)) : null,
};
const html = await Deno.readTextFile(new URL('./lab.html', import.meta.url));
const lock = { busy: false };
const jobs = new Map<string, { status: string; result?: unknown; error?: string }>();

type Params = { which: 'fixed' | 'before'; start: 'saved' | 'unscored' | 'failed' | 'no_activity' | 'grade_only' | 'grade_zero' | 'debrief_only'; attempt: 'activity' | 'opener' | 'staff_note' | 'late_message' | 'late_all' | 'same_name_staff_note' | 'completion_note' | 'exact_us' | 'plus_one_us' | 'bedside_mixed' | 'mixed'; caller: Who; request: 'ordinary' | 'force_regrade' | 'comments_only' | 'rerun_assessments'; midflight: 'none' | 'other_result' | 'second_request'; model: 'ok' | 'fails' | 'stalls'; transferred?: boolean };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const h = await startHarness({
  dirs: { fixed: afterDir, before: beforeDir },
  port: Number(portArg ?? 55613),
  extra: async (req) => {
    const url = new URL(req.url);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    const json = (d: unknown, status = 200) => new Response(JSON.stringify(d, null, 2), { status, headers: { 'content-type': 'application/json' } });
    if (req.method === 'GET' && url.pathname === '/api/info') return json(info);
    // Runs are jobs so a 90 s timeout scenario survives proxy limits: POST starts one, GET /api/job?id= polls it.
    if (req.method === 'POST' && url.pathname === '/api/run') {
      if (lock.busy) return json({ error: 'another run is in progress, try again in a few seconds' }, 429);
      lock.busy = true;
      const id = crypto.randomUUID();
      jobs.set(id, { status: 'running' });
      runScenario(await req.json()).then((result) => jobs.set(id, { status: 'done', result })).catch((e) => jobs.set(id, { status: 'error', error: String(e) })).finally(() => { lock.busy = false; });
      return json({ job: id });
    }
    if (req.method === 'GET' && url.pathname === '/api/job') return json(jobs.get(url.searchParams.get('id') ?? '') ?? { status: 'unknown' });
    return null;
  },
});
console.log(`lab on ${h.base}`);

async function runScenario(p: Params) {
  model.calls = 0; model.fail = p.model === 'fails'; model.followPacket = p.attempt !== 'activity';
  // Note-only / late-only attempts have no learner dialogue to cite, so the stub model answers with honest zero scores there.
  model.zeros = ['staff_note', 'late_message', 'late_all', 'same_name_staff_note', 'completion_note', 'exact_us', 'plus_one_us'].includes(p.attempt);
  model.delayMs = p.model === 'stalls' ? 96000 : p.attempt === 'activity' ? 700 : 0;
  const manifestDelayS = p.attempt === 'opener' && p.midflight !== 'none' ? 1 : 0;
  const seeds = {
    saved: { scores: [3, 2] as [number, number], debrief: { approach_summary: 'saved summary' } },
    unscored: {}, failed: { status: 'failed' as const }, no_activity: { noActivity: true },
    grade_only: { status: 'failed' as const, grade: 7 }, grade_zero: { status: 'failed' as const, grade: 0 },
    debrief_only: { status: 'failed' as const, debrief: { approach_summary: 'saved summary' } },
  };
  // The assignment is always in school A. "Transferred" moves the learner's CURRENT profile to school B afterwards.
  const learner = await newLearner(SCHOOL.A);
  const newId = crypto.randomUUID();
  const id = await seed({ ...seeds[p.start], id: newId, studentId: learner, schoolId: SCHOOL.A, manifest: p.attempt === 'opener' ? OPENER : p.attempt === 'activity' ? ACTIVITY : p.attempt === 'completion_note' ? LAB_COMPLETION_NOTE(newId) : LAB_ATTEMPTS[p.attempt], manifestDelayS });
  if (p.transferred) await moveLearner(learner, SCHOOL.B);
  if (p.attempt === 'completion_note') await psql(`update student_room_assignments set student_progress_note = 'Final note at completion.' where id = '${id}';`);
  const before = await snap(id);
  const flags = p.request === 'force_regrade' ? { forceRegrade: true } : p.request === 'comments_only' ? { commentsOnly: true } : {};
  // "The learner" is the assignment's owner (a fresh disposable profile); "a different learner" is another school-B profile.
  const who: Who = p.caller === 'learner' ? `user:${learner}` : p.caller;
  const send = () => p.request === 'rerun_assessments' ? h.rerun(p.which, { assignment_ids: [id] }, who) : h.call(p.which, id, flags, who);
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
  const evidence: string[] = JSON.parse(await psql(`select coalesce(source_event_ids, '[]'::jsonb) from student_room_assignments where id = '${id}';`));
  const debriefBedside: string[] = JSON.parse((await psql(`select coalesce(feedback_debrief->'evidence_packet'->'bedside_event_ids', '[]'::jsonb) from student_room_assignments where id = '${id}';`)) || '[]');
  const fields = (r: any) => JSON.stringify([r.status, r.c, r.m, r.grade, r.debrief, r.nurse_feedback, r.error]);
  const hadSaved = before.c != null || before.m != null || before.grade != null || before.status === 'completed' || before.debrief != null || before.nurse_feedback != null || p.midflight === 'other_result';
  const refused = responses.every((r) => r.http === 401 || r.http === 403);
  const verdict: string[] = [];
  if (refused) verdict.push(`Refused (HTTP ${responses[0].http}): the caller is not the assignment's owner, an authorized admin (school admins need BOTH the assignment's school and the learner's current school to match theirs) or a verified backend job. Nothing was written (${fields(before) === fields(after) && before.runs === after.runs ? 'row and history unchanged' : 'ROW CHANGED'}).`);
  else if (p.request === 'ordinary' && hadSaved) {
    const mid = p.midflight === 'other_result' ? { ...before, status: 'completed', c: 3, m: 2 } : before;
    verdict.push(fields(mid) === fields(after) ? 'Saved result preserved exactly as it was.' : 'The saved result was changed by an ordinary request.');
    if (after.runs > before.runs) verdict.push('A new history row was added.');
  } else if (p.request !== 'ordinary') verdict.push('Verified administrator: the intentional rerun is allowed to replace the saved result.');
  else verdict.push('Nothing saved yet, so the request is allowed to write the first result.');
  if (before.c == null && before.m == null && !refused && p.request === 'ordinary' && p.attempt !== 'activity') verdict.push(after.c != null || after.m != null ? `Graded ${after.c}/${after.m} (scorer calls: ${model.calls}).` : after.ti ? `No grade: recorded as no learner activity (scorer calls: ${model.calls}).` : `No grade saved, status ${after.status} (scorer calls: ${model.calls}).`);
  return { id, which: p.which, midflight: midNote, before, after, responses: responses.map((r) => ({ http: r.http, body: r.body })), model_calls: model.calls, scoring_evidence_ids: evidence, debrief_bedside_ids: debriefBedside, verdict };
}
