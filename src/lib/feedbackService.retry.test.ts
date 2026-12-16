import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { id?: string; updated_at?: string; clinical_reasoning_score?: number; feedback_debrief?: unknown; nurse_feedback?: unknown; status: string; student_id: string; feedback_status: string | null; communication_score: number | null; mdm_score: number | null; grade: number | null };

const state = vi.hoisted(() => ({
  row: null as unknown as Row,
  userId: 'learner-1' as string | null,
  writes: 0,
  reads: [] as Array<{ select: string; filters: Array<[string, unknown]> }>,
  readError: false,
  invoke: null as unknown as () => Promise<unknown>,
}));

vi.mock('./supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: state.userId ? { user: { id: state.userId } } : null } }) },
    from: () => {
      const filters: Array<[string, unknown]> = [];
      let select = '';
      const q: Record<string, unknown> = {};
      q.select = (cols: string) => { select = cols; return q; };
      q.eq = (col: string, v: unknown) => { filters.push([col, v]); return q; };
      q.update = () => { state.writes += 1; return q; };
      q.insert = () => { state.writes += 1; return q; };
      q.maybeSingle = async () => {
        state.reads.push({ select, filters });
        if (state.readError) return { data: null, error: new Error('read failed') };
        const owned = filters.every(([col, v]) => col === 'id' || (state.row as unknown as Record<string, unknown>)[col] === v);
        return { data: owned ? state.row : null, error: null };
      };
      return q;
    },
    functions: { invoke: () => state.invoke() },
  },
}));

import { FeedbackRequestError, generateFeedback, isFeedbackDenied } from './feedbackService';

const httpError = (message: string, status: number) => ({ data: null, error: Object.assign(new Error('Edge Function returned a non-2xx status code'), { context: new Response(JSON.stringify({ error: message }), { status }) }) });
const lostResponse = () => ({ data: null, error: Object.assign(new Error('Failed to send a request to the Edge Function'), { name: 'FunctionsFetchError' }) });
const ok = (extra: Record<string, unknown> = {}) => ({ data: { success: true, ...extra }, error: null });
const row = (patch: Partial<Row> = {}): Row => ({ status: 'completed', student_id: 'learner-1', feedback_status: 'failed', communication_score: null, mdm_score: null, grade: null, ...patch });

