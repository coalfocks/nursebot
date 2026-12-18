import type { LabResult } from './types';
import { formatPriorOffsetHours, hasCalendarDate } from './studentDisplayTime';

/**
 * Historical (authored baseline) lab sets.
 *
 * Data model (no schema change):
 * - A set is identified by `baselineSetId`. Legacy rows without an id are
 *   grouped by their stored collection/result time, so an existing chart's
 *   single legacy set stays one set.
 * - A set's learner-facing timing is the shared `baselineRelativeOffsetHours`
 *   (whole hours prior). The legacy per-row `relativeOffsetHours` is only a
 *   fallback when the shared offset is missing.
 * - Stored timestamps and results are never rewritten to change a set's
 *   timing; only the shared offset metadata changes.
 */

export const MAX_BASELINE_OFFSET_HOURS = 720;

// A frozen baseline set may be attached to an attempt. A concrete order always
// stays in the results timeline, even if it inherited a legacy baseline default.
type TimingIdentity = Pick<LabResult, 'overrideScope' | 'roomId' | 'assignmentId' | 'sourceOrderId' | 'baselineSetId'>;
export const isBaselineLab = (lab: TimingIdentity) =>
  !lab.sourceOrderId && (lab.overrideScope ?? 'baseline') === 'baseline'
    && (!lab.assignmentId || Boolean(lab.baselineSetId));

export const isRoomHistory = (lab: TimingIdentity) =>
  lab.overrideScope === 'room' && lab.roomId != null && !lab.assignmentId && !lab.sourceOrderId;

export const showsPerResultTiming = (lab: TimingIdentity) => !isBaselineLab(lab) && !isRoomHistory(lab);

// A prefilled value or abnormal flag is not evidence that the result was released.
export function unreleasedLabLabel(lab: Partial<Pick<LabResult, 'status' | 'lifecycleStatus'>>): string | null {
  switch (lab.lifecycleStatus) {
    case 'not_ordered': return 'Not ordered';
    case 'ordered': return 'Ordered';
    case 'collected': return 'Collected';
    case 'pending': return 'Pending';
    case 'canceled': return 'Canceled';
    case 'rejected': return 'Rejected';
    default: return lab.status === 'Pending' ? 'Pending' : null;
  }
}

export const labStoredTime = (lab: Pick<LabResult, 'collectionTime' | 'resultTime'> &
  Partial<Pick<LabResult, 'status' | 'lifecycleStatus'>>) =>
  lab.collectionTime ?? (unreleasedLabLabel(lab) ? null : lab.resultTime ?? null);

/**
 * Legacy authored baseline rows are stamped with a 2000-01-01 placeholder
 * (RoomEditor / api fallback). It is not a real collection time and must never
 * be shown or used to compute elapsed time.
 */
export const isPlaceholderLabTime = (time: string | null | undefined) => Boolean(time?.startsWith('2000-01-01'));

/** Label for a historical set that has no saved or legacy timing. */
export const UNTIMED_BASELINE_LABEL = 'Prior to encounter';

export const baselineSetKey = (lab: Pick<LabResult,
  'baselineSetId' | 'collectionTime' | 'resultTime' | 'baselineRelativeOffsetHours' | 'relativeOffsetHours' | 'baselineTimeLabel'
>) => {
  if (lab.baselineSetId) return lab.baselineSetId;
  if (lab.collectionTime) return `legacy:${lab.collectionTime}`;
  // Keep the same membership as the database filter even when two panels have no specimen time.
  return 'untimed:' + JSON.stringify([lab.resultTime ?? null, lab.baselineRelativeOffsetHours ?? null,
    lab.relativeOffsetHours ?? null, lab.baselineTimeLabel?.trim() || null]);
};

const isKnownOffset = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined && Number.isFinite(value);

/** The saved set offset wins; the legacy per-row offset is only a fallback. */
export const effectiveBaselineOffset = (labs: Array<Pick<LabResult, 'baselineRelativeOffsetHours' | 'relativeOffsetHours'>>) => {
  const saved = labs.find((lab) => isKnownOffset(lab.baselineRelativeOffsetHours))?.baselineRelativeOffsetHours;
  if (isKnownOffset(saved)) return saved;
  const legacy = labs.find((lab) => isKnownOffset(lab.relativeOffsetHours))?.relativeOffsetHours;
  return isKnownOffset(legacy) ? legacy : null;
};

/** Set timing label: the authored offset when known, otherwise the case label or a neutral prior interval. */
export const formatBaselineSetLabel = (hours: number | null | undefined, timeLabel?: string) =>
  isKnownOffset(hours) ? formatPriorOffsetHours(hours) : (timeLabel?.trim() && !hasCalendarDate(timeLabel) && timeLabel.trim().toLowerCase() !== 'baseline' ? timeLabel.trim() : UNTIMED_BASELINE_LABEL);

export type BaselineLabSet = {
  setKey: string;
  /** Persisted set id; null for a legacy set that has never been saved. */
  setId: string | null;
  /** Stored time shared by the set's rows (used to address legacy sets). */
  storedTime: string | null;
  offsetHours: number | null;
  label: string;
  labs: LabResult[];
};

/**
 * Orders baseline sets oldest-first: unknown timing (legacy) first, then by
 * hours prior descending, ties by stored time and original order.
 */
