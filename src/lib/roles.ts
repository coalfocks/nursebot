import type { Database } from './database.types';

export type Profile = Database['public']['Tables']['profiles']['Row'];

export const isSuperAdmin = (profile: Profile | null | undefined): boolean =>
  profile?.role === 'super_admin';

export const isSchoolAdmin = (profile: Profile | null | undefined): boolean =>
  profile?.role === 'school_admin';

export const isTestUser = (profile: Profile | null | undefined): boolean =>
  profile?.role === 'test_user';

export const hasAdminAccess = (profile: Profile | null | undefined): boolean =>
  isSuperAdmin(profile) || isSchoolAdmin(profile);

export const isStudent = (profile: Profile | null | undefined): boolean =>
  profile?.role === 'student';

/**
 * Case content (rooms, the room-patient link, timeline / nurse context, room
 * lifecycle) is authored by Super Admin only. School admins and every other
 * role can view cases their school can see and assign them to their own
 * learners, but cannot change them, including cases owned by their school.
 * Server-side counterpart: supabase/migrations/20261214230000_rooms_super_admin_only_writes.sql
 * (NOT APPLIED; pending policy review).
 */
export const canEditCaseContent = (profile: Profile | null | undefined): boolean =>
  isSuperAdmin(profile);

export const CASE_READ_ONLY_MESSAGE =
  'Read-only: only a Super Admin can change cases, including cases owned by your school. You can view these cases and assign them to your own students from Assignments.';

/**
 * Publishing MAR (manual packets and authored case versions) is Super Admin only.
 * Server-side counterparts: 20261215020000 (manual packets, CASE_READ_ONLY) and
 * 20261215040000 (authored versions, MAR_PUBLISH_SUPER_ADMIN_ONLY); both NOT APPLIED, pending policy review.
 */
export const MAR_PUBLISH_SUPER_ADMIN_ONLY_MESSAGE = 'Only Super Admin can publish MAR versions.';

/** True when the server refused a MAR publish/save because the caller is not a Super Admin. */
export const isMarPublishRefusal = (message: string | null | undefined, code?: string | null): boolean =>
  /MAR_PUBLISH_SUPER_ADMIN_ONLY|CASE_READ_ONLY/.test(message ?? '') || code === '42501';
