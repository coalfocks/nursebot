// Server-side verification for intentional feedback regrades and comment reruns. The request flags
// (forceRegrade, adminRerun, commentsOnly) are ONLY honored for a caller this module verifies; a flag sent by
// anyone else is refused before any work or write. Never trust the flags themselves.
//
//   service_role  the Authorization bearer is this project's service role key (rerun-assessments calling
//                 generate-feedback; rerun-assessments has already authorized its own caller)
//   super_admin   a valid user JWT whose profiles.role is super_admin
//   school_admin  a valid user JWT whose profiles.role is school_admin AND whose school matches the
//                 assignment's student's school
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.38.4';

export type Caller =
  | { kind: 'service_role' }
  | { kind: 'user'; userId: string; role: string | null; schoolId: string | null }
  | { kind: 'none' };

const bearer = (req: Request): string => (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();

export async function resolveCaller(req: Request, client: SupabaseClient): Promise<Caller> {
  const token = bearer(req);
  if (!token) return { kind: 'none' };
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (serviceKey && token === serviceKey) return { kind: 'service_role' };
  try {
    const { data, error } = await client.auth.getUser(token);
    if (error || !data?.user?.id) return { kind: 'none' };
    const { data: profile } = await client.from('profiles').select('id, role, school_id').eq('id', data.user.id).maybeSingle();
    return { kind: 'user', userId: data.user.id, role: profile?.role ?? null, schoolId: profile?.school_id ?? null };
  } catch {
    return { kind: 'none' };
  }
}

export interface AssignmentScope { student_id?: string | null; school_id?: string | null }

/**
 * True when this caller may intentionally regrade / rerun comments for ALL of these assignments.
 *   service role / super admin  always.
 *   school admin                for EVERY assignment, both (a) the assignment's own school and (b) the learner's
 *                               CURRENT profile school must equal the admin's school. A learner who transferred
 *                               schools therefore cannot be regraded by either school's admin; a missing school on
 *                               the admin, the assignment or the learner denies. The same learner may appear on
 *                               several assignments; each one is checked.
 *   anyone else                 never.
 */
export async function mayRerunFor(caller: Caller, client: SupabaseClient, assignments: AssignmentScope[]): Promise<boolean> {
  if (caller.kind === 'service_role') return true;
  if (caller.kind !== 'user') return false;
  if (caller.role === 'super_admin') return true;
  if (caller.role !== 'school_admin' || !caller.schoolId) return false;
  if (assignments.length === 0) return false;
  if (assignments.some((a) => !a.student_id || !a.school_id || a.school_id !== caller.schoolId)) return false;
  const studentIds = [...new Set(assignments.map((a) => a.student_id as string))];
  const { data, error } = await client.from('profiles').select('id, school_id').in('id', studentIds);
  if (error || !Array.isArray(data)) return false;
  const current = new Map<string, string | null>(data.map((p: { id: string; school_id: string | null }) => [p.id, p.school_id]));
  return assignments.every((a) => current.get(a.student_id as string) === caller.schoolId);
}

/**
 * Who may trigger an ORDINARY feedback run (first grade or retry) for an assignment, decided before any full read or write:
 *   service_role  verified backend jobs (rerun-assessments, workers)
 *   owner         the signed-in user is the assignment's learner (student_id)
 *   admin         super admin, or a school admin for BOTH the assignment's school and the learner's current school
 * Everyone else, including no credentials, another learner, and another school's admin, is refused.
 * (The platform JWT check in front of the function is a separate layer; this is the handler's own check.)
 */
export async function mayGenerateFor(caller: Caller, client: SupabaseClient, assignment: AssignmentScope): Promise<boolean> {
  if (caller.kind === 'service_role') return true;
  if (caller.kind !== 'user') return false;
  if (assignment.student_id && caller.userId === assignment.student_id) return true;
  return mayRerunFor(caller, client, [assignment]);
}
