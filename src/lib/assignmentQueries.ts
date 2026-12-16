const assignmentColumns = (fields: string, includeTags = false) => `
    ${fields},
    student:student_id (
      id,
      full_name,
      study_year,
      email,
      school_id,
      specialization_interest
    ),
    room:room_id (
      id,
      room_number,
      specialty_id,
      specialty_ids,
      difficulty_level,
      school_id${includeTags ? ', room_clinical_tags(labels)' : ''}
    )
  `;

// These pages cover the full roster. Include the schedule conflict checks, but
// leave snapshots, saved debriefs and rubric breakdowns to the exact-attempt read.
const ASSIGNMENT_LIST_SELECT = assignmentColumns(`
  id, school_id, student_id, room_id, status, is_sandbox, created_at, updated_at,
  window_start, window_end, effective_date, case_started_at, completed_at,
  student_progress_note, feedback, grade, nurse_feedback, feedback_generated_at,
  feedback_status, technical_incomplete, communication_score, mdm_score
`);

interface AssignmentListQuery extends PromiseLike<{ data: unknown; error: unknown; count: number | null }> {
  eq(column: string, value: string | boolean): AssignmentListQuery;
  range(start: number, end: number): AssignmentListQuery;
  order(column: string, options: { ascending: boolean }): AssignmentListQuery;
}
type AssignmentQueryClient = {
  from(table: 'student_room_assignments'): {
    select(columns: typeof ASSIGNMENT_LIST_SELECT, options: { count: 'exact' }): AssignmentListQuery;
  };
};

/**
 * Build the admin assignment list query without awaiting it prematurely.
 * `from()` returns a table query builder; filters are available after select().
 */
export function buildAssignmentListQuery(
  client: AssignmentQueryClient,
  scopedSchoolId: string | null,
) {
  let query = client
    .from('student_room_assignments')
    .select(ASSIGNMENT_LIST_SELECT, { count: 'exact' })
    .eq('is_sandbox', false)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false });

  if (scopedSchoolId) {
    query = query.eq('school_id', scopedSchoolId);
  }

  return query;
}

type AssignmentByIdClient = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        eq: (column: string, value: string) => unknown;
        maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }>;
      };
    };
  };
};

/**
 * Read one complete assignment for a review, download or evidence link with
 * the same school scope. Row-level security still decides access; this never widens it.
 */
export function buildAssignmentByIdQuery(
  client: AssignmentByIdClient,
  assignmentId: string,
  scopedSchoolId: string | null,
  includeTags = false,
): PromiseLike<{ data: unknown; error: unknown }> {
  const byId = client.from('student_room_assignments').select(assignmentColumns('*', includeTags)).eq('id', assignmentId);
  const scoped = (scopedSchoolId ? byId.eq('school_id', scopedSchoolId) : byId) as { maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }> };
  return scoped.maybeSingle();
}
