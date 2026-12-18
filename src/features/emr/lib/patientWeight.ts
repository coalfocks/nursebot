import type { VitalSigns } from './types';
import { compareVitalsLatestFirst } from './vitalSelection';

/**
 * One weight for one chart view. The learner banner, the EMR header (admin + learner) and the Vitals tab all resolve
 * through this function from the same inputs, so they cannot disagree.
 *
 * Precedence:
 *   1. Latest charted weight among the vitals THIS VIEW can already see (by collection time). For a learner attempt
 *      those rows come from the server-side Case Start cutoff read (emr_vitals_flowsheet_attempt_rows + client
 *      re-check), so a weight charted or corrected after the attempt started is never used for that attempt.
 *   2. The patient record weight (patients.weight_kg), when it is a plausible value.
 *   3. Unknown: shown as an explicit "Not recorded" placeholder. A weight is never estimated or generated here.
 *
 * Steps 2-3 apply ONLY after a successful vitals read (confirmed: no usable weight charted). When the vitals read FAILED
 * the weight is "Unavailable" (with Retry), never the patient record: the record may be stale (e.g. 16.2 kg on the
 * record while the chart's current weight is 12 kg), so showing it would present an outdated value as current.
 *
 * Values outside the chart validation range (0 < kg <= 400, see chartValidation.ts) are ignored, not clamped.
 */

export const WEIGHT_NOT_RECORDED_LABEL = 'Not recorded';
/** The vitals read failed: the current weight cannot be determined (never fall back to the record). */
export const WEIGHT_UNAVAILABLE_LABEL = 'Unavailable';
/** Two sources disagree when they differ by more than this (kg). */
const DISCREPANCY_TOLERANCE_KG = 0.05;

export type ResolvedWeight =
  | {
      status: 'known';
      kg: number;
      source: 'vitals';
      /** Collection time of the charted reading. */
      chartedAt: string;
      /** Patient record weight when it differs from the charted value (shown to educators only). */
      patientRecordKg?: number;
    }
  | { status: 'known'; kg: number; source: 'patient' }
  | { status: 'unknown' }
  /** The vitals read failed; the weight is not known until a retry succeeds. */
  | { status: 'unavailable' };

/** Outcome of this view's vitals read: 'error' (read failed) is distinct from 'ok' with no rows (confirmed empty). */
export type VitalsReadOutcome =
  | { status: 'loading' }
  | { status: 'ok'; rows: readonly VitalSigns[] }
  | { status: 'error'; message?: string };

export const isPlausibleWeightKg = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 400;

/** Latest reading (collection time, then creation, then id) that actually charted a plausible weight. */
export const latestChartedWeight = (vitals: readonly VitalSigns[] | null | undefined): VitalSigns | undefined =>
  [...(vitals ?? [])].filter((vital) => isPlausibleWeightKg(vital.weight)).sort(compareVitalsLatestFirst)[0];

export const resolvePatientWeight = (input: {
  /** patients.weight_kg for the chart (undefined/null = none). */
  patientWeightKg?: number | null;
  /** Vitals visible in this view (already scope- and cutoff-filtered by emrApi.listVitals). */
  vitals?: readonly VitalSigns[] | null;
}): ResolvedWeight => {
  const charted = latestChartedWeight(input.vitals);
  const recordKg = isPlausibleWeightKg(input.patientWeightKg) ? input.patientWeightKg : undefined;
  if (charted && isPlausibleWeightKg(charted.weight)) {
    const differs = recordKg !== undefined && Math.abs(recordKg - charted.weight) > DISCREPANCY_TOLERANCE_KG;
    return {
      status: 'known',
      kg: charted.weight,
      source: 'vitals',
      chartedAt: charted.timestamp,
      ...(differs ? { patientRecordKg: recordKg } : {}),
    };
  }
  if (recordKg !== undefined) return { status: 'known', kg: recordKg, source: 'patient' };
  return { status: 'unknown' };
};

/**
 * Weight for a view from its vitals read outcome: 'loading' while reading, Unavailable when the read failed, otherwise
 * resolvePatientWeight (charted weight, then, only for a confirmed read, the patient record).
 */
export const resolveWeightFromRead = (
  patientWeightKg: number | null | undefined,
  read: VitalsReadOutcome,
): ResolvedWeight | 'loading' => {
  if (read.status === 'loading') return 'loading';
  if (read.status === 'error') return { status: 'unavailable' };
  return resolvePatientWeight({ patientWeightKg, vitals: read.rows });
};

/** "12 kg", "16.2 kg", "3.45 kg"; at most two decimals, no trailing zeros. */
export const formatWeightKg = (kg: number): string => `${Number(kg.toFixed(2))} kg`;

export const formatResolvedWeight = (weight: ResolvedWeight | null | undefined): string =>
  weight?.status === 'known'
    ? formatWeightKg(weight.kg)
    : weight?.status === 'unavailable'
      ? WEIGHT_UNAVAILABLE_LABEL
      : WEIGHT_NOT_RECORDED_LABEL;

/** Where the shown value came from (Vitals card caption). */
export const describeWeightSource = (weight: ResolvedWeight | null | undefined): string => {
  if (weight?.status === 'unavailable') return 'Vitals could not be loaded';
  if (!weight || weight.status === 'unknown') return 'No weight charted';
  return weight.source === 'vitals' ? 'Latest charted weight' : 'Patient record weight (no weight charted in vitals)';
};

/** Distinguish a record fallback from a measured value without consulting later vitals. */
export const weightLabel = (weight: ResolvedWeight | 'loading' | null | undefined): string =>
  weight && weight !== 'loading' && weight.status === 'known' && weight.source === 'patient'
    ? 'Weight on file'
    : 'Wt';
