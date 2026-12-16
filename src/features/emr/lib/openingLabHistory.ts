import { groupBaselineLabSets, isBaselineLab } from './labSets';
import type { LabResult } from './types';

export type OpeningLabReading = {
  id: string;
  testName: string;
  value: string;
  unit?: string;
  referenceRange?: string;
  status?: 'Normal' | 'Abnormal' | 'Critical';
};

export type OpeningLabSet = {
  id: string;
  hoursPrior?: number | null;
  timeLabel?: string;
  results: OpeningLabReading[];
};

export type OpeningLabHistory = { revision: string; patientId: string; sets: OpeningLabSet[] };

export function readOpeningLabHistory(value: unknown, patientId: string): OpeningLabHistory | null {
  if (typeof value !== 'object' || !value) return null;
  const history = value as Partial<OpeningLabHistory>;
  if (history.patientId !== patientId || typeof history.revision !== 'string' || !Array.isArray(history.sets)) return null;
  if (!history.revision.trim() || !history.sets.length) return null;
  const ids = new Set<string>();
  for (const set of history.sets) {
    if (!set || typeof set.id !== 'string' || !set.id.trim() || ids.has(set.id)
      || !Array.isArray(set.results) || !set.results.length) return null;
    ids.add(set.id);
    if (set.hoursPrior != null && (!Number.isInteger(set.hoursPrior) || set.hoursPrior < 0 || set.hoursPrior > 720)) return null;
    if (set.timeLabel != null && (typeof set.timeLabel !== 'string' || set.timeLabel.length > 100)) return null;
    const resultIds = new Set<string>();
    const tests = new Set<string>();
    for (const row of set.results) {
      if (!row || typeof row.id !== 'string' || !row.id.trim() || resultIds.has(row.id)
        || typeof row.testName !== 'string' || typeof row.value !== 'string' || !row.value.trim()
        || (row.unit != null && typeof row.unit !== 'string')
        || (row.referenceRange != null && typeof row.referenceRange !== 'string')
        || (row.status && !['Normal', 'Abnormal', 'Critical'].includes(row.status))) return null;
      const key = row.testName.trim().replace(/\s+/g, ' ').toLowerCase();
      if (!key || tests.has(key)) return null;
      resultIds.add(row.id);
      tests.add(key);
    }
  }
  return { revision: history.revision, patientId, sets: history.sets };
}

export function separateLabSource(lab: LabResult, roomId?: number): string | null {
  if (lab.assignmentId || lab.overrideScope === 'assignment') return 'Attempt result';
  if (lab.sourceOrderId) return 'Order result';
  if (!isBaselineLab(lab)) {
    if (lab.roomId == null) return 'Unverified room';
    return lab.roomId === roomId ? 'Current room' : 'Linked room';
  }
  if (lab.status === 'Pending') return 'Pending';
  return null;
}

export function openingLabSetsFromChart(labs: LabResult[]): OpeningLabSet[] {
  return groupBaselineLabSets(labs.filter((lab) => !separateLabSource(lab))).map((set) => ({
    id: set.setId ?? crypto.randomUUID(),
    hoursPrior: set.offsetHours,
    timeLabel: set.labs[0]?.baselineTimeLabel,
    results: set.labs.map((lab) => ({
      id: lab.id,
      testName: lab.testName,
      value: lab.reportedValue ?? String(lab.value),
      unit: lab.unit,
      referenceRange: lab.referenceRange,
      status: lab.status === 'Unknown' || lab.status === 'Pending' ? undefined : lab.status,
    })),
  }));
}

export function projectOpeningLabHistory(history: OpeningLabHistory): LabResult[] {
  return history.sets.flatMap((set, index) => set.results.map((result) => {
    const text = String(result.value);
    const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) && Number.isFinite(Number(text));
    return {
      id: `opening:${set.id}:${result.id}`,
      patientId: history.patientId,
      overrideScope: 'baseline',
      openingLab: true,
      baselineSetId: set.id,
      baselineRelativeOffsetHours: set.hoursPrior,
      baselineTimeLabel: set.timeLabel,
      baselineSequence: index,
      testName: result.testName,
      value: numeric ? Number(text) : text,
      ...(numeric && String(Number(text)) !== text ? { reportedValue: text } : {}),
      valueType: numeric ? 'numeric' : 'coded',
      unit: result.unit ?? '',
      referenceRange: result.referenceRange ?? '',
      status: result.status || 'Unknown',
      collectionTime: '2000-01-01T00:00:00.000Z',
      orderedBy: 'Opening chart',
    };
  }));
}
