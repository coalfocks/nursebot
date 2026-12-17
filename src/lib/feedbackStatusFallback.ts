import { instantNs } from '../../supabase/functions/_shared/learner-activity';

/**
 * Fallback for a missed realtime update on the learner's own assignment while feedback is being generated.
 *
 * The page already listens for the assignment row to change. If that message never arrives (dropped socket, sleeping tab,
 * blocked websocket), the "Generating feedback…" panel would sit there until a reload. This adds a bounded-backoff READ of
 * the same row. It only reads: no scorer call, no retry of scoring, no write, no change to any record.
 */

export type FeedbackStatus = 'pending' | 'processing' | 'completed' | 'failed' | null | undefined;

/** Waits between reads, in order; the last value repeats. */
export const FEEDBACK_POLL_DELAYS_MS = [3000, 6000, 12000, 24000, 30000] as const;
/** Upper bound on scheduled reads per wait (about 11 minutes at the steady 30s step). Returning to a hidden tab still rechecks once. */
export const FEEDBACK_POLL_MAX_READS = 24;
/** A tab that comes back to the foreground rechecks at once, but never more often than this. */
export const FEEDBACK_POLL_MIN_GAP_MS = 2000;

export const feedbackPollDelay = (readsSoFar: number): number => FEEDBACK_POLL_DELAYS_MS[Math.min(readsSoFar, FEEDBACK_POLL_DELAYS_MS.length - 1)];

// Match the visible waiting state to the existing scheduled read budget.
export const FEEDBACK_WAIT_MS = Array.from({ length: FEEDBACK_POLL_MAX_READS },
  (_, index) => feedbackPollDelay(index)).reduce((total, delay) => total + delay, 0);

export const isFeedbackTerminal = (status: FeedbackStatus): boolean => status === 'completed' || status === 'failed';

/** True only for a completed case whose feedback is still pending or processing: the one state the fallback exists for. */
export const isWaitingForFeedback = (a: { status?: string | null; feedback_status?: FeedbackStatus } | null | undefined): boolean =>
  !!a && a.status === 'completed' && (a.feedback_status === 'pending' || a.feedback_status === 'processing');

type RowLike = { id?: string | null; student_id?: string | null; status?: string | null; feedback_status?: FeedbackStatus; updated_at?: string | null };

// Realtime and readbacks can arrive out of order within the same millisecond.
// Keep the database precision for ordering and retain the legacy date fallback.
const versionTime = (value: string | null | undefined): bigint | null => {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? instantNs(value) ?? BigInt(ms) * BigInt(1_000_000) : null;
};

/**
 * Applies a row that arrived by ANY route (the realtime message or our own read) to what the page already holds, unless it
 * must not count:
 *   - it is for another assignment (attempt) or another owner, or says a completed case is no longer completed;
 *   - it is older than what the page already has (a delayed message);
 *   - it is an older-or-same-time "still working" snapshot arriving after a result was already shown;
 *   - it would flip a saved terminal result to a different terminal result at the same instant.
 * A strictly newer row is always accepted, so a genuine retry (processing again, later than the saved result) still shows.
 * Returns the SAME object when nothing should change, so React does not re-render.
 */
export function mergeFeedbackRow<T extends RowLike>(prev: T | null, row: RowLike | null | undefined): T | null {
  if (!prev || !row || !row.id || row.id !== prev.id) return prev;
  if (row.student_id != null && prev.student_id != null && row.student_id !== prev.student_id) return prev;
  // A completed case does not go back to in progress because a row says so (a mismatched or mangled update).
  if (prev.status === 'completed' && row.status != null && row.status !== 'completed') return prev;
  const rowAt = versionTime(row.updated_at); const prevAt = versionTime(prev.updated_at);
  const comparable = rowAt != null && prevAt != null;
  if (comparable && rowAt < prevAt) return prev;
  const newer = comparable && rowAt > prevAt;
  if (!newer) {
    const regresses = isFeedbackTerminal(prev.feedback_status) && !isFeedbackTerminal(row.feedback_status);
    const flips = isFeedbackTerminal(prev.feedback_status) && isFeedbackTerminal(row.feedback_status) && row.feedback_status !== prev.feedback_status;
    if (regresses || flips) return prev;
  }
  return { ...prev, ...row } as T;
}
