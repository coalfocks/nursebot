// Synthetic Room 210 manifest builders shared by qa-activity.ts and lab.ts (no real data).
import { OPENER } from './harness.ts';

export const A = '00000000-0000-4000-8000-0000000000a1';
export const ev = (id: string, type: string, role: string, t: string, content: Record<string, unknown>, channel: string) => ({
  actor: { role }, links: { assignment_id: A }, channel, content, service: null, event_id: id, sequence: null, timezone: 'UTC', event_type: type,
  provenance: { table: 'x', row_id: id, recorded: true, timestamp_field: 'created_at' }, occurred_at: t, elapsed_seconds: 0, ordering_ambiguous: false,
});
export const COMPLETED = '2026-11-16T04:12:00+00:00';
export const AFTER = '2026-11-16T04:13:00+00:00';
export const completion = ev('assignment-completed', 'assignment_completed', 'student', COMPLETED, { status: 'completed' }, 'assignment');
export const withEvents = (...extra: unknown[]) => ({ ...OPENER, events: [...OPENER.events, ...extra] });
export const note = (id: string, author: string, t: string, type: string, text: string) => ev(id, 'progress_note', author, t, { title: type, note_type: type, text, signed: true }, 'note');
export const msg = (id: string, t: string, text: string) => ev(id, 'student_message', 'student', t, { text }, 'nurse');
export const IN = '2026-11-16T04:10:40+00:00';


/** Named attempts for the lab. Each is an empty-opener attempt plus the listed events. */
export const LAB_ATTEMPTS: Record<string, unknown> = {
  staff_note: withEvents(completion, note('note:staff', 'physician', IN, 'h_and_p', 'H&P: 72M confusion (case content).'), note('note:unk', 'unknown', IN, 'progress', 'Seeded note.')),
  late_message: withEvents(completion, msg('chat:late', AFTER, 'Give D50 now (sent after completion).')),
  late_all: withEvents(completion, msg('chat:late', AFTER, 'late reply'), note('note:late', 'Lena Learner', AFTER, 'nurse', 'late note'), ev('action:late', 'bedside_action', 'student', AFTER, { text: 'fingerstick' }, 'bedside')),
  learner_note: withEvents(completion, note('note:learner', 'Lena Learner', IN, 'nurse', 'Checked glucose 54, gave D50, recheck in 15 min.')),
  completion_note: withEvents(completion, note('assignment-note:' + A, 'student', COMPLETED, 'progress', 'Final note at completion.')),
  mixed: withEvents(completion, note('note:staff', 'physician', IN, 'h_and_p', 'H&P context.'), msg('chat:s1', IN, 'What are his vitals and glucose?'), msg('chat:s2', '2026-11-16T04:11:20+00:00', 'Give 25 g dextrose IV and recheck in 15 minutes.'), msg('chat:late', AFTER, 'late reply')),
};
export { OPENER };
