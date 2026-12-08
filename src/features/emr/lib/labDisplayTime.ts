import type { LabResult } from './types';
import { formatPriorOffsetHours, formatStudentRelativeTime } from './studentDisplayTime';
import {
  UNTIMED_BASELINE_LABEL,
  effectiveBaselineOffset,
  formatBaselineSetLabel,
  groupBaselineLabSets,
  isBaselineLab,
  isPlaceholderLabTime,
  labStoredTime,
} from './labSets';

export type LabDisplayColumn = {
  key: string;
  time: string;
  /** True for an authored historical (baseline) set; timing is shown once in the header. */
  isBaseline: boolean;
  /** groupBaselineLabSets setKey for baseline columns. */
  setKey?: string;
  labs: LabResult[];
};

const labColumnAnalyteKey = (testName: string) => testName.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Baseline sets remain independent and come first, oldest set first
 * (see groupBaselineLabSets). Runtime results are grouped by analyte
 * occurrence: every first occurrence shares runtime-0, every second occurrence
 * shares runtime-1, etc. This lets a CBC and BMP ordered during one simulation
 * appear in one column while a repeat of CBC advances only its repeated panel.
 */
export const buildLabDisplayColumns = (labs: LabResult[]): { columns: LabDisplayColumn[]; keyByLabId: Map<string, string> } => {
  const keyByLabId = new Map<string, string>();
  const baselineColumns: LabDisplayColumn[] = [];
  groupBaselineLabSets(labs.filter((lab) => Boolean(labStoredTime(lab)))).forEach((set) => {
    const key = `baseline:${set.setId ?? set.storedTime}`;
    set.labs.forEach((lab) => keyByLabId.set(lab.id, key));
    baselineColumns.push({ key, time: set.storedTime as string, isBaseline: true, setKey: set.setKey, labs: set.labs });
  });

  const runtimeColumns = new Map<string, LabDisplayColumn>();
  const runtimeOccurrence = new Map<string, number>();
  labs
    .map((lab, index) => ({ lab, index, time: labStoredTime(lab) }))
    .filter((entry): entry is { lab: LabResult; index: number; time: string } => Boolean(entry.time) && !isBaselineLab(entry.lab))
    .sort((a, b) => {
      const delta = new Date(a.time).getTime() - new Date(b.time).getTime();
      return delta || a.index - b.index;
    })
    .forEach(({ lab, time }) => {
      const analyte = labColumnAnalyteKey(lab.testName);
      const key = `runtime:${runtimeOccurrence.get(analyte) ?? 0}`;
      runtimeOccurrence.set(analyte, (runtimeOccurrence.get(analyte) ?? 0) + 1);
      keyByLabId.set(lab.id, key);
      const column = runtimeColumns.get(key);
      if (column) column.labs.push(lab);
      else runtimeColumns.set(key, { key, time, isBaseline: false, labs: [lab] });
    });

  return {
    columns: [
      ...baselineColumns,
      ...[...runtimeColumns.values()].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime()),
    ],
    keyByLabId,
  };
};

const hoursBetween = (newer: string, older: string) =>
  Math.round((new Date(newer).getTime() - new Date(older).getTime()) / 3_600_000);

export const formatLabRelativeTime = (time: string, referenceTime?: string | null) => {
  if (!referenceTime) return 'Not recorded';
  const deltaHours = hoursBetween(referenceTime, time);
  if (!Number.isFinite(deltaHours) || deltaHours <= 0) return 'Now';
  return `${deltaHours}h prior`;
};

const latestRuntimeTime = (labs: LabResult[]) => {
  const runtimeTimes = labs
    .filter((lab) => !isBaselineLab(lab))
    .map(labStoredTime)
    .filter((value): value is string => Boolean(value))
    .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
  return runtimeTimes[runtimeTimes.length - 1] ?? null;
};

const formatColumnLabs = (
  time: string,
  columnLabs: LabResult[],
  allLabs: LabResult[],
  studentView: boolean,
  caseClock?: string | null,
) => {
  const isBaseline = columnLabs.length > 0 && columnLabs.every(isBaselineLab);
  // The saved lab-set offset is the source of truth; the legacy per-row offset is only a fallback.
  const authoredOffset = effectiveBaselineOffset(columnLabs);
  if (studentView) {
    return isBaseline ? formatBaselineSetLabel(authoredOffset) : formatStudentRelativeTime(time, caseClock);
  }
  const runtimeReference = latestRuntimeTime(allLabs);
  if (isBaseline && authoredOffset !== null) return formatPriorOffsetHours(authoredOffset);
  // No saved or legacy timing: never surface the stored (often 2000-01-01 placeholder) date.
  if (isBaseline && (!runtimeReference || isPlaceholderLabTime(time))) return UNTIMED_BASELINE_LABEL;
  const relative = formatLabRelativeTime(time, runtimeReference ?? time);
  return isBaseline ? `${UNTIMED_BASELINE_LABEL} · ${relative}` : relative;
};

/** Header label for a display column; each baseline set is labelled from its own rows only. */
export const formatLabDisplayColumnLabel = (
  column: LabDisplayColumn,
  allLabs: LabResult[],
  studentView = false,
  caseClock?: string | null,
) => formatColumnLabs(column.time, column.labs, allLabs, studentView, caseClock);

/** Legacy time-addressed label (labs sharing the stored time). Prefer formatLabDisplayColumnLabel. */
export const formatLabColumnLabel = (time: string, labs: LabResult[], studentView = false, caseClock?: string | null) =>
  formatColumnLabs(time, labs.filter((lab) => labStoredTime(lab) === time), labs, studentView, caseClock);

/** datetime-local has no timezone; authored simulation timestamps are explicitly UTC. */
export const datetimeLocalToUtc = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error('Invalid date/time');
  const [, year, month, day, hour, minute] = match;
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute))).toISOString();
};
