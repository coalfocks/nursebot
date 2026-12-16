import { describe, expect, it } from 'vitest';
import type { VitalSigns } from './types';
import { resolveFlowsheetVitals } from './vitalFlowsheet';
import {
  describeWeightSource,
  formatResolvedWeight,
  formatWeightKg,
  latestChartedWeight,
  resolvePatientWeight,
  resolveWeightFromRead,
  WEIGHT_UNAVAILABLE_LABEL,
  type ResolvedWeight,
} from './patientWeight';

const vital = (over: Partial<VitalSigns> & Pick<VitalSigns, 'id' | 'timestamp'>): VitalSigns => ({
  patientId: 'p-402',
  heartRate: 108,
  ...over,
});

// Room 402 shape (prod, read-only): 13 baseline rows without weight, and a Super Admin flowsheet correction of the
// 06:15 reading that adds 12 kg, effective 2026-12-13 23:25Z. Patient record weight_kg = 16.2.
const baseline0615 = vital({ id: 'b-0615', timestamp: '2026-10-02T06:15:00Z', overrideScope: 'baseline', createdAt: '2026-10-02T03:50:04Z' });
const baseline0545 = vital({ id: 'b-0545', timestamp: '2026-10-02T05:45:00Z', overrideScope: 'baseline', createdAt: '2026-10-02T03:50:04Z' });
const correction12kg = vital({
  id: 'c-0615',
  timestamp: '2026-10-02T06:15:00Z',
  overrideScope: 'room',
  roomId: 57,
  weight: 12,
  correctsVitalId: 'b-0615',
  effectiveFrom: '2026-12-13T23:25:08Z',
  flowsheetExactRoom: true,
  version: 2,
  createdAt: '2026-12-13T23:25:08Z',
});
const room402Rows = [baseline0545, baseline0615, correction12kg];

describe('resolvePatientWeight precedence', () => {
  it('1) latest charted weight in the view wins over the patient record', () => {
    const resolved = resolvePatientWeight({ patientWeightKg: 16.2, vitals: [correction12kg, baseline0545] });
    expect(resolved).toEqual({ status: 'known', kg: 12, source: 'vitals', chartedAt: '2026-10-02T06:15:00Z', patientRecordKg: 16.2 });
    expect(formatResolvedWeight(resolved)).toBe('12 kg');
  });

  it('skips newer readings that did not chart a weight (the old "N/A" when the latest row had none)', () => {
    const older = vital({ id: 'o', timestamp: '2026-10-01T00:00:00Z', weight: 78 });
    const newerNoWeight = vital({ id: 'n', timestamp: '2026-10-02T00:00:00Z' });
    expect(latestChartedWeight([newerNoWeight, older])?.id).toBe('o');
    expect(resolvePatientWeight({ vitals: [newerNoWeight, older] })).toMatchObject({ kg: 78, source: 'vitals' });
  });

  it('picks the latest by collection time, not by edit/creation time', () => {
    const takenLaterEnteredEarlier = vital({ id: 'a', timestamp: '2026-10-02T08:00:00Z', weight: 70, createdAt: '2026-10-02T08:00:00Z' });
    const takenEarlierEditedLater = vital({ id: 'b', timestamp: '2026-10-02T07:00:00Z', weight: 71, createdAt: '2026-12-01T00:00:00Z' });
    expect(resolvePatientWeight({ vitals: [takenEarlierEditedLater, takenLaterEnteredEarlier] })).toMatchObject({ kg: 70 });
  });

  it('2) falls back to the patient record when no weight is charted in the view', () => {
    expect(resolvePatientWeight({ patientWeightKg: 16.2, vitals: [baseline0545] })).toEqual({ status: 'known', kg: 16.2, source: 'patient' });
    expect(describeWeightSource({ status: 'known', kg: 16.2, source: 'patient' })).toMatch(/Patient record/);
  });

  it('3) unknown is explicit, never estimated; implausible values are ignored, not clamped', () => {
    expect(resolvePatientWeight({})).toEqual({ status: 'unknown' });
    expect(resolvePatientWeight({ patientWeightKg: null, vitals: [] })).toEqual({ status: 'unknown' });
    expect(resolvePatientWeight({ patientWeightKg: 0, vitals: [vital({ id: 'x', timestamp: '2026-01-01T00:00:00Z', weight: 900 })] })).toEqual({
      status: 'unknown',
    });
    expect(formatResolvedWeight({ status: 'unknown' })).toBe('Not recorded');
    expect(formatResolvedWeight(null)).toBe('Not recorded');
  });

  it('does not flag a discrepancy when the sources agree', () => {
    expect(resolvePatientWeight({ patientWeightKg: 75.6, vitals: [vital({ id: 'v', timestamp: '2026-01-01T00:00:00Z', weight: 75.6 })] })).not.toHaveProperty(
      'patientRecordKg',
    );
  });

  it('formats kg without float noise', () => {
    expect(formatWeightKg(12)).toBe('12 kg');
    expect(formatWeightKg(16.2)).toBe('16.2 kg');
    expect(formatWeightKg(0.1 + 0.2)).toBe('0.3 kg');
  });
});

