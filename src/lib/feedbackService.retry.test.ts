import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { status: string; communication_score: number | null; mdm_score: number | null };
const state = vi.hoisted(() => ({ row: null as unknown, writes: [] as Array<Record<string, unknown>>, invoke: null as unknown as () => Promise<unknown> }));

vi.mock('./supabase', () => ({
  supabase: {
    from: () => {
      const q: any = {};
      q.select = () => q;
      q.eq = () => q;
      q.maybeSingle = async () => ({ data: state.row, error: null });
      q.update = (values: Record<string, unknown>) => { state.writes.push(values); return { eq: async () => ({ error: null }) }; };
      return q;
    },
    functions: { invoke: () => state.invoke() },
  },
}));

import { generateFeedback } from './feedbackService';

const refusal = (message: string, status = 409) => ({ data: null, error: Object.assign(new Error('Edge Function returned a non-2xx status code'), { context: new Response(JSON.stringify({ error: message }), { status }) }) });
const scored: Row = { status: 'completed', communication_score: 3, mdm_score: 2 };
const unscored: Row = { status: 'completed', communication_score: null, mdm_score: null };

beforeEach(() => { state.writes = []; vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('learner Retry feedback generation (preserveSavedResult)', () => {
  it('saved 3/5 + 2/5 row: the function refuses with 409 and the client makes ZERO writes', async () => {
    state.row = scored;
    state.invoke = async () => refusal('No learner activity was found in the timeline but saved scores exist; the prior saved result was kept.');
    await expect(generateFeedback('a', { preserveSavedResult: true })).rejects.toThrow('prior saved result was kept');
    expect(state.writes).toEqual([]);
  });

  it('saved row, successful retry: still no pending write, no failure written', async () => {
    state.row = scored;
    state.invoke = async () => ({ data: { success: true }, error: null });
    await generateFeedback('a', { preserveSavedResult: true });
    expect(state.writes).toEqual([]);
  });

  it('saved row, genuine failure (500): still reported and written as failed', async () => {
    state.row = scored;
    state.invoke = async () => refusal('Evidence reconciliation failed', 500);
    await expect(generateFeedback('a', { preserveSavedResult: true })).rejects.toThrow('Evidence reconciliation failed');
    expect(state.writes).toEqual([{ feedback_status: 'failed', feedback_error: 'Evidence reconciliation failed' }]);
  });

  it('opener-only (no scores) retry still marks pending, then the function finishes it', async () => {
    state.row = unscored;
    state.invoke = async () => ({ data: { success: true, noLearnerActivity: true }, error: null });
    await generateFeedback('a', { preserveSavedResult: true });
    expect(state.writes).toEqual([{ feedback_status: 'pending', feedback_error: null }]);
  });

  it('normal scoring (no scores yet) is unchanged: pending, then success', async () => {
    state.row = unscored;
    state.invoke = async () => ({ data: { success: true }, error: null });
    await generateFeedback('a', { preserveSavedResult: true });
    expect(state.writes).toEqual([{ feedback_status: 'pending', feedback_error: null }]);
  });

  it('genuine failure on an unscored row is pending then failed with the server message', async () => {
    state.row = unscored;
    state.invoke = async () => refusal('Model timed out', 500);
    await expect(generateFeedback('a', { preserveSavedResult: true })).rejects.toThrow('Model timed out');
    expect(state.writes).toEqual([{ feedback_status: 'pending', feedback_error: null }, { feedback_status: 'failed', feedback_error: 'Model timed out' }]);
  });

  it('other callers (no option) keep the original behavior even on a saved row', async () => {
    state.row = scored;
    state.invoke = async () => refusal('refused', 409);
    await expect(generateFeedback('a')).rejects.toThrow('refused');
    expect(state.writes).toEqual([{ feedback_status: 'pending', feedback_error: null }, { feedback_status: 'failed', feedback_error: 'refused' }]);
  });

  it('an ineligible status still throws before any write', async () => {
    state.row = { status: 'in_progress', communication_score: null, mdm_score: null };
    state.invoke = async () => ({ data: { success: true }, error: null });
    await expect(generateFeedback('a', { preserveSavedResult: true })).rejects.toThrow('Cannot generate feedback until the assignment is completed');
    expect(state.writes).toEqual([]);
  });
});
