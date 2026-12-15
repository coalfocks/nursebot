import { authoredMarCaseVersion } from './marMaterialization';

export type AssignmentCreateRow = {
  id: string;
  student_id: string;
  room_id: number;
  assigned_by: string;
  status: 'assigned';
  effective_date: string | null;
  window_start: string | null;
  window_end: string | null;
  school_id: string;
  case_key_version: string;
};

export type AssignmentMaterializationRpcArgs = {
  p_request_id: string;
  p_assignment_id: string;
  p_student_id: string;
  p_room_id: number;
  p_school_id: string;
  p_case_version: string;
  p_effective_date: string | null;
  p_window_start: string | null;
  p_window_end: string | null;
};

export const materializationRpcArgs = (
  requestId: string,
  assignment: AssignmentCreateRow,
): AssignmentMaterializationRpcArgs => ({
  p_request_id: requestId,
  p_assignment_id: assignment.id,
  p_student_id: assignment.student_id,
  p_room_id: assignment.room_id,
  p_school_id: assignment.school_id,
  p_case_version: assignment.case_key_version,
  p_effective_date: assignment.effective_date,
  p_window_start: assignment.window_start,
  p_window_end: assignment.window_end,
});

export const testUserAssignmentInsert = (assignment: AssignmentCreateRow) => ({
  id: assignment.id,
  student_id: assignment.student_id,
  room_id: assignment.room_id,
  assigned_by: assignment.assigned_by,
  status: assignment.status,
  is_sandbox: true,
  school_id: assignment.school_id,
  case_key_version: assignment.case_key_version,
});

export const testUserAssignmentRpcArgs = (assignment: AssignmentCreateRow) => ({
  p_assignment_id: assignment.id,
  p_room_id: assignment.room_id,
  p_case_version: assignment.case_key_version,
  p_effective_date: assignment.effective_date,
  p_window_start: assignment.window_start,
  p_window_end: assignment.window_end,
});

export function getMissingAssignmentRows<T extends { id: string }>(
  assignments: T[],
  existingIds: ReadonlySet<string>,
): T[] {
  return assignments.filter((assignment) => !existingIds.has(assignment.id));
}


/**
 * Ordinary (Assign Cases) creation keeps the new assignment's frozen MAR history.
 * The MAR source of each room is resolved ONCE, before any write, and frozen into the
 * persisted request with a per-row request id, so a retry after a lost response never
 * re-resolves, never changes the envelope and never creates a second row:
 *   - automatic: the room has a published authored MAR version -> create_assignment_with_mar_materialization
 *     (assignment + immutable baseline snapshot + assignment-scoped events in one transaction, request-id idempotent);
 *   - manual: only an accepted manual packet -> insert pinned to the packet case version; the existing AFTER INSERT
 *     trigger manual_mar_snapshot_new_assignment freezes the packet into manual_mar_assignment_snapshots;
 *   - none: no MAR for the room -> the unchanged unversioned insert.
 */
export type AssignmentMarSource = 'automatic' | 'manual' | 'none';

export type PendingAssignmentRow = {
  id: string;
  student_id: string;
  room_id: number;
  assigned_by: string;
  status: 'assigned';
  effective_date: string | null;
  window_start: string | null;
  window_end: string | null;
  school_id: string;
  mar_source: AssignmentMarSource;
  case_key_version: string | null;
  mar_request_id: string | null;
};

export const PENDING_ASSIGNMENT_PLAN_VERSION = 2;

export type PendingAssignmentCreate = {
  requestId: string;
  /** Absent on requests persisted by a build before the MAR-preserving path (unversioned rows). */
  planVersion?: number;
  assignments: PendingAssignmentRow[];
};

/** unconfirmed: the packet could not be read by this admin; the row is pinned to the stable room case key. */
export type RoomMarPlan = { source: AssignmentMarSource; caseVersion: string | null; unconfirmed: boolean };

type RpcError = { code?: string; message?: string } | null;
export type MarLookupRpc = (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: RpcError }>;

export const isMissingRpc = (error: RpcError) => Boolean(error) && (
  error?.code === 'PGRST202' || error?.code === '42883' || /could not find the function/i.test(error?.message ?? '')
);

