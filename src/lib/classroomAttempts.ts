import type { RawAnalyticsRecord } from './analyticsFetch';
import { completeRoster } from './completeRoster';
import { supabase } from './supabase';

type OverviewRow = Pick<RawAnalyticsRecord, 'id' | 'student_id' | 'school_id' | 'is_sandbox'
  | 'status' | 'feedback_status' | 'communication_score' | 'mdm_score' | 'grade'> & {
    student: { role: string | null } | null;
  };

// Test accounts can have ordinary classroom assignments. A missing profile is
// not evidence of a test account. Preserve those historical attempts.
export function isClassroomAttempt(row: Pick<OverviewRow, 'is_sandbox' | 'student'>) {
  return row.is_sandbox === false && row.student?.role !== 'test_user';
}

export async function readOverviewAttempts(schoolId: string | null, signal: AbortSignal) {
  const rows = await completeRoster<OverviewRow>((first, last) => {
    let query = supabase.from('student_room_assignments')
      .select('id, school_id, is_sandbox, student_id, status, feedback_status, communication_score, mdm_score, grade, student:student_id(role)', { count: 'exact' })
      .eq('is_sandbox', false);
    if (schoolId) query = query.eq('school_id', schoolId);
    return query.order('id').range(first, last).abortSignal(signal);
  }, schoolId, row => row.is_sandbox === false &&
    (row.student === null || (typeof row.student?.role === 'string' || row.student?.role === null)), signal);
  return rows.filter(isClassroomAttempt);
}

export function assignedLearnerCount(rows: { studentId: string | null; status: string | null }[]) {
  const learners = new Set<string>();
  for (const row of rows) {
    if (row.status !== 'cancelled' && row.studentId) learners.add(row.studentId);
  }
  return learners.size;
}
