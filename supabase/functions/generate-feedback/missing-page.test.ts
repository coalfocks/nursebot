import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { client, model } = vi.hoisted(() => ({
  client: { from: vi.fn(), rpc: vi.fn() },
  model: vi.fn(),
}));
vi.mock('https://esm.sh/@supabase/supabase-js@2.38.4', () => ({ createClient: () => client }));
vi.mock('https://deno.land/x/openai@v4.68.1/mod.ts', () => ({ OpenAI: model }));

type Handler = (request: Request) => Promise<Response>;
let handle: Handler;
const id = 'test-completed';
const service = 'local-test';
const fixture = {
  id, status: 'completed', student_id: 'test-learner', room: { room_number: '210' },
  feedback_status: 'failed', case_key_version: 'frozen-mar',
};
const invoke = async (flags: Record<string, boolean>, saved: Record<string, unknown> = {}) => {
  const read = async () => ({ data: { ...fixture, ...saved }, error: null });
  client.from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: read, single: read }) }) });
  return handle(new Request('https://simulation.invalid', {
    method: 'POST', headers: { authorization: 'Bearer ' + service },
    body: JSON.stringify({ assignmentId: id, ...flags }),
  }));
};
const commits = () => client.rpc.mock.calls.filter(([fn]) => fn === 'commit_feedback_result').map(([, args]) => args);

beforeAll(async () => {
  vi.stubGlobal('Deno', {
    env: { get: (key: string) => key === 'SUPABASE_SERVICE_ROLE_KEY' ? service : undefined },
    serve: (handler: Handler) => { handle = handler; },
  });
  await import('./index.ts');
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.clearAllMocks();
  client.rpc.mockImplementation(async (fn: string) => {
    if (fn === 'get_assignment_event_manifest') return { data: {
      assignment_id: id, events: [{ event_id: 'created', event_type: 'assignment_created' }],
      scoring_boundary: {},
    } };
    if (fn === 'commit_feedback_result') return { data: { committed: true, run_id: 'run' } };
    throw new Error('Unexpected RPC ' + fn);
  });
});

describe('completed attempt without a first nurse page', () => {
  it.each([
    [{ commentsOnly: true }, { communication_score: 0, mdm_score: 2 }],
    [{ commentsOnly: true }, {}],
    [{ forceRegrade: true }, { grade: 0 }],
    [{ adminRerun: true }, { feedback_debrief: { summary: 'Retain' } }],
    [{ adminRerun: true }, { nurse_feedback: { summary: 'Retain' } }],
    [{ adminRerun: true }, { feedback_status: 'completed' }],
  ] as const)('refuses an unsafe rerun without changing history (case %#)', async (flags, saved) => {
    const response = await invoke(flags, saved);
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/first nurse page/i);
    expect(commits()).toEqual([]);
    expect(model).not.toHaveBeenCalled();
  });

  it('still records a first unscored review and never requests an overwrite', async () => {
    expect((await invoke({ adminRerun: true })).status).toBe(200);
    expect(commits().map(c => c.p_mode)).toEqual(['pending', 'incomplete']);
    expect(commits()[1]).toMatchObject({
      p_overwrite: false, p_patch: { technical_incomplete: true, communication_score: null, mdm_score: null },
    });
    expect(model).not.toHaveBeenCalled();
  });

  it('keeps a historical incomplete result when only its technical flag survives', async () => {
    const response = await invoke({}, { technical_incomplete: true, feedback_status: 'failed' });
    expect(await response.json()).toMatchObject({ kept: true, reason: 'saved_result_kept' });
    expect(client.rpc).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
  });

  it('keeps ordinary retries on saved scores read-only', async () => {
    const response = await invoke({}, { communication_score: 0, mdm_score: 3 });
    expect(await response.json()).toMatchObject({ kept: true });
    expect(client.rpc).not.toHaveBeenCalled();
  });
});

it('Room 210 with a first nurse page and no learner work receives an explanation without a grade', async () => {
  const page = {
    event_id: 'chat:opener', event_type: 'nurse_message', actor: { role: 'assistant' },
    channel: 'nurse', content: { text: 'Hello Doctor' }, links: { assignment_id: id },
    occurred_at: '2026-01-01T00:00:01Z',
  };
  client.rpc.mockImplementationOnce(async () => ({ data: { committed: true } }))
    .mockImplementationOnce(async () => ({ data: {
      assignment_id: id, events: [{ event_id: 'created', event_type: 'assignment_created' }, page],
      scoring_boundary: { first_page_event_id: page.event_id, scoring_start_at: page.occurred_at },
    } }));
  const response = await invoke({});
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ noLearnerActivity: true });
  expect(commits().map(c => c.p_mode)).toEqual(['pending', 'incomplete']);
  expect(commits()[1]).toMatchObject({
    p_overwrite: false,
    p_patch: {
      feedback_debrief: { reason: 'no_learner_activity' },
      technical_incomplete: true, communication_score: null, mdm_score: null, grade: null,
    },
  });
  expect(model).not.toHaveBeenCalled();
});
