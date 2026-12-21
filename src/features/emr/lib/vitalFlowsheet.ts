import type { VitalSigns } from './types';
import { compareVitalsLatestFirst, selectLatestVitals } from './vitalSelection';

/**
 * Flowsheet visibility rules (server writes: supabase/migrations/20261213040000_emr_vitals_flowsheet.sql).
 *
 * - Exact room: flowsheet rows (`flowsheetExactRoom`) match only their own room, never continuing stages via room
 *   lineage and never other rooms sharing the patient.
 * - Prospective: an attempt sees a flowsheet row only if it became effective at or before the attempt's Case Start
 *   (`attemptStartedAt`). Fails closed: if the start is unknown (null, not started, failed to load, unparseable) no
 *   flowsheet-authored row is shown (legacy rows only). The server applies the same cutoff in
 *   `emr_vitals_flowsheet_attempt_rows`. Super Admin authoring (no attempt) sees the current heads.
 * - Corrections replace their predecessor (hidden, but retained as `previous` for readback/audit).
 */
export interface FlowsheetContext {
  roomId?: number | null;
  /** Learner attempt being viewed; undefined = Super Admin authoring view. */
  assignmentId?: string;
  /** student_room_assignments.case_started_at of that attempt (null/undefined = not started or unknown: fail closed). */
  attemptStartedAt?: string | null;
}

/**
 * Isolation key for one chart: account + patient + room (= stage) + attempt. Drafts, dialogs, notices and every async
 * response are bound to it; anything carrying another key is discarded.
 */
export const flowsheetIsolationKey = (parts: {
  accountId?: string | null;
  patientId: string;
  roomId?: number | null;
  assignmentId?: string | null;
}): string => JSON.stringify([parts.accountId ?? null, parts.patientId, parts.roomId ?? null, parts.assignmentId ?? null]);

export interface FlowsheetObservation extends VitalSigns {
  /** Predecessors, nearest first (the value(s) this correction replaced). */
  previous: VitalSigns[];
  corrected: boolean;
}

const ms = (iso?: string | null): number => {
  if (!iso) return Number.NaN;
  return new Date(iso).getTime();
};

export const isEffectiveForAttempt = (vital: VitalSigns, context: FlowsheetContext): boolean => {
  if (!context.assignmentId) return true; // authoring view: current heads
  if (!vital.effectiveFrom) return true; // legacy rows are always effective
  const cutoff = ms(context.attemptStartedAt);
  if (!Number.isFinite(cutoff)) return false; // unknown attempt start: fail closed, never show post-start edits
  return ms(vital.effectiveFrom) <= cutoff;
};

export const matchesExactRoom = (vital: VitalSigns, context: FlowsheetContext): boolean =>
  !vital.flowsheetExactRoom || (context.roomId != null && vital.roomId === context.roomId);

/** Resolve the rows one view should show: scope + prospective filter + correction heads, ascending by collection time. */
export const resolveFlowsheetVitals = (rows: VitalSigns[], context: FlowsheetContext): FlowsheetObservation[] => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const visible = rows.filter((row) => matchesExactRoom(row, context) && isEffectiveForAttempt(row, context));
  const replaced = new Set(visible.map((row) => row.correctsVitalId).filter((id): id is string => Boolean(id)));
  return visible
    .filter((row) => !replaced.has(row.id))
    .map((row) => {
      const previous: VitalSigns[] = [];
      const seen = new Set<string>([row.id]);
      let cursor = row.correctsVitalId ? byId.get(row.correctsVitalId) : undefined;
      while (cursor && !seen.has(cursor.id)) {
        previous.push(cursor);
        seen.add(cursor.id);
        cursor = cursor.correctsVitalId ? byId.get(cursor.correctsVitalId) : undefined;
      }
      return { ...row, previous, corrected: Boolean(row.correctsVitalId) };
    })
    .sort((a, b) => compareVitalsLatestFirst(b, a));
};

/** Latest observation for a view; Overview, Vitals tab and flowsheet all use this so they agree. */
export const selectLatestFlowsheetVitals = (observations: VitalSigns[], assignmentId?: string) =>
  selectLatestVitals(observations, assignmentId);

export type FlowsheetRowKey =
  | 'heartRate'
  | 'bloodPressure'
  | 'respiratoryRate'
  | 'temperatureRaw'
  | 'oxygenSaturation'
  | 'oxygenDevice'
  | 'oxygenFlowLpm'
  | 'pain';

export const FLOWSHEET_ROWS: { key: FlowsheetRowKey; label: string; unit: string }[] = [
  { key: 'heartRate', label: 'Heart rate', unit: 'bpm' },
  { key: 'bloodPressure', label: 'Blood pressure', unit: 'mmHg' },
  { key: 'respiratoryRate', label: 'Respiratory rate', unit: '/min' },
  { key: 'temperatureRaw', label: 'Temperature', unit: '' },
  { key: 'oxygenSaturation', label: 'SpO₂', unit: '%' },
  { key: 'oxygenDevice', label: 'O₂ device', unit: '' },
  { key: 'oxygenFlowLpm', label: 'O₂ flow', unit: 'L/min' },
  { key: 'pain', label: 'Pain score', unit: '/10' },
];

