import { formatBaselineSetLabel } from './labSets';
import { chartEventTime } from './studentDisplayTime';
import { describe, expect, it } from 'vitest';
import type { LabResult } from './types';
import {
  applyBaselineSetOffset,
  groupBaselineLabSets,
  joinBaselineSet,
  parseBaselineOffsetInput,
  showsPerResultTiming,
} from './labSets';
import { buildLabDisplayColumns, formatLabDisplayColumnLabel } from './labDisplayTime';

const lab = (id: string, testName: string, overrides: Partial<LabResult> = {}): LabResult => ({
  id,
  patientId: 'p1',
  overrideScope: 'baseline',
  testName,
  value: 1,
  unit: 'u',
  referenceRange: '0-2',
  status: 'Normal',
  collectionTime: '2026-11-03T10:00:00.000Z',
  resultTime: '2026-11-03T10:00:00.000Z',
  orderedBy: 'Admin',
  ...overrides,
});

describe('parseBaselineOffsetInput', () => {
  it.each([
    ['12', 12],
    ['12 hours prior', 12],
    ['18 Hours Prior', 18],
    ['  18h ', 18],
    ['36 hrs before', 36],
    ['1 day prior', 24],
    ['2 days', 48],
    ['1.5 days prior', 36],
    ['0', 0],
    ['now', 0],
    ['720 hours prior', 720],
  ])('accepts %j as %d hours', (input, hours) => {
    expect(parseBaselineOffsetInput(input)).toEqual({ ok: true, hours });
  });

  it('treats blank as clearing the timing', () => {
    expect(parseBaselineOffsetInput('   ')).toEqual({ ok: true, hours: null });
  });

  it.each(['-4', '721', '12.5', '12 minutes prior', 'yesterday', '12 hours after', 'abc', '1e3'])('rejects %j', (input) => {
    const result = parseBaselineOffsetInput(input);
    expect(result.ok).toBe(false);
  });
});

describe('groupBaselineLabSets', () => {
  it('keeps independently timed sets separate and orders them oldest first', () => {
    const sets = groupBaselineLabSets([
      lab('a-wbc', 'WBC', { baselineSetId: 'set-a', baselineRelativeOffsetHours: 12 }),
      lab('b-na', 'Sodium', { baselineSetId: 'set-b', baselineRelativeOffsetHours: 18 }),
      lab('a-hgb', 'Hemoglobin', { baselineSetId: 'set-a', baselineRelativeOffsetHours: 12 }),
      lab('runtime', 'Sodium', { overrideScope: 'assignment', assignmentId: 'as-1' }),
    ]);

    expect(sets.map((set) => [set.setId, set.label, set.labs.map((entry) => entry.id)])).toEqual([
      ['set-b', '18 hours prior', ['b-na']],
      ['set-a', '12 hours prior', ['a-wbc', 'a-hgb']],
    ]);
  });

  it('turns a legacy single set (no set id) into one set labelled from the legacy per-row offset', () => {
    const sets = groupBaselineLabSets([
      lab('l1', 'WBC', { collectionTime: '2000-01-01T00:00:00.000Z', relativeOffsetHours: 36 }),
      lab('l2', 'Sodium', { collectionTime: '2000-01-01T00:00:00.000Z', relativeOffsetHours: 36 }),
    ]);
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ setId: null, setKey: 'legacy:2000-01-01T00:00:00.000Z', offsetHours: 36, label: '36 hours prior' });
  });

  it('prefers the saved set offset over the legacy per-row offset', () => {
    const [set] = groupBaselineLabSets([lab('l1', 'WBC', { baselineSetId: 's', baselineRelativeOffsetHours: 12, relativeOffsetHours: 36 })]);
    expect(set.label).toBe('12 hours prior');
  });

  it('shows an untimed set without an invented age', () => {
    const [set] = groupBaselineLabSets([lab('l1', 'WBC')]);
    expect(set.offsetHours).toBeNull();
    expect(set.label).toBe('Prior to encounter');
  });

  it('treats rows without a scope as baseline (legacy rows)', () => {
    expect(groupBaselineLabSets([lab('l1', 'WBC', { overrideScope: undefined })])).toHaveLength(1);
  });
});

