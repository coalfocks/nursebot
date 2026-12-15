/**
 * Ordinary class assignment eligibility (Assignment Manager picker, school admins and Super Admin).
 *
 * Client mirror of the server rule in migration 20261215010000
 * (public.class_assignment_room_ineligibility / list_class_assignable_rooms, enforced by the
 * zz_guard_teaching_case_eligibility trigger). The server list is authoritative; this mirror is a
 * defensive filter and the fallback while the migration is not deployed. A room is eligible when:
 *   - it is not Room 00 (or id 113), 0101, a QA room (number starts with "QA") or a room of a
 *     QA-named school (same naming rule as Admin > Patients: public.case_room_is_reserved_or_qa);
 *   - it is not the Learning Library room (101; the server also excludes the room configured on the
 *     Library practice card), which stays behind the Library playback gate;
 *   - it is active, has a linked chart (the server also refuses deleted / QA-owned charts);
 *   - it is visible to the school (primary; [] = all schools; listed; NULL list = primary only).
 */
import { isRoomVisibleToSchool, checkSchoolAdminAssignment, type RoomScope, type SchoolAdminAssignmentRefusal } from './caseVisibility';
import { ROOM_00_ID } from './practiceCases';

export const CLASS_ASSIGNABLE_ROOMS_RPC = 'list_class_assignable_rooms';

export type ClassAssignmentRoom = RoomScope & {
  id: number;
  room_number: string | null;
  is_active?: boolean | null;
  patient_id?: string | null;
};

export type ClassRoomIneligibility =
  | 'ROOM_RESERVED_OR_QA'
  | 'ROOM_LIBRARY_ONLY'
  | 'ROOM_ARCHIVED'
  | 'ROOM_NO_CHART'
  | 'ROOM_NOT_VISIBLE';

const QA_SCHOOL_NAME = /(^|[^a-z0-9])qa([^a-z0-9]|$)/i;

/** Mirror of public.admin_patients_is_qa_school_name. */
export const isQaSchoolName = (name: string | null | undefined) => QA_SCHOOL_NAME.test(name ?? '');

/** Mirror of public.case_room_is_reserved_or_qa (Room 00 / 113, 0101, QA room, QA-named primary school). */
export function isReservedOrQaRoom(room: Pick<ClassAssignmentRoom, 'id' | 'room_number'>, primarySchoolName?: string | null): boolean {
  const number = (room.room_number ?? '').trim();
  return number === '00' || number === '0101' || Number(room.id) === ROOM_00_ID || /^qa/i.test(number) || isQaSchoolName(primarySchoolName);
}

/** Learning Library room by number (the server additionally checks the configured practice-card room). */
export const isLibraryRoom = (room: Pick<ClassAssignmentRoom, 'room_number'>) => (room.room_number ?? '').trim() === '101';

/** Same order as the server reasons. `schoolId` null (Super Admin, all schools) skips the visibility rule. */
export function classAssignmentRoomIneligibility(
  room: ClassAssignmentRoom,
  options: { schoolId: string | null | undefined; schoolName?: (schoolId: string) => string | null | undefined },
): ClassRoomIneligibility | null {
  const primaryName = room.school_id ? options.schoolName?.(room.school_id) ?? null : null;
  if (isReservedOrQaRoom(room, primaryName)) return 'ROOM_RESERVED_OR_QA';
  if (isLibraryRoom(room)) return 'ROOM_LIBRARY_ONLY';
  if (room.is_active === false) return 'ROOM_ARCHIVED';
  if (!room.patient_id) return 'ROOM_NO_CHART';
  if (options.schoolId && !isRoomVisibleToSchool(room, options.schoolId)) return 'ROOM_NOT_VISIBLE';
  return null;
}

/** Server list state: loaded ids, fallback (server rule not deployed yet), or unavailable (fail closed). */
export type ClassAssignableRoomIds =
  | { status: 'loading' }
  | { status: 'loaded'; ids: ReadonlySet<number> }
  | { status: 'fallback' }
  | { status: 'unavailable'; message: string };

type RpcResult = { data: unknown; error: { message?: string; code?: string } | null };
type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<RpcResult> };

const MISSING_FUNCTION_CODES = new Set(['PGRST202', '42883']);

export async function loadClassAssignableRoomIds(client: RpcClient, schoolId: string | null): Promise<ClassAssignableRoomIds> {
  try {
    const { data, error } = await client.rpc(CLASS_ASSIGNABLE_ROOMS_RPC, { p_school_id: schoolId });
    if (error) {
      if (error.code && MISSING_FUNCTION_CODES.has(error.code)) return { status: 'fallback' };
      return { status: 'unavailable', message: error.message || 'Eligible cases could not be loaded.' };
    }
    if (!Array.isArray(data)) return { status: 'unavailable', message: 'Eligible cases could not be loaded.' };
    const ids = new Set<number>();
    for (const row of data) {
      const id = Number((row as { room_id?: unknown })?.room_id);
      if (Number.isInteger(id)) ids.add(id);
    }
    return { status: 'loaded', ids };
  } catch (error) {
    return { status: 'unavailable', message: error instanceof Error ? error.message : 'Eligible cases could not be loaded.' };
  }
}

/** Rooms offered by the ordinary class assignment picker: client mirror AND server list (when available). */
export function filterClassAssignableRooms<T extends ClassAssignmentRoom>(
  rooms: T[],
  options: { schoolId: string | null | undefined; schoolName?: (schoolId: string) => string | null | undefined; server: ClassAssignableRoomIds },
): T[] {
  const { server } = options;
  if (server.status === 'loading' || server.status === 'unavailable') return [];
  return rooms.filter((room) => classAssignmentRoomIneligibility(room, options) === null
    && (server.status === 'fallback' || server.ids.has(Number(room.id))));
}

export type ClassAssignmentRefusal = SchoolAdminAssignmentRefusal | 'LEARNER_SCHOOL_REQUIRED';

/**
 * Per learner/room check before any write. School admins: own-school learner, room visible to the
 * admin school. Super Admin: the learner must have a school and the room must be visible to it.
 */
export function checkClassAssignment(input: {
  superAdmin: boolean;
  adminSchoolId: string | null | undefined;
  studentSchoolId: string | null | undefined;
  room: RoomScope;
}): ClassAssignmentRefusal | null {
  if (!input.superAdmin) {
    return checkSchoolAdminAssignment({ adminSchoolId: input.adminSchoolId, studentSchoolId: input.studentSchoolId, room: input.room });
  }
  if (!input.studentSchoolId) return 'LEARNER_SCHOOL_REQUIRED';
  if (!isRoomVisibleToSchool(input.room, input.studentSchoolId)) return 'ROOM_NOT_VISIBLE_TO_SCHOOL';
  return null;
}
