import { describe, expect, it } from 'vitest';
import { CONTROL, OPENER_ONLY } from '../../tests/feedback-harness/fixtures';
import { buildEvidencePacket, resolveOrderAuthorship } from './althea-evidence-packet';
import { filterTimelineToScoringWindow } from './assignment-timeline';
import { manifestEventToEvaluationEntry } from './feedback-manifest';
import { cutAtCompletion, hasLearnerActivity, isVerifiedLearnerNote, learnerIdentityKeys } from './learner-activity';
import { hasMeaningfulEvidence } from './evaluation-scoring';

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
    const { scored, packet, progressNote } = packetFor(OPENER_ONLY as never);
    expect(scored.map((entry) => entry.id)).toEqual(['chat:c529c74d-9246-4751-88e1-894b4b59c6c9']);
    expect(hasMeaningfulEvidence(packet.sourceEventIds)).toBe(true); // why the old guard let it through
    expect(hasLearnerActivity(packet, progressNote)).toBe(false);
  });

  it('a normal attempt with learner messages passes', () => {
    const { packet, progressNote } = packetFor(CONTROL as never);
    expect(packet.learnerCommunicationEventIds).toHaveLength(2);
    expect(hasLearnerActivity(packet, progressNote)).toBe(true);
  });

  it('a progress note alone is learner work', () => {
    const { packet } = packetFor(OPENER_ONLY as never, 'Assessed confusion; checked glucose.');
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

describe('verified learner notes and the completion cut-off', () => {
  const empty = { learnerCommunicationEventIds: [], learnerOrderEventIds: [], learnerActionEventIds: [], bedsideEventIds: [], consultEventIds: [], finalNoteEventId: 'staff-note' };
  const ids = learnerIdentityKeys({ full_name: ' Lena  Learner ', email: 'Lena.Learner@Example.test' });
  const note = (actor_role: string | null) => ({ kind: 'progress-note', actor_role });

  it('only a learner role, the learner name or the learner email verifies a note', () => {
    for (const author of ['student', 'user', 'learner', 'Lena Learner', 'lena  learner', 'LENA.LEARNER@EXAMPLE.TEST']) expect(isVerifiedLearnerNote(note(author), ids)).toBe(true);
    for (const author of ['nurse', 'physician', 'unknown', 'Nurse', 'Jane Doe', '', null]) expect(isVerifiedLearnerNote(note(author), ids)).toBe(false);
    expect(isVerifiedLearnerNote({ kind: 'message', actor_role: 'student' }, ids)).toBe(false); // only notes use this check
  });

  it('fails closed: no profile means only role values verify; "Nurse"/"unknown" profile names never verify', () => {
    expect(isVerifiedLearnerNote(note('Lena Learner'), learnerIdentityKeys(null))).toBe(false);
    expect(isVerifiedLearnerNote(note('student'), learnerIdentityKeys(null))).toBe(true);
    expect(isVerifiedLearnerNote(note('Nurse'), learnerIdentityKeys({ full_name: 'Nurse', email: null }))).toBe(false);
  });

  it('a staff/unknown note no longer counts as activity once the verified list is supplied', () => {
    expect(hasLearnerActivity(empty, '')).toBe(true); // legacy behaviour when no verified list is given
    expect(hasLearnerActivity(empty, '', [])).toBe(false);
    expect(hasLearnerActivity(empty, '', ['learner-note'])).toBe(true);
    expect(hasLearnerActivity(empty, 'completion note', [])).toBe(true); // the completion note on the assignment row still counts
  });

  it('cuts strictly after the completion time, keeps the completion instant, and ignores a missing/invalid time', () => {
    const e = (id: string, timestamp: string | null) => ({ id, timestamp });
    const entries = [e('before', '2026-11-16T04:11:59Z'), e('at', '2026-11-16T04:12:00+00:00'), e('later', '2026-11-16T04:12:00.001Z'), e('none', null)];
    expect(cutAtCompletion(entries, '2026-11-16T04:12:00Z').map((x) => x.id)).toEqual(['before', 'at', 'none']);
    expect(cutAtCompletion(entries, null)).toHaveLength(4);
    expect(cutAtCompletion(entries, 'not a date')).toHaveLength(4);
  });
});
