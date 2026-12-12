import { describe, expect, it } from 'vitest';
import { feedbackPollDelay, isFeedbackTerminal, isWaitingForFeedback, mergeFeedbackRow } from './feedbackStatusFallback';

describe('feedback status fallback helpers', () => {
  it('waits only for a completed case whose feedback is pending or processing', () => {
    expect(isWaitingForFeedback({ status: 'completed', feedback_status: 'pending' })).toBe(true);
    expect(isWaitingForFeedback({ status: 'completed', feedback_status: 'processing' })).toBe(true);
    for (const feedback_status of ['completed', 'failed', null, undefined] as const) expect(isWaitingForFeedback({ status: 'completed', feedback_status })).toBe(false);
    for (const status of ['assigned', 'in_progress', 'bedside', null]) expect(isWaitingForFeedback({ status, feedback_status: 'pending' })).toBe(false);
    expect(isWaitingForFeedback(null)).toBe(false);
  });
  it('treats completed and failed as terminal', () => {
    expect(isFeedbackTerminal('completed')).toBe(true); expect(isFeedbackTerminal('failed')).toBe(true);
    expect(isFeedbackTerminal('pending')).toBe(false); expect(isFeedbackTerminal('processing')).toBe(false); expect(isFeedbackTerminal(null)).toBe(false);
  });
  it('backs off 3s, 6s, 12s, 24s, then holds at 30s', () => {
    expect([0, 1, 2, 3, 4, 5, 50].map(feedbackPollDelay)).toEqual([3000, 6000, 12000, 24000, 30000, 30000, 30000]);
  });
  describe('mergeFeedbackRow', () => {
    const prev = { id: 'a', feedback_status: 'processing' as const, updated_at: '2026-12-12T10:00:00Z', room: { n: 1 }, grade: null as number | null };
    it('applies a newer result and keeps fields it does not carry (the joined room)', () => {
      const next = mergeFeedbackRow(prev, { id: 'a', feedback_status: 'completed', updated_at: '2026-12-12T10:01:00Z', grade: 4 } as never);
      expect(next).toMatchObject({ feedback_status: 'completed', grade: 4, room: { n: 1 } });
    });
    it('ignores another assignment, nothing, or an older snapshot', () => {
      expect(mergeFeedbackRow(prev, { id: 'b', feedback_status: 'completed', updated_at: '2026-12-12T11:00:00Z' })).toBe(prev);
      expect(mergeFeedbackRow(prev, null)).toBe(prev); expect(mergeFeedbackRow(null, { id: 'a' })).toBeNull();
      expect(mergeFeedbackRow(prev, { id: 'a', feedback_status: 'completed', updated_at: '2026-12-12T09:59:00Z' })).toBe(prev);
    });
    it('never lets an older "still working" snapshot undo a result already shown', () => {
      const done = { ...prev, feedback_status: 'completed' as const, updated_at: '2026-12-12T10:02:00Z' };
      expect(mergeFeedbackRow(done, { id: 'a', feedback_status: 'processing', updated_at: '2026-12-12T10:02:00Z' })).toBe(done); // same instant: not newer
      expect(mergeFeedbackRow(done, { id: 'a', feedback_status: 'pending', updated_at: '2026-12-12T10:01:00Z' })).toBe(done);
      expect(mergeFeedbackRow(done, { id: 'a', feedback_status: 'pending' })).toBe(done); // no timestamp: do not regress
    });
    it('does accept a strictly newer restart (e.g. a retry put it back to processing)', () => {
      const done = { ...prev, feedback_status: 'failed' as const, updated_at: '2026-12-12T10:02:00Z' };
      expect(mergeFeedbackRow(done, { id: 'a', feedback_status: 'processing', updated_at: '2026-12-12T10:05:00Z' })).toMatchObject({ feedback_status: 'processing' });
    });
  });
});
