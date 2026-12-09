import { describe, expect, it } from 'vitest';
import type { VitalSigns } from './types';
import { buildVitalUpdate, validateVitalEditValues, vitalToEditValues } from './vitalEdit';

const row = (extra: Partial<VitalSigns> = {}): VitalSigns => ({
  id: 'vital-1',
  patientId: 'patient-1',
  assignmentId: 'assignment-1',
  roomId: 57,
  overrideScope: 'assignment',
  timestamp: '2026-12-01T10:00:00Z',
  temperature: 98.6,
  heartRate: 110,
  bloodPressureSystolic: 122,
  bloodPressureDiastolic: 76,
  respiratoryRate: 118,
  oxygenSaturation: 99,
  pain: 2,
  ...extra,
});

describe('validateVitalEditValues', () => {
  it('accepts plausible values', () => {
    expect(validateVitalEditValues({ temperature: '37', respiratoryRate: '18', heartRate: '88' })).toEqual([]);
  });

  it('rejects out-of-range respiratory rate', () => {
    expect(validateVitalEditValues({ respiratoryRate: '118' })).toContain('Respiratory rate must be 2–80 /min.');
  });

  it('rejects non-numeric input', () => {
    expect(validateVitalEditValues({ heartRate: 'abc' })).toContain('Heart rate must be a number.');
  });

  it('rejects temperature outside a human range in Celsius', () => {
    expect(validateVitalEditValues({ temperature: '98.6' })).toContain('Temperature must be 27–46 °C.');
  });

  it('rejects inverted blood pressure', () => {
    expect(validateVitalEditValues({ bloodPressureSystolic: '70', bloodPressureDiastolic: '90' })).toContain(
      'BP systolic must be greater than diastolic.',
    );
  });

  it('treats empty fields as cleared, not invalid', () => {
    expect(validateVitalEditValues({ pain: '', weight: '' })).toEqual([]);
  });
});

describe('buildVitalUpdate', () => {
  it('only includes changed fields and never identity or timestamp', () => {
    const original = row();
    const values = vitalToEditValues(original);
    const update = buildVitalUpdate(original, { ...values, respiratoryRate: '18' });
    expect(update).toEqual({ respiratoryRate: 18 });
    expect(update).not.toHaveProperty('timestamp');
    expect(update).not.toHaveProperty('id');
    expect(update).not.toHaveProperty('overrideScope');
    expect(update).not.toHaveProperty('assignmentId');
    expect(update).not.toHaveProperty('roomId');
  });

  it('returns an empty update when nothing changed', () => {
    const original = row();
    expect(buildVitalUpdate(original, vitalToEditValues(original))).toEqual({});
  });

  it('stores temperature in Fahrenheit when entered in Celsius', () => {
    const original = row({ temperature: 98.6 });
    expect(buildVitalUpdate(original, { temperature: '38.9' })).toEqual({ temperature: 102 });
  });

  it('does not include temperature when only another field changed (F→C display rounding)', () => {
    const original = row({ temperature: 98.7, respiratoryRate: 118 });
    const values = vitalToEditValues(original);
    expect(values.temperature).toBe('37.1');
    expect(buildVitalUpdate(original, { ...values, respiratoryRate: '18' })).toEqual({ respiratoryRate: 18 });
  });

  it('still records an intentional temperature edit made from the displayed value', () => {
    const original = row({ temperature: 98.7 });
    expect(buildVitalUpdate(original, { temperature: '38.9' })).toEqual({ temperature: 102 });
  });

  it('does not rewrite a Celsius-stored temperature that is displayed unchanged', () => {
    const original = row({ temperature: 37 });
    expect(buildVitalUpdate(original, vitalToEditValues(original))).toEqual({});
  });

  it('treats a cleared field as unchanged rather than nulling the column', () => {
    const original = row();
    expect(buildVitalUpdate(original, { heartRate: '' })).toEqual({});
  });

  it('ignores unparsable values', () => {
    expect(buildVitalUpdate(row(), { heartRate: 'abc' })).toEqual({});
  });
});
