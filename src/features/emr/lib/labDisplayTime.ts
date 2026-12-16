import type { LabResult } from './types';
import { formatStudentRelativeTime } from './studentDisplayTime';
import {
  effectiveBaselineOffset,
  formatBaselineSetLabel,
  groupBaselineLabSets,
  isBaselineLab,
  showsPerResultTiming,
  isRoomHistory,
  labStoredTime,
  unreleasedLabLabel,
} from './labSets';

export type LabDisplayColumn = {
  key: string;
  time: string;
  /** True for an authored historical (baseline) set; timing is shown once in the header. */
  isBaseline: boolean;
  /** groupBaselineLabSets setKey for baseline columns. */
  setKey?: string;
  historyLabel?: string;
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
  groupBaselineLabSets(labs).forEach((set) => {
    const key = `baseline:${set.setId ?? set.labs[0].collectionTime ?? set.setKey}`;
    set.labs.forEach((lab) => keyByLabId.set(lab.id, key));
    baselineColumns.push({ key, time: set.storedTime ?? '', isBaseline: true, setKey: set.setKey, labs: set.labs });
  });

  // Room-authored rows have no learner order and must not advance the order counter.
  // Keep the stage and specimen separate from the editable patient-wide baseline.
  const history = new Map<string, LabDisplayColumn>();
  const occurrence = new Map<string, number>();
  for (const row of labs.filter(isRoomHistory)) {
    const time = labStoredTime(row) ?? '';
    const identity = JSON.stringify([row.roomId, row.baselineSetId ?? time, effectiveBaselineOffset([row])]);
    const test = JSON.stringify([identity, labColumnAnalyteKey(row.testName)]);
    const index = occurrence.get(test) ?? 0;
    occurrence.set(test, index + 1);
    const key = 'case:' + identity + ':' + index;
    const column = history.get(key) ?? { key, time, isBaseline: false, labs: [] as LabResult[] };
    column.labs.push(row);
    history.set(key, column);
    keyByLabId.set(row.id, key);
  }
  const roomColumns = [...history.values()].sort((a,b) => {
    const older = effectiveBaselineOffset(a.labs);
    const newer = effectiveBaselineOffset(b.labs);
    if (older !== newer) return (newer ?? -1) - (older ?? -1);
    return Date.parse(a.time) - Date.parse(b.time) || 0;
  });
  const untimed = roomColumns.filter(c => effectiveBaselineOffset(c.labs) === null);
  untimed.forEach((column, index) => {
    column.historyLabel = untimed.length > 1 ? 'Case history ' + (index + 1) : 'Case history';
  });

  const runtimeColumns = new Map<string, LabDisplayColumn>();
  const runtimeOccurrence = new Map<string, number>();
  labs
    .map((lab, index) => ({ lab, index, time: labStoredTime(lab) }))
    .filter((entry): entry is { lab: LabResult; index: number; time: string } => Boolean(entry.time) && showsPerResultTiming(entry.lab))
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

  // Missing specimen clocks cannot imply an order sequence or a new measurement.
  const undated: LabDisplayColumn[] = [];
  const occurrences = new Map<string, number>();
  for (const lab of labs) {
    if (!showsPerResultTiming(lab) || labStoredTime(lab)) continue;
    const analyte = labColumnAnalyteKey(lab.testName);
    const index = occurrences.get(analyte) ?? 0;
    occurrences.set(analyte, index + 1);
    const column = undated[index] ??= {
      key: 'undated:' + index, time: '', isBaseline: false,
      historyLabel: index === 0 ? 'Order results' : 'Order results ' + (index + 1), labs: [],
    };
    column.labs.push(lab);
    keyByLabId.set(lab.id, column.key);
  }

  return {
    columns: [
      ...baselineColumns,
      ...roomColumns,
      ...undated,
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
    .filter(showsPerResultTiming)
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
  if (isBaseline) return formatBaselineSetLabel(authoredOffset, columnLabs[0]?.baselineTimeLabel);
  if (columnLabs.length && columnLabs.every(isRoomHistory)) {
    return authoredOffset == null ? 'Case history' : formatBaselineSetLabel(authoredOffset);
  }
  if (studentView) return formatStudentRelativeTime(time, caseClock);
  return formatLabRelativeTime(time, latestRuntimeTime(allLabs) ?? time);
};

/** Header label for a display column; each baseline set is labelled from its own rows only. */
export const formatLabDisplayColumnLabel = (
  column: LabDisplayColumn,
  allLabs: LabResult[],
  studentView = false,
  caseClock?: string | null,
) => column.historyLabel ?? formatColumnLabs(column.time, column.labs, allLabs, studentView, caseClock);

type LabTrend = {
  key: string;
  testName: string;
  unit: string;
  points: { id: string; time: string; value: number; reportedValue?: string }[];
};

const numericLabMeasurement = (lab: LabResult) => {
  if (unreleasedLabLabel(lab) || lab.valueType === 'coded' || lab.valueType === 'narrative') return null;
  const text = String(lab.value).trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

/** Use chart chronology for historical sets and actual specimen time for ordered results. */
export const buildLabTrends = (
  columns: LabDisplayColumn[], allLabs: LabResult[], studentView: boolean, caseClock?: string | null,
): LabTrend[] => {
  const trends = new Map<string, LabTrend>();
  const runtimeReference = latestRuntimeTime(allLabs);
  for (const column of columns) {
    // The grid keeps every reading. No order can be inferred for multiple values in one set.
    const seen = new Map<string, LabResult | null>();
    for (const lab of column.labs) {
      const key = JSON.stringify([labColumnAnalyteKey(lab.testName), lab.unit.trim()]);
      seen.set(key, seen.has(key) ? null : lab);
    }
    for (const [key, lab] of seen) {
      if (!lab) continue;
      const value = numericLabMeasurement(lab);
      if (value === null) continue;
      if (showsPerResultTiming(lab) && !labStoredTime(lab)) continue;
      const measuredAt = labStoredTime(lab) ?? column.time;
      const time = column.isBaseline || isRoomHistory(lab)
        ? formatLabDisplayColumnLabel(column, allLabs, studentView, caseClock)
        : studentView ? formatStudentRelativeTime(measuredAt, caseClock) : formatLabRelativeTime(measuredAt, runtimeReference);
      const trend = trends.get(key) ?? { key, testName: lab.testName, unit: lab.unit.trim(), points: [] };
      trend.points.push({ id: lab.id, time, value,
        ...(lab.reportedValue ? { reportedValue: lab.reportedValue } : {}),
      });
      trends.set(key, trend);
    }
  }
  return [...trends.values()]
    .filter((trend) => trend.points.length > 1)
    .sort((a, b) => a.testName.localeCompare(b.testName) || a.unit.localeCompare(b.unit));
};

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
