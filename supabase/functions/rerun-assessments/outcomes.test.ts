import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const { client } = vi.hoisted(() => ({
  client: { from: vi.fn(), rpc: vi.fn(), functions: { invoke: vi.fn() } },
}));
vi.mock('https://esm.sh/@supabase/supabase-js@2.38.4', () => ({ createClient: () => client }));

type Handler = (request: Request) => Promise<Response>;
let handle: Handler;
const ids = [1, 2, 3, 4, 5].map(n => '8180e2ac-7560-41a4-94dc-65ad00dd110' + n);
const invoke = async (results: Record<string, unknown>[]) => {
  const selected = ids.slice(0, results.length);
  const rows = selected.map(id => ({ id, status: 'completed' }));
  const query = { select: () => query, eq: () => query, in: () => ({ data: rows, error: null }) };
  client.from.mockReturnValue(query);
  for (const [i, result] of results.entries()) {
    client.functions.invoke.mockResolvedValueOnce({
      data: { assignmentId: ids[i], success: true, ...result },
      error: null,
    });
  }
  const response = await handle(new Request('http://localhost/', {
    method: 'POST', headers: { authorization: 'Bearer local-test' },
    body: JSON.stringify({ assignment_ids: selected }),
  }));
  expect(response.status).toBe(200);
  return response.json();
};

beforeAll(async () => {
  vi.stubGlobal('Deno', {
    env: { get: (name: string) => name === 'SUPABASE_SERVICE_ROLE_KEY' ? 'local-test' : undefined },
    serve: (handler: Handler) => { handle = handler; },
  });
  await import('./index.ts');
});
afterAll(() => vi.unstubAllGlobals());

describe('assessment rerun accounting', () => {
  it('counts only newly saved reviews and never presents old run IDs as new', async () => {
    const out = await invoke([
      { kept: true, runId: 'old', noLearnerActivity: true },
      { kept: true, runId: null },
      { reused: true, runId: 'existing-score' },
      { runId: 'new-unscored', technicalIncomplete: true },
      { runId: 'new-scored', promptVersion: 'current' },
    ]);
    expect(out).toMatchObject({
      success: true, assignments_queued: 2, assignments_kept: 2, assignments_reused: 1,
      assignments_unscored: 1, kept_assignment_ids: ids.slice(0, 2),
      run_ids: ['new-unscored', 'new-scored'], prompt_versions: ['current'],
    });
  });
  it('keeps a valid review separate from incomplete or mismatched responses', async () => {
    const out = await invoke([
      { runId: 'new', noLearnerActivity: true },
      { runId: 'wrong', assignmentId: ids[0] },
      { success: false },
      {},
    ]);
    expect(out).toMatchObject({ success: false, assignments_queued: 1, assignments_unscored: 1, run_ids: ['new'] });
    expect(out.errors).toHaveLength(3);
    expect(client.rpc).not.toHaveBeenCalled();
  });
});