const num = (value: number | undefined | null): string | null =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : null;

/** Exact cell text (no rounding); null = not documented. 0 is shown as 0. */
export const flowsheetCellText = (vital: VitalSigns, key: FlowsheetRowKey): string | null => {
  switch (key) {
    case 'bloodPressure': {
      const sys = num(vital.bloodPressureSystolic);
      const dia = num(vital.bloodPressureDiastolic);
      return sys === null && dia === null ? null : `${sys ?? '—'}/${dia ?? '—'}`;
    }
    case 'temperatureRaw': {
      const raw = vital.temperatureRaw ?? vital.temperature;
      const text = num(raw);
      if (text === null) return null;
      return `${Number(Number(text).toFixed(2))} ${typeof raw === 'number' && raw < 50 ? '°C' : '°F'}`;
    }
    case 'oxygenDevice':
      return vital.oxygenDevice?.trim() ? vital.oxygenDevice : null;
    default:
      return num(vital[key]);
  }
};

/** Map a view row to the server field names it edits. */
export const FLOWSHEET_FIELDS: Record<FlowsheetRowKey, string[]> = {
  heartRate: ['heart_rate'],
  bloodPressure: ['blood_pressure_systolic', 'blood_pressure_diastolic'],
  respiratoryRate: ['respiratory_rate'],
  temperatureRaw: ['temperature'],
  oxygenSaturation: ['oxygen_saturation'],
  oxygenDevice: ['oxygen_device'],
  oxygenFlowLpm: ['oxygen_flow_lpm'],
  pain: ['pain'],
};

const RANGES: Record<string, [number, number]> = {
  heart_rate: [20, 250],
  blood_pressure_systolic: [40, 300],
  blood_pressure_diastolic: [20, 200],
  respiratory_rate: [2, 80],
  temperature: [27, 115],
  oxygen_saturation: [50, 100],
  oxygen_flow_lpm: [0, 80],
  pain: [0, 10],
};

export type FlowsheetValues = Record<string, number | string | null>;

/**
 * Parse one edited cell into server values. Numbers are kept exactly as typed (Number('98.6') -> 98.6; '0' -> 0).
 * Returns errors instead of coercing; empty input clears (null).
 */
export const parseFlowsheetCell = (key: FlowsheetRowKey, raw: string): { values?: FlowsheetValues; error?: string } => {
  const text = raw.trim();
  if (key === 'oxygenDevice') return { values: { oxygen_device: text || null } };
  if (key === 'bloodPressure') {
    if (!text) return { values: { blood_pressure_systolic: null, blood_pressure_diastolic: null } };
    const match = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(text);
    if (!match) return { error: 'Blood pressure must look like 120/80.' };
    const sys = Number(match[1]);
    const dia = Number(match[2]);
    const err = rangeError('blood_pressure_systolic', sys) ?? rangeError('blood_pressure_diastolic', dia);
    if (err) return { error: err };
    if (sys <= dia) return { error: 'Systolic must be greater than diastolic.' };
    return { values: { blood_pressure_systolic: sys, blood_pressure_diastolic: dia } };
  }
  const field = FLOWSHEET_FIELDS[key][0];
  if (!text) return { values: { [field]: null } };
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return { error: 'Enter a number.' };
  const value = Number(text);
  const err = rangeError(field, value);
  if (err) return { error: err };
  return { values: { [field]: value } };
};

const rangeError = (field: string, value: number): string | undefined => {
  const range = RANGES[field];
  if (!range) return undefined;
  return value < range[0] || value > range[1] ? `Must be between ${range[0]} and ${range[1]}.` : undefined;
};

/** Consistent display timezone (UTC); callers put the raw stored ISO value in a title so it stays inspectable. */
export const formatCollectedAt = (iso: string) => {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)} UTC`;
};

const DATA_TABLE_FIELD_TO_COLUMN = {
  temperature: 'temperature',
  bloodPressureSystolic: 'blood_pressure_systolic',
  bloodPressureDiastolic: 'blood_pressure_diastolic',
  heartRate: 'heart_rate',
  respiratoryRate: 'respiratory_rate',
  oxygenSaturation: 'oxygen_saturation',
  pain: 'pain',
  weight: 'weight',
  height: 'height',
} as const satisfies Partial<Record<keyof VitalSigns, string>>;

/**
 * Data Table edits by Super Admin go through the same audited correction as the flowsheet (new version, prior value
 * kept, prospective, exact room) instead of an in-place UPDATE. Maps the changed fields to server columns; 0 is kept.
 */
export const dataTableUpdateToCorrectionValues = (update: Partial<VitalSigns>): FlowsheetValues => {
  const values: FlowsheetValues = {};
  for (const [field, column] of Object.entries(DATA_TABLE_FIELD_TO_COLUMN) as [keyof typeof DATA_TABLE_FIELD_TO_COLUMN, string][]) {
    const value = update[field];
    if (typeof value === 'number' && Number.isFinite(value)) values[column] = value;
  }
  return values;
};
