import { emrApi } from './api';
import type { VitalSigns } from './types';
import { sortVitalsLatestFirst } from './vitalSelection';

/**
 * One shared vitals read per chart view (patient + attempt + room). The learner banner, the EMR header and the Vitals
 * tab all subscribe to the same entry, so they show one resolved weight and one Retry recovers all of them.
 *
 * The read is emrApi.listFlowsheetVitals (attempt views go through the server-side Case Start cutoff). Unlike the
 * legacy listVitals it THROWS on failure, so a failed read ('error') is never confused with a confirmed empty read
 * ('ok' with no rows). Only 'ok' lets callers fall back to the patient record weight.
 *
 * Races: every request carries a sequence number; a response is applied only if it is still the latest request for
 * its own chart. Entries are reference-counted and dropped when no view shows that chart any more, so switching
 * charts never carries a value or a failure across, and coming back starts a fresh read.
 */
export type ChartVitalsRead =
  | { status: 'loading' }
  | { status: 'ok'; rows: VitalSigns[] }
  | { status: 'error'; message: string };

export type ChartVitalsScope = { patientId: string; assignmentId?: string | null; roomId?: number | null };

type Entry = {
  scope: ChartVitalsScope;
  read: ChartVitalsRead;
  seq: number;
  controller: AbortController | null;
  refs: number;
};

export const CHART_VITALS_LOADING: ChartVitalsRead = Object.freeze({ status: 'loading' }) as ChartVitalsRead;

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let lastSeq = 0;

const emit = () => listeners.forEach((listener) => listener());

export const chartVitalsKey = ({ patientId, assignmentId, roomId }: ChartVitalsScope): string =>
  JSON.stringify([patientId, assignmentId ?? null, roomId ?? null]);

export const subscribeChartVitals = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getChartVitalsRead = (key: string | null): ChartVitalsRead | null =>
  key === null ? null : (entries.get(key)?.read ?? CHART_VITALS_LOADING);

const settle = (key: string, seq: number, read: ChartVitalsRead) => {
  const entry = entries.get(key);
  if (!entry || entry.seq !== seq) return; // superseded (retry, publish, chart released): drop the late response
  entry.read = read;
  entry.controller = null;
  emit();
};

const startRead = (key: string) => {
  const entry = entries.get(key);
  if (!entry) return;
  entry.controller?.abort();
  const controller = new AbortController();
  const seq = ++lastSeq;
  entry.seq = seq;
  entry.controller = controller;
  entry.read = CHART_VITALS_LOADING;
  emit();
  const { patientId, assignmentId, roomId } = entry.scope;
  void emrApi
    .listFlowsheetVitals(patientId, assignmentId ?? undefined, roomId ?? null, { signal: controller.signal })
    .then(
      (rows) => settle(key, seq, { status: 'ok', rows: sortVitalsLatestFirst(rows ?? []) }),
      (error: unknown) => {
        console.error('Vitals read failed', error);
        settle(key, seq, { status: 'error', message: error instanceof Error ? error.message : 'Unable to load vitals' });
      },
    );
};

/** A view starts showing this chart. The first holder triggers the read; later holders share it. */
export const acquireChartVitals = (scope: ChartVitalsScope): string => {
  const key = chartVitalsKey(scope);
  const entry = entries.get(key);
  if (entry) {
    entry.refs += 1;
    return key;
  }
  entries.set(key, { scope, read: CHART_VITALS_LOADING, seq: 0, controller: null, refs: 1 });
  startRead(key);
  return key;
};

/** A view stops showing this chart. The last holder drops the entry (and aborts its in-flight read). */
export const releaseChartVitals = (key: string) => {
  const entry = entries.get(key);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs > 0) return;
  entry.controller?.abort();
  entries.delete(key);
  emit();
};

/** Re-read this chart (Retry). Supersedes any in-flight read for it. */
export const retryChartVitals = (key: string) => startRead(key);

/**
 * A view that just completed its OWN successful read of the same chart (same patient/attempt/room, e.g. the Vitals tab
 * list or a confirmed save) shares the rows so every surface shows the same weight. Failed reads are never published.
 */
export const publishChartVitals = (scope: ChartVitalsScope, rows: readonly VitalSigns[]) => {
  const key = chartVitalsKey(scope);
  const entry = entries.get(key);
  if (!entry) return;
  entry.controller?.abort();
  entry.seq = ++lastSeq;
  entry.controller = null;
  entry.read = { status: 'ok', rows: sortVitalsLatestFirst([...rows]) };
  emit();
};

/** Test helper: forget every chart (does not notify). */
export const resetChartVitalsForTests = () => {
  entries.forEach((entry) => entry.controller?.abort());
  entries.clear();
};
