/**
 * Room (case) visibility for a school, matching the server rule used by the
 * rooms RLS policies and PR 93's library RPCs:
 *   - the school owns the room (primary school), OR
 *   - available_school_ids is the empty list  -> every school, OR
 *   - the school is listed in available_school_ids.
 * A NULL list means "primary school only".
 */
export type RoomScope = {
  school_id: string | null;
  available_school_ids: string[] | null;
};

export function isRoomVisibleToSchool(room: RoomScope, schoolId: string | null | undefined): boolean {
  if (!schoolId) return false;
  if (room.school_id === schoolId) return true;
  const list = room.available_school_ids;
  if (list == null) return false;
  return list.length === 0 || list.includes(schoolId);
}

export type SchoolAdminAssignmentRefusal = 'ADMIN_SCHOOL_REQUIRED' | 'ASSIGNMENT_CROSS_SCHOOL' | 'ROOM_NOT_VISIBLE_TO_SCHOOL';

/**
 * Client mirror of the server-side assignment guard for school admins:
 * own-school learner, room visible to the admin's school. Returns null when allowed.
 */
export function checkSchoolAdminAssignment(input: {
  adminSchoolId: string | null | undefined;
  studentSchoolId: string | null | undefined;
  room: RoomScope;
}): SchoolAdminAssignmentRefusal | null {
  if (!input.adminSchoolId) return 'ADMIN_SCHOOL_REQUIRED';
  if (!input.studentSchoolId || input.studentSchoolId !== input.adminSchoolId) return 'ASSIGNMENT_CROSS_SCHOOL';
  if (!isRoomVisibleToSchool(input.room, input.adminSchoolId)) return 'ROOM_NOT_VISIBLE_TO_SCHOOL';
  return null;
}
