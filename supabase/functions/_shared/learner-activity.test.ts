import { describe, expect, it } from 'vitest';
import { CONTROL, OPENER_ONLY } from '../../tests/feedback-harness/fixtures';
import { buildEvidencePacket, resolveOrderAuthorship } from './althea-evidence-packet';
import { filterTimelineToScoringWindow } from './assignment-timeline';
import { manifestEventToEvaluationEntry } from './feedback-manifest';
import { hasLearnerActivity } from './learner-activity';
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
