/**
 * EMR chart scope for admins (sidebar list, search, chart opening and direct links without an assignment).
 *
 * School admins see exactly the server-authorized Admin > Patients directory
 * (public.admin_list_school_patients): own-school charts plus read-only shared teaching charts from rooms
 * visible to the school; other schools' private charts, deleted charts and QA-school shares are excluded.
 * A Super Admin follows the school scope picker (all schools when unscoped) for the LIST, and keeps full access
 * when opening any chart by direct link. Learners and assignment links are handled elsewhere (assignment scope).
 */
import { hasAdminAccess, isSuperAdmin } from '../../../lib/roles';
import type { Profile } from '../../../lib/roles';
import { isRoomVisibleToSchool } from '../../../lib/caseVisibility';
import { isReservedOrQaRoom } from '../../../lib/classAssignmentEligibility';

export type EmrDirectoryScope =
  /** Server-authorized directory for one school (school admin: always their own school). */
  | { kind: 'school'; schoolId: string }
  /** Super Admin, no school selected: every chart (legacy full list). */
  | { kind: 'all' }
  /** Admin without a usable scope (school admin with no school): nothing. */
  | { kind: 'none' }
  /** Not an admin: learner assignment scope applies instead. */
  | { kind: 'learner' };

export function emrDirectoryScope(profile: Profile | null | undefined, activeSchoolId: string | null | undefined): EmrDirectoryScope {
  if (!hasAdminAccess(profile)) return { kind: 'learner' };
  if (isSuperAdmin(profile)) return activeSchoolId ? { kind: 'school', schoolId: activeSchoolId } : { kind: 'all' };
  return profile?.school_id ? { kind: 'school', schoolId: profile.school_id } : { kind: 'none' };
}

/** Stable key: any change (sign-out/in as another admin, Super Admin scope switch) must drop the old list. */
export const emrDirectoryScopeKey = (userId: string | null | undefined, scope: EmrDirectoryScope) =>
  `${userId ?? 'anon'}:${scope.kind}:${scope.kind === 'school' ? scope.schoolId : '-'}`;

/** Only a Super Admin may open a chart outside the listed directory (full access by direct link). */
export const canOpenChartOutsideDirectory = (profile: Profile | null | undefined) => isSuperAdmin(profile);

export const EMR_CHART_NOT_AVAILABLE_MESSAGE =
  'This chart is not available for your school. It may belong to another school, be archived, or the link may be invalid.';
/** Super Admin (full access): the linked chart or room does not exist / is deleted. */
export const EMR_CHART_LINK_INVALID_MESSAGE = 'This chart link is invalid or the chart no longer exists.';
export const EMR_DIRECTORY_UNAVAILABLE_MESSAGE = 'Unable to load your school\'s patient directory. Please refresh and try again.';

/** Room fields needed to authorize a room link (no chart body). */
export type EmrRoomScope = {
  id: number;
  room_number: string | null;
  patient_id: string | null;
  school_id: string | null;
  available_school_ids: string[] | null;
  is_active: boolean | null;
  school_name: string | null;
};

/**
 * Room link for a school directory: same rule as the RPC's eligible linking rooms (active, not reserved/QA,
 * visible to the school) AND the room's chart is in the directory. Unlinked rooms are never openable this way.
 */
export function isRoomLinkInDirectory(
  room: EmrRoomScope | null | undefined,
  schoolId: string,
  directoryIds: ReadonlySet<string>,
): boolean {
  if (!room?.patient_id || !directoryIds.has(room.patient_id)) return false;
  if (room.is_active === false) return false;
  if (isReservedOrQaRoom(room, room.school_name)) return false;
  return isRoomVisibleToSchool(room, schoolId);
}

/** A chart link (patientId / roomId / assignmentId query params) that is unambiguous enough to resolve. */
export type EmrChartLink = {
  ok: true;
  patientId: string | null;
  roomId: number | null;
  assignmentId: string | null;
  /** Any chart target at all (patient or room): no auto-selection of the first listed chart. */
  hasTarget: boolean;
  key: string;
};
export type EmrChartLinkResult = EmrChartLink | { ok: false; hasTarget: true; key: string };

const LINK_PARAMS = ['patientId', 'roomId', 'assignmentId'] as const;

/**
 * Parse chart-link params. Conflicting links are rejected instead of silently preferring one value:
 * a param repeated with different values, or a roomId that is not a plain positive integer ("12abc", "-1", "1.5").
 * Whether patientId / roomId / assignmentId resolve to the SAME chart is checked where they are resolved.
 */
export function parseEmrChartLink(params: URLSearchParams): EmrChartLinkResult {
  const values = LINK_PARAMS.map((name) => Array.from(new Set(params.getAll(name).filter((v) => v !== ''))));
  const key = JSON.stringify(values);
  const [patientIds, roomIds, assignmentIds] = values;
  if (values.some((v) => v.length > 1) || (roomIds.length === 1 && !/^[1-9]\d{0,15}$/.test(roomIds[0]))) {
    return { ok: false, hasTarget: true, key };
  }
  const roomId = roomIds.length ? Number(roomIds[0]) : null;
  return {
    ok: true,
    patientId: patientIds[0] ?? null,
    roomId: roomId !== null && Number.isSafeInteger(roomId) ? roomId : null,
    assignmentId: assignmentIds[0] ?? null,
    hasTarget: Boolean(patientIds.length || roomIds.length),
    key,
  };
}
