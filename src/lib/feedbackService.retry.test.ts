import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { status: string; feedback_status: string | null; feedback_error: string | null; communication_score: number | null; mdm_score: number | null; grade: number | null; feedback_debrief: unknown; nurse_feedback: unknown };
type Filter = (row: Row) => boolean;

// A tiny stateful table. The conditions on an UPDATE are evaluated against the CURRENT row at write
// time, the way PostgREST does, so these tests exercise the real guard rather than a stale read.
const state = vi.hoisted(() => ({
  row: null as unknown as Row,
  attempts: [] as Array<Record<string, unknown>>,
  afterEligibilityRead: null as null | (() => void),
  invoke: null as unknown as () => Promise<unknown>,
}));

vi.mock('./supabase', () => ({
  supabase: {
    from: () => {
      const filters: Filter[] = [];
      let values: Record<string, unknown> | null = null;
      const q: Record<string, (...args: never[]) => unknown> & { then?: unknown } = {} as never;
      const get = (r: Row, col: string) => (r as unknown as Record<string, unknown>)[col];
      q.select = () => q;
      q.eq = (col: string, v: unknown) => { if (col !== 'id') filters.push((r) => get(r, col) === v); return q; };
      q.is = (col: string, v: unknown) => { filters.push((r) => get(r, col) === v); return q; };
      q.or = (expr: string) => {
        // feedback_status.is.null,feedback_status.neq.completed
        const parts = expr.split(',').map((p) => p.split('.'));
        filters.push((r) => parts.some(([col, op, v]) => (op === 'is' ? get(r, col) === null : get(r, col) !== v)));
        return q;
      };
      q.maybeSingle = async () => {
        const snapshot = { status: state.row.status };
        state.afterEligibilityRead?.();
        return { data: snapshot, error: null };
      };
      q.update = (v: Record<string, unknown>) => { values = v; return q; };
      q.then = (resolve: (v: unknown) => void) => {
        if (values) {
          state.attempts.push(values);
          if (filters.every((f) => f(state.row))) Object.assign(state.row, values);
        }
        resolve({ error: null });
      };
      return q;
    },
    functions: { invoke: () => state.invoke() },
  },
}));

import { generateFeedback } from './feedbackService';

const refusal = (message: string, status: number) => ({ data: null, error: Object.assign(new Error('Edge Function returned a non-2xx status code'), { context: new Response(JSON.stringify({ error: message }), { status }) }) });
const ok = (extra: Record<string, unknown> = {}) => ({ data: { success: true, ...extra }, error: null });
const savedScored = (): Row => ({ status: 'completed', feedback_status: 'completed', feedback_error: null, communication_score: 3, mdm_score: 2, grade: null, feedback_debrief: null, nurse_feedback: null });
const savedNoActivity = (): Row => ({ status: 'completed', feedback_status: 'completed', feedback_error: null, communication_score: null, mdm_score: null, grade: null, feedback_debrief: null, nurse_feedback: null });
const failedRow = (): Row => ({ status: 'completed', feedback_status: 'failed', feedback_error: 'old', communication_score: null, mdm_score: null, grade: null, feedback_debrief: null, nurse_feedback: null });
const pendingRow = (): Row => ({ status: 'completed', feedback_status: 'pending', feedback_error: null, communication_score: null, mdm_score: null, grade: null, feedback_debrief: null, nurse_feedback: null });

