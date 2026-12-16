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

export const MAR_LOOKUP_TIMEOUT_MS = 20000;

const lookupFailure = (roomId: number, error: RpcError) => {
  const detail = isMissingRpc(error)
    ? `the MAR lookup function is unavailable (${error?.code || 'missing'}); this is not treated as "no MAR"`
    : error?.message || error?.code || 'unknown error';
  const failure = new Error(`MAR_HISTORY_LOOKUP_FAILED: the MAR history of room ${roomId} could not be checked (${detail}). Nothing was created; your draft is retained. Try again.`);
  (failure as Error & { code?: string }).code = 'MAR_HISTORY_LOOKUP_FAILED';
  return failure;
};

/** One lookup call: a rejection, a timeout or ANY error response becomes a lookup failure. Never "no MAR". */
async function lookup(
  rpc: MarLookupRpc,
  roomId: number,
  name: string,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ data: unknown; error: RpcError }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(rpc(name, args)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${name} timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
      }),
    ]);
  } catch (error) {
    throw lookupFailure(roomId, { message: error instanceof Error ? error.message : String(error) });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Read-only. Never publishes, never writes. Only a SUCCESSFUL lookup that confirms no published version and no
 * accepted packet yields 'none'. Any error (including PGRST202 / 42883 "function not found", a schema-cache miss,
 * a non-2xx, a network failure or a timeout) on either lookup throws MAR_HISTORY_LOOKUP_FAILED, so the caller
 * stops the whole run before its first write.
 */
export async function resolveRoomMarPlan(
  rpc: MarLookupRpc,
  room: { id: number; patient_id?: string | null },
  options: { timeoutMs?: number } = {},
): Promise<RoomMarPlan> {
  const timeoutMs = options.timeoutMs ?? MAR_LOOKUP_TIMEOUT_MS;
  const published = await lookup(rpc, room.id, 'get_mar_published_case_version', { p_room_id: room.id }, timeoutMs);
  if (!published || published.error) throw lookupFailure(room.id, published?.error ?? { message: 'empty response' });
  const publishedVersion = (published.data as { caseVersion?: unknown } | null)?.caseVersion;
  if (typeof publishedVersion === 'string' && publishedVersion.trim()) {
    return { source: 'automatic', caseVersion: publishedVersion, unconfirmed: false };
  }
  if (!room.patient_id) return { source: 'none', caseVersion: null, unconfirmed: false };

  const caseVersion = authoredMarCaseVersion(room.id);
  const packet = await lookup(rpc, room.id, 'get_manual_mar_packet', {
    p_patient_id: room.patient_id,
    p_room_id: room.id,
    p_assignment_id: null,
    p_case_version: caseVersion,
  }, timeoutMs);
  if (!packet) throw lookupFailure(room.id, { message: 'empty response' });
  if (packet.error) {
    // Manual packets are readable by the owning school's admins and Super Admin only, so another school's admin
    // assigning a shared case without a published version cannot see whether it has a packet. This explicit,
    // server-raised scope refusal is an answer, not a lookup failure: pin the stable room case key so the
    // security-definer AFTER INSERT trigger freezes the packet if one exists. Every other error fails closed.
    if (!isMissingRpc(packet.error) && /MANUAL_MAR_SCHOOL_SCOPE_MISMATCH/.test(packet.error.message ?? '')) {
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

/** Upper bound on ids per read-back request and therefore on rows per response (well under PostgREST db-max-rows). */
export const ASSIGNMENT_READBACK_CHUNK = 100;

/** Upper bound on rows per direct insert request (bounded request bodies for large bulk runs). */
export const ASSIGNMENT_WRITE_CHUNK = 100;

export type AssignmentVersionRow = { id: string; case_key_version: string | null };
export type AssignmentVersionChunkReader = (ids: string[]) => PromiseLike<{ data: AssignmentVersionRow[] | null; error: unknown }>;

const readBackError = (message: string) => {
  const error = new Error(`ASSIGNMENT_READBACK_UNEXPECTED: ${message}`);
  (error as Error & { code?: string }).code = 'ASSIGNMENT_READBACK_UNEXPECTED';
  return error;
};

/**
 * Reads back id -> case_key_version for every requested assignment in chunks of at most 100 ids, so no single
 * response can be truncated by an API row cap, and merges the chunks. Ids are primary keys, so a chunk can never
 * legitimately return more rows than ids; if it does (or returns an id it was not asked for) we fail rather than
 * under- or over-confirm.
 */
export async function readBackAssignmentVersions(
  readChunk: AssignmentVersionChunkReader,
  ids: readonly string[],
): Promise<Map<string, string | null>> {
  const unique = [...new Set(ids)];
  const versions = new Map<string, string | null>();
  for (let from = 0; from < unique.length; from += ASSIGNMENT_READBACK_CHUNK) {
    const chunk = unique.slice(from, from + ASSIGNMENT_READBACK_CHUNK);
    const { data, error } = await readChunk(chunk);
    if (error) throw error;
    const rows = data ?? [];
    if (rows.length > chunk.length) throw readBackError(`a read-back of ${chunk.length} ids returned ${rows.length} rows.`);
    const wanted = new Set(chunk);
    for (const row of rows) {
      if (!wanted.has(row.id)) throw readBackError(`the read-back returned an assignment that was not requested (${row.id}).`);
      versions.set(row.id, row.case_key_version ?? null);
    }
  }
  return versions;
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
