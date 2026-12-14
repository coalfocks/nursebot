import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createSchoolWithAudit, CREATE_SCHOOL_RPC, isConfirmedNotSaved } from "./admin-school-create.ts";

type RpcResponse = { data: unknown; error: { code?: string; message?: string; name?: string } | null; status?: number };

/**
 * Spy client: only `rpc` is allowed. Any other property access (from(), auth.admin.inviteUserByEmail,
 * functions.invoke, ...) is recorded so tests can prove no table write or invite path is touched.
 */
function spyClient(response: RpcResponse) {
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const otherAccess: string[] = [];
  const target = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return Promise.resolve(response);
    },
  };
  const client = new Proxy(target, {
    get(obj, prop) {
      if (prop === "rpc") return obj.rpc;
      if (prop === "then") return undefined;
      otherAccess.push(String(prop));
      throw new Error(`unexpected client access: ${String(prop)}`);
    },
  });
  return { client, rpcCalls, otherAccess };
}

const ACTOR = "actor-synthetic";

Deno.test("fresh school: one atomic rpc call, 201 with school, no other client access", async () => {
  const school = { id: "school-synthetic", name: "Synthetic Nursing College", slug: "synthetic-nursing-college" };
  const spy = spyClient({ data: school, error: null });
  const result = await createSchoolWithAudit(spy.client, ACTOR, "  Synthetic   Nursing College ");
  assertEquals(result.status, 201);
  assertEquals(result.body, { school, message: "School created", outcome: "created" });
  assertEquals(spy.rpcCalls, [{
    fn: CREATE_SCHOOL_RPC,
    args: { p_actor_id: ACTOR, p_name: "Synthetic Nursing College", p_slug: "synthetic-nursing-college" },
  }]);
  assertEquals(spy.otherAccess, []);
});

Deno.test("duplicate (23505 from rpc) -> 409 DUPLICATE_SCHOOL", async () => {
  const spy = spyClient({ data: null, error: { code: "23505", message: "A school with this name or URL slug already exists" }, status: 409 });
  const result = await createSchoolWithAudit(spy.client, ACTOR, "Synthetic Nursing College");
  assertEquals(result.status, 409);
  assertEquals(result.body.code, "DUPLICATE_SCHOOL");
  assertEquals(spy.rpcCalls.length, 1);
  assertEquals(spy.otherAccess, []);
});

Deno.test("audit failure inside rpc (23514) -> 500 SCHOOL_CREATE_FAILED, specific message, no compensation calls", async () => {
  const spy = spyClient({ data: null, error: { code: "23514", message: "violates check constraint" }, status: 400 });
  const originalError = console.error;
  console.error = () => {};
  try {
    const result = await createSchoolWithAudit(spy.client, ACTOR, "Synthetic Nursing College");
    assertEquals(result.status, 500);
    assertEquals(result.body.code, "SCHOOL_CREATE_FAILED");
    assert(String(result.body.error).includes("Nothing was saved"));
    assertEquals(result.body.outcome, "not_saved");
    assert(!String(result.body.error).includes("Admin user operation failed"));
  } finally {
    console.error = originalError;
  }
  assertEquals(spy.rpcCalls.length, 1);
  assertEquals(spy.otherAccess, []);
});

Deno.test("rpc returns success but no readable school -> UNCONFIRMED (never 'Nothing was saved')", async () => {
  const spy = spyClient({ data: null, error: null, status: 200 });
  const { result, logs } = await withCapturedErrors(() => createSchoolWithAudit(spy.client, ACTOR, "Synthetic Nursing College"));
  assertUnconfirmed(result);
  assert(logs.some((line) => line.includes("outcome unconfirmed")));
});

/** Capture console.error output as strings so tests can assert on handler logs. */
async function withCapturedErrors<T>(fn: () => Promise<T>) {
  const logs: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { logs.push(args.map((a) => typeof a === "string" ? a : JSON.stringify(a)).join(" ")); };
  try {
    return { result: await fn(), logs };
  } finally {
    console.error = originalError;
  }
}

function assertUnconfirmed(result: { status: number; body: Record<string, unknown> }) {
  assertEquals(result.status, 500);
  assertEquals(result.body.code, "SCHOOL_CREATE_UNCONFIRMED");
  assertEquals(result.body.outcome, "unconfirmed");
  const message = String(result.body.error);
  assert(!message.includes("Nothing was saved"), "ambiguous failure must not claim nothing was saved");
  assert(message.includes("could not confirm"));
  assert(message.includes("Refresh") && message.includes("Schools") && message.includes("before trying again"));
}

