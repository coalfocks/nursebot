const ASSIGNMENT_LIST_SELECT = `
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
      difficulty_level,
      school_id
    )
  `;

type AssignmentQueryClient = {
  from: (table: string) => {
    select: (columns: string) => {
      order: (column: string, options: { ascending: boolean }) => {
        eq: (column: string, value: string | boolean) => unknown;
        then: PromiseLike<unknown>['then'];
      };
      eq: (column: string, value: string | boolean) => unknown;
      then: PromiseLike<unknown>['then'];
    };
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
    .select(ASSIGNMENT_LIST_SELECT)
    .eq('is_sandbox', false)
    .order('created_at', { ascending: false });

  if (scopedSchoolId) {
    query = query.eq('school_id', scopedSchoolId) as typeof query;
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
): PromiseLike<{ data: unknown; error: unknown }> {
  const byId = client.from('student_room_assignments').select(ASSIGNMENT_LIST_SELECT).eq('id', assignmentId);
  const scoped = (scopedSchoolId ? byId.eq('school_id', scopedSchoolId) : byId) as { maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }> };
  return scoped.maybeSingle();
}
