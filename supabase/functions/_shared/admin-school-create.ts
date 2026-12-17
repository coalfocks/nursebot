import { normalizeSchoolInput } from "./school-input.ts";

/** Postgres function that inserts the school and its admin_user_audit row in one transaction. */
export const CREATE_SCHOOL_RPC = "admin_create_school_with_audit";

export type SchoolCreateRpcError = { code?: string; message?: string; name?: string } | null;

export type SchoolCreateRpcClient = {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: SchoolCreateRpcError; status?: number }>;
};

/**
 * Outcome reported to the client:
 * - created:     the RPC returned the committed school.
 * - not_saved:   the server positively knows nothing was committed (validation, duplicate,
 *                or a Postgres error raised inside the RPC transaction, which rolls it back).
 *                Safe to retry.
 * - unconfirmed: the request may or may not have committed (network error, timeout, lost or
 *                unreadable response, connection/internal errors). NOT safe to blindly retry.
 */
export type CreateSchoolOutcome = "created" | "not_saved" | "unconfirmed";

export type CreateSchoolResult = { status: number; body: Record<string, unknown> };

export const DUPLICATE_SCHOOL = {
  error: "A school with this name or URL slug already exists",
  code: "DUPLICATE_SCHOOL",
  outcome: "not_saved",
} as const;

export const CREATE_FAILED = {
  error: "School could not be created. Nothing was saved; you can try again or contact support.",
  code: "SCHOOL_CREATE_FAILED",
  outcome: "not_saved",
} as const;

export const CREATE_UNCONFIRMED = {
  error:
    "We could not confirm whether the school was created; it may have been saved. " +
    "Refresh the page and check Schools (and Recent admin audit) before trying again.",
  code: "SCHOOL_CREATE_UNCONFIRMED",
  outcome: "unconfirmed",
} as const;

/**
 * SQLSTATE classes/codes that mean the RPC's transaction was rolled back by Postgres
 * (the error was raised while the function ran, before COMMIT). Anything else
 * (connection exceptions 08, operator intervention 57 except 57014, 40003
 * statement_completion_unknown, system/internal errors 53/58/XX, non-SQLSTATE codes,
 * fetch failures) is treated as unconfirmed.
 */
const ROLLED_BACK_SQLSTATE_CLASSES = new Set([
  "0A", "22", "23", "25", "28", "2F", "38", "39", "42", "44", "54", "P0",
]);
const ROLLED_BACK_SQLSTATES = new Set(["40001", "40P01", "57014"]);

/** PostgREST request/schema/JWT errors are raised before the transaction runs. */
const NOT_EXECUTED_POSTGREST = /^PGRST[123]\d\d$/;

export function isConfirmedNotSaved(error: SchoolCreateRpcError, status?: number): boolean {
  if (!error) return false;
  // status 0 / undefined-with-fetch-error means the response itself was lost.
  if (status === 0) return false;
  const code = String(error.code ?? "");
  if (NOT_EXECUTED_POSTGREST.test(code)) return true;
  if (!/^[0-9A-Z]{5}$/.test(code)) return false;
  return ROLLED_BACK_SQLSTATES.has(code) || ROLLED_BACK_SQLSTATE_CLASSES.has(code.slice(0, 2));
}

function logUnconfirmed(reason: string, details: Record<string, unknown>) {
  // Never log the actor id, names, or emails here; codes/status only.
  console.error(`admin create_school outcome unconfirmed: ${reason}`, details);
}

/**
 * Creates a school and its audit entry atomically via a single RPC call.
 * Either both rows are committed or neither is. Never sends invitations.
 * Never throws: every path returns a created / not_saved / unconfirmed result.
 */
export async function createSchoolWithAudit(
  client: SchoolCreateRpcClient,
  actorId: string,
  rawName: unknown,
): Promise<CreateSchoolResult> {
  const normalized = normalizeSchoolInput(rawName);
  if (!normalized.ok) {
    return { status: 400, body: { error: normalized.error, code: normalized.code, outcome: "not_saved" } };
  }
  const { name, slug } = normalized.value;

  let response: { data: unknown; error: SchoolCreateRpcError; status?: number };
  try {
    response = await client.rpc(CREATE_SCHOOL_RPC, { p_actor_id: actorId, p_name: name, p_slug: slug });
  } catch (thrown) {
    // The request was sent (or may have been) but no response could be read.
    logUnconfirmed("rpc call threw before a response was read", {
      errorName: thrown instanceof Error ? thrown.name : typeof thrown,
    });
    return { status: 500, body: { ...CREATE_UNCONFIRMED } };
  }

  const { data, error, status } = response;
  if (error) {
    if (!isConfirmedNotSaved(error, status)) {
      logUnconfirmed("rpc error without a confirmed rollback", { code: error.code ?? null, status: status ?? null });
      return { status: 500, body: { ...CREATE_UNCONFIRMED } };
    }
    if (error.code === "23505") return { status: 409, body: { ...DUPLICATE_SCHOOL } };
    console.error("admin create_school failed; transaction rolled back (nothing saved)", {
      code: error.code,
      status: status ?? null,
    });
    return { status: 500, body: { ...CREATE_FAILED } };
  }

  const school = data as { id?: string; name?: string; slug?: string } | null;
  if (!school || typeof school !== "object" || !school.id) {
    // A success response without a readable school: the transaction most likely committed.
    logUnconfirmed("rpc succeeded but returned no readable school", { status: status ?? null });
    return { status: 500, body: { ...CREATE_UNCONFIRMED } };
  }
  return { status: 201, body: { school, message: "School created", outcome: "created" } };
}
