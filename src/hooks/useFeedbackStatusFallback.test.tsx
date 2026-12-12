import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useFeedbackStatusFallback, type FeedbackRow, type ReadFeedbackRow } from './useFeedbackStatusFallback';
import { FEEDBACK_POLL_DELAYS_MS, FEEDBACK_POLL_MAX_READS, FEEDBACK_POLL_MIN_GAP_MS } from '../lib/feedbackStatusFallback';

const row = (over: Partial<FeedbackRow> = {}): FeedbackRow => ({ id: 'a1', student_id: 'u1', status: 'completed', feedback_status: 'processing', updated_at: '2026-12-12T10:00:00Z', ...over });
const setVisibility = (state: 'visible' | 'hidden') => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state }); document.dispatchEvent(new Event('visibilitychange')); };
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('useFeedbackStatusFallback', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-12T10:00:00Z')); setVisibility('visible'); });
  afterEach(() => { vi.useRealTimers(); setVisibility('visible'); });

  const mount = (read: ReadFeedbackRow, waiting = true, onRow: (r: FeedbackRow) => void = () => {}) =>
    renderHook((p: { waiting: boolean }) => useFeedbackStatusFallback({ assignmentId: 'a1', ownerId: 'u1', waiting: p.waiting, onRow, read }), { initialProps: { waiting } });

  it('reads the owner’s row on a bounded backoff while feedback is pending or processing', async () => {
    const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
    mount(read);
    expect(read).not.toHaveBeenCalled();
    await advance(2999); expect(read).toHaveBeenCalledTimes(0);
    await advance(1); expect(read).toHaveBeenCalledTimes(1);
    await advance(5999); expect(read).toHaveBeenCalledTimes(1);
    await advance(1); expect(read).toHaveBeenCalledTimes(2);          // +6s
    await advance(12000); expect(read).toHaveBeenCalledTimes(3);      // +12s
    await advance(24000); expect(read).toHaveBeenCalledTimes(4);      // +24s
    await advance(30000); expect(read).toHaveBeenCalledTimes(5);      // +30s, then steady
    await advance(30000); expect(read).toHaveBeenCalledTimes(6);
    expect(read).toHaveBeenCalledWith('a1', 'u1');
    expect(FEEDBACK_POLL_DELAYS_MS).toEqual([3000, 6000, 12000, 24000, 30000]);
  });
  it('gives the page the row it read', async () => {
    const onRow = vi.fn(); const result = row({ feedback_status: 'completed' });
    mount(async () => ({ data: result, error: null }), true, onRow);
    await advance(3000); expect(onRow).toHaveBeenCalledWith(result);
  });
  it('does nothing unless a completed case is waiting on feedback', async () => {
    const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
    const { rerender } = mount(read, false);
    await advance(120000); expect(read).not.toHaveBeenCalled();
    rerender({ waiting: true }); await advance(3000); expect(read).toHaveBeenCalledTimes(1);
  });
  it('stops as soon as the status becomes terminal (completed or failed), however it got there', async () => {
    const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
    const { rerender } = mount(read);
    await advance(3000); expect(read).toHaveBeenCalledTimes(1);
    rerender({ waiting: false });             // e.g. realtime delivered the result
    await advance(300000); expect(read).toHaveBeenCalledTimes(1);
  });
  it('is bounded: it stops after the maximum number of scheduled reads', async () => {
    const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
    mount(read);
    await advance(60 * 60 * 1000);
    expect(read).toHaveBeenCalledTimes(FEEDBACK_POLL_MAX_READS);
  });
  it('pauses while the tab is hidden, rechecks on return, then carries on', async () => {
    const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
    mount(read);
    await advance(3000); expect(read).toHaveBeenCalledTimes(1);
    act(() => setVisibility('hidden'));
    await advance(10 * 60 * 1000); expect(read).toHaveBeenCalledTimes(1); // nothing while hidden
    act(() => setVisibility('visible'));
    await advance(0); expect(read).toHaveBeenCalledTimes(2);              // immediate recheck on return
    await advance(5999); expect(read).toHaveBeenCalledTimes(2);
    await advance(1); expect(read).toHaveBeenCalledTimes(3);              // backoff resumes where it left off (the 6s step), it does not start over
  });
  it('does not recheck more often than the minimum gap when the tab flickers', async () => {
    const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
    mount(read);
    act(() => setVisibility('hidden')); act(() => setVisibility('visible')); await advance(0);
    expect(read).toHaveBeenCalledTimes(1);                                // first return counts
    act(() => setVisibility('hidden')); act(() => setVisibility('visible')); await advance(0);
    expect(read).toHaveBeenCalledTimes(1);                                // second return inside the gap is skipped
    await advance(FEEDBACK_POLL_MIN_GAP_MS); act(() => setVisibility('hidden')); act(() => setVisibility('visible')); await advance(0);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('does not start reading while the tab is hidden at mount', async () => {
    setVisibility('hidden');
    const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
    mount(read);
    await advance(120000); expect(read).not.toHaveBeenCalled();
    act(() => setVisibility('visible')); await advance(0); expect(read).toHaveBeenCalledTimes(1);
  });
  it('drops an answer that was overtaken by a newer read, and one that arrives after it stopped', async () => {
    const resolvers: ((v: { data: FeedbackRow | null; error: unknown }) => void)[] = [];
    const read = vi.fn<ReadFeedbackRow>(() => new Promise((res) => { resolvers.push(res); }));
    const onRow = vi.fn();
    const { rerender, unmount } = mount(read, true, onRow);
    await advance(3000);                                                  // read 1 in flight (slow)
    act(() => setVisibility('hidden')); await advance(5000); act(() => setVisibility('visible')); await advance(0);
    expect(read).toHaveBeenCalledTimes(1);                                // still in flight: no second read is stacked
    await act(async () => { resolvers[0]({ data: row({ feedback_status: 'completed' }), error: null }); });
    expect(onRow).toHaveBeenCalledTimes(1);
    // stopped while a read is in flight: its late answer is ignored
    rerender({ waiting: true }); await advance(6000); expect(read).toHaveBeenCalledTimes(2);
    rerender({ waiting: false });
    await act(async () => { resolvers[1]({ data: row(), error: null }); });
    expect(onRow).toHaveBeenCalledTimes(1);
    unmount();
  });
  it('drops a returned row that is for another attempt or another owner', async () => {
    const onRow = vi.fn();
    const rows = [row({ id: 'other' }), row({ student_id: 'u2' }), row({ feedback_status: 'completed' })];
    const read = vi.fn<ReadFeedbackRow>(async () => ({ data: rows.shift() ?? null, error: null }));
    mount(read, true, onRow);
    await advance(3000); await advance(6000); expect(onRow).not.toHaveBeenCalled();     // wrong attempt, wrong owner: never reaches the page
    await advance(12000); expect(onRow).toHaveBeenCalledTimes(1);                      // the right one does
  });
  it('treats a failed read as a missed check: no burst of retries, the schedule continues', async () => {
    const read = vi.fn<ReadFeedbackRow>().mockResolvedValueOnce({ data: null, error: new Error('network') }).mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ data: row(), error: null });
    const onRow = vi.fn();
    mount(read, true, onRow);
    await advance(3000); expect(read).toHaveBeenCalledTimes(1); expect(onRow).not.toHaveBeenCalled();
    await advance(1000); expect(read).toHaveBeenCalledTimes(1);           // no immediate retry
    await advance(5000); expect(read).toHaveBeenCalledTimes(2);           // next scheduled read, which throws
    await advance(12000); expect(read).toHaveBeenCalledTimes(3); expect(onRow).toHaveBeenCalledTimes(1);
  });
  it('stops everything on unmount', async () => {
    const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
    const { unmount } = mount(read);
    unmount(); await advance(300000); expect(read).not.toHaveBeenCalled();
  });

  it('accepts only a matching attempt, an exact non-null owner and a completed case', async () => {
    const bad: Partial<FeedbackRow>[] = [
      { id: 'other' }, { student_id: 'u2' }, { student_id: null }, { student_id: undefined }, { student_id: '' },
      { status: 'in_progress' }, { status: 'assigned' }, { status: 'bedside' }, { status: null }, { status: undefined },
    ];
    for (const over of bad) {
      const onRow = vi.fn();
      const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(over), error: null }));
      const { unmount } = mount(read, true, onRow);
      await advance(3000); expect(read, JSON.stringify(over)).toHaveBeenCalledTimes(1); expect(onRow, JSON.stringify(over)).not.toHaveBeenCalled();
      unmount();
    }
    const good = vi.fn(); const { unmount } = mount(async () => ({ data: row({ feedback_status: 'completed' }), error: null }), true, good);
    await advance(3000); expect(good).toHaveBeenCalledTimes(1); unmount();
  });
  describe('browser online', () => {
    const goOnline = () => act(() => { window.dispatchEvent(new Event('online')); });
    it('rechecks at once when the browser comes back online, then carries on with the schedule', async () => {
      const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
      mount(read);
      await advance(3000); expect(read).toHaveBeenCalledTimes(1);
      await advance(FEEDBACK_POLL_MIN_GAP_MS);                                       // past the debounce gap
      goOnline(); await advance(0); expect(read).toHaveBeenCalledTimes(2);
      await advance(5999); expect(read).toHaveBeenCalledTimes(2);                    // the 6s step restarts from the recheck, no extra burst
      await advance(1); expect(read).toHaveBeenCalledTimes(3);
    });
    it('is debounced by the same minimum gap as a return to the tab', async () => {
      const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
      mount(read);
      goOnline(); await advance(0); expect(read).toHaveBeenCalledTimes(1);
      goOnline(); goOnline(); await advance(0); expect(read).toHaveBeenCalledTimes(1);   // flapping connection: no stack of reads
      await advance(FEEDBACK_POLL_MIN_GAP_MS); goOnline(); await advance(0); expect(read).toHaveBeenCalledTimes(2);
    });
    it('does nothing while the tab is hidden, and the return to the tab does the recheck', async () => {
      const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
      mount(read);
      act(() => setVisibility('hidden')); goOnline(); await advance(0); expect(read).not.toHaveBeenCalled();
      act(() => setVisibility('visible')); await advance(0); expect(read).toHaveBeenCalledTimes(1);
    });
    it('does not stack a read while one is already in flight', async () => {
      let resolve: ((v: { data: FeedbackRow | null; error: unknown }) => void) | undefined;
      const read = vi.fn<ReadFeedbackRow>(() => new Promise((r) => { resolve = r; }));
      mount(read);
      goOnline(); await advance(0); expect(read).toHaveBeenCalledTimes(1);
      await advance(FEEDBACK_POLL_MIN_GAP_MS); goOnline(); await advance(0); expect(read).toHaveBeenCalledTimes(1);
      await act(async () => { resolve?.({ data: row(), error: null }); });
    });
    it('stops with the other stop rules: terminal status, not waiting, unmount; and works after the scheduled reads are used up', async () => {
      const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
      const { rerender, unmount } = mount(read);
      await advance(60 * 60 * 1000); expect(read).toHaveBeenCalledTimes(FEEDBACK_POLL_MAX_READS);
      goOnline(); await advance(0); expect(read).toHaveBeenCalledTimes(FEEDBACK_POLL_MAX_READS + 1);   // one recheck, not a new schedule
      await advance(60 * 60 * 1000); expect(read).toHaveBeenCalledTimes(FEEDBACK_POLL_MAX_READS + 1);
      rerender({ waiting: false }); await advance(FEEDBACK_POLL_MIN_GAP_MS); goOnline(); await advance(0); expect(read).toHaveBeenCalledTimes(FEEDBACK_POLL_MAX_READS + 1);
      unmount(); goOnline(); await advance(0); expect(read).toHaveBeenCalledTimes(FEEDBACK_POLL_MAX_READS + 1);
    });
    it('does not listen when nothing is being waited for', async () => {
      const read = vi.fn<ReadFeedbackRow>(async () => ({ data: row(), error: null }));
      mount(read, false); goOnline(); await advance(0); expect(read).not.toHaveBeenCalled();
    });
  });
});
