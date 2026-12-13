import { describe, expect, it } from 'vitest';
import type { VitalSigns } from './types';
import { flowsheetCellText, isEffectiveForAttempt, parseFlowsheetCell, resolveFlowsheetVitals } from './vitalFlowsheet';
import { dataTableUpdateToCorrectionValues } from './vitalFlowsheet';

const v = (id: string, timestamp: string, extra: Partial<VitalSigns> = {}): VitalSigns => ({ id, patientId: 'p', timestamp, roomId: 2, overrideScope: 'room', ...extra });
const EDIT_AT = '2026-12-13T03:00:00Z';
const rows = [
  v('t1', '2026-12-12T08:00:00Z', { heartRate: 112 }),
  v('t3', '2026-12-12T10:00:00Z', { heartRate: 92, pain: 0 }),
  v('t1c', '2026-12-12T08:00:00Z', { heartRate: 130, correctsVitalId: 't1', effectiveFrom: EDIT_AT, version: 2, flowsheetExactRoom: true }),
  v('add', '2026-12-12T11:00:00Z', { heartRate: 88, effectiveFrom: EDIT_AT, flowsheetExactRoom: true }),
];

describe('resolveFlowsheetVitals', () => {
  it('authoring view shows correction heads with the prior value retained, ascending by collection time', () => {
    const out = resolveFlowsheetVitals(rows, { roomId: 2 });
    expect(out.map((r) => r.id)).toEqual(['t1c', 't3', 'add']);
    expect(out[0].previous.map((p) => p.id)).toEqual(['t1']);
    expect(out[0].corrected).toBe(true);
  });

  it('prospective: attempts started before the edit keep the original readings', () => {
    const out = resolveFlowsheetVitals(rows, { roomId: 2, assignmentId: 'a', attemptStartedAt: '2026-12-13T01:00:00Z' });
    expect(out.map((r) => r.id)).toEqual(['t1', 't3']);
    expect(out[0].heartRate).toBe(112);
  });

  it('prospective: attempts started after the edit get it', () => {
    expect(resolveFlowsheetVitals(rows, { roomId: 2, assignmentId: 'a', attemptStartedAt: '2026-12-13T04:00:00Z' }).map((r) => r.id)).toEqual(['t1c', 't3', 'add']);
  });

  it('fails closed: unknown/NULL/invalid attempt start shows no flowsheet edits (legacy rows only)', () => {
    for (const attemptStartedAt of [null, undefined, '', 'not-a-date']) {
      const out = resolveFlowsheetVitals(rows, { roomId: 2, assignmentId: 'a', attemptStartedAt });
      expect(out.map((r) => r.id)).toEqual(['t1', 't3']);
      expect(isEffectiveForAttempt(rows[3], { assignmentId: 'a', attemptStartedAt })).toBe(false);
    }
  });

  it('an edit at exactly Case Start is effective (inclusive boundary)', () => {
    expect(isEffectiveForAttempt(rows[2], { assignmentId: 'a', attemptStartedAt: EDIT_AT })).toBe(true);
  });

  it('exact room: flowsheet rows never reach another room/stage, even through room lineage', () => {
    const out = resolveFlowsheetVitals(rows, { roomId: 3 });
    expect(out.map((r) => r.id)).toEqual(['t1', 't3']);
  });

  it('legacy rows (no effectiveFrom) are always visible', () => {
    expect(resolveFlowsheetVitals([v('legacy', '2026-12-12T08:00:00Z')], { roomId: 2, assignmentId: 'a', attemptStartedAt: '2000-01-01T00:00:00Z' })).toHaveLength(1);
  });

  it('chains of corrections expose the full previous history nearest first', () => {
    const chain = [...rows, v('t1c2', '2026-12-12T08:00:00Z', { heartRate: 131, correctsVitalId: 't1c', effectiveFrom: '2026-12-13T03:30:00Z', version: 3, flowsheetExactRoom: true })];
    const head = resolveFlowsheetVitals(chain, { roomId: 2 }).find((r) => r.id === 't1c2');
    expect(head?.previous.map((p) => p.id)).toEqual(['t1c', 't1']);
  });
});

describe('flowsheet cells: exact readings and zeros', () => {
  const reading = v('x', '2026-12-12T08:00:00Z', { temperatureRaw: 98.6, bloodPressureSystolic: 120, bloodPressureDiastolic: 80, oxygenSaturation: 94, oxygenDevice: 'Nasal cannula', oxygenFlowLpm: 0, pain: 0 });
  it('renders exactly what is stored', () => {
    expect(flowsheetCellText(reading, 'temperatureRaw')).toBe('98.6 °F');
    expect(flowsheetCellText({ ...reading, temperatureRaw: 36.7 }, 'temperatureRaw')).toBe('36.7 °C');
    expect(flowsheetCellText(reading, 'bloodPressure')).toBe('120/80');
    expect(flowsheetCellText(reading, 'oxygenSaturation')).toBe('94');
    expect(flowsheetCellText(reading, 'oxygenDevice')).toBe('Nasal cannula');
  });
  it('keeps zero pain and zero O2 flow distinct from not documented', () => {
    expect(flowsheetCellText(reading, 'pain')).toBe('0');
    expect(flowsheetCellText(reading, 'oxygenFlowLpm')).toBe('0');
    expect(flowsheetCellText({ ...reading, pain: undefined }, 'pain')).toBeNull();
    expect(flowsheetCellText({ ...reading, oxygenFlowLpm: undefined }, 'oxygenFlowLpm')).toBeNull();
  });
  it('parses edits exactly and validates without coercion', () => {
    expect(parseFlowsheetCell('pain', '0')).toEqual({ values: { pain: 0 } });
    expect(parseFlowsheetCell('oxygenFlowLpm', '0')).toEqual({ values: { oxygen_flow_lpm: 0 } });
    expect(parseFlowsheetCell('temperatureRaw', '98.6')).toEqual({ values: { temperature: 98.6 } });
    expect(parseFlowsheetCell('bloodPressure', '120/80')).toEqual({ values: { blood_pressure_systolic: 120, blood_pressure_diastolic: 80 } });
    expect(parseFlowsheetCell('oxygenSaturation', '93')).toEqual({ values: { oxygen_saturation: 93 } });
    expect(parseFlowsheetCell('pain', '')).toEqual({ values: { pain: null } });
    expect(parseFlowsheetCell('pain', '11').error).toBeDefined();
    expect(parseFlowsheetCell('pain', 'abc').error).toBeDefined();
    expect(parseFlowsheetCell('bloodPressure', '80/120').error).toBeDefined();
    expect(parseFlowsheetCell('oxygenFlowLpm', '-1').error).toBeDefined();
  });
});

describe('dataTableUpdateToCorrectionValues', () => {
  it('maps Data Table fields to server columns and keeps 0', () => {
    expect(dataTableUpdateToCorrectionValues({ heartRate: 110, pain: 0, weight: 70.5, temperature: 98.6 })).toEqual({
      heart_rate: 110,
      pain: 0,
      weight: 70.5,
      temperature: 98.6,
    });
  });

  it('ignores identity/scope/time fields and non-numbers', () => {
    expect(
      dataTableUpdateToCorrectionValues({ id: 'x', timestamp: '2026-12-12T08:00:00Z', roomId: 3, heartRate: Number.NaN, respiratoryRate: 0 }),
    ).toEqual({ respiratory_rate: 0 });
  });
});
