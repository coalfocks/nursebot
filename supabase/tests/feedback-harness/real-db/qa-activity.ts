// QA of the learner-activity gate and the completion cut-off, on the real generate-feedback source (see up.sh) with
// synthetic Room 210 manifests. A case passes when the scorer is reached (or not) as expected, and, for mixed attempts,
// when late events are absent from the saved evidence. The stub model has two modes (--zeros: honest zero scores).
//   deno run -A supabase/tests/feedback-harness/real-db/qa-activity.ts <functions-dir> [--zeros] [--json out.json]
import { model, psql, seed, snap, startHarness } from './harness.ts';

const [dir] = Deno.args;
const h = await startHarness({ dirs: { t: dir } });
const jsonOut = Deno.args.includes('--json') ? Deno.args[Deno.args.indexOf('--json') + 1] : null;
import { AFTER, COMPLETED, IN, assignmentNote, completion, completionAt, ev, msg, note, withEvents } from './manifests.ts';

// The manifest is built per case once the real assignment id is known (the learner's own note names that row).
type Case = { name: string; reach: boolean; manifest: (id: string) => unknown; noteText?: string; absent?: string[]; present?: string[] };
const MICRO = '2026-11-16T04:12:00.482511+00:00';
const cases: Case[] = [
  { name: 'empty opener alone', reach: false, manifest: () => withEvents() },
  { name: 'staff note (author nurse) after the page', reach: false, manifest: () => withEvents(completion, note('note:n1', 'nurse', IN, 'nurse', 'Pt resting.')) },
  { name: 'H&P note (author physician) after the page', reach: false, manifest: () => withEvents(completion, note('note:h1', 'physician', IN, 'h_and_p', 'H&P: 72M confusion.')) },
  { name: 'unknown-author note after the page', reach: false, manifest: () => withEvents(completion, note('note:u1', 'unknown', IN, 'progress', 'Seeded note.')) },
  { name: 'literal "Nurse" author note after the page', reach: false, manifest: () => withEvents(completion, note('note:n2', 'Nurse', IN, 'nurse', 'Nurse author.')) },
  { name: 'SAME-NAME staff note: note:* whose author text is exactly the learner name', reach: false, manifest: () => withEvents(completion, note('note:same', 'Lena Learner', IN, 'nurse', 'Staff note carrying the learner name.')) },
  { name: 'same-email staff note (author = learner email)', reach: false, manifest: () => withEvents(completion, note('note:mail', 'lena.learner@example.test', IN, 'nurse', 'Staff note carrying the learner email.')) },
  { name: '"Student" used as a staff label (note:* authors Student / student / learner / user)', reach: false, manifest: () => withEvents(completion, note('note:s-a', 'Student', IN, 'nurse', 'x'), note('note:s-b', 'student', IN, 'nurse', 'x'), note('note:s-c', 'learner', IN, 'nurse', 'x'), note('note:s-d', 'user', IN, 'nurse', 'x')) },
  { name: 'second nurse (assistant) message / patient message', reach: false, manifest: () => withEvents(completion, ev('chat:n2', 'nurse_message', 'assistant', IN, { text: 'glucose low' }, 'nurse'), ev('pm1', 'patient_message', 'patient', IN, { text: 'dizzy' }, 'patient')) },
  { name: 'TRUSTED learner note: assignment-note event (student_room_assignments row) at completion + row text', reach: true, noteText: 'Final note.', manifest: (id) => withEvents(completion, assignmentNote(id, COMPLETED, 'Final note.')) },
  { name: 'TRUSTED learner note: assignment-note event only (row text empty)', reach: true, manifest: (id) => withEvents(completion, assignmentNote(id, COMPLETED, 'Final note.')) },
  { name: 'spoof: assignment-note event id but clinical_notes provenance', reach: false, manifest: (id) => withEvents(completion, assignmentNote(id, COMPLETED, 'Spoofed.', 'clinical_notes')) },
  { name: 'spoof: assignment-note event naming a different assignment', reach: false, manifest: () => withEvents(completion, assignmentNote('00000000-0000-4000-8000-00000000beef', COMPLETED, 'Other assignment.')) },
  { name: 'late learner chat message (after completion)', reach: false, manifest: () => withEvents(completion, msg('chat:late', AFTER, 'Give D50 now.')) },
  { name: 'late note by learner name (after completion)', reach: false, manifest: () => withEvents(completion, note('note:late', 'Lena Learner', AFTER, 'nurse', 'Late note.')) },
  { name: 'late learner order (after completion)', reach: false, manifest: () => withEvents(completion, ev('order:late', 'order_placed', 'student', AFTER, { text: 'D50' }, 'orders')) },
  { name: 'late learner bedside action (after completion)', reach: false, manifest: () => withEvents(completion, ev('action:late', 'bedside_action', 'student', AFTER, { text: 'fingerstick' }, 'bedside')) },
  { name: 'cutoff: learner message at EXACTLY the completion time (microseconds)', reach: true, manifest: () => withEvents(completionAt(MICRO), msg('chat:exact', MICRO, 'at the instant')) },
  { name: 'cutoff: learner message 1 microsecond BEFORE the completion time', reach: true, manifest: () => withEvents(completionAt(MICRO), msg('chat:minus', '2026-11-16T04:12:00.482510+00:00', 'one us before')) },
  { name: 'cutoff: learner message 1 microsecond AFTER the completion time (.482512 vs .482511)', reach: false, manifest: () => withEvents(completionAt(MICRO), msg('chat:plus', '2026-11-16T04:12:00.482512+00:00', 'one us after')) },
  { name: 'cutoff: same instants written with Z / different offset (04:12:00.482511Z cutoff; +01:00 event at the same instant)', reach: true, manifest: () => withEvents(completionAt('2026-11-16T04:12:00.482511Z'), msg('chat:tz', '2026-11-16T05:12:00.482511+01:00', 'same instant, other offset')) },
  { name: 'cutoff: +1 microsecond expressed with another offset is excluded', reach: false, manifest: () => withEvents(completionAt('2026-11-16T04:12:00.482511Z'), msg('chat:tz2', '2026-11-16T05:12:00.482512+01:00', 'one us after, other offset')) },
  { name: 'MIXED: in-window learner replies + late message + late note', reach: true, manifest: () => withEvents(completion, msg('chat:s1', IN, 'What are his vitals and glucose?'), msg('chat:s2', '2026-11-16T04:11:20+00:00', 'Give 25 g dextrose IV and recheck in 15 minutes.'), msg('chat:late', AFTER, 'late reply'), note('note:late', 'Lena Learner', AFTER, 'nurse', 'late note')), present: ['chat:s1', 'chat:s2'], absent: ['chat:late', 'note:late'] },
  { name: 'MIXED: staff note + in-window learner reply (staff note stays context)', reach: true, manifest: () => withEvents(completion, note('note:n9', 'physician', IN, 'h_and_p', 'H&P context.'), msg('chat:s1', '2026-11-16T04:11:00+00:00', 'Check glucose now.')), present: ['chat:s1'] },
  { name: 'CONTROL: genuine in-window learner replies', reach: true, manifest: () => withEvents(completion, msg('chat:s1', IN, 'What are his latest vitals and glucose?'), msg('chat:s2', '2026-11-16T04:11:20+00:00', 'Give 25 g dextrose IV now and recheck glucose in 15 minutes.')), present: ['chat:s1', 'chat:s2'] },
];

