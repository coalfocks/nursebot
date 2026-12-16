type RerunScope =
  | { kind: 'assignments'; ids: string[] }
  | { kind: 'rooms'; ids: number[] }
  | { kind: 'all' };

const allowedFields = new Set(['assignment_ids', 'room_ids', 'rerun_all', 'comments_only', 'full_regrade']);
const assignmentId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function roomId(value: unknown): number | null {
  // Rooms have numeric primary keys. Older clients also send decimal strings.
  const id = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Never interpret a missing, empty or conflicting selection as a request for all records. */
export function parseRerunRequest(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (Object.keys(input).some(key => !allowedFields.has(key))) return null;
  const { assignment_ids, room_ids, rerun_all, comments_only = false, full_regrade = false } = input as Record<string, unknown>;
  if (typeof comments_only !== 'boolean' || typeof full_regrade !== 'boolean' || (comments_only && full_regrade)) return null;
  if (rerun_all !== undefined && typeof rerun_all !== 'boolean') return null;
  const selections = [assignment_ids !== undefined, room_ids !== undefined, rerun_all === true];
  if (selections.filter(Boolean).length !== 1) return null;

  let scope: RerunScope;
  if (rerun_all === true) {
    scope = { kind: 'all' };
  } else if (assignment_ids !== undefined) {
    if (!Array.isArray(assignment_ids) || !assignment_ids.length) return null;
    const ids = new Set<string>();
    for (const value of assignment_ids) {
      if (typeof value !== 'string' || !assignmentId.test(value)) return null;
      ids.add(value.toLowerCase());
    }
    scope = { kind: 'assignments', ids: [...ids] };
  } else {
    if (!Array.isArray(room_ids) || !room_ids.length) return null;
    const ids = new Set<number>();
    for (const value of room_ids) {
      const id = roomId(value);
      if (id === null) return null;
      ids.add(id);
    }
    scope = { kind: 'rooms', ids: [...ids] };
  }
  return { scope, comments_only, full_regrade };
}
