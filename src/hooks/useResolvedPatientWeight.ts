import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  acquireChartVitals,
  chartVitalsKey,
  getChartVitalsRead,
  releaseChartVitals,
  retryChartVitals,
  subscribeChartVitals,
  type ChartVitalsRead,
} from '../features/emr/lib/chartVitalsRead';
import { resolveWeightFromRead, type ResolvedWeight } from '../features/emr/lib/patientWeight';
import type { Patient } from '../features/emr/lib/types';

export type ResolvedPatientWeightState = {
  /** null = no chart; 'loading' = reading; { status: 'unavailable' } = the read failed (show Retry). */
  weight: ResolvedWeight | 'loading' | null;
  /** Re-read this chart's vitals (shared: recovers the banner, the EMR header and the Vitals tab together). */
  retry: () => void;
};

/** The shared vitals read for one chart view (see chartVitalsRead.ts). null when there is no chart. */
export function useChartVitalsRead(
  patientId: string | null | undefined,
  assignmentId: string | null | undefined,
  roomId: number | null | undefined,
): { key: string | null; read: ChartVitalsRead | null; retry: () => void } {
  const scopeAssignment = assignmentId ?? null;
  const scopeRoom = roomId ?? null;
  const key = patientId ? chartVitalsKey({ patientId, assignmentId: scopeAssignment, roomId: scopeRoom }) : null;

  useEffect(() => {
    if (!patientId) return;
    const acquired = acquireChartVitals({ patientId, assignmentId: scopeAssignment, roomId: scopeRoom });
    return () => releaseChartVitals(acquired);
  }, [patientId, scopeAssignment, scopeRoom]);

  // Read by key: a previous chart's value or failure can never be rendered for the current one.
  const read = useSyncExternalStore(subscribeChartVitals, () => getChartVitalsRead(key), () => getChartVitalsRead(key));
  const retry = useCallback(() => {
    if (key) retryChartVitals(key);
  }, [key]);
  return { key, read, retry };
}

/**
 * Weight for one chart view from the shared, cutoff-scoped vitals read (same patient, attempt and room as the Vitals
 * tab), so the banner, the EMR header and the Vitals tab show one value. A failed read is 'unavailable' (never the
 * patient record); the record is used only after a successful read with no usable charted weight. Read-only.
 */
export function useResolvedPatientWeight(
  patient: Pick<Patient, 'id' | 'roomId' | 'weightKg'> | null | undefined,
  assignmentId: string | null | undefined,
  roomId?: number | null,
): ResolvedPatientWeightState {
  const { read, retry } = useChartVitalsRead(patient?.id ?? null, assignmentId, patient?.roomId ?? roomId ?? null);
  const weight = read === null ? null : resolveWeightFromRead(patient?.weightKg ?? null, read);
  return { weight, retry };
}