Deno.test("LOST RESPONSE after both saves (server committed, client fetch failed) -> UNCONFIRMED + 'outcome unconfirmed' log, no secrets", async () => {
  // Simulates postgrest-js behavior when fetch rejects after the request was sent:
  // it resolves with status 0 and an error whose code is '' (or a network errno).
  let serverCommitted = false;
  const client = {
    rpc: (_fn: string, _args: Record<string, unknown>) => {
      serverCommitted = true; // school + audit committed in one transaction server-side
      return Promise.resolve({ data: null, error: { code: "", message: "TypeError: error sending request: connection reset" }, status: 0 });
    },
  };
  const { result, logs } = await withCapturedErrors(() => createSchoolWithAudit(client, ACTOR, "Synthetic Nursing College"));
  assert(serverCommitted);
  assertUnconfirmed(result);
  assertEquals(logs.length, 1);
  assert(logs[0].includes("outcome unconfirmed"));
  assert(!logs[0].includes(ACTOR), "log must not include the actor id");
  assert(!logs[0].includes("Synthetic Nursing College"), "log must not include the school name");
  assert(!logs[0].includes("rolled back"));
});

Deno.test("rpc promise rejects (timeout/abort after send) -> UNCONFIRMED, handler does not throw", async () => {
  const client = { rpc: () => Promise.reject(new DOMException("signal timed out", "TimeoutError")) };
  const { result, logs } = await withCapturedErrors(() => createSchoolWithAudit(client, ACTOR, "Synthetic Nursing College"));
  assertUnconfirmed(result);
  assert(logs.some((line) => line.includes("outcome unconfirmed")));
});

Deno.test("ambiguous server/network errors -> UNCONFIRMED", async () => {
  const cases: RpcResponse[] = [
    { data: null, error: { code: "", message: "upstream timeout" }, status: 504 },
    { data: null, error: { message: "<html>Bad Gateway</html>" }, status: 502 },
    { data: null, error: { code: "PGRST001", message: "Database client error" }, status: 503 },
    { data: null, error: { code: "PGRST003", message: "Timed out acquiring connection" }, status: 504 },
    { data: null, error: { code: "08006", message: "connection failure" }, status: 503 },
    { data: null, error: { code: "40003", message: "statement completion unknown" }, status: 500 },
    { data: null, error: { code: "57P01", message: "admin shutdown" }, status: 503 },
    { data: null, error: { code: "XX000", message: "internal error" }, status: 500 },
    { data: null, error: { code: "EPIPE", message: "broken pipe" }, status: 0 },
    { data: null, error: { code: "23505", message: "duplicate" }, status: 0 },
  ];
  for (const response of cases) {
    const spy = spyClient(response);
    const { result } = await withCapturedErrors(() => createSchoolWithAudit(spy.client, ACTOR, "Synthetic Nursing College"));
    assertUnconfirmed(result);
    assertEquals(spy.otherAccess, []);
  }
});

Deno.test("confirmed rollback errors raised inside the rpc transaction -> not_saved (safe to retry)", async () => {
  for (const code of ["23514", "23503", "42501", "P0001", "22023", "40P01", "40001", "57014", "PGRST202", "PGRST301"]) {
    const spy = spyClient({ data: null, error: { code, message: "synthetic" }, status: 400 });
    const { result, logs } = await withCapturedErrors(() => createSchoolWithAudit(spy.client, ACTOR, "Synthetic Nursing College"));
    assertEquals(result.status, 500, code);
    assertEquals(result.body.code, "SCHOOL_CREATE_FAILED", code);
    assertEquals(result.body.outcome, "not_saved", code);
    assert(String(result.body.error).includes("Nothing was saved"), code);
    assert(!logs.some((line) => line.includes("unconfirmed")), code);
  }
});

Deno.test("isConfirmedNotSaved: only SQLSTATE rollbacks / pre-execution PostgREST errors are confirmed", () => {
  assert(isConfirmedNotSaved({ code: "23514" }, 400));
  assert(isConfirmedNotSaved({ code: "23505" }, 409));
  assert(!isConfirmedNotSaved({ code: "23505" }, 0));
  assert(!isConfirmedNotSaved({ code: "" }, 500));
  assert(!isConfirmedNotSaved({}, undefined));
  assert(!isConfirmedNotSaved(null, 500));
  assert(!isConfirmedNotSaved({ code: "PGRST000" }, 503));
});

Deno.test("invalid name -> 400 and no rpc call", async () => {
  for (const name of ["", "x", "!!!", null, 42]) {
    const spy = spyClient({ data: null, error: null });
    const result = await createSchoolWithAudit(spy.client, ACTOR, name);
    assertEquals(result.status, 400);
    assertEquals(result.body.outcome, "not_saved");
    assertEquals(spy.rpcCalls.length, 0);
    assertEquals(spy.otherAccess, []);
  }
});

Deno.test("admin-user-management create_school branch delegates to the atomic helper and never invites", async () => {
  const source = await Deno.readTextFile(new URL("../admin-user-management/index.ts", import.meta.url));
  const start = source.indexOf('if (action === "create_school")');
  const end = source.indexOf('if (action === "invite")');
  assert(start >= 0 && end > start);
  const branch = source.slice(start, end);
  assert(branch.includes("createSchoolWithAudit(adminClient, auth.actor.id, body.name)"));
  for (const forbidden of ["inviteUserByEmail", ".from(", "audit(", "functions.invoke", ".delete("]) {
    assert(!branch.includes(forbidden), `create_school branch must not contain ${forbidden}`);
  }
});
