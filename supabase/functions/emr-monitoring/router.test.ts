import { describe, expect, it, vi } from 'vitest';
import { handleRequest, mapRpcError, routeParts, type RouterDeps } from './router';
import { defaultConfig } from '../../../src/features/emr/monitoring/config';

const U = '11111111-1111-4111-8111-111111111111';
const A = '22222222-2222-4222-8222-222222222222';
const BASE = 'https://ref.supabase.co/functions/v1/emr-monitoring';
const goodConfig = () => JSON.parse(JSON.stringify(defaultConfig({ stageDurationSec: 600 })));

function deps(over: Partial<RouterDeps> = {}, rpcImpl?: (name: string, args: Record<string, unknown>) => { data: unknown; error: { code?: string; message?: string } | null }) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const d: RouterDeps = {
    verifyUser: vi.fn(async (t: string) => (t === 'good' ? U : null)),
    rpc: vi.fn(async (name, args) => { calls.push([name, args]); return rpcImpl ? rpcImpl(name, args) : { data: null, error: null }; }),
    ...over,
  };
  return { d, calls };
}
const req = (path: string, init: RequestInit & { token?: string | null } = {}) => {
  const headers = new Headers(init.headers);
  if (init.token !== null) headers.set('authorization', `Bearer ${init.token ?? 'good'}`);
  return new Request(`${BASE}${path}`, { ...init, headers });
};

