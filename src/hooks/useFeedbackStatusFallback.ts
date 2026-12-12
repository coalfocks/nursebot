import { useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { FEEDBACK_POLL_MAX_READS, FEEDBACK_POLL_MIN_GAP_MS, feedbackPollDelay } from '../lib/feedbackStatusFallback';

export type FeedbackRow = { id: string; status?: string | null; feedback_status?: string | null; updated_at?: string | null; [k: string]: unknown };
export type ReadFeedbackRow = (assignmentId: string, ownerId: string) => Promise<{ data: FeedbackRow | null; error: unknown }>;

/** The only query this fallback runs: one row, selected, filtered to the signed-in owner. */
export const readOwnAssignmentRow: ReadFeedbackRow = async (assignmentId, ownerId) => {
  const { data, error } = await supabase.from('student_room_assignments').select('*').eq('id', assignmentId).eq('student_id', ownerId).maybeSingle();
  return { data: (data as FeedbackRow | null) ?? null, error };
};

interface Options {
  assignmentId?: string;
  ownerId?: string;
  /** True only while a completed case is waiting on pending/processing feedback. Turning false stops everything. */
  waiting: boolean;
  onRow: (row: FeedbackRow) => void;
  read?: ReadFeedbackRow;
}

/**
 * While `waiting`, re-reads the owner's assignment row on a bounded backoff, pauses while the tab is hidden, rechecks when
 * it comes back, and drops any answer that was overtaken by a newer read or arrived after the effect ended.
 * It never writes and never calls the scorer.
 */
export function useFeedbackStatusFallback({ assignmentId, ownerId, waiting, onRow, read = readOwnAssignmentRow }: Options): void {
  const onRowRef = useRef(onRow); onRowRef.current = onRow;
  const readRef = useRef(read); readRef.current = read;

  useEffect(() => {
    if (!waiting || !assignmentId || !ownerId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let scheduledReads = 0;
    let latest = 0;          // sequence number of the newest read; older answers are dropped
    let inflight = false;
    let lastReadAt = -Infinity;

    const clear = () => { if (timer) { clearTimeout(timer); timer = undefined; } };
    const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

    const readOnce = async (): Promise<void> => {
      if (inflight || cancelled) return;
      inflight = true; lastReadAt = Date.now(); const mine = ++latest;
      try {
        const { data, error } = await readRef.current(assignmentId, ownerId);
        // A failed read is simply a missed check: the next scheduled one still happens. Nothing is retried in a burst.
        if (cancelled || mine !== latest || error || !data) return;
        // The returned row must be exactly this attempt, exactly this owner (a non-null match, never a missing id) and still a
        // completed case. Anything else - another attempt, another or unknown owner, a row that says in_progress - is dropped
        // before it reaches the page, so it cannot change the status badge or remove the feedback panel.
        if (data.id !== assignmentId || data.student_id == null || data.student_id !== ownerId || data.status !== 'completed') return;
        onRowRef.current(data);
      } catch { /* a missed check, as above */ } finally { inflight = false; }
    };

    const schedule = () => {
      clear();
      if (cancelled || hidden() || scheduledReads >= FEEDBACK_POLL_MAX_READS) return;
      timer = setTimeout(async () => {
        timer = undefined;
        if (cancelled || hidden()) return;
        scheduledReads += 1;
        await readOnce();
        schedule();
      }, feedbackPollDelay(scheduledReads));
    };

    const onVisibility = () => {
      if (cancelled) return;
      if (hidden()) { clear(); return; }
      // Back on screen: look right away (not more than once every couple of seconds), then carry on with the backoff.
      clear();
      if (Date.now() - lastReadAt >= FEEDBACK_POLL_MIN_GAP_MS) void readOnce().then(schedule); else schedule();
    };

    // The browser came back online: a missed update is likely, so look again. Same rules as coming back to the tab: nothing
    // while hidden (the visibility recheck covers that), not more than once per minimum gap, nothing once stopped.
    const onOnline = () => {
      if (cancelled || hidden()) return;
      clear();
      if (Date.now() - lastReadAt >= FEEDBACK_POLL_MIN_GAP_MS) void readOnce().then(schedule); else schedule();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    schedule();
    return () => { cancelled = true; clear(); document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('online', onOnline); };
  }, [waiting, assignmentId, ownerId]);
}
