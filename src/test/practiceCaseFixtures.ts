import { PRACTICE_CASE_ROOMS_BY_VIDEO } from '../lib/practiceCases';

export const SEVEN_VIDEO_IDS = Object.keys(PRACTICE_CASE_ROOMS_BY_VIDEO);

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
