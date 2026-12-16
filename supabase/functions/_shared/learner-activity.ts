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
 * `trustedLearnerNoteEventIds` replaces packet.finalNoteEventId, which counts a progress note from anyone (staff,
 * Super Admin Nurse notes, seeded case content). Only the trusted ids below count; every other note stays in the
 * evidence packet as context but is never learner activity. The learner's own note is the assignment row's
 * student_progress_note (written with completed_at when the learner completes the case), which is checked directly
 * through `progressNote`.
 */
export const hasLearnerActivity = (packet: ActivityPacket, progressNote?: string | null, trustedLearnerNoteEventIds?: string[]): boolean =>
  Boolean(progressNote?.trim())
  || (trustedLearnerNoteEventIds ? trustedLearnerNoteEventIds.length > 0 : packet.finalNoteEventId != null)
  || packet.learnerCommunicationEventIds.length > 0
  || packet.learnerOrderEventIds.length > 0
  || packet.learnerActionEventIds.length > 0
  || packet.bedsideEventIds.length > 0
  || packet.consultEventIds.length > 0;

/**
 * Trusted learner credit comes from assignment provenance, NEVER from author text: clinical_notes.author is free text
 * (a staff note can carry the learner's name or the word "Student"), and learners cannot write EMR Nurse notes at all
 * (Super Admin only). The only learner-authored note in the manifest is the one derived from the assignment row itself:
 * event id `assignment-note:<assignment id>` whose provenance is student_room_assignments / that same row id.
 * Every `note:*` event (clinical_notes) is context only.
 */
export const trustedLearnerNoteEventIds = (events: Array<Record<string, unknown>>, assignmentId: string): string[] =>
  events
    .filter((event) => {
      const provenance = event.provenance && typeof event.provenance === 'object' ? event.provenance as Record<string, unknown> : {};
      return event.event_type === 'progress_note'
        && event.event_id === `assignment-note:${assignmentId}`
        && provenance.table === 'student_room_assignments'
        && String(provenance.row_id ?? '') === assignmentId;
    })
    .map((event) => String(event.event_id));

// Exact instant as integer nanoseconds. Postgres timestamps carry microseconds; JS Date only keeps milliseconds, which
// let an event 1 microsecond after the completion time through. Returns null for anything that is not an ISO instant.
const ISO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}(?::?\d{2})?)?$/i;
export const instantNs = (value: unknown): bigint | null => {
  if (typeof value !== 'string') return null;
  const m = ISO.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, sec, frac = '', zone = 'Z'] = m;
  const seconds = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec)) / 1000;
  if (!Number.isFinite(seconds)) return null;
  let offsetSeconds = 0;
  if (zone.toUpperCase() !== 'Z') {
    const digits = zone.slice(1).replace(':', '');
    offsetSeconds = (Number(digits.slice(0, 2)) * 3600 + Number(digits.slice(2, 4) || '0') * 60) * (zone[0] === '-' ? -1 : 1);
  }
  return (BigInt(seconds - offsetSeconds) * 1_000_000_000n) + BigInt(frac.padEnd(9, '0'));
};

/**
 * Drops every event dated strictly after the recorded completion time, compared at full (nanosecond) precision.
 * An event at exactly the completion time (including the learner's completion note) is kept. Entries without a
 * timestamp are not part of this check (they are never scored anyway). No recorded or parseable completion time
 * means no cap; an entry whose timestamp cannot be parsed is kept (it is classified elsewhere).
 */
export const cutAtCompletion = <T extends { timestamp: string | null }>(entries: T[], completedAt: unknown): T[] => {
  const end = instantNs(completedAt);
  if (end === null) return entries;
  return entries.filter((entry) => {
    if (!entry.timestamp) return true;
    const at = instantNs(entry.timestamp);
    return at === null || at <= end;
  });
};
