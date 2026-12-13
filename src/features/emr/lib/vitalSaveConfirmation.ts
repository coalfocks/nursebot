import { emrApi, type FlowsheetWriteResult } from './api';
import type { VitalSigns } from './types';
import type { FlowsheetObservation, FlowsheetValues } from './vitalFlowsheet';

/**
 * Confirm-after-save for every vitals editor (Flowsheet correct/add, Overview > Edit vitals, Data Table edit).
 *
 * A save is reported as saved ONLY when a fresh read of the same chart contains the row the server returned (same id AND
 * version, the write's request key, exactly the submitted values and collection time, and for a correction the current
 * head of that reading). Anything else (no id/version in the response, response lost/failed/timed out after sending,
 * fresh read without the row, read failure) leaves the write UNCONFIRMED: the caller keeps the draft and editor open
 * and offers Recheck, which only re-reads the chart. A write is sent again only by an explicit retry after a recheck
 * found nothing recorded, and it reuses the same request key, so the server returns the first row instead of inserting
 * a duplicate (emr_vitals_flowsheet_replay).
 */
export type VitalWriteIntent =
  | { kind: 'correct'; vitalId: string; baseVersion: number; collectedAt: string; values: FlowsheetValues }
  | { kind: 'add'; collectedAt: string; values: FlowsheetValues };

export interface PendingVitalWrite {
  /** Chart isolation key the write was made under; never confirmed against another chart. */
  chartKey: string;
  /** Client idempotency key, generated once per intended write and reused on retry. */
  requestId: string;
  patientId: string;
  roomId: number;
  intent: VitalWriteIntent;
  /** Exactly what the last save response carried (null = missing / no response). */
  returnedId: string | null;
  returnedVersion: number | null;
}

export type VitalWriteCheck =
  | { status: 'confirmed'; row: FlowsheetObservation }
  | { status: 'unconfirmed'; reason: string; notRecorded: boolean };

export type VitalSaveOutcome =
  | { status: 'confirmed'; row: FlowsheetObservation; rows: FlowsheetObservation[]; pending: PendingVitalWrite }
  /** Definite server refusal (conflict, forbidden, invalid): nothing was recorded; the request key is spent. */
  | { status: 'rejected'; kind: 'conflict' | 'forbidden' | 'invalid' | 'rejected'; message: string }
  | { status: 'unconfirmed'; reason: string; notRecorded: boolean; pending: PendingVitalWrite; rows?: FlowsheetObservation[] }
  /** The chart changed (or the request was aborted by a chart switch): drop everything, touch no state. */
  | { status: 'stale' };

export const UNCONFIRMED_SAVE_MESSAGE = 'Couldn’t confirm this was saved — it may or may not have been recorded.';
export const SAVE_TIMEOUT_MS = 20_000;

