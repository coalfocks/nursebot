// QA: which events can turn an empty opener into a grade? Runs the real generate-feedback source (see up.sh) with
// synthetic manifests built from the Room 210 opener fixture. Report-only: it asserts nothing, it prints what happened.
//   deno run -A supabase/tests/feedback-harness/real-db/qa-activity.ts <functions-dir>
import { OPENER, ACTIVITY, model, seed, snap, startHarness } from './harness.ts';

const [dir] = Deno.args;
const h = await startHarness({ dirs: { t: dir } });
const A = '00000000-0000-4000-8000-0000000000a1';
const opener = OPENER.events[1] as Record<string, any>;
const ev = (id: string, type: string, role: string, t: string, content: Record<string, unknown>, channel: string) => ({
  actor: { role }, links: { assignment_id: A }, channel, content, service: null, event_id: id, sequence: null, timezone: 'UTC', event_type: type,
  provenance: { table: 'x', row_id: id, recorded: true, timestamp_field: 'created_at' }, occurred_at: t, elapsed_seconds: 0, ordering_ambiguous: false,
});
const COMPLETED = '2026-11-16T04:12:00+00:00';
const completion = ev('assignment-completed', 'assignment_completed', 'student', COMPLETED, { status: 'completed' }, 'assignment');
const withEvents = (...extra: unknown[]) => ({ ...OPENER, events: [...OPENER.events, ...extra] });
const note = (id: string, role: string, t: string, type: string, text: string) => ev(id, 'progress_note', role, t, { title: type, note_type: type, text, signed: true }, 'note');

const cases: Array<[string, string, unknown]> = [
  ['control: empty opener, nothing else', 'no grade', OPENER],
  ['staff-only: nurse note (author nurse) after the page, before completion', 'no grade', withEvents(completion, note('note:n1', 'nurse', '2026-11-16T04:11:00+00:00', 'nurse', 'Pt resting, VS stable.'))],
  ['staff-only: H&P note (author physician) after the page', 'no grade', withEvents(completion, note('note:h1', 'physician', '2026-11-16T04:11:00+00:00', 'h_and_p', 'H&P: 72M confusion.'))],
  ['staff-only: note with unknown author after the page', 'no grade', withEvents(completion, note('note:u1', 'unknown', '2026-11-16T04:11:00+00:00', 'progress', 'Seeded note.'))],
  ['staff-only: second nurse (assistant) message after the page', 'no grade', withEvents(completion, ev('chat:n2', 'nurse_message', 'assistant', '2026-11-16T04:10:40+00:00', { text: 'Doctor, his glucose is low.' }, 'nurse'))],
  ['staff-only: patient message after the page', 'no grade', withEvents(completion, ev('pm1', 'patient_message', 'patient', '2026-11-16T04:10:40+00:00', { text: 'I feel dizzy.' }, 'patient'))],
  ['after completion: learner chat message dated after completion', 'no grade', withEvents(completion, ev('chat:s-late', 'student_message', 'student', '2026-11-16T04:13:00+00:00', { text: 'Give D50 now.' }, 'nurse'))],
  ['after completion: learner note (author student) dated after completion', 'no grade', withEvents(completion, note('note:s-late', 'student', '2026-11-16T04:13:00+00:00', 'progress', 'Late learner note.'))],
  ['after completion: learner order dated after completion', 'no grade', withEvents(completion, ev('order:late', 'order_placed', 'student', '2026-11-16T04:13:00+00:00', { text: 'D50 25 g IV' }, 'orders'))],
  ['after completion: learner bedside action dated after completion', 'no grade', withEvents(completion, ev('action:late', 'bedside_action', 'student', '2026-11-16T04:13:00+00:00', { text: 'checked fingerstick' }, 'bedside'))],
  ['CONTROL genuine: in-window learner reply before completion', 'graded', withEvents(completion, ev('chat:s1', 'student_message', 'student', '2026-11-16T04:10:40+00:00', { text: 'What are his latest vitals and glucose?' }, 'nurse'), ev('chat:s2', 'student_message', 'student', '2026-11-16T04:11:20+00:00', { text: 'Give 25 g dextrose IV now and recheck glucose in 15 minutes.' }, 'nurse'))],
];

model.followPacket = true;
const mode = Deno.args.includes('--zeros') ? 'honest-zero scores + commentary citing what is in the packet' : 'scores cite packet events';
model.zeros = Deno.args.includes('--zeros');
const rows: Array<Record<string, unknown>> = [];
for (const [name, expected, manifest] of cases) {
  model.calls = 0;
  const id = await seed({ manifest });
  const r = await h.call('t', id, {}, 'learner');
  const s = await snap(id);
  const graded = s.c != null || s.m != null;
  rows.push({ case: name, expected, outcome: graded ? `GRADED ${s.c}/${s.m}` : s.ti ? 'no grade (no_learner_activity)' : `no grade (${s.status})`, http: r.http, model_calls: model.calls, reached_scorer: model.calls > 0, error: s.error ? String(s.error).slice(0, 220) : null, ok: graded === (expected === 'graded') });
}
console.log(JSON.stringify({ model_mode: mode, rows }, null, 1));
void ACTIVITY;
Deno.exit(0);
