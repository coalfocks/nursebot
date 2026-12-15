// Synthetic manifests for the generate-feedback harness (no real learner data).
// OPENER_ONLY has the exact shape of Room 210 / attempt be8a1374: the assignment
// row plus the assistant's opening nurse page, nothing authored by the learner.
const A = '00000000-0000-4000-8000-0000000000a1';
const base = (id: string, type: string, role: string, t: string, content: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  actor: { role }, links: { assignment_id: A }, channel: type.includes('nurse') || type.includes('student') ? 'nurse' : 'assignment',
  content, service: null, event_id: id, sequence: null, timezone: 'UTC', event_type: type,
  provenance: { table: 'chat_messages', row_id: id, recorded: true, timestamp_field: 'created_at' },
  occurred_at: t, elapsed_seconds: 0, ordering_ambiguous: false, ...extra,
});
const created = base(`assignment:${A}`, 'assignment_created', 'system', '2026-11-16T04:10:01.263204+00:00', { status: 'completed', window_end: null, window_start: '2026-11-16T04:10:01.166+00:00' });
const opener = base('chat:c529c74d-9246-4751-88e1-894b4b59c6c9', 'nurse_message', 'assistant', '2026-11-16T04:10:05.72086+00:00', { text: 'Doctor, Mr. Brown seems more confused than before and is not acting like himself.', triggered_completion: false });

export const OPENER_ONLY = {
  gaps: ['No persisted hint-view events were recorded.'],
  events: [created, opener],
  feedback: { feedback_status: 'failed', latest_source_event_ids: null },
  assignment_id: A, manifest_version: 1,
  scoring_boundary: { note: 'The assignment timeline begins at creation; first nurse page remains the scoring boundary.', scoring_start_at: opener.occurred_at, first_page_event_id: opener.event_id },
};

const msg = (id: string, type: string, role: string, t: string, text: string) => base(id, type, role, t, { text });
export const CONTROL = {
  gaps: [],
  events: [
    created, opener,
    msg('chat:s1', 'student_message', 'student', '2026-11-16T04:10:40+00:00', 'What are his latest vitals and a fingerstick glucose?'),
    msg('chat:n2', 'nurse_message', 'assistant', '2026-11-16T04:11:10+00:00', 'BP 128/76, HR 96, glucose 54.'),
    msg('chat:s2', 'student_message', 'student', '2026-11-16T04:11:50+00:00', 'Give 25 g dextrose IV now and recheck glucose in 15 minutes, call me with the result.'),
    msg('chat:n3', 'nurse_message', 'assistant', '2026-11-16T04:12:20+00:00', 'Giving D50 now, will recheck in 15 and call you.'),
  ],
  feedback: { feedback_status: 'pending', latest_source_event_ids: null },
  assignment_id: A, manifest_version: 1,
  scoring_boundary: OPENER_ONLY.scoring_boundary,
};

export const ASSIGNMENT_ID = A;
export const assignmentRow = (progressNote: string, savedScores = false) => ({
  ...(savedScores ? { communication_score: 3, mdm_score: 2 } : {}), // a previously completed 3/5 + 2/5 row
  id: A, student_id: '00000000-0000-4000-8000-0000000000b1', room_id: 80, status: 'completed', is_sandbox: true,
  student_progress_note: progressNote, feedback_debrief: null, feedback_status: savedScores ? 'completed' : 'failed', feedback_error: savedScores ? null : 'Edge Function returned a non-2xx status code',
  rubric_version: null, case_key_version: 'room-80-mar-v1', assessment_case_key_version: null, assessment_version: null, scoring_start_at: null, source_event_ids: [],
  room: { id: 80, room_number: '210', objective: 'Recognize and treat hypoglycemia', case_goals: ['Recognize hypoglycemia', 'Treat and recheck glucose'], expected_diagnosis: 'Hypoglycemia', emr_context: null },
});
