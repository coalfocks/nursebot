import type { VitalSigns } from './types';

const collectionMs = (vital: Pick<VitalSigns, 'timestamp'>): number => {
  const ms = new Date(vital.timestamp).getTime();
  return Number.isFinite(ms) ? ms : -Infinity;
};

const createdMs = (vital: Pick<VitalSigns, 'createdAt'>): number => {
  if (!vital.createdAt) return -Infinity;
  const ms = new Date(vital.createdAt).getTime();
  return Number.isFinite(ms) ? ms : -Infinity;
};

/**
 * Deterministic "latest first" order for vital observations.
 * 1. collection time (`timestamp`) desc — the time the reading was taken, never the edit time;
 * 2. row creation time desc (corrections do not change created_at);
 * 3. id desc as a final stable tie-break.
 * `updated_at` is deliberately ignored: correcting an old reading must not make it "latest".
 */
export const compareVitalsLatestFirst = (a: VitalSigns, b: VitalSigns): number => {
  const byCollection = collectionMs(b) - collectionMs(a);
  if (byCollection !== 0 && !Number.isNaN(byCollection)) return byCollection;
  const byCreated = createdMs(b) - createdMs(a);
  if (byCreated !== 0 && !Number.isNaN(byCreated)) return byCreated;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
};

/** Rows for the active attempt only when one exists; otherwise the already scope-filtered rows. */
export const scopeVitalsToActiveAttempt = (vitals: VitalSigns[], assignmentId?: string): VitalSigns[] => {
  const scoped = assignmentId ? vitals.filter((vital) => vital.assignmentId === assignmentId) : [];
  return scoped.length ? scoped : vitals.filter((vital) => !vital.assignmentId || vital.assignmentId === assignmentId);
};

export const sortVitalsLatestFirst = (vitals: VitalSigns[]): VitalSigns[] => [...vitals].sort(compareVitalsLatestFirst);

/** Latest reading by collection time for the active attempt (Overview + Vitals tab share this). */
export const selectLatestVitals = (vitals: VitalSigns[], assignmentId?: string): VitalSigns | undefined =>
  sortVitalsLatestFirst(scopeVitalsToActiveAttempt(vitals, assignmentId))[0];

/** Zero-safe display: 0 is a real reading; only null/undefined/NaN are "not documented". */
export const formatVitalValue = (value: number | null | undefined, fallback = '—'): string =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : fallback;

/** Zero-safe form coercion: '' / undefined -> undefined, '0' -> 0, never drops a legitimate zero. */
export const parseVitalInput = (raw: unknown): number | undefined => {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  const text = String(raw).trim();
  if (!text) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
};
