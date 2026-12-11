// A first nurse page is written by the simulation (assistant), not the learner.
// An attempt is only scoreable when the learner did something after it: a message,
// order, consult, bedside/other action, or a progress note. Opening a hint, the
// assignment record and the assistant's opener do not count.
type ActivityPacket = {
  learnerCommunicationEventIds: string[];
  learnerOrderEventIds: string[];
  learnerActionEventIds: string[];
  bedsideEventIds: string[];
  consultEventIds: string[];
  finalNoteEventId: string | null;
};

export const NO_LEARNER_ACTIVITY_REASON = 'no_learner_activity';
export const NO_LEARNER_ACTIVITY_SUMMARY = 'No learner actions were recorded after the first nurse page, so no learner score was assigned.';

export const hasLearnerActivity = (packet: ActivityPacket, progressNote?: string | null): boolean =>
  Boolean(progressNote?.trim())
  || packet.finalNoteEventId != null
  || packet.learnerCommunicationEventIds.length > 0
  || packet.learnerOrderEventIds.length > 0
  || packet.learnerActionEventIds.length > 0
  || packet.bedsideEventIds.length > 0
  || packet.consultEventIds.length > 0;