beforeEach(() => { state.attempts = []; state.afterEligibilityRead = null; vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('ordinary feedback generation never overwrites a saved result', () => {
  it('saved 3/5 + 2/5: function keeps the saved scores; the row is not set to pending and is left exactly as saved', async () => {
    state.row = savedScored();
    state.invoke = async () => ok({ kept: true, reason: 'saved_scores_kept' });
    await generateFeedback('a');
    expect(state.row).toEqual(savedScored());
  });

  it('saved scores + a 409 refusal: reported, but the row is not marked failed', async () => {
    state.row = savedScored();
    state.invoke = async () => refusal('No learner activity was found in the timeline but saved scores exist; the prior saved result was kept.', 409);
    await expect(generateFeedback('a')).rejects.toThrow('prior saved result was kept');
    expect(state.row).toEqual(savedScored());
  });

  it('saved scores + a genuine 500 (a failed read): reported, but the saved review is NOT marked failed', async () => {
    state.row = savedScored();
    state.invoke = async () => refusal('Evidence reconciliation failed', 500);
    await expect(generateFeedback('a')).rejects.toThrow('Evidence reconciliation failed');
    expect(state.row).toEqual(savedScored());
  });

  it('saved scores + an unsuccessful 200 body: not marked failed either', async () => {
    state.row = savedScored();
    state.invoke = async () => ({ data: { success: false }, error: null });
    await expect(generateFeedback('a')).rejects.toThrow('Failed to generate feedback');
    expect(state.row).toEqual(savedScored());
  });

  it('existing saved review without scores (completed, e.g. no learner activity): not flipped to pending or failed', async () => {
    state.row = savedNoActivity();
    state.invoke = async () => refusal('Model timed out', 500);
    await expect(generateFeedback('a')).rejects.toThrow('Model timed out');
    expect(state.row).toEqual(savedNoActivity());
  });

  it('two overlapping requests: a result saved while the retry runs survives the retry failing', async () => {
    state.row = pendingRow();
    state.invoke = async () => {
      // The other request commits its scores while this one is still waiting on the function.
      Object.assign(state.row, { feedback_status: 'completed', communication_score: 3, mdm_score: 2 });
      return refusal('Evaluation scoring timed out', 500);
    };
    await expect(generateFeedback('a')).rejects.toThrow('Evaluation scoring timed out');
    expect(state.row).toEqual(savedScored());
  });

  it('a result saved between the eligibility read and the pending write is not overwritten (stale read)', async () => {
    state.row = failedRow();
    state.afterEligibilityRead = () => Object.assign(state.row, { feedback_status: 'completed', feedback_error: null, communication_score: 3, mdm_score: 2 });
    state.invoke = async () => ok({ kept: true });
    await generateFeedback('a');
    expect(state.row).toEqual(savedScored());
  });
});

describe('every kind of saved result is protected from pending/failed status writes', () => {
  const cases: Array<[string, Partial<Row>]> = [
    ['legacy grade-only row (grade 7)', { feedback_status: 'failed', grade: 7 }],
    ['legacy grade-only row with grade 0', { feedback_status: 'failed', grade: 0 }],
    ['saved debrief only', { feedback_status: 'failed', feedback_debrief: { reason: 'no_learner_activity' } }],
    ['saved nurse feedback only', { feedback_status: 'pending', nurse_feedback: { summary: 'saved' } }],
    ['completed with no scores (completed unscored)', { feedback_status: 'completed' }],
  ];
  for (const [label, patch] of cases) {
    it(`${label}: not flipped to pending or failed`, async () => {
      state.row = { ...pendingRow(), ...patch };
      const saved = JSON.stringify(state.row);
      state.invoke = async () => refusal('Model timed out', 500);
      await expect(generateFeedback('a')).rejects.toThrow('Model timed out');
      expect(JSON.stringify(state.row)).toBe(saved);
    });
  }
});

describe('unsaved rows keep the original behavior', () => {
  it('a failed row goes pending, then the function finishes it', async () => {
    state.row = failedRow();
    state.invoke = async () => ok();
    await generateFeedback('a');
    expect(state.attempts).toEqual([{ feedback_status: 'pending', feedback_error: null }]);
    expect(state.row.feedback_status).toBe('pending');
  });

  it('a pending row with a genuine failure is marked failed with the server message', async () => {
    state.row = pendingRow();
    state.invoke = async () => refusal('Model timed out', 500);
    await expect(generateFeedback('a')).rejects.toThrow('Model timed out');
    expect(state.row.feedback_status).toBe('failed');
    expect(state.row.feedback_error).toBe('Model timed out');
  });

  it('an ineligible status still throws before any write', async () => {
    state.row = { ...pendingRow(), status: 'in_progress' };
    state.invoke = async () => ok();
    await expect(generateFeedback('a')).rejects.toThrow('Cannot generate feedback until the assignment is completed');
    expect(state.attempts).toEqual([]);
  });
});
