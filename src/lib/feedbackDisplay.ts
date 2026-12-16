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

type SavedFeedback = UngradedSource & {
  communication_score?: unknown;
  mdm_score?: unknown;
  clinical_reasoning_score?: unknown;
  feedback_status?: unknown;
  grade?: unknown;
};

export function savedFeedbackState(row: SavedFeedback) {
  const scored = [row.communication_score, row.mdm_score, row.clinical_reasoning_score]
    .some((score) => typeof score === 'number' && Number.isFinite(score));
  const debrief = row.feedback_debrief;
  const detailed = !!debrief && typeof debrief === 'object' && !Array.isArray(debrief)
    && Object.keys(debrief).length > 0;
  const ungraded = !scored && row.feedback_status === 'completed' ? ungradedExplanation(row) : null;
  const review = scored || !!ungraded || (row.feedback_status === 'completed' && detailed);
  return { scored, ungraded, review, gradeOnly: !review && row.grade != null };
}
