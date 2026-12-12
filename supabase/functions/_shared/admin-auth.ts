// Server-side verification for intentional feedback regrades and comment reruns. The request flags
// (forceRegrade, adminRerun, commentsOnly) are ONLY honored for a caller this module verifies; a flag sent by
// anyone else is refused before any work or write. Never trust the flags themselves.
//
//   service_role  the Authorization bearer is this project's service role key (rerun-assessments calling
//                 generate-feedback; rerun-assessments has already authorized its own caller)
//   super_admin   a valid user JWT whose profiles.role is super_admin
//   school_admin  a valid user JWT whose profiles.role is school_admin AND whose school matches the
//                 assignment's student's school
// deno-lint-ignore-file no-explicit-any
export type Caller =
  | { kind: 'service_role' }
  | { kind: 'user'; userId: string; role: string | null; schoolId: string | null }
  | { kind: 'none' };

const bearer = (req: Request): string => (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();

export async function resolveCaller(req: Request, client: any): Promise<Caller> {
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

/** True when this caller may intentionally regrade / rerun comments for these students' assignments. */
export async function mayRerunFor(caller: Caller, client: any, studentIds: Array<string | null | undefined>): Promise<boolean> {
  if (caller.kind === 'service_role') return true;
  if (caller.kind !== 'user') return false;
  if (caller.role === 'super_admin') return true;
  if (caller.role !== 'school_admin' || !caller.schoolId) return false;
  const ids = [...new Set(studentIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  if (ids.length === 0 || ids.length !== studentIds.length) return false;
  const { data, error } = await client.from('profiles').select('id, school_id').in('id', ids);
  if (error || !Array.isArray(data) || data.length !== ids.length) return false;
  return data.every((p: { school_id: string | null }) => p.school_id === caller.schoolId);
}