model.followPacket = true;
model.zeros = Deno.args.includes('--zeros');
const mode = model.zeros ? 'honest-zero scores' : 'scores cite packet events';
const rows: Array<Record<string, unknown>> = [];
for (const c of cases) {
  model.calls = 0;
  const id = crypto.randomUUID();
  await seed({ id, manifest: c.manifest(id) });
  if (c.noteText) await psql(`update student_room_assignments set student_progress_note = '${c.noteText}' where id = '${id}';`);
  const r = await h.call('t', id, {}, 'learner');
  const s = await snap(id);
  const sources: string[] = JSON.parse(await psql(`select coalesce(source_event_ids, '[]'::jsonb) from student_room_assignments where id='${id}';`));
  const runSources: string[] = JSON.parse((await psql(`select coalesce(jsonb_agg(e), '[]'::jsonb) from feedback_assessment_runs r, jsonb_array_elements_text(r.source_event_ids) e where r.assignment_id='${id}';`)) || '[]');
  const reached = model.calls > 0;
  const graded = s.c != null || s.m != null;
  const savedIds = new Set([...sources, ...runSources]);
  const leaked = (c.absent ?? []).filter((x) => savedIds.has(x));
  const missing = graded ? (c.present ?? []).filter((x) => !savedIds.has(x)) : [];
  const ok = reached === c.reach && leaked.length === 0 && missing.length === 0 && (c.reach || (!graded && s.ti === true && s.reason === 'no_learner_activity'));
  rows.push({ case: c.name, expected: c.reach ? 'reaches scorer' : 'no grade, 0 scorer calls', outcome: graded ? `GRADED ${s.c}/${s.m}` : s.ti ? 'no_learner_activity' : s.status, scorer_calls: model.calls, http: r.http, leaked_late_ids: leaked, missing_expected_ids: missing, ok });
}
const failed = rows.filter((r) => !r.ok);
for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.case}  |  ${r.outcome}  scorer_calls=${r.scorer_calls}${(r.leaked_late_ids as string[]).length ? `  LEAKED ${r.leaked_late_ids}` : ''}${(r.missing_expected_ids as string[]).length ? `  MISSING ${r.missing_expected_ids}` : ''}`);
console.log(`\n${rows.length - failed.length}/${rows.length} activity cases passed (${mode}) against ${dir}`);
if (jsonOut) await Deno.writeTextFile(jsonOut, JSON.stringify({ dir, mode, passed: rows.length - failed.length, total: rows.length, rows }, null, 2));
Deno.exit(failed.length ? 1 : 0);
