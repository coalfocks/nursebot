import { normalizeSchoolInput } from "./school-input.ts";

/** Postgres function that inserts the school and its admin_user_audit row in one transaction. */
export const CREATE_SCHOOL_RPC = "admin_create_school_with_audit";

export type SchoolCreateRpcClient = {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
};

export type CreateSchoolResult = { status: number; body: Record<string, unknown> };

const DUPLICATE_SCHOOL = {
  error: "A school with this name or URL slug already exists",
  code: "DUPLICATE_SCHOOL",
};

const CREATE_FAILED = {
  error: "School could not be created. Nothing was saved; please try again or contact support.",
  code: "SCHOOL_CREATE_FAILED",
};

/**
 * Creates a school and its audit entry atomically via a single RPC call.
 * Either both rows are committed or neither is. Never sends invitations.
 */
export async function createSchoolWithAudit(
  client: SchoolCreateRpcClient,
  actorId: string,
  rawName: unknown,
): Promise<CreateSchoolResult> {
  const normalized = normalizeSchoolInput(rawName);
  if (!normalized.ok) return { status: 400, body: { error: normalized.error, code: normalized.code } };
  const { name, slug } = normalized.value;

  const { data, error } = await client.rpc(CREATE_SCHOOL_RPC, { p_actor_id: actorId, p_name: name, p_slug: slug });
  if (error) {
    if (error.code === "23505") return { status: 409, body: DUPLICATE_SCHOOL };
    console.error("admin create_school failed; transaction rolled back", { code: error.code, message: error.message });
    return { status: 500, body: CREATE_FAILED };
  }

  const school = data as { id?: string; name?: string; slug?: string } | null;
  if (!school?.id) {
    console.error("admin create_school returned no school");
    return { status: 500, body: CREATE_FAILED };
  }
  return { status: 201, body: { school, message: "School created" } };
}
