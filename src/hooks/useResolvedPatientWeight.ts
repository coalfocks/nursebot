import { useEffect, useState } from 'react';
import { emrApi } from '../features/emr/lib/api';
import { resolvePatientWeight, type ResolvedWeight } from '../features/emr/lib/patientWeight';
import type { Patient } from '../features/emr/lib/types';

/**
 * Weight for one chart view, read exactly like the Vitals tab reads it (emrApi.listVitals with the same patient,
 * attempt and room), so the banner and Vitals resolve the same value. For an attempt the read goes through the
 * server-side Case Start cutoff; a failed read yields no rows (fail closed) and falls back to the patient record.
 * Read-only: nothing is written.
 */
export function useResolvedPatientWeight(
  patient: Pick<Patient, 'id' | 'roomId' | 'weightKg'> | null | undefined,
  assignmentId: string | undefined,
  roomId?: number | null,
): ResolvedWeight | 'loading' | null {
  const patientId = patient?.id ?? null;
  const viewRoomId = patient?.roomId ?? roomId ?? null;
  const recordKg = patient?.weightKg ?? null;
  const key = patientId ? JSON.stringify([patientId, assignmentId ?? null, viewRoomId, recordKg]) : null;
  const [state, setState] = useState<{ key: string; weight: ResolvedWeight } | null>(null);

  useEffect(() => {
    if (!key || !patientId) return;
    let cancelled = false;
    void (async () => {
      let vitals: Awaited<ReturnType<typeof emrApi.listVitals>> = [];
      try {
        vitals = await emrApi.listVitals(patientId, assignmentId, viewRoomId);
      } catch {
        vitals = [];
      }
      if (cancelled) return; // late read for another chart/attempt
      setState({ key, weight: resolvePatientWeight({ patientWeightKg: recordKg, vitals }) });
    })();
    return () => {
      cancelled = true;
    };
  }, [key, patientId, assignmentId, viewRoomId, recordKg]);

  if (!key) return null;
  return state?.key === key ? state.weight : 'loading';
}
