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

/**
 * `verifiedLearnerNoteEventIds` is the list of progress notes verified as the learner's (see isVerifiedLearnerNote).
 * When supplied it REPLACES packet.finalNoteEventId, which counts a note from anyone (staff, unknown author, seeded
 * case content). Those notes stay in the evidence packet as context but never count as learner activity.
 */
export const hasLearnerActivity = (packet: ActivityPacket, progressNote?: string | null, verifiedLearnerNoteEventIds?: string[]): boolean =>
  Boolean(progressNote?.trim())
  || (verifiedLearnerNoteEventIds ? verifiedLearnerNoteEventIds.length > 0 : packet.finalNoteEventId != null)
  || packet.learnerCommunicationEventIds.length > 0
  || packet.learnerOrderEventIds.length > 0
  || packet.learnerActionEventIds.length > 0
  || packet.bedsideEventIds.length > 0
  || packet.consultEventIds.length > 0;

const LEARNER_ROLES = new Set(['student', 'user', 'learner']);
const normalizeName = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '');

/**
 * clinical_notes.author is free text: the learner EMR stores the learner's full name, else email, else the literal
 * "Nurse"; case-seeded notes carry staff names or roles; the manifest maps a missing author to "unknown".
 * A note is verified as the learner's only when its author is a learner role value or exactly equals this
 * assignment's learner profile name or email. Everything else (including "Nurse" and "unknown") is context only.
 * `learnerIdentities` must hold normalized profile names/emails; an empty set verifies role values only (fail closed).
 */
export const learnerIdentityKeys = (profile: { full_name?: string | null; email?: string | null } | null | undefined): Set<string> =>
  new Set([normalizeName(profile?.full_name), normalizeName(profile?.email)].filter((v) => v.length > 0 && v !== 'nurse' && v !== 'unknown'));

export const isVerifiedLearnerNote = (entry: { kind?: string; actor_role?: string | null }, learnerIdentities: Set<string>): boolean => {
  if (entry.kind !== 'progress-note') return false;
  const author = normalizeName(entry.actor_role);
  return LEARNER_ROLES.has(author) || (author.length > 0 && learnerIdentities.has(author));
};

/**
 * Drops every event dated strictly after the recorded completion time. An event at exactly the completion time
 * (including the learner's completion note) is kept. Entries without a timestamp are not part of this check
 * (they are never scored anyway). No recorded or parseable completion time means no cap.
 */
export const cutAtCompletion = <T extends { timestamp: string | null }>(entries: T[], completedAt: unknown): T[] => {
  const end = typeof completedAt === 'string' ? new Date(completedAt).getTime() : Number.NaN;
  if (!Number.isFinite(end)) return entries;
  return entries.filter((entry) => {
    if (!entry.timestamp) return true;
    const at = new Date(entry.timestamp).getTime();
    return !Number.isFinite(at) || at <= end;
  });
};