beforeEach(() => { state.writes = 0; state.reads = []; state.readError = false; state.userId = 'learner-1'; state.row = row(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('the browser never writes feedback status (the server owns pending, failed and the result)', () => {
  it('success: no write of any kind, and no extra status read', async () => {
    state.invoke = async () => ok();
    await generateFeedback('a');
    expect(state.writes).toBe(0);
    expect(state.reads).toHaveLength(1); // only the eligibility read
  });

  it('a kept saved review (server returned success + kept) is success with no writes', async () => {
    state.row = row({ feedback_status: 'completed', communication_score: 3, mdm_score: 2 });
    state.invoke = async () => ok({ kept: true });
    await generateFeedback('a');
    expect(state.writes).toBe(0);
  });

  it('a genuine server failure on an unsaved row is reported with the server message, and still no browser write', async () => {
    state.invoke = async () => httpError('Evidence reconciliation failed', 500);
    await expect(generateFeedback('a')).rejects.toThrow('Evidence reconciliation failed');
    expect(state.writes).toBe(0);
  });

  it('an ineligible status throws before the function is called', async () => {
    state.row = row({ status: 'in_progress' });
    const invoke = vi.fn(async () => ok());
    state.invoke = invoke;
    await expect(generateFeedback('a')).rejects.toThrow('Cannot generate feedback until the assignment is completed');
    expect(invoke).not.toHaveBeenCalled();
    expect(state.writes).toBe(0);
  });
});

describe('after a denial: one owner-scoped read-only status check', () => {
  it('403 on an unsaved row: the denial message is shown, nothing is written', async () => {
    state.invoke = async () => httpError('You are not authorized to generate feedback for this assignment.', 403);
    await expect(generateFeedback('a')).rejects.toThrow('not authorized');
    expect(state.writes).toBe(0);
  });

  it('403 but the owner already has a saved result: success (the page shows the result), no error', async () => {
    state.row = row({ feedback_status: 'completed', communication_score: 3, mdm_score: 2 });
    state.invoke = async () => httpError('You are not authorized to generate feedback for this assignment.', 403);
    await expect(generateFeedback('a')).resolves.toBeUndefined();
    expect(state.writes).toBe(0);
  });

  it('the status check is scoped to the signed-in owner (id and student_id)', async () => {
    state.invoke = async () => httpError('denied', 403);
    await expect(generateFeedback('a')).rejects.toThrow('denied');
    const check = state.reads.at(-1)!;
    expect(check.select).toContain('feedback_status');
    expect(check.filters).toEqual(expect.arrayContaining([['id', 'a'], ['student_id', 'learner-1']]));
  });

  it("someone else's saved row is invisible to the check: the denial stands", async () => {
    state.row = row({ student_id: 'someone-else', feedback_status: 'completed', communication_score: 3, mdm_score: 2 });
    state.userId = 'learner-1';
    state.invoke = async () => httpError('denied', 403);
    // the eligibility read is not owner-scoped in the mock (RLS does that in production); the status check is
    await expect(generateFeedback('a')).rejects.toThrow('denied');
  });

  it('a 403 carries its HTTP status so the page can map it to a stable "not allowed" message (also after reload)', async () => {
    state.invoke = async () => httpError('You are not authorized to generate feedback for this assignment.', 403);
    const error = await generateFeedback('a').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FeedbackRequestError);
    expect((error as FeedbackRequestError).httpStatus).toBe(403);
    expect(isFeedbackDenied(error)).toBe(true);
  });

  it('other failures are not reported as a denial', async () => {
    state.invoke = async () => httpError('boom', 500);
    const serverError = await generateFeedback('a').catch((e: unknown) => e);
    expect(isFeedbackDenied(serverError)).toBe(false);
    state.invoke = async () => lostResponse();
    const lost = await generateFeedback('a').catch((e: unknown) => e);
    expect(isFeedbackDenied(lost)).toBe(false);
    expect((lost as FeedbackRequestError).httpStatus).toBeNull();
  });

  it('no session: nothing to check, the denial stands', async () => {
    state.userId = null;
    state.invoke = async () => httpError('denied', 403);
    await expect(generateFeedback('a')).rejects.toThrow('denied');
  });
});

describe('after a lost response (no HTTP response at all)', () => {
  it('result already saved (completed, even an ungraded no-activity review): success, no error banner, no writes', async () => {
    state.row = row({ feedback_status: 'completed' });
    state.invoke = async () => lostResponse();
    await expect(generateFeedback('a')).resolves.toBeUndefined();
    expect(state.writes).toBe(0);
  });

  it('scores saved (including a genuine 0/5): success', async () => {
    state.row = row({ feedback_status: 'completed', communication_score: 0, mdm_score: 0 });
    state.invoke = async () => lostResponse();
    await expect(generateFeedback('a')).resolves.toBeUndefined();
  });

  it('a legacy grade of 0 counts as saved', async () => {
    state.row = row({ grade: 0 });
    state.invoke = async () => lostResponse();
    await expect(generateFeedback('a')).resolves.toBeUndefined();
  });

  it('still running on the server (pending/processing): resolves and leaves the result to the PR #86 status fallback', async () => {
    for (const feedback_status of ['pending', 'processing']) {
      state.row = row({ feedback_status });
      state.invoke = async () => lostResponse();
      await expect(generateFeedback('a')).resolves.toBeUndefined();
    }
    expect(state.writes).toBe(0);
  });

  it('nothing saved and not running (failed): a clear connection message, no writes', async () => {
    state.invoke = async () => lostResponse();
    await expect(generateFeedback('a')).rejects.toThrow('Lost the connection');
    expect(state.writes).toBe(0);
  });

  it('a failing status read is treated as unknown: the lost-connection message', async () => {
    state.readError = false;
    state.invoke = async () => { state.readError = true; return lostResponse(); };
    await expect(generateFeedback('a')).rejects.toThrow('Lost the connection');
  });

  it('a server error response (500) with the row still pending is NOT treated as running: the message is shown', async () => {
    state.row = row({ feedback_status: 'pending' });
    state.invoke = async () => httpError('Evaluation scoring timed out', 500);
    await expect(generateFeedback('a')).rejects.toThrow('timed out');
  });
});

describe('learner retry after the failed case has been on screen', () => {
  const retry = { ownerId: 'learner-1', updatedAt: '2026-12-15T00:00:00Z' };
  const failed = { id: 'a', updated_at: retry.updatedAt };
  it.each([
    { feedback_status: 'processing' }, { feedback_status: 'completed' }, { communication_score: 0 },
    { clinical_reasoning_score: 0 }, { mdm_score: 0 }, { grade: 0 }, { feedback_debrief: { strengths: ['Recorded.'] } },
    { nurse_feedback: { summary: 'Saved' } }, { updated_at: '2026-12-15T00:01:00Z' },
    { student_id: 'learner-2' }, { id: 'different' },
  ])('does not submit over a changed or saved result %j', async patch => {
    state.row = row({ ...failed, ...patch });
    const invoke = vi.fn(async () => ok());
    state.invoke = invoke;
    await generateFeedback('a', retry).catch(() => undefined);
    expect(invoke).not.toHaveBeenCalled();
    expect(state.writes).toBe(0);
  });

  it('does not submit for an account that signed out or switched', async () => {
    state.row = row(failed);
    state.userId = 'learner-2';
    const invoke = vi.fn(async () => ok());
    state.invoke = invoke;
    await generateFeedback('a', retry).catch(() => undefined);
    expect(invoke).not.toHaveBeenCalled();
    expect(state.writes).toBe(0);
  });

  it('allows the unchanged owner to retry a genuinely empty failure', async () => {
    state.row = row(failed);
    const invoke = vi.fn(async () => ok());
    state.invoke = invoke;
    await generateFeedback('a', retry);
    expect(state.reads[0].filters).toContainEqual(['student_id', 'learner-1']);
    expect(invoke).toHaveBeenCalledOnce();
    expect(state.writes).toBe(0);
  });
});
