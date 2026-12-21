/**
 * EMR Monitoring API router (production). Framework-free so it runs in the Supabase edge runtime (index.ts) and in
 * vitest (router.test.ts) with fake dependencies.
 *
 * - The caller is identified ONLY from a JWT that Supabase Auth verifies (deps.verifyUser). No other identity input.
 * - Every database call is a service-role-only function that receives the VERIFIED user id and re-checks role, school
 *   and assignment itself (migrations 20261212140000..20261213030000).
 * - Learners get meta + samples clamped to the server clock. Configs, schedules and events never leave the server.
 * - Super Admin: list rooms, read one room config with its version, save with compare-and-set (409 on mismatch).
 * - There is NO test harness, no synthetic events and no auth/REST passthrough here.
 */
import { metaResponse, parseWindowRequest, validateConfigForSave, windowResponse } from './handlers.generated.mjs';

export interface RpcError { code?: string; message?: string }
export interface RouterDeps {
  /** Returns the verified user id for a bearer token, or null when the token is missing, expired or not a user. */
  verifyUser(token: string): Promise<string | null>;
  /** Calls a database function with the service role. Resolves { data } or { error }. */
  rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: RpcError | null }>;
  log?: (...args: unknown[]) => void;
}

export const corsHeaders: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
  'access-control-max-age': '600',
};

const MAX_BODY_BYTES = 262144;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const json = (status: number, body: unknown) => new Response(body == null ? null : JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'content-type': 'application/json', 'cache-control': 'no-store' },
});

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/** The same mapping the reviewed preview gateway used, plus 23505 (two simultaneous first saves) as a 409 conflict. */
export function mapRpcError(name: string, error: RpcError, log?: (...a: unknown[]) => void): ApiError {
  const code = error.code ?? '';
  const message = error.message ?? '';
  if (code === '42501') return new ApiError(403, 'forbidden', 'Not allowed.');
  if (message === 'version_conflict' || (code === '23505' && name === 'emr_monitoring_save_config')) {
    return new ApiError(409, 'version_conflict', 'This room was changed by someone else. Reload and try again.');
  }
  if (message === 'room_not_found') return new ApiError(404, 'not_found', 'Not found.');
  if (code === '22023') return new ApiError(400, 'invalid_config', 'Invalid config.');
  log?.('rpc failed', name, code, message);
  return new ApiError(500, 'server_error', 'Something went wrong.');
}

/** Path after the function name: "/functions/v1/emr-monitoring/rooms/3/config" and "/emr-monitoring/rooms/3/config" both give ["rooms","3","config"]. */
export function routeParts(pathname: string): string[] {
  const parts = pathname.split('/').filter(Boolean);
  const at = parts.indexOf('emr-monitoring');
  return at >= 0 ? parts.slice(at + 1) : parts;
}

export async function handleRequest(req: Request, deps: RouterDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  try {
    const parts = routeParts(new URL(req.url).pathname);
    if (parts.length === 1 && parts[0] === 'healthz' && req.method === 'GET') return json(200, { ok: true });

    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
    const user = token ? await deps.verifyUser(token) : null;
    if (!user || !UUID.test(user)) return json(401, { error: 'unauthorized' });

    const rpc = async (name: string, args: Record<string, unknown>) => {
      const { data, error } = await deps.rpc(name, args);
      if (error) throw mapRpcError(name, error, deps.log);
      return data;
    };

    let body: unknown = null;
    if (!['GET', 'HEAD'].includes(req.method)) {
      const raw = await req.text();
      if (raw.length > MAX_BODY_BYTES) return json(413, { error: 'bad_request' });
      try { body = raw.length ? JSON.parse(raw) : {}; } catch { return json(400, { error: 'bad_request' }); }
    }

    // Learner: POST /assignments/:id/meta and POST /assignments/:id/window
    if (parts[0] === 'assignments' && parts.length === 3 && UUID.test(parts[1]) && ['meta', 'window'].includes(parts[2]) && req.method === 'POST') {
      const ctx = await rpc('emr_monitoring_open_attempt', { p_user: user, p_assignment: parts[1] });
      if (parts[2] === 'meta') return json(200, metaResponse(ctx as never));
      const parsed = parseWindowRequest(body);
      if (!parsed.ok) return json(400, { error: parsed.error });
      return json(200, windowResponse(ctx as never, parsed));
    }
    // Super Admin authoring
    if (parts[0] === 'rooms' && parts.length === 1 && req.method === 'GET') return json(200, await rpc('emr_monitoring_list_rooms', { p_user: user }));
    if (parts[0] === 'rooms' && parts.length === 3 && /^\d{1,15}$/.test(parts[1]) && parts[2] === 'config') {
      const roomId = Number(parts[1]);
      if (req.method === 'GET') {
        const settings = await rpc('emr_monitoring_get_config', { p_user: user, p_room_id: roomId });
        return json(200, { ...(settings as Record<string, unknown>), telemetrySupported: true });
      }
      if (req.method === 'PUT') {
        // Authorize first, then validate: a caller who may not save learns nothing from validation messages.
        if ((await rpc('emr_monitoring_is_super_admin', { p_user: user })) !== true) throw new ApiError(403, 'forbidden', 'Not allowed.');
        const b = (body ?? {}) as { config?: unknown; expectedVersion?: unknown };
        const errors = validateConfigForSave(b.config);
        if (errors.length) return json(422, { error: 'invalid_config', errors });
        const expected = Number(b.expectedVersion ?? 0);
        if (!Number.isInteger(expected) || expected < 0) return json(400, { error: 'bad_request' });
        const version = await rpc('emr_monitoring_save_config', { p_user: user, p_room_id: roomId, p_config: b.config, p_expected_version: expected });
        return json(200, { version });
      }
    }
    return json(404, { error: 'not_found' });
  } catch (e) {
    if (e instanceof ApiError) return json(e.status, { error: e.code, message: e.message });
    deps.log?.('emr-monitoring error', e instanceof Error ? e.message : String(e));
    return json(500, { error: 'server_error' });
  }
}