describe('emr-monitoring router', () => {
  it('parses paths with and without the /functions/v1 prefix', () => {
    expect(routeParts('/functions/v1/emr-monitoring/rooms/3/config')).toEqual(['rooms', '3', 'config']);
    expect(routeParts('/emr-monitoring/assignments/x/meta')).toEqual(['assignments', 'x', 'meta']);
  });
  it('answers CORS preflight without auth', async () => {
    const r = await handleRequest(new Request(`${BASE}/rooms`, { method: 'OPTIONS' }), deps().d);
    expect(r.status).toBe(204); expect(r.headers.get('access-control-allow-methods')).toMatch(/PUT/);
  });
  it('refuses missing, invalid and non-user tokens before any database call', async () => {
    for (const token of [null, 'bad', '']) {
      const { d, calls } = deps();
      const r = await handleRequest(req('/rooms', { token }), d);
      expect(r.status).toBe(401); expect(calls).toHaveLength(0);
    }
  });
  it('passes only the VERIFIED user id to the database, never anything from the body', async () => {
    const { d, calls } = deps({}, () => ({ data: { enabled: false }, error: null }));
    const r = await handleRequest(req(`/assignments/${A}/meta`, { method: 'POST', body: JSON.stringify({ p_user: 'someone-else', now: 99999 }) }), d);
    expect(r.status).toBe(200);
    expect(calls).toEqual([['emr_monitoring_open_attempt', { p_user: U, p_assignment: A }]]);
    expect(await r.json()).toEqual({ enabled: false, fetalChannelsEnabled: false, oximetryEnabled: false, elapsedSec: 0, ended: false });
  });
  it('clamps window samples to the server clock', async () => {
    const { d } = deps({}, () => ({ data: { enabled: true, config: goodConfig(), elapsedSec: 5 }, error: null }));
    const r = await handleRequest(req(`/assignments/${A}/window`, { method: 'POST', body: JSON.stringify({ fromSec: 0, toSec: 9999 }) }), d);
    const w = await r.json(); expect(r.status).toBe(200); expect(w.toSec).toBe(5); expect(w.elapsedSec).toBe(5);
    const bad = await handleRequest(req(`/assignments/${A}/window`, { method: 'POST', body: '{"fromSec":"x"}' }), d);
    expect(bad.status).toBe(400);
  });
  it('maps database refusals: 42501 -> 403, version_conflict -> 409, room_not_found -> 404', async () => {
    for (const [error, status, code] of [[{ code: '42501', message: 'forbidden' }, 403, 'forbidden'], [{ code: 'P0001', message: 'version_conflict' }, 409, 'version_conflict'], [{ code: 'P0001', message: 'room_not_found' }, 404, 'not_found']] as const) {
      const { d } = deps({}, () => ({ data: null, error }));
      const r = await handleRequest(req('/rooms/7/config'), d);
      expect(r.status).toBe(status); expect((await r.json()).error).toBe(code);
    }
  });
  it('reports a simultaneous first save (23505 from the save function) as the same 409 as a version mismatch', async () => {
    const e = mapRpcError('emr_monitoring_save_config', { code: '23505', message: 'duplicate key value violates unique constraint' });
    const v = mapRpcError('emr_monitoring_save_config', { code: 'P0001', message: 'version_conflict' });
    expect([e.status, e.code, e.message]).toEqual([v.status, v.code, v.message]);
    expect(mapRpcError('emr_monitoring_open_attempt', { code: '23505' }).status).toBe(500); // only the save path is a conflict
    const { d } = deps({}, (name) => (name === 'emr_monitoring_is_super_admin' ? { data: true, error: null } : { data: null, error: { code: '23505', message: 'dup' } }));
    const r = await handleRequest(req('/rooms/7/config', { method: 'PUT', body: JSON.stringify({ config: goodConfig(), expectedVersion: 0 }) }), d);
    expect(r.status).toBe(409); expect(await r.json()).toEqual({ error: 'version_conflict', message: 'This room was changed by someone else. Reload and try again.' });
  });
  it('authorizes a save before validating it', async () => {
    const { d, calls } = deps({}, (name) => (name === 'emr_monitoring_is_super_admin' ? { data: false, error: null } : { data: 1, error: null }));
    const r = await handleRequest(req('/rooms/7/config', { method: 'PUT', body: JSON.stringify({ config: 'garbage' }) }), d);
    expect(r.status).toBe(403); expect(calls.map((c) => c[0])).toEqual(['emr_monitoring_is_super_admin']);
  });
  it('rejects an invalid config with 422 and a bad expectedVersion with 400, without saving', async () => {
    const { d, calls } = deps({}, (name) => (name === 'emr_monitoring_is_super_admin' ? { data: true, error: null } : { data: 1, error: null }));
    expect((await handleRequest(req('/rooms/7/config', { method: 'PUT', body: JSON.stringify({ config: { version: 1 } }) }), d)).status).toBe(422);
    expect((await handleRequest(req('/rooms/7/config', { method: 'PUT', body: JSON.stringify({ config: goodConfig(), expectedVersion: -1 }) }), d)).status).toBe(400);
    expect(calls.filter((c) => c[0] === 'emr_monitoring_save_config')).toHaveLength(0);
  });
  it('saves with compare-and-set using the verified user', async () => {
    const { d, calls } = deps({}, (name) => (name === 'emr_monitoring_is_super_admin' ? { data: true, error: null } : { data: 4, error: null }));
    const r = await handleRequest(req('/rooms/7/config', { method: 'PUT', body: JSON.stringify({ config: goodConfig(), expectedVersion: 3 }) }), d);
    expect(r.status).toBe(200); expect(await r.json()).toEqual({ version: 4 });
    expect(calls[1]).toEqual(['emr_monitoring_save_config', { p_user: U, p_room_id: 7, p_config: goodConfig(), p_expected_version: 3 }]);
  });
  it('has no harness, auth or REST passthrough routes', async () => {
    for (const [path, method] of [[`/harness/attempts`, 'GET'], [`/harness/assignments/${A}/fetal-event`, 'POST'], ['/auth/v1/token', 'POST'], ['/rest/v1/profiles', 'GET'], [`/assignments/${A}/meta`, 'GET'], ['/rooms/abc/config', 'GET']] as const) {
      const { d, calls } = deps();
      const r = await handleRequest(req(path, { method, body: method === 'POST' ? '{}' : undefined }), d);
      expect(r.status).toBe(404); expect(calls).toHaveLength(0);
    }
  });
  it('never leaks internal error details', async () => {
    const { d } = deps({}, () => ({ data: null, error: { code: 'XX000', message: 'secret internal detail' } }));
    const r = await handleRequest(req('/rooms'), d);
    expect(r.status).toBe(500); expect(JSON.stringify(await r.json())).not.toMatch(/secret/);
  });
});
