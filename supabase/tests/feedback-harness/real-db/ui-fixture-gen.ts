// Generates saved-result row JSON for the UI preview by running the REAL generate-feedback source on the harness database
// (stubbed model). Output: ui-fixtures.json = { scored_4_3, genuine_0_0 } (column values, ready to PATCH onto an assignment row).
//   deno run -A supabase/tests/feedback-harness/real-db/ui-fixture-gen.ts <functions-dir> <out.json>
import { ACTIVITY, model, psql, seed, startHarness } from './harness.ts';
const [dir, out] = Deno.args;
const h = await startHarness({ dirs: { t: dir } });
const cols = 'feedback_status, feedback_error, communication_score, mdm_score, communication_breakdown, mdm_breakdown, learning_objectives, nurse_feedback, feedback_generated_at, scoring_start_at, rubric_version, assessment_case_key_version, assessment_version, source_event_ids, technical_incomplete, safety_result, feedback_debrief';
const run = async (zeros: boolean) => {
  model.zeros = zeros; model.allZeros = zeros; model.calls = 0;
  const id = await seed({ manifest: ACTIVITY });
  const r = await h.call('t', id, {}, 'learner');
  if (r.http !== 200) throw new Error(`generation failed: ${JSON.stringify(r)}`);
  return JSON.parse(await psql(`select row_to_json(t) from (select ${cols} from student_room_assignments where id='${id}') t;`));
};
const result = { scored_4_3: await run(false), genuine_0_0: await run(true) };
await Deno.writeTextFile(out, JSON.stringify(result, null, 1));
console.log('scores', result.scored_4_3.communication_score, result.scored_4_3.mdm_score, '|', result.genuine_0_0.communication_score, result.genuine_0_0.mdm_score);
Deno.exit(0);
