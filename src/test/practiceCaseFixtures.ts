/** The seven published Learning Library videos (production ids, course order). */
export const SEVEN_VIDEO_IDS = [
  '8d70f650-bfad-40d8-b52e-bf39f549db62',
  'ef3cf2ec-2091-4db7-86ac-5910aaced43c',
  '623d49a5-3400-4d32-9a84-3a82b536841c',
  'a25d3424-afdf-42a4-b8e3-ea8652c78e2e',
  '1a004bd9-a257-4fd5-a285-f72ddd501e78',
  '06216dc8-3420-49c3-a10c-dee8455a47db',
  '4580468f-2aec-4fff-9444-6a7ed50ddc9e',
];

type Result = { data: unknown; error: { message: string } | null };
export type TableResolver = (table: string, calls: Array<[string, unknown[]]>) => Result;

/** Chainable, thenable Supabase stand-in that records every call. */
export function mockClient(resolve: TableResolver, rpc: (name: string, args: unknown) => Result = () => ({ data: null, error: null })) {
  const log: Array<{ table: string; calls: Array<[string, unknown[]]> }> = [];
  const rpcLog: Array<{ name: string; args: unknown }> = [];
  const client = {
    from(table: string) {
      const calls: Array<[string, unknown[]]> = [];
      log.push({ table, calls });
      const finish = () => resolve(table, calls);
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'in', 'order', 'limit', 'insert', 'update', 'upsert', 'delete']) {
        builder[method] = (...args: unknown[]) => { calls.push([method, args]); return builder; };
      }
      builder.maybeSingle = () => { calls.push(['maybeSingle', []]); const r = finish(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data }); };
      builder.single = () => { calls.push(['single', []]); const r = finish(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data }); };
      builder.then = (ok: (v: Result) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(finish()).then(ok, bad);
      return builder;
    },
    rpc(name: string, args: unknown) { rpcLog.push({ name, args }); return Promise.resolve(rpc(name, args)); },
  };
  return { client, log, rpcLog };
}
