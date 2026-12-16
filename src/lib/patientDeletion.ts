import { supabase } from './supabase';
import type { AdminPatientRow } from './adminPatients';

const failures = {
  has_history: 'This patient has learner history. The chart and its linked rooms are protected.',
  protected_reference: 'A case, practice room or learning activity still uses this patient.',
  not_found: 'This chart is no longer available.',
  already_deleted: 'This chart has already been archived.',
  stale: 'This chart or its linked rooms changed. Review the refreshed list before trying again.',
};

type Decision =
  | { result: 'eligible'; confirmation: string; roomCount: number }
  | { result: 'deleted' | keyof typeof failures };

export const deletionMessage = (result: string) =>
  Object.prototype.hasOwnProperty.call(failures, result) ? failures[result as keyof typeof failures] : 'Could not confirm the result. Check the list before trying again.';

export async function readDeletionDecision(patient: AdminPatientRow, confirmation: string | null): Promise<Decision> {
  const { data, error } = await supabase.rpc('delete_simulation_patient', {
    p_patient_id: patient.id, p_expected_school_id: patient.school_id, p_confirmation: confirmation,
  });
  if (error || !data || typeof data !== 'object') throw new Error('Missing deletion response');
  const row = data as Record<string, unknown>;
  const result = row.result;
  if (typeof result === 'string' && Object.prototype.hasOwnProperty.call(failures, result)) return { result: result as keyof typeof failures };
  if (confirmation !== null && result === 'deleted') return { result };
  if (confirmation === null && result === 'eligible') {
    if (row.id !== patient.id || row.mrn !== patient.mrn || row.first_name !== patient.first_name || row.last_name !== patient.last_name) {
      return { result: 'stale' };
    }
    if (typeof row.confirmation === 'string' && /^[0-9a-f]{32}$/.test(row.confirmation) &&
      typeof row.room_count === 'number' && Number.isSafeInteger(row.room_count) && row.room_count >= 0) {
      return {result, confirmation:row.confirmation, roomCount:row.room_count};
    }
  }
  throw new Error('Unexpected deletion response');
}
