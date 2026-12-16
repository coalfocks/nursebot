const assignmentColumns = (includeTags = false) => `
    *,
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

const ASSIGNMENT_LIST_SELECT = assignmentColumns();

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
 * Read ONE attempt for the admin review deep link (Analytics evidence links), with the same columns as the list and
 * the same school scope. Row-level security still decides access; this never widens it.
 */
export function buildAssignmentByIdQuery(
  client: AssignmentByIdClient,
  assignmentId: string,
  scopedSchoolId: string | null,
  includeTags = false,
): PromiseLike<{ data: unknown; error: unknown }> {
  const byId = client.from('student_room_assignments').select(assignmentColumns(includeTags)).eq('id', assignmentId);
  const scoped = (scopedSchoolId ? byId.eq('school_id', scopedSchoolId) : byId) as { maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }> };
  return scoped.maybeSingle();
}