describe('set labels in display columns', () => {
  it('labels two sets that share a stored time from their own rows only', () => {
    const labs = [
      lab('a', 'WBC', { baselineSetId: 'set-a', baselineRelativeOffsetHours: 12, collectionTime: '2000-01-01T00:00:00.000Z' }),
      lab('b', 'WBC', { baselineSetId: 'set-b', baselineRelativeOffsetHours: 18, collectionTime: '2000-01-01T00:00:00.000Z' }),
    ];
    const { columns } = buildLabDisplayColumns(labs);
    expect(columns.map((column) => formatLabDisplayColumnLabel(column, labs))).toEqual(['18 hours prior', '12 hours prior']);
    expect(columns.map((column) => formatLabDisplayColumnLabel(column, labs, true, '2026-11-03T12:00:00.000Z'))).toEqual(['18 hours prior', '12 hours prior']);
  });

  it('places historical sets before simulation-ordered columns', () => {
    const labs = [
      lab('runtime', 'Sodium', { overrideScope: 'assignment', collectionTime: '2026-11-03T08:00:00.000Z' }),
      lab('base', 'Sodium', { baselineSetId: 'set-a', baselineRelativeOffsetHours: 12, collectionTime: '2026-11-03T09:00:00.000Z' }),
    ];
    const { columns } = buildLabDisplayColumns(labs);
    expect(columns.map((column) => [column.key, column.isBaseline])).toEqual([['baseline:set-a', true], ['runtime:0', false]]);
  });
});

describe('per-result timing', () => {
  it('only simulation-ordered labs show per-result collection/result time', () => {
    expect(showsPerResultTiming(lab('b', 'WBC'))).toBe(false);
    expect(showsPerResultTiming(lab('b', 'WBC', { overrideScope: undefined }))).toBe(false);
    expect(showsPerResultTiming(lab('r', 'WBC', { overrideScope: 'assignment' }))).toBe(true);
    expect(showsPerResultTiming(lab('r', 'WBC', { overrideScope: 'room' }))).toBe(true);
  });
});

describe('label-only set edits', () => {
  it('changes only the set offset (and id for a legacy set), never values or timestamps', () => {
    const labs = [
      lab('l1', 'WBC', { value: 14.2, collectionTime: '2000-01-01T00:00:00.000Z', resultTime: '2000-01-01T01:00:00.000Z' }),
      lab('other', 'WBC', { baselineSetId: 'set-x', baselineRelativeOffsetHours: 6 }),
      lab('runtime', 'WBC', { overrideScope: 'assignment' }),
    ];
    const [legacy] = groupBaselineLabSets(labs).filter((set) => set.setId === null);
    const next = applyBaselineSetOffset(labs, legacy, 18, 'assigned-id');
    expect(next[0]).toEqual({ ...labs[0], baselineSetId: 'assigned-id', baselineRelativeOffsetHours: 18 });
    expect(next[1]).toBe(labs[1]);
    expect(next[2]).toBe(labs[2]);
  });

  it('joins new rows to an existing set with its id, stored time and offset', () => {
    const [joined] = joinBaselineSet(
      [lab('new', 'Lactate', { value: 4.1, baselineSetId: undefined, collectionTime: '2026-12-08T00:00:00.000Z', resultTime: '2026-12-08T00:00:00.000Z' })],
      { setId: 'set-a', storedTime: '2026-11-03T10:00:00.000Z', offsetHours: 12 },
    );
    expect(joined).toMatchObject({
      value: 4.1,
      overrideScope: 'baseline',
      baselineSetId: 'set-a',
      baselineRelativeOffsetHours: 12,
      collectionTime: '2026-11-03T10:00:00.000Z',
      resultTime: '2026-11-03T10:00:00.000Z',
    });
  });
});

it('suppresses calendar stamps only on historical case rows without an order or attempt',()=>{
  const old = lab('old','WBC',{overrideScope:'room',roomId:2,assignmentId:undefined,sourceOrderId:undefined});
  expect(showsPerResultTiming(old)).toBe(false);
  expect(showsPerResultTiming({...old,sourceOrderId:'order-2'})).toBe(true);
  expect(showsPerResultTiming({...old,assignmentId:'attempt-2'})).toBe(true);
});

it('keeps authored intervals and hides legacy calendar headings', () => {
  expect(formatBaselineSetLabel(null, 'Baseline · 2026-02-01T01:12:00Z')).toBe('Prior to encounter');
  expect(formatBaselineSetLabel(null, '11/20/2025')).toBe('Prior to encounter');
  expect(formatBaselineSetLabel(12, 'Oct 10, 2026')).toBe('12 hours prior');
  expect(formatBaselineSetLabel(null, 'Hospital day 2')).toBe('Hospital day 2');
  expect(chartEventTime('2026-02-02T00:12:00Z', '2026-02-01T23:45:00Z', 'First sample')).toBe('First sample +27m');
});
