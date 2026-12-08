import type { VitalSigns } from './types';
import { normalizeTemperatureC, normalizeTemperatureF } from './temperature';

export type VitalEditableField =
  | 'temperature'
  | 'heartRate'
  | 'bloodPressureSystolic'
  | 'bloodPressureDiastolic'
  | 'respiratoryRate'
  | 'oxygenSaturation'
  | 'pain'
  | 'weight'
  | 'height';

export type VitalEditValues = Partial<Record<VitalEditableField, string>>;

const ranges: Record<VitalEditableField, { min: number; max: number; label: string; unit: string }> = {
  temperature: { min: 27, max: 46, label: 'Temperature', unit: '°C' },
  heartRate: { min: 20, max: 250, label: 'Heart rate', unit: 'bpm' },
  bloodPressureSystolic: { min: 40, max: 300, label: 'BP systolic', unit: 'mmHg' },
  bloodPressureDiastolic: { min: 20, max: 200, label: 'BP diastolic', unit: 'mmHg' },
  respiratoryRate: { min: 2, max: 80, label: 'Respiratory rate', unit: '/min' },
  oxygenSaturation: { min: 50, max: 100, label: 'O2 saturation', unit: '%' },
  pain: { min: 0, max: 10, label: 'Pain', unit: '/10' },
  weight: { min: 0.1, max: 400, label: 'Weight', unit: 'kg' },
  height: { min: 20, max: 250, label: 'Height', unit: 'cm' },
};

export const vitalFieldRanges = ranges;

const parseOptional = (raw: string | undefined): number | undefined | null => {
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
};

/** Validate admin-entered vital values. Values are display units (°C for temperature); empty clears the field. */
export const validateVitalEditValues = (values: VitalEditValues): string[] => {
  const errors: string[] = [];
  for (const [field, raw] of Object.entries(values) as [VitalEditableField, string][]) {
    const range = ranges[field];
    if (!range) continue;
    const parsed = parseOptional(raw);
    if (parsed === null) {
      errors.push(`${range.label} must be a number.`);
      continue;
    }
    if (parsed === undefined) continue;
    if (parsed < range.min || parsed > range.max) {
      errors.push(`${range.label} must be ${range.min}–${range.max} ${range.unit}.`);
    }
  }
  const systolic = parseOptional(values.bloodPressureSystolic);
  const diastolic = parseOptional(values.bloodPressureDiastolic);
  if (typeof systolic === 'number' && typeof diastolic === 'number' && systolic <= diastolic) {
    errors.push('BP systolic must be greater than diastolic.');
  }
  return errors;
};

const sameNumber = (a: number | undefined, b: number | undefined) =>
  a === undefined ? b === undefined : b !== undefined && Math.abs(a - b) < 0.05;

/**
 * Build an update payload for an existing vital row.
 * Only fields the admin changed are included; identity, scope, and timestamp are never touched.
 * Temperature is entered in °C and stored in °F.
 */
export const buildVitalUpdate = (original: VitalSigns, values: VitalEditValues): Partial<VitalSigns> => {
  const update: Partial<VitalSigns> = {};
  for (const [field, raw] of Object.entries(values) as [VitalEditableField, string][]) {
    const parsed = parseOptional(raw);
    if (parsed === null) continue;
    if (field === 'temperature') {
      if (parsed === undefined) continue;
      // Compare against the value the admin was shown (°C), not the raw stored °F:
      // 98.7°F displays as 37.1°C, and re-encoding 37.1 yields 98.8°F. Without this
      // guard an untouched temperature would be rewritten whenever another field changed.
      const displayedCelsius = normalizeTemperatureC(original.temperature);
      if (displayedCelsius !== undefined && Math.abs(parsed - displayedCelsius) < 0.05) continue;
      update.temperature = normalizeTemperatureF(parsed);
      continue;
    }
    if (!sameNumber(parsed, original[field])) {
      if (parsed !== undefined) update[field] = parsed;
    }
  }
  return update;
};

/** Form values for an existing row (temperature shown in °C like the rest of the vitals UI). */
export const vitalToEditValues = (vital: VitalSigns): VitalEditValues => {
  const text = (value: number | undefined) => (typeof value === 'number' ? String(value) : '');
  return {
    temperature: text(normalizeTemperatureC(vital.temperature)),
    heartRate: text(vital.heartRate),
    bloodPressureSystolic: text(vital.bloodPressureSystolic),
    bloodPressureDiastolic: text(vital.bloodPressureDiastolic),
    respiratoryRate: text(vital.respiratoryRate),
    oxygenSaturation: text(vital.oxygenSaturation),
    pain: text(vital.pain),
    weight: text(vital.weight),
    height: text(vital.height),
  };
};
