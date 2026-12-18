import { caseTimingFor, isAssessed, safetyFlagFor, unscoredFeedbackReason, type AnalyticsRow } from './analyticsMetrics';

export const reviewLabels = {
  all: 'All attempts',
  critical: 'Critical safety flags',
  concern: 'Safety concerns',
  waiting: 'Feedback outstanding',
  unscored: 'Explicitly unscored',
  scored: 'Saved scores',
  other: 'Other saved feedback',
  noTime: 'Missing or invalid timing',
  statusMismatch: 'Completion status mismatch',
} as const;
export type ReviewFocus = keyof typeof reviewLabels;
export const reviewKeys = Object.keys(reviewLabels) as ReviewFocus[];
export const outcomeKeys = ['scored', 'unscored', 'other', 'waiting'] as const;
type Outcome = (typeof outcomeKeys)[number];

export function completedOutcome(row: AnalyticsRow): Outcome | null {
  if (row.status !== 'completed') return null;
  if (!isAssessed(row)) return 'waiting';
  if (unscoredFeedbackReason(row)) return 'unscored';
  if ([row.communicationScore, row.mdmScore, row.legacyGrade, row.overallScore].some(Number.isFinite)) return 'scored';
  return 'other';
}

// Saved feedback alone cannot close a case or authorize its feedback page.
export const hasStatusMismatch = (row: AnalyticsRow) =>
  row.feedbackStatus === 'completed' &&
  (row.status === 'assigned' || row.status === 'in_progress' || row.status === 'bedside');

export const mismatchNote = 'Feedback is saved while the attempt is still open. Excluded from completed averages.';

export function inReview(row: AnalyticsRow, focus: ReviewFocus) {
  if (!focus || focus === 'all') return true;
  if (focus === 'statusMismatch') return hasStatusMismatch(row);
  if (row.status !== 'completed') return false;
  if (focus === 'critical' || focus === 'concern') return safetyFlagFor(row)?.level === focus;
  if (focus === 'noTime') {
    const timing = caseTimingFor(row);
    return !!timing && 'excluded' in timing;
  }
  return completedOutcome(row) === focus;
}

export function reviewCounts(rows: AnalyticsRow[]) {
  const counts = { scored: 0, unscored: 0, other: 0, waiting: 0, critical: 0, concern: 0, noTime: 0, statusMismatch: 0 };
  for (const row of rows) {
    if (hasStatusMismatch(row)) counts.statusMismatch++;
    const outcome = completedOutcome(row);
    if (!outcome) continue;
    counts[outcome]++;
    const flag = safetyFlagFor(row);
    if (flag) counts[flag.level]++;
    if (inReview(row, 'noTime')) counts.noTime++;
  }
  return counts;
}
