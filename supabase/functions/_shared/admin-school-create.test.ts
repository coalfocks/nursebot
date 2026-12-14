import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createSchoolWithAudit, CREATE_SCHOOL_RPC } from "./admin-school-create.ts";

type RpcResponse = { data: unknown; error: { code?: string; message?: string } | null };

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
  assertEquals(result.body, { school, message: "School created" });
  assertEquals(spy.rpcCalls, [{
    fn: CREATE_SCHOOL_RPC,
    args: { p_actor_id: ACTOR, p_name: "Synthetic Nursing College", p_slug: "synthetic-nursing-college" },
  }]);
  assertEquals(spy.otherAccess, []);
});

Deno.test("duplicate (23505 from rpc) -> 409 DUPLICATE_SCHOOL", async () => {
  const spy = spyClient({ data: null, error: { code: "23505", message: "A school with this name or URL slug already exists" } });
  const result = await createSchoolWithAudit(spy.client, ACTOR, "Synthetic Nursing College");
  assertEquals(result.status, 409);
  assertEquals(result.body.code, "DUPLICATE_SCHOOL");
  assertEquals(spy.rpcCalls.length, 1);
  assertEquals(spy.otherAccess, []);
});

Deno.test("audit failure inside rpc (23514) -> 500 SCHOOL_CREATE_FAILED, specific message, no compensation calls", async () => {
  const spy = spyClient({ data: null, error: { code: "23514", message: "violates check constraint" } });
  const originalError = console.error;
  console.error = () => {};
  try {
    const result = await createSchoolWithAudit(spy.client, ACTOR, "Synthetic Nursing College");
    assertEquals(result.status, 500);
    assertEquals(result.body.code, "SCHOOL_CREATE_FAILED");
    assert(String(result.body.error).includes("Nothing was saved"));
    assert(!String(result.body.error).includes("Admin user operation failed"));
  } finally {
    console.error = originalError;
  }
  assertEquals(spy.rpcCalls.length, 1);
  assertEquals(spy.otherAccess, []);
});

Deno.test("rpc returns no school -> 500 SCHOOL_CREATE_FAILED", async () => {
  const spy = spyClient({ data: null, error: null });
  const originalError = console.error;
  console.error = () => {};
  try {
    const result = await createSchoolWithAudit(spy.client, ACTOR, "Synthetic Nursing College");
    assertEquals(result.status, 500);
    assertEquals(result.body.code, "SCHOOL_CREATE_FAILED");
  } finally {
    console.error = originalError;
  }
});

Deno.test("invalid name -> 400 and no rpc call", async () => {
  for (const name of ["", "x", "!!!", null, 42]) {
    const spy = spyClient({ data: null, error: null });
    const result = await createSchoolWithAudit(spy.client, ACTOR, name);
    assertEquals(result.status, 400);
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
