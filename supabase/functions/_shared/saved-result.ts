// What counts as a saved feedback result on a student_room_assignments row. Ordinary requests (the automatic
// first grade, learner Retry) never replace or downgrade one; only a verified admin may. The same definition
// is enforced under a row lock in commit_feedback_result and by the learner retry check.
export interface SavedResultFields {
  communication_score?: number | string | null;
  mdm_score?: number | string | null;
  grade?: number | string | null; // legacy grade-only rows; 0 is a saved grade
  technical_incomplete?: boolean | null;
  feedback_status?: string | null;
  feedback_debrief?: unknown;
  nurse_feedback?: unknown;
}

export const hasSavedScores = (row: SavedResultFields): boolean => row.communication_score != null || row.mdm_score != null || row.grade != null;

export const hasSavedResult = (row: SavedResultFields): boolean => hasSavedScores(row)
  || row.technical_incomplete === true
  || row.feedback_status === 'completed'
  || row.feedback_debrief != null
  || row.nurse_feedback != null;