export const newRequestId = (): string => {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

export const createPendingVitalWrite = (input: {
  chartKey: string;
  patientId: string;
  roomId: number;
  intent: VitalWriteIntent;
}): PendingVitalWrite => ({ ...input, requestId: newRequestId(), returnedId: null, returnedVersion: null });

const COLUMN_TO_FIELD: Record<string, keyof VitalSigns> = {
  temperature: 'temperatureRaw',
  blood_pressure_systolic: 'bloodPressureSystolic',
  blood_pressure_diastolic: 'bloodPressureDiastolic',
  heart_rate: 'heartRate',
  respiratory_rate: 'respiratoryRate',
  oxygen_saturation: 'oxygenSaturation',
  oxygen_device: 'oxygenDevice',
  oxygen_flow_lpm: 'oxygenFlowLpm',
  pain: 'pain',
  weight: 'weight',
  height: 'height',
};

/** Every submitted value is stored exactly (0 is a value, null clears). Returns the first mismatching column. */
export const firstValueMismatch = (row: VitalSigns, values: FlowsheetValues): string | null => {
  for (const [column, submitted] of Object.entries(values)) {
    const field = COLUMN_TO_FIELD[column];
    if (!field) return column;
    const stored = row[field] as unknown;
    if (column === 'oxygen_device') {
      const expected = typeof submitted === 'string' && submitted.trim() ? submitted.trim() : null;
      if ((typeof stored === 'string' && stored ? stored : null) !== expected) return column;
      continue;
    }
    if (submitted === null) {
      if (stored !== null && stored !== undefined) return column;
      continue;
    }
    if (typeof stored !== 'number' || stored !== submitted) return column;
  }
  return null;
};

const sameInstant = (a?: string | null, b?: string | null) => {
  if (!a || !b) return false;
  const x = new Date(a).getTime();
  const y = new Date(b).getTime();
  return Number.isFinite(x) && x === y;
};

/**
 * Pure check of one pending write against a fresh read of its chart (resolved heads with their predecessors).
 * requireResponseIdentity: the save response itself must have carried an id and version (initial save). A recheck
 * confirms by the request key (and the returned id/version, when there were any).
 */
export const checkPendingVitalWrite = (
  pending: PendingVitalWrite,
  rows: FlowsheetObservation[],
  options: { requireResponseIdentity: boolean },
): VitalWriteCheck => {
  const unconfirmed = (reason: string, notRecorded = false): VitalWriteCheck => ({ status: 'unconfirmed', reason, notRecorded });
  if (options.requireResponseIdentity && (!pending.returnedId || pending.returnedVersion === null)) {
    return unconfirmed('The save response did not include the saved row’s id and version.');
  }
  const heads = new Set(rows.map((row) => row.id));
  const all = new Map<string, VitalSigns>();
  for (const row of rows) {
    all.set(row.id, row);
    for (const previous of row.previous ?? []) if (!all.has(previous.id)) all.set(previous.id, previous);
  }
  const byKey = [...all.values()].filter((row) => row.clientRequestId === pending.requestId);
  const byId = pending.returnedId ? all.get(pending.returnedId) : undefined;
  if (!byId && !byKey.length) return unconfirmed('The saved row is not in a fresh read of this chart.', true);
  // The response named a row: only that row can confirm. A different row carrying the same request key is a mismatch,
  // never a substitute. Only when no id was received at all (lost response) does the request key alone identify it.
  if (pending.returnedId && !byId) return unconfirmed('The fresh read does not contain the returned id; another row carries this save’s request key.');
  const row = byId ?? byKey[0];
  if (byKey.length > 1 || (byId && byKey.some((r) => r.id !== byId.id))) return unconfirmed('More than one row carries this save’s request key.');
  if (row.clientRequestId !== pending.requestId) return unconfirmed('The returned row was not created by this save.');
  const { intent } = pending;
  const expectedVersion = intent.kind === 'correct' ? intent.baseVersion + 1 : 1;
  if ((pending.returnedVersion !== null && row.version !== pending.returnedVersion) || row.version !== expectedVersion) {
    return unconfirmed('The saved row has a different version than expected.');
  }
  if (row.patientId !== pending.patientId || row.roomId !== pending.roomId) return unconfirmed('The saved row belongs to another chart.');
  if (!sameInstant(row.timestamp, intent.collectedAt)) return unconfirmed('The saved row has a different collection time.');
  const mismatch = firstValueMismatch(row, intent.values);
  if (mismatch) return unconfirmed(`The saved row has a different value (${mismatch}).`);
  if (intent.kind === 'correct') {
    if (row.correctsVitalId !== intent.vitalId) return unconfirmed('The saved row corrects a different reading.');
    if (!heads.has(row.id)) return unconfirmed('The saved correction is not the current value of this reading.');
  } else if (row.correctsVitalId) {
    return unconfirmed('The saved row is not a new observation.');
  }
  const observation = rows.find((r) => r.id === row.id) ?? { ...row, previous: [], corrected: Boolean(row.correctsVitalId) };
  return { status: 'confirmed', row: observation };
};

export interface VitalSaveDeps {
  /** Send the write with pending.requestId as the idempotency key. */
  write: (pending: PendingVitalWrite, signal: AbortSignal) => Promise<FlowsheetWriteResult>;
  /** Fresh read of the same chart (throws on failure). */
  read: (signal: AbortSignal) => Promise<FlowsheetObservation[]>;
  /** Is pending.chartKey still the open chart (and the chart's signal not aborted)? Checked after every await. */
  isCurrent: () => boolean;
  /** The chart's AbortSignal (aborted on chart switch). */
  signal?: AbortSignal;
  timeoutMs?: number;
}

const linkedController = (signal?: AbortSignal) => {
  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  return controller;
};

export class SaveTimeoutError extends Error {}

export const withTimeout = async <T,>(work: (signal: AbortSignal) => Promise<T>, signal: AbortSignal | undefined, timeoutMs: number): Promise<T> => {
  const controller = linkedController(signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new SaveTimeoutError('timed out'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const readAndCheck = async (
  pending: PendingVitalWrite,
  deps: VitalSaveDeps,
  requireResponseIdentity: boolean,
): Promise<VitalSaveOutcome> => {
  let rows: FlowsheetObservation[];
  try {
    rows = await withTimeout((s) => deps.read(s), deps.signal, deps.timeoutMs ?? SAVE_TIMEOUT_MS);
  } catch {
    if (!deps.isCurrent()) return { status: 'stale' };
    return { status: 'unconfirmed', reason: 'The chart could not be re-read to confirm the save.', notRecorded: false, pending };
  }
  if (!deps.isCurrent()) return { status: 'stale' };
  const check = checkPendingVitalWrite(pending, rows, { requireResponseIdentity });
  if (check.status === 'confirmed') return { status: 'confirmed', row: check.row, rows, pending };
  return { status: 'unconfirmed', reason: check.reason, notRecorded: check.notRecorded, pending, rows };
};

/**
 * Send one write (first save, or an explicit retry with the SAME pending/request key) and confirm it by a fresh read.
 * Exactly one write call per invocation; callers are single-flight.
 */
export const saveVitalWithConfirmation = async (pending: PendingVitalWrite, deps: VitalSaveDeps): Promise<VitalSaveOutcome> => {
  if (!deps.isCurrent()) return { status: 'stale' };
  let result: FlowsheetWriteResult;
  try {
    result = await withTimeout((s) => deps.write(pending, s), deps.signal, deps.timeoutMs ?? SAVE_TIMEOUT_MS);
  } catch (error) {
    if (!deps.isCurrent()) return { status: 'stale' };
    const reason = error instanceof SaveTimeoutError ? 'The save timed out before the server answered.' : 'The save response was lost.';
    return { status: 'unconfirmed', reason, notRecorded: false, pending };
  }
  if (!deps.isCurrent()) return { status: 'stale' };
  if (!result.ok) {
    if (result.kind === 'error') {
      return { status: 'unconfirmed', reason: `The save failed without a definite answer (${result.message}).`, notRecorded: false, pending };
    }
    return { status: 'rejected', kind: result.kind, message: result.message };
  }
  const answered: PendingVitalWrite = { ...pending, returnedId: result.rowId, returnedVersion: result.rowVersion };
  if (!answered.returnedId || answered.returnedVersion === null) {
    return { status: 'unconfirmed', reason: 'The save response did not include the saved row’s id and version.', notRecorded: false, pending: answered };
  }
  return readAndCheck(answered, deps, true);
};

/** Recheck an unconfirmed write: re-read the chart only. Never sends a write. */
export const recheckVitalWrite = (pending: PendingVitalWrite, deps: Omit<VitalSaveDeps, 'write'>): Promise<VitalSaveOutcome> => {
  if (!deps.isCurrent()) return Promise.resolve({ status: 'stale' });
  return readAndCheck(pending, { ...deps, write: () => Promise.reject(new Error('recheck never writes')) }, false);
};

/** Write arguments for a pending write (the request key is always the pending one, so a retry cannot duplicate). */
export const pendingWriteArgs = (pending: PendingVitalWrite) =>
  pending.intent.kind === 'correct'
    ? {
        kind: 'correct' as const,
        input: {
          vitalId: pending.intent.vitalId,
          patientId: pending.patientId,
          roomId: pending.roomId,
          baseVersion: pending.intent.baseVersion,
          values: pending.intent.values,
          clientRequestId: pending.requestId,
        },
      }
    : {
        kind: 'add' as const,
        input: {
          roomId: pending.roomId,
          patientId: pending.patientId,
          collectedAt: pending.intent.collectedAt,
          values: pending.intent.values,
          clientRequestId: pending.requestId,
        },
      };

/** The one write path for every vitals editor: the audited flowsheet RPCs, always with the pending request key. */
export const writePendingVital = (pending: PendingVitalWrite, signal: AbortSignal): Promise<FlowsheetWriteResult> => {
  const args = pendingWriteArgs(pending);
  return args.kind === 'correct'
    ? emrApi.correctFlowsheetVital(args.input, { signal })
    : emrApi.addFlowsheetObservation(args.input, { signal });
};

/**
 * Fresh authoring read of the pending write's chart (patient + exact room, current heads). Flowsheet writes are authoring
 * writes, so this is where the saved row must appear; it throws on failure (never "no rows").
 */
export const readPendingVitalChart = (pending: PendingVitalWrite, signal: AbortSignal): Promise<FlowsheetObservation[]> =>
  emrApi.listFlowsheetVitals(pending.patientId, undefined, pending.roomId, { signal });
