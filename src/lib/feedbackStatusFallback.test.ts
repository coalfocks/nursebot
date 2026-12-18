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
    it('keeps database precision when a delayed update and a new result share a millisecond', () => {
      const saved = { ...prev, feedback_status: 'completed' as const, grade: 0, updated_at: '2026-12-12T10:00:00.202712Z' };
      const older = { ...saved, grade: 4, updated_at: '2026-12-12T03:00:00.202711-07:00' };
      expect(mergeFeedbackRow(saved, older)).toBe(saved);
      expect(mergeFeedbackRow({ ...older, feedback_status: 'failed' as const }, saved)).toMatchObject(saved);
      expect(mergeFeedbackRow(saved, { ...older, feedback_status: 'failed' as const,
        updated_at: '2026-12-12T03:00:00.2027120-07:00' })).toBe(saved);
    });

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
    it('ignores a row for another owner, even for the right attempt id', () => {
      const mine = { id: 'a', student_id: 'u1', feedback_status: 'processing' as const, updated_at: '2026-12-12T10:00:00Z' };
      expect(mergeFeedbackRow(mine, { id: 'a', student_id: 'u2', feedback_status: 'completed', updated_at: '2026-12-12T10:05:00Z' })).toBe(mine);
      expect(mergeFeedbackRow(mine, { id: 'a', student_id: 'u1', feedback_status: 'completed', updated_at: '2026-12-12T10:05:00Z' })).toMatchObject({ feedback_status: 'completed' });
      expect(mergeFeedbackRow(mine, { id: 'a', feedback_status: 'completed', updated_at: '2026-12-12T10:05:00Z' })).toMatchObject({ feedback_status: 'completed' }); // a row without an owner column is judged on id and time
    });
    it('the reported case: a completed result read at 13:00:20 is not undone by a processing event dated 13:00:10', () => {
      const done = { id: 'a', student_id: 'u1', feedback_status: 'completed' as const, updated_at: '2026-12-12T13:00:20Z' };
      expect(mergeFeedbackRow(done, { id: 'a', student_id: 'u1', feedback_status: 'processing', updated_at: '2026-12-12T13:00:10Z' })).toBe(done);
      expect(mergeFeedbackRow(done, { id: 'a', student_id: 'u1', feedback_status: 'pending', updated_at: '2026-12-12T13:00:10Z' })).toBe(done);
    });
    it('does not flip one saved terminal result to the other at the same instant, but does take a newer one', () => {
      const done = { id: 'a', feedback_status: 'completed' as const, updated_at: '2026-12-12T13:00:20Z' };
      expect(mergeFeedbackRow(done, { id: 'a', feedback_status: 'failed', updated_at: '2026-12-12T13:00:20Z' })).toBe(done);
      expect(mergeFeedbackRow(done, { id: 'a', feedback_status: 'failed', updated_at: '2026-12-12T13:00:30Z' })).toMatchObject({ feedback_status: 'failed' });
      expect(mergeFeedbackRow(done, { id: 'a', feedback_status: 'completed', updated_at: '2026-12-12T13:00:20Z' })).toMatchObject({ feedback_status: 'completed' }); // a same-time repeat of the same result is harmless
    });
    it('treats a missing or unreadable timestamp conservatively once a result is showing', () => {
      const done = { id: 'a', feedback_status: 'completed' as const, updated_at: '2026-12-12T13:00:20Z' };
      expect(mergeFeedbackRow(done, { id: 'a', feedback_status: 'processing', updated_at: 'garbage' })).toBe(done);
      expect(mergeFeedbackRow(done, { id: 'a', feedback_status: 'processing', updated_at: null })).toBe(done);
      expect(mergeFeedbackRow(done, { id: 'a', feedback_status: 'failed', updated_at: null })).toBe(done);
    });
    it('a completed case is not turned back into in progress by a row that says so', () => {
      const done = { id: 'a', student_id: 'u1', status: 'completed', feedback_status: 'processing' as const, updated_at: '2026-12-12T10:00:00Z' };
      expect(mergeFeedbackRow(done, { id: 'a', student_id: 'u1', status: 'in_progress', feedback_status: 'processing', updated_at: '2026-12-12T10:05:00Z' })).toBe(done);
      expect(mergeFeedbackRow(done, { id: 'a', student_id: 'u1', status: 'assigned', updated_at: '2026-12-12T10:05:00Z' })).toBe(done);
      expect(mergeFeedbackRow(done, { id: 'a', student_id: 'u1', status: 'completed', feedback_status: 'completed', updated_at: '2026-12-12T10:05:00Z' })).toMatchObject({ feedback_status: 'completed' });
      const live = { id: 'a', status: 'in_progress', updated_at: '2026-12-12T10:00:00Z' } as const;
      expect(mergeFeedbackRow(live, { id: 'a', status: 'completed', updated_at: '2026-12-12T10:05:00Z' })).toMatchObject({ status: 'completed' }); // the normal completion still applies
    });
    it('does accept a strictly newer restart (e.g. a retry put it back to processing)', () => {
      const done = { ...prev, feedback_status: 'failed' as const, updated_at: '2026-12-12T10:02:00Z' };
      expect(mergeFeedbackRow(done, { id: 'a', feedback_status: 'processing', updated_at: '2026-12-12T10:05:00Z' })).toMatchObject({ feedback_status: 'processing' });
    });
  });
});