describe('Case Start cutoff and historical attempts are preserved', () => {
  const frozen = JSON.stringify(room402Rows);

  it('an attempt started before the 12 kg correction keeps its pre-start chart (record 16.2, no post-start weight)', () => {
    const visible = resolveFlowsheetVitals(room402Rows, { roomId: 57, assignmentId: 'old-attempt', attemptStartedAt: '2026-12-11T17:47:24Z' });
    expect(visible.some((row) => row.weight === 12)).toBe(false);
    expect(resolvePatientWeight({ patientWeightKg: 16.2, vitals: visible })).toEqual({ status: 'known', kg: 16.2, source: 'patient' });
  });

  it('an attempt with an unknown start fails closed (no flowsheet rows) and never shows the correction', () => {
    const visible = resolveFlowsheetVitals(room402Rows, { roomId: 57, assignmentId: 'not-started', attemptStartedAt: null });
    expect(resolvePatientWeight({ patientWeightKg: 16.2, vitals: visible })).toMatchObject({ kg: 16.2, source: 'patient' });
  });

  it('a NEW session started after the correction shows 12 kg in banner and Vitals alike (one resolver, same rows)', () => {
    const visible = resolveFlowsheetVitals(room402Rows, { roomId: 57, assignmentId: 'new-attempt', attemptStartedAt: '2026-12-14T16:00:00Z' });
    const banner = resolvePatientWeight({ patientWeightKg: 16.2, vitals: visible });
    const vitalsTab = resolvePatientWeight({ patientWeightKg: 16.2, vitals: [...visible].reverse() });
    expect(banner).toEqual(vitalsTab);
    expect(formatResolvedWeight(banner)).toBe('12 kg');
  });

  it('Super Admin authoring view (no attempt) sees the current head: 12 kg', () => {
    const visible = resolveFlowsheetVitals(room402Rows, { roomId: 57 });
    expect(resolvePatientWeight({ patientWeightKg: 16.2, vitals: visible })).toMatchObject({ kg: 12, source: 'vitals', patientRecordKg: 16.2 });
  });

  it('never mutates the rows it reads (historical rows unchanged)', () => {
    resolvePatientWeight({ patientWeightKg: 16.2, vitals: room402Rows });
    latestChartedWeight(room402Rows);
    expect(JSON.stringify(room402Rows)).toBe(frozen);
  });
});

describe('resolveWeightFromRead: failed read vs confirmed empty read', () => {
  it('a FAILED vitals read is Unavailable, never the (possibly stale) patient record weight', () => {
    const weight = resolveWeightFromRead(16.2, { status: 'error', message: 'Unable to load vitals' });
    expect(weight).toEqual({ status: 'unavailable' });
    expect(formatResolvedWeight(weight as ResolvedWeight)).toBe(WEIGHT_UNAVAILABLE_LABEL);
    expect(formatResolvedWeight(weight as ResolvedWeight)).not.toContain('16.2');
    expect(describeWeightSource(weight as ResolvedWeight)).toBe('Vitals could not be loaded');
  });

  it('a SUCCESSFUL read with no rows (confirmed empty) falls back to the patient record, else Not recorded', () => {
    expect(resolveWeightFromRead(16.2, { status: 'ok', rows: [] })).toEqual({ status: 'known', kg: 16.2, source: 'patient' });
    expect(resolveWeightFromRead(null, { status: 'ok', rows: [] })).toEqual({ status: 'unknown' });
    // Rows without a usable weight are also a confirmed "no weight charted".
    expect(resolveWeightFromRead(16.2, { status: 'ok', rows: [baseline0545, baseline0615] })).toEqual({ status: 'known', kg: 16.2, source: 'patient' });
  });

  it('charted rows win over the record by the existing precedence', () => {
    expect(resolveWeightFromRead(16.2, { status: 'ok', rows: [correction12kg, baseline0545] })).toMatchObject({ status: 'known', kg: 12, source: 'vitals' });
  });

  it('loading stays loading (no record flash)', () => {
    expect(resolveWeightFromRead(16.2, { status: 'loading' })).toBe('loading');
  });
});
