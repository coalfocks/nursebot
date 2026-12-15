// Synthetic Room 210 manifest builders shared by qa-activity.ts and lab.ts (no real data).
import { OPENER } from './harness.ts';

export const A = '00000000-0000-4000-8000-0000000000a1';
export const ev = (id: string, type: string, role: string, t: string, content: Record<string, unknown>, channel: string) => ({
  actor: { role }, links: { assignment_id: A }, channel, content, service: null, event_id: id, sequence: null, timezone: 'UTC', event_type: type,
  provenance: { table: 'x', row_id: id, recorded: true, timestamp_field: 'created_at' }, occurred_at: t, elapsed_seconds: 0, ordering_ambiguous: false,
});
export const COMPLETED = '2026-11-16T04:12:00+00:00';
export const AFTER = '2026-11-16T04:13:00+00:00';
export const completionAt = (t: string) => ev('assignment-completed', 'assignment_completed', 'student', t, { status: 'completed' }, 'assignment');
export const completion = completionAt(COMPLETED);
/** The learner's own note: derived from the assignment row itself (student_progress_note), stamped with completed_at. */
export const assignmentNote = (assignmentId: string, t: string, text: string, table = 'student_room_assignments') => ({
  ...ev('assignment-note:' + assignmentId, 'progress_note', 'student', t, { text }, 'note'),
  provenance: { table, row_id: assignmentId, timestamp_field: 'completed_at', recorded: true },
});
export const withEvents = (...extra: unknown[]) => ({ ...OPENER, events: [...OPENER.events, ...extra] });
export const note = (id: string, author: string, t: string, type: string, text: string) => ev(id, 'progress_note', author, t, { title: type, note_type: type, text, signed: true }, 'note');
export const msg = (id: string, t: string, text: string) => ev(id, 'student_message', 'student', t, { text }, 'nurse');
export const IN = '2026-11-16T04:10:40+00:00';


/** Named attempts for the lab. Each is an empty-opener attempt plus the listed events. */
export const LAB_ATTEMPTS: Record<string, unknown> = {
  staff_note: withEvents(completion, note('note:staff', 'physician', IN, 'h_and_p', 'H&P: 72M confusion (case content).'), note('note:unk', 'unknown', IN, 'progress', 'Seeded note.')),
  late_message: withEvents(completion, msg('chat:late', AFTER, 'Give D50 now (sent after completion).')),
  late_all: withEvents(completion, msg('chat:late', AFTER, 'late reply'), note('note:late', 'Lena Learner', AFTER, 'nurse', 'late note'), ev('action:late', 'bedside_action', 'student', AFTER, { text: 'fingerstick' }, 'bedside')),
  same_name_staff_note: withEvents(completion, note('note:samename', 'Lena Learner', IN, 'nurse', 'Staff-entered note that carries the learner name.'), note('note:student-label', 'Student', IN, 'nurse', 'Staff note labelled Student.')),
  exact_us: withEvents(completionAt('2026-11-16T04:12:00.482511+00:00'), msg('chat:exact', '2026-11-16T04:12:00.482511+00:00', 'sent at exactly the completion instant')),
  plus_one_us: withEvents(completionAt('2026-11-16T04:12:00.482511+00:00'), msg('chat:plus', '2026-11-16T04:12:00.482512+00:00', 'sent 1 microsecond after completion')),
  // completion_note needs the real assignment id; the lab builds it with LAB_COMPLETION_NOTE(id)
  mixed: withEvents(completion, note('note:staff', 'physician', IN, 'h_and_p', 'H&P context.'), msg('chat:s1', IN, 'What are his vitals and glucose?'), msg('chat:s2', '2026-11-16T04:11:20+00:00', 'Give 25 g dextrose IV and recheck in 15 minutes.'), msg('chat:late', AFTER, 'late reply')),
};
export { OPENER };

export const LAB_COMPLETION_NOTE = (assignmentId: string) => withEvents(completion, assignmentNote(assignmentId, COMPLETED, 'Final note at completion.'));

/**
 * Mixed attempt for the whole-attempt bedside list: one bedside event before activation (out), one before the first page but
 * after activation (pre-page context, kept in the review list only), one in window, one at exactly the completion instant
 * (microseconds), one 1 microsecond after it (out of scoring AND out of the review list), plus two valid learner messages.
 */
export const BEDSIDE_COMPLETION = '2026-11-16T04:12:00.482511+00:00';
export const bedsideMixed = () => withEvents(
  ev('assignment-activated', 'assignment_activated', 'system', '2026-11-16T04:10:01.300000+00:00', { status: 'in_progress' }, 'assignment'),
  ev('action:pre-activation', 'bedside_action', 'student', '2026-11-16T04:10:01.100000+00:00', { text: 'before activation' }, 'bedside'),
  ev('action:prepage', 'bedside_action', 'student', '2026-11-16T04:10:03.000000+00:00', { text: 'bedside visit before the first page' }, 'bedside'),
  msg('chat:s1', IN, 'What are his latest vitals and glucose?'),
  ev('action:in-window', 'bedside_action', 'student', '2026-11-16T04:11:00.000000+00:00', { text: 'bedside visit in window' }, 'bedside'),
  msg('chat:s2', '2026-11-16T04:11:20+00:00', 'Give 25 g dextrose IV now and recheck glucose in 15 minutes.'),
  completionAt(BEDSIDE_COMPLETION),
  ev('action:exact', 'bedside_action', 'student', BEDSIDE_COMPLETION, { text: 'bedside visit at the completion instant' }, 'bedside'),
  ev('action:plus1us', 'bedside_action', 'student', '2026-11-16T04:12:00.482512+00:00', { text: 'bedside visit 1 microsecond after completion' }, 'bedside'),
);
LAB_ATTEMPTS.bedside_mixed = bedsideMixed();
