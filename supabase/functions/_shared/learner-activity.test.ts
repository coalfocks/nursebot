import { describe, expect, it } from 'vitest';
import { buildEvidencePacket, resolveOrderAuthorship } from './althea-evidence-packet';
import { filterTimelineToScoringWindow } from './assignment-timeline';
import { manifestEventToEvaluationEntry } from './feedback-manifest';
import { cutAtCompletion, hasLearnerActivity, instantNs, trustedLearnerNoteEventIds } from './learner-activity';
import { hasMeaningfulEvidence } from './evaluation-scoring';

// Keep these generated cases alongside the test, independent of the local replay harness.
const message = (id: string, role: 'assistant' | 'student', second: number) => ({
  event_id: 'chat:' + id,
  event_type: role === 'assistant' ? 'nurse_message' : 'student_message',
  actor: { role }, channel: 'nurse', content: { text: id },
  links: { assignment_id: 'test-completed' },
  occurred_at: new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString(),
});
const opener = message('opener', 'assistant', 1);
const OPENER_ONLY = {
  events: [opener],
  scoring_boundary: { scoring_start_at: opener.occurred_at, first_page_event_id: opener.event_id },
};
const CONTROL = {
  ...OPENER_ONLY,
  events: [opener, message('question', 'student', 2), message('response', 'assistant', 3), message('plan', 'student', 4)],
};

// The same steps generate-feedback runs before the model call.
const packetFor = (manifest: typeof CONTROL, progressNote = '') => {
  const entries = manifest.events.map((event) => manifestEventToEvaluationEntry(event as Record<string, unknown>)).filter((entry) => entry != null);
  const boundary = manifest.events.find((event) => event.event_id === manifest.scoring_boundary.first_page_event_id)!;
  const window = filterTimelineToScoringWindow(entries, manifest.scoring_boundary.scoring_start_at, boundary.event_id, null);
  const scored = resolveOrderAuthorship(window.scored);
  return { scored, packet: buildEvidencePacket(scored, { manifestAvailable: true, progressNotePresent: Boolean(progressNote.trim()), caseKeyGoalCount: 2 }), progressNote };
};

describe('learner activity gate', () => {
  it('Room 210 shape: the opener is a source event but not learner activity', () => {
    const { scored, packet, progressNote } = packetFor(OPENER_ONLY);
    expect(scored.map((entry) => entry.id)).toEqual(['chat:opener']);
    expect(hasMeaningfulEvidence(packet.sourceEventIds)).toBe(true); // why the old guard let it through
    expect(hasLearnerActivity(packet, progressNote)).toBe(false);
  });

  it('a normal attempt with learner messages passes', () => {
    const { packet, progressNote } = packetFor(CONTROL);
    expect(packet.learnerCommunicationEventIds).toHaveLength(2);
    expect(hasLearnerActivity(packet, progressNote)).toBe(true);
  });

  it('a progress note alone is learner work', () => {
    const { packet } = packetFor(OPENER_ONLY, 'Assessed confusion; checked glucose.');
    expect(hasLearnerActivity(packet, 'Assessed confusion; checked glucose.')).toBe(true);
  });

  it('hint-only, bedside, order and consult events are classified correctly', () => {
    const empty = { learnerCommunicationEventIds: [], learnerOrderEventIds: [], learnerActionEventIds: [], bedsideEventIds: [], consultEventIds: [], finalNoteEventId: null };
    expect(hasLearnerActivity({ ...empty }, '  ')).toBe(false);
    expect(hasLearnerActivity({ ...empty, bedsideEventIds: ['b'] })).toBe(true);
    expect(hasLearnerActivity({ ...empty, learnerOrderEventIds: ['o'] })).toBe(true);
    expect(hasLearnerActivity({ ...empty, consultEventIds: ['c'] })).toBe(true);
    expect(hasLearnerActivity({ ...empty, learnerActionEventIds: ['a'] })).toBe(true);
    expect(hasLearnerActivity({ ...empty, finalNoteEventId: 'n' })).toBe(true);
  });
});

describe('trusted learner notes and the completion cut-off', () => {
  const empty = { learnerCommunicationEventIds: [], learnerOrderEventIds: [], learnerActionEventIds: [], bedsideEventIds: [], consultEventIds: [], finalNoteEventId: 'staff-note' };
  const ASSIGNMENT = '00000000-0000-4000-8000-0000000000a1';
  const event = (event_id: string, table: string, row_id: string, type = 'progress_note') => ({ event_id, event_type: type, provenance: { table, row_id } });

  it('only the assignment-row note with assignment provenance is trusted; note:* events never are, whatever the author', () => {
    const events = [
      event(`assignment-note:${ASSIGNMENT}`, 'student_room_assignments', ASSIGNMENT),
      event('note:same-name-staff', 'clinical_notes', 'x'),
      event('note:student-label', 'clinical_notes', 'x'),
      event(`assignment-note:${ASSIGNMENT}`, 'clinical_notes', ASSIGNMENT),                               // right id, wrong provenance table
      event('assignment-note:00000000-0000-4000-8000-00000000beef', 'student_room_assignments', 'other'), // another assignment
      event(`assignment-note:${ASSIGNMENT}`, 'student_room_assignments', ASSIGNMENT, 'student_message'),  // wrong event type
    ];
    expect(trustedLearnerNoteEventIds(events, ASSIGNMENT)).toEqual([`assignment-note:${ASSIGNMENT}`]);
    expect(trustedLearnerNoteEventIds(events.slice(1), ASSIGNMENT)).toEqual([]);
  });

  it('a staff/unknown note no longer counts as activity once the trusted list is supplied', () => {
    expect(hasLearnerActivity(empty, '')).toBe(true); // legacy behaviour when no trusted list is given
    expect(hasLearnerActivity(empty, '', [])).toBe(false);
    expect(hasLearnerActivity(empty, '', ['assignment-note:x'])).toBe(true);
    expect(hasLearnerActivity(empty, 'completion note', [])).toBe(true); // student_progress_note on the assignment row still counts
  });

  it('compares instants at nanosecond precision across offsets and formats', () => {
    expect(instantNs('2026-11-16T04:12:00.482512Z')! - instantNs('2026-11-16T04:12:00.482511Z')!).toBe(1000n);
    expect(instantNs('2026-11-16T05:12:00.482511+01:00')).toBe(instantNs('2026-11-16T04:12:00.482511+00:00'));
    expect(instantNs('2026-11-16 04:12:00+00')).toBe(instantNs('2026-11-16T04:12:00Z'));
    expect(instantNs('not a date')).toBeNull();
    expect(instantNs(null)).toBeNull();
  });

  it('cuts strictly after the completion time at microsecond precision, keeps the instant, ignores a missing/invalid time', () => {
    const e = (id: string, timestamp: string | null) => ({ id, timestamp });
    const entries = [e('before', '2026-11-16T04:12:00.482510+00:00'), e('at', '2026-11-16T04:12:00.482511+00:00'), e('plus1us', '2026-11-16T04:12:00.482512+00:00'), e('later', '2026-11-16T04:13:00Z'), e('none', null)];
    expect(cutAtCompletion(entries, '2026-11-16T04:12:00.482511Z').map((x) => x.id)).toEqual(['before', 'at', 'none']);
    expect(cutAtCompletion(entries, null)).toHaveLength(5);
    expect(cutAtCompletion(entries, 'not a date')).toHaveLength(5);
  });
});
