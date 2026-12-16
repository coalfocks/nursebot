import { describe, expect, it } from 'vitest';
import type { LabResult } from './types';
import { datetimeLocalToUtc, formatLabColumnLabel } from './labDisplayTime';
import { formatStudentRelativeTime } from './studentDisplayTime';

const lab = (time: string, scope: LabResult['overrideScope'], baselineRelativeOffsetHours?: number): LabResult => ({
  id: `${time}-${scope}`, patientId: 'p1', overrideScope: scope, testName: 'Glucose', value: 100,
  unit: 'mg/dL', referenceRange: '70-110', status: 'Normal', collectionTime: time, resultTime: time, orderedBy: 'Test', baselineRelativeOffsetHours,
});

describe('lab display time', () => {
  it('does not label baseline-only results Now', () => {
    expect(formatLabColumnLabel('2026-11-03T10:00:00.000Z', [lab('2026-11-03T10:00:00.000Z', 'baseline')])).toBe('Prior to encounter');
  });
  it('keeps baseline labels stable when a runtime result arrives', () => {
    const baseline = '2026-11-03T10:00:00.000Z';
    const runtime = '2026-11-03T12:00:00.000Z';
    const labs = [lab(baseline, 'baseline'), lab(runtime, 'assignment')];
    expect(formatLabColumnLabel(baseline, labs)).toBe('Prior to encounter');
    expect(formatLabColumnLabel(runtime, labs)).toBe('Now');
  });
  it('does not apply the local timezone to authored datetime-local values', () => {
    expect(datetimeLocalToUtc('2026-11-03T10:00')).toBe('2026-11-03T10:00:00.000Z');
  });
  it('keeps student baseline labels relative to a stable case clock', () => {
    const baseline = '2026-11-03T00:00:00.000Z';
    const firstRuntime = '2026-11-03T12:00:00.000Z';
    const laterRuntime = '2026-11-03T18:00:00.000Z';
    const labs = [lab(baseline, 'baseline', 12), lab(firstRuntime, 'assignment'), lab(laterRuntime, 'assignment')];
    expect(formatLabColumnLabel(baseline, labs, true, firstRuntime)).toBe('12 hours prior');
    expect(formatLabColumnLabel(laterRuntime, labs, true, firstRuntime)).toBe('Now');
    expect(formatLabColumnLabel(baseline, labs, true, firstRuntime)).not.toContain('Baseline');
  });
  it('never exposes a calendar date in student time labels', () => {
    expect(formatStudentRelativeTime('2026-11-01T00:00:00.000Z', '2026-11-03T00:00:00.000Z')).toBe('2 days prior');
  });
  it('does not turn a legacy baseline timestamp into a huge elapsed-hour claim', () => {
    expect(formatLabColumnLabel('2000-01-01T00:00:00.000Z', [lab('2000-01-01T00:00:00.000Z', 'baseline')], true, '2026-11-03T12:00:00.000Z')).toBe('Prior to encounter');
  });
  it('labels an untimed legacy set as prior to encounter in the admin header, never the placeholder date', () => {
    const placeholder = '2000-01-01T00:00:00.000Z';
    expect(formatLabColumnLabel(placeholder, [lab(placeholder, 'baseline')])).toBe('Prior to encounter');
    const withRuntime = [lab(placeholder, 'baseline'), lab('2026-11-03T12:00:00.000Z', 'assignment')];
    expect(formatLabColumnLabel(placeholder, withRuntime)).toBe('Prior to encounter');
    expect(formatLabColumnLabel(placeholder, withRuntime, true, '2026-11-03T12:00:00.000Z')).toBe('Prior to encounter');
  });
  it('shows the saved baseline offset in the admin header instead of the legacy stored date', () => {
    const baseline = '2000-01-01T00:00:00.000Z';
    const labs = [lab(baseline, 'baseline', 12)];
    expect(formatLabColumnLabel(baseline, labs)).toBe('12 hours prior');
    expect(formatLabColumnLabel(baseline, labs)).not.toContain('Baseline ·');
  });
  it('prefers the saved baseline offset over a legacy offset for the same set', () => {
    const baseline = '2000-01-01T00:00:00.000Z';
    const labs = [{ ...lab(baseline, 'baseline', 12), relativeOffsetHours: 36 }];
    expect(formatLabColumnLabel(baseline, labs)).toBe('12 hours prior');
  });
});

it('never infers the age of untimed baseline bloodwork from subsequent orders',()=>{
  const old = '2026-11-01T01:00:00Z';
  const labs=[lab(old,'baseline'),lab('2026-11-14T01:00:00Z','assignment')];
  for (const learner of [true,false]) expect(formatLabColumnLabel(old,labs,learner)).toBe('Prior to encounter');
});
