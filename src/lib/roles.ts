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