const compareSets = (
  a: { offsetHours: number | null; storedTime: string | null; index: number },
  b: { offsetHours: number | null; storedTime: string | null; index: number },
) => {
  const aOffset = a.offsetHours ?? Number.POSITIVE_INFINITY;
  const bOffset = b.offsetHours ?? Number.POSITIVE_INFINITY;
  if (aOffset !== bOffset) return bOffset - aOffset;
  const aTime = a.storedTime ? Date.parse(a.storedTime) : 0;
  const bTime = b.storedTime ? Date.parse(b.storedTime) : 0;
  return (aTime - bTime) || (a.index - b.index);
};

export const groupBaselineLabSets = (labs: LabResult[]): BaselineLabSet[] => {
  const sets = new Map<string, { labs: LabResult[]; index: number }>();
  labs.filter(isBaselineLab).forEach((lab) => {
    const key = baselineSetKey(lab);
    const existing = sets.get(key);
    if (existing) existing.labs.push(lab);
    else sets.set(key, { labs: [lab], index: sets.size });
  });
  const groups = [...sets.entries()]
    .map(([setKey, { labs: setLabs, index }]) => {
      const offsetHours = effectiveBaselineOffset(setLabs);
      const set: BaselineLabSet = {
        setKey,
        setId: setLabs[0]?.baselineSetId ?? null,
        storedTime: labStoredTime(setLabs[0]),
        offsetHours,
        label: formatBaselineSetLabel(offsetHours, setLabs[0]?.baselineTimeLabel),
        labs: setLabs,
      };
      return { set, offsetHours, storedTime: set.storedTime, index, sequence: setLabs[0]?.baselineSequence };
    });
  const hasCaseTiming = groups.some(({ offsetHours, sequence }) => offsetHours === null && sequence !== undefined);
  return groups.sort((a, b) => {
    if (hasCaseTiming) {
      const difference = (a.sequence ?? -1) - (b.sequence ?? -1);
      if (difference) return difference;
    }
    return compareSets(a, b);
  }).map(({ set }) => set);
};

export type OffsetParseResult = { ok: true; hours: number | null } | { ok: false; error: string };

const UNIT_HOURS: Record<string, number> = {
  h: 1, hr: 1, hrs: 1, hour: 1, hours: 1,
  d: 24, day: 24, days: 24,
};

/**
 * Accepts the admin's header text: "12", "12h", "12 hours prior",
 * "18 hrs before", "1 day prior", "2 days". Blank clears the timing.
 * Results must be whole hours between 0 and 720.
 */
export const parseBaselineOffsetInput = (raw: string): OffsetParseResult => {
  const text = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (text === '') return { ok: true, hours: null };
  if (text === 'now' || text === 'at encounter') return { ok: true, hours: 0 };
  const match = /^(\d+(?:\.\d+)?) ?([a-z]+)?(?: (?:prior|before|ago|earlier))?$/.exec(text);
  if (!match) {
    return { ok: false, error: 'Enter hours prior, for example "12 hours prior" or "18".' };
  }
  const amount = Number(match[1]);
  const unit = match[2] ?? 'hours';
  const multiplier = UNIT_HOURS[unit];
  if (!multiplier) {
    return { ok: false, error: 'Use hours or days, for example "12 hours prior" or "1 day prior".' };
  }
  const hours = amount * multiplier;
  if (!Number.isFinite(hours) || !Number.isInteger(hours)) {
    return { ok: false, error: 'Lab set time must be a whole number of hours.' };
  }
  if (hours < 0 || hours > MAX_BASELINE_OFFSET_HOURS) {
    return { ok: false, error: `Lab set time must be between 0 and ${MAX_BASELINE_OFFSET_HOURS} hours prior.` };
  }
  return { ok: true, hours };
};

/** Header draft shown to the admin for a set. */
export const formatOffsetDraft = (hours: number | null | undefined) =>
  isKnownOffset(hours) ? formatPriorOffsetHours(hours) : '';

/**
 * Applies a saved set offset to in-memory rows (label-only: no value or
 * timestamp is touched). `assignedSetId` gives a legacy set its new id.
 */
export const applyBaselineSetOffset = (
  labs: LabResult[],
  set: Pick<BaselineLabSet, 'setKey'>,
  offsetHours: number | null,
  assignedSetId?: string | null,
): LabResult[] => labs.map((lab) => (isBaselineLab(lab) && baselineSetKey(lab) === set.setKey
  ? { ...lab, baselineSetId: assignedSetId ?? lab.baselineSetId, baselineRelativeOffsetHours: offsetHours }
  : lab));

/**
 * Stamps new authored rows so they join an existing set: same set id, same
 * stored time and the set's current offset. Values are left as generated.
 */
export const joinBaselineSet = <T extends LabResult>(
  labs: T[],
  set: { setId: string; storedTime: string | null; offsetHours: number | null },
): T[] => labs.map((lab) => ({
  ...lab,
  overrideScope: 'baseline' as const,
  baselineSetId: set.setId,
  baselineRelativeOffsetHours: set.offsetHours,
  collectionTime: set.storedTime ?? lab.collectionTime,
  resultTime: set.storedTime ?? lab.resultTime ?? lab.collectionTime,
}));