const lookupFailure = (roomId: number, error: RpcError) => {
  const failure = new Error(`MAR_HISTORY_LOOKUP_FAILED: the MAR history of room ${roomId} could not be checked (${error?.message ?? 'unknown error'}). Nothing was created; your draft is retained.`);
  (failure as Error & { code?: string }).code = 'MAR_HISTORY_LOOKUP_FAILED';
  return failure;
};

/** Read-only. Never publishes, never writes. A not-installed RPC means that source cannot exist. */
export async function resolveRoomMarPlan(
  rpc: MarLookupRpc,
  room: { id: number; patient_id?: string | null },
): Promise<RoomMarPlan> {
  const published = await rpc('get_mar_published_case_version', { p_room_id: room.id });
  if (published.error && !isMissingRpc(published.error)) throw lookupFailure(room.id, published.error);
  const publishedVersion = (published.data as { caseVersion?: unknown } | null)?.caseVersion;
  if (!published.error && typeof publishedVersion === 'string' && publishedVersion.trim()) {
    return { source: 'automatic', caseVersion: publishedVersion, unconfirmed: false };
  }
  if (!room.patient_id) return { source: 'none', caseVersion: null, unconfirmed: false };

  const caseVersion = authoredMarCaseVersion(room.id);
  const packet = await rpc('get_manual_mar_packet', {
    p_patient_id: room.patient_id,
    p_room_id: room.id,
    p_assignment_id: null,
    p_case_version: caseVersion,
  });
  if (packet.error) {
    if (isMissingRpc(packet.error)) return { source: 'none', caseVersion: null, unconfirmed: false };
    // Manual packets are readable by the owning school's admins and Super Admin only, so another school's admin
    // assigning a shared case without a published version cannot see whether it has a packet. Pin the stable room
    // case key anyway: the security-definer AFTER INSERT trigger freezes the packet if one exists; if none exists
    // the learner sees the same "no MAR snapshot" state as an unversioned row (nothing reads the key for grading).
    if (/MANUAL_MAR_SCHOOL_SCOPE_MISMATCH/.test(packet.error.message ?? '')) {
      return { source: 'manual', caseVersion, unconfirmed: true };
    }
    throw lookupFailure(room.id, packet.error);
  }
  const packetVersion = (packet.data as { caseVersion?: unknown } | null)?.caseVersion;
  if (typeof packetVersion === 'string' && packetVersion === caseVersion) {
    return { source: 'manual', caseVersion: packetVersion, unconfirmed: false };
  }
  return { source: 'none', caseVersion: null, unconfirmed: false };
}

/** Columns of the direct insert. The no-MAR row keeps exactly the pre-existing shape. */
export const pendingAssignmentInsert = (row: PendingAssignmentRow) => {
  const base = {
    id: row.id,
    student_id: row.student_id,
    room_id: row.room_id,
    assigned_by: row.assigned_by,
    status: row.status,
    effective_date: row.effective_date,
    window_start: row.window_start,
    window_end: row.window_end,
    school_id: row.school_id,
  };
  return row.mar_source === 'manual' && row.case_key_version ? { ...base, case_key_version: row.case_key_version } : base;
};

export const pendingMaterializationArgs = (row: PendingAssignmentRow): AssignmentMaterializationRpcArgs => {
  if (row.mar_source !== 'automatic' || !row.mar_request_id || !row.case_key_version) {
    throw new Error('MAR_MATERIALIZATION_INVALID: only automatic-source rows are materialized.');
  }
  return materializationRpcArgs(row.mar_request_id, { ...row, case_key_version: row.case_key_version });
};

/** Rows whose read-back MAR version differs from the frozen plan (versioned rows only). */
export function getMarVersionMismatches(
  assignments: PendingAssignmentRow[],
  readBack: ReadonlyMap<string, string | null>,
): PendingAssignmentRow[] {
  return assignments.filter((row) => row.mar_source !== 'none' && readBack.has(row.id) && readBack.get(row.id) !== row.case_key_version);
}
