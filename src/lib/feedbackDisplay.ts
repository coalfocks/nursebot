// Learner-facing feedback display helpers shared by the case sidebar, the full review page and its print sheet,
// so the wording cannot drift between screen and print.

type UngradedSource = {
  technical_incomplete?: boolean | null;
  feedback_debrief?: unknown;
};

export const UNGRADED_TITLE = 'No score assigned';

/**
 * Why a finished attempt was deliberately not scored, or null when it was scored. Driven only by the saved
 * `technical_incomplete` flag (and the saved debrief reason), never by the score values: a genuine 0/5 has
 * `technical_incomplete = false` and must read as a graded result, not as "not scored".
 */
export function ungradedExplanation(assignment: UngradedSource | null | undefined): string | null {
  if (!assignment || assignment.technical_incomplete !== true) return null;
  const debrief = assignment.feedback_debrief;
  const reason = debrief && typeof debrief === 'object' && !Array.isArray(debrief) ? (debrief as { reason?: unknown }).reason : undefined;
  return reason === 'no_learner_activity'
    ? 'No learner actions were recorded after the first nurse page, so this attempt was not scored. No learner score was assigned.'
    : 'This attempt is technically incomplete because the first nurse page was not recorded, so it was not scored. No learner score was assigned.';
}

// ---- Denied retry ---------------------------------------------------------------------------------------------
// A refused retry (HTTP 403) writes nothing on the server: the function checks the caller before any write, so the row
// keeps its earlier failed state and the server stores no trace of the refusal. To keep the accurate message across a
// reload, the browser keeps its OWN record of the answer it received, in this tab's sessionStorage, tied to the
// owner, the attempt and the exact saved row version it applies to. It is never sent anywhere and is not presented
// as server state. It stops applying as soon as the saved row changes (a new run, a result, another failure).

export const DENIED_RETRY_TITLE = 'Feedback retry not allowed';
export const DENIED_RETRY_MESSAGE =
  'The feedback service refused your last retry for this attempt (not authorized). Nothing was changed and no feedback was generated. If you think this is a mistake, contact your instructor.';

type RowVersion = { id?: string | null; feedback_status?: string | null; updated_at?: string | null };
type DeniedRecord = { v: 1; kind: 'denied'; status: number; ownerId: string; assignmentId: string; rowUpdatedAt: string | null; at: string };

const deniedKey = (ownerId: string, assignmentId: string) => `feedback-retry-denied:v1:${ownerId}:${assignmentId}`;

const storage = (): Storage | null => {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
};

/** Remember that the server refused this owner's retry while the saved row was at `row.updated_at`. */
export function recordDeniedRetry(ownerId: string, row: RowVersion & { id: string }, status = 403): void {
  const record: DeniedRecord = { v: 1, kind: 'denied', status, ownerId, assignmentId: row.id, rowUpdatedAt: row.updated_at ?? null, at: new Date().toISOString() };
  try {
    storage()?.setItem(deniedKey(ownerId, row.id), JSON.stringify(record));
  } catch {
    // Storage full or blocked: the in-page message still shows; only the reload copy is lost.
  }
}

export function clearDeniedRetry(ownerId: string, assignmentId: string): void {
  try {
    storage()?.removeItem(deniedKey(ownerId, assignmentId));
  } catch {
    // ignore
  }
}

/**
 * True only when this owner's last retry of this attempt was refused AND the saved row is still exactly the failed
 * row the refusal applied to. Any newer or different saved state wins, and the stale record is dropped.
 */
export function isDeniedRetryCurrent(ownerId: string | null | undefined, row: RowVersion | null | undefined): boolean {
  if (!ownerId || !row?.id) return false;
  let record: DeniedRecord | null = null;
  try {
    const raw = storage()?.getItem(deniedKey(ownerId, row.id));
    record = raw ? (JSON.parse(raw) as DeniedRecord) : null;
  } catch {
    record = null;
  }
  if (!record || record.v !== 1 || record.kind !== 'denied' || record.ownerId !== ownerId || record.assignmentId !== row.id) return false;
  const current = row.feedback_status === 'failed' && (record.rowUpdatedAt ?? null) === (row.updated_at ?? null);
  if (!current) clearDeniedRetry(ownerId, row.id);
  return current;
}

type SavedFeedback = UngradedSource & {
  communication_score?: unknown;
  mdm_score?: unknown;
  clinical_reasoning_score?: unknown;
  feedback_status?: unknown;
  grade?: unknown;
  nurse_feedback?: unknown;
};

export function savedFeedbackState(row: SavedFeedback) {
  const scored = [row.communication_score, row.mdm_score, row.clinical_reasoning_score]
    .some((score) => typeof score === 'number' && Number.isFinite(score));
  const debrief = row.feedback_debrief;
  const detailed = !!debrief && typeof debrief === 'object' && !Array.isArray(debrief)
    && Object.keys(debrief).length > 0;
  const ungraded = !scored && row.feedback_status === 'completed' ? ungradedExplanation(row) : null;
  const review = scored || !!ungraded || (row.feedback_status === 'completed' && detailed);
  // A later failed status can coexist with an older saved assessment. Even a
  // legacy record without displayable scores must be preserved on retry.
  const retryable = row.feedback_status === 'failed' && row.technical_incomplete !== true
    && row.grade == null && row.communication_score == null && row.mdm_score == null
    && row.clinical_reasoning_score == null && debrief == null && row.nurse_feedback == null;
  return { scored, ungraded, review, gradeOnly: !review && row.grade != null, retryable };
}
