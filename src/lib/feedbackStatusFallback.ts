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

export const isFeedbackTerminal = (status: FeedbackStatus): boolean => status === 'completed' || status === 'failed';

/** True only for a completed case whose feedback is still pending or processing: the one state the fallback exists for. */
export const isWaitingForFeedback = (a: { status?: string | null; feedback_status?: FeedbackStatus } | null | undefined): boolean =>
  !!a && a.status === 'completed' && (a.feedback_status === 'pending' || a.feedback_status === 'processing');

type RowLike = { id?: string | null; feedback_status?: FeedbackStatus; updated_at?: string | null };

const ms = (v: string | null | undefined): number | null => { if (!v) return null; const t = Date.parse(v); return Number.isNaN(t) ? null : t; };

/**
 * Applies a row we read to what the page already holds, unless the row is stale: another assignment, older than what we
 * have, or an older "still working" snapshot arriving after the result was already shown. Returns the SAME object when
 * nothing should change, so React does not re-render.
 */
export function mergeFeedbackRow<T extends RowLike>(prev: T | null, row: RowLike | null | undefined): T | null {
  if (!prev || !row || !row.id || row.id !== prev.id) return prev;
  const rowAt = ms(row.updated_at); const prevAt = ms(prev.updated_at);
  if (rowAt != null && prevAt != null && rowAt < prevAt) return prev;
  const regresses = isFeedbackTerminal(prev.feedback_status) && !isFeedbackTerminal(row.feedback_status);
  if (regresses && !(rowAt != null && prevAt != null && rowAt > prevAt)) return prev;
  return { ...prev, ...row } as T;
}
