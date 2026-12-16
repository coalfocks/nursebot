import { clinicalTagKey, normalizeClinicalTag } from './clinicalRoomTags';
import { inReview, reviewLabels, reviewKeys, type ReviewFocus } from './analyticsReview';
// Educator Analytics scope: one definition of "what the screen is showing", stored in URL search params so the
// same scope survives refresh, opening evidence, and coming back. The page, the scope summary, and the Excel export
// all read from this one object, so they cannot drift apart.
import { analyticsDay, analyticsSpecialtyNames, normalizeThemeMinimum, type AnalyticsRow, type ThemeMinimum } from './analyticsMetrics';

export const TIME_SCOPES = ['3m', '6m', '1y', 'all', 'custom'] as const;
export type TimeScope = (typeof TIME_SCOPES)[number];
export const TIME_SCOPE_LABELS: Record<TimeScope, string> = { '3m': 'Last 3 months', '6m': 'Last 6 months', '1y': 'Last year', all: 'All time', custom: 'Custom' };
export const ANALYTICS_STATUSES = ['assigned', 'in_progress', 'bedside', 'completed', 'cancelled'] as const;

export type AnalyticsScope = {
  time: TimeScope;
  from: string;
  to: string;
  specialty: string;
  clinicalTag: string;
  caseId: string;
  status: string;
  learnerId: string;
  includeTest: boolean;
  minTheme: ThemeMinimum;
  focus: ReviewFocus;
};

export const DEFAULT_ANALYTICS_SCOPE: AnalyticsScope = { time: 'all', from: '', to: '', specialty: 'all', clinicalTag: '', caseId: 'all', status: 'all', learnerId: 'all', includeTest: false, minTheme: 3, focus: 'all' };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const date = (value: string | null) => {
  if (!value || !ISO_DATE.test(value)) return '';
  const timestamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? value : '';
};
const text = (value: string | null) => (value && value.trim() ? value.trim() : 'all');

/** URL search params -> scope. Unknown or malformed values fall back to the default, never to a hidden filter. */
export const parseAnalyticsScope = (params: URLSearchParams): AnalyticsScope => {
  const time = params.get('time');
  const status = params.get('status');
  return {
    time: (TIME_SCOPES as readonly string[]).includes(time ?? '') ? time as TimeScope : 'all',
    from: date(params.get('from')),
    to: date(params.get('to')),
    specialty: text(params.get('specialty')),
    clinicalTag: normalizeClinicalTag(params.get('tag') ?? ''),
    caseId: text(params.get('case')),
    status: status && (ANALYTICS_STATUSES as readonly string[]).includes(status) ? status : 'all',
    learnerId: text(params.get('learner')),
    includeTest: params.get('test') === '1',
    focus: reviewKeys.find(key => key === params.get('focus')) ?? 'all',
    minTheme: normalizeThemeMinimum(params.get('min')),
  };
};

/** Scope -> URL search params. Defaults are omitted so a plain /admin/analytics link means "everything". */
export const serializeAnalyticsScope = (scope: AnalyticsScope, schoolId: string | null = null): URLSearchParams => {
  const params = new URLSearchParams();
  if (schoolId) params.set('school', schoolId);
  if (scope.time !== 'all') params.set('time', scope.time);
  if (scope.time === 'custom' && scope.from) params.set('from', scope.from);
  if (scope.time === 'custom' && scope.to) params.set('to', scope.to);
  if (scope.specialty !== 'all') params.set('specialty', scope.specialty);
  if (scope.clinicalTag) params.set('tag', scope.clinicalTag);
  if (scope.caseId !== 'all') params.set('case', scope.caseId);
  if (scope.status !== 'all') params.set('status', scope.status);
  if (scope.learnerId !== 'all') params.set('learner', scope.learnerId);
  if (scope.includeTest) params.set('test', '1');
  if (scope.focus && scope.focus !== 'all') params.set('focus', scope.focus);
  if (scope.minTheme !== 3) params.set('min', String(scope.minTheme));
  return params;
};

/** Inclusive lower date bound (YYYY-MM-DD) for the scope, or '' for no bound. */
export const effectiveFromDate = (scope: AnalyticsScope, now: Date = new Date()): string => {
  if (scope.time === 'custom') return scope.from;
  if (scope.time === 'all') return '';
  const start = new Date(now);
  const day = start.getUTCDate();
  const monthsBack = scope.time === '3m' ? 3 : scope.time === '6m' ? 6 : 12;
  start.setUTCDate(1);
  start.setUTCMonth(start.getUTCMonth() - monthsBack);
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  start.setUTCDate(Math.min(day, lastDay));
  return start.toISOString().slice(0, 10);
};

/** Inclusive UTC upper bound, unbounded only for all time. */
export const effectiveToDate = (scope: AnalyticsScope, now = new Date()): string =>
  scope.time === 'all' ? '' : (scope.time === 'custom' && scope.to) || now.toISOString().slice(0, 10);

export function matchesAnalyticsSpecialty(row: AnalyticsRow, specialty: string): boolean {
  if (specialty === 'all' || row.specialty === specialty) return true;
  const names = analyticsSpecialtyNames(row);
  if (names.includes(specialty)) return true;
  if (!specialty.includes(',')) return false;

  // An older link can contain a combined label with duplicate or reordered names.
  // Preserve its exact group without matching cases with additional specialties.
  const legacyNames = new Set(specialty.split(',').map((name) => name.trim()).filter(Boolean));
  return legacyNames.size === names.length && names.every((name) => legacyNames.has(name));
}

// A missing completion date falls back to assignment creation for filtering only.
export function analyticsFilterDate(row: AnalyticsRow) {
  const day = analyticsDay(row.completedAt ?? row.createdAt);
  const source = !day ? 'Unavailable' : row.completedAt == null ? 'Assignment created' : 'Completed';
  return { day, source };
}

/** The one row filter used by every metric, panel, and the Excel workbook. */
export const filterAnalyticsRows = (rows: AnalyticsRow[], scope: AnalyticsScope, now: Date = new Date()): AnalyticsRow[] => {
  const from = effectiveFromDate(scope, now);
  const to = effectiveToDate(scope, now);
  const topic = clinicalTagKey(scope.clinicalTag || '');
  return rows.filter((row) => {
    if (topic && !row.clinicalTags?.some((tag) => clinicalTagKey(tag) === topic)) return false;
    if (!scope.includeTest && row.studentRole === 'test_user') return false;
    if (!inReview(row, scope.focus)) return false;
    if (!matchesAnalyticsSpecialty(row, scope.specialty)) return false;
    if (scope.caseId !== 'all' && String(row.roomId) !== scope.caseId) return false;
    if (scope.status !== 'all' && row.status !== scope.status) return false;
    if (scope.learnerId !== 'all' && row.studentId !== scope.learnerId) return false;
    if (!from && !to) return true;
    const { day } = analyticsFilterDate(row);
    if (!day) return false;
    if (from && day < from) return false;
    if (to && day > to) return false;
    return true;
  });
};

export type ScopeLabels = { schoolName: string; caseLabel: string | null; learnerName: string | null };

/** Human-readable scope parts, shared by the on-screen scope summary and the workbook "Scope" row. */
export const describeAnalyticsScope = (scope: AnalyticsScope, labels: ScopeLabels, now: Date = new Date()): Array<[string, string]> => {
  const from = effectiveFromDate(scope, now);
  const to = effectiveToDate(scope, now);
  const dates = scope.time === 'all' ? 'All time'
    : scope.time === 'custom' ? `${from || 'earliest'} to ${to} UTC`
      : `${TIME_SCOPE_LABELS[scope.time]} (${from} to ${to} UTC)`;
  return [
    ['School', labels.schoolName],
    ['Dates', dates],
    ['Specialty', scope.specialty === 'all' ? 'All specialties' : scope.specialty],
    ...(scope.clinicalTag ? [['Clinical tag', scope.clinicalTag] as [string, string]] : []),
    ['Case', scope.caseId === 'all' ? 'All cases' : `Room ${labels.caseLabel ?? scope.caseId}`],
    ['Learner', scope.learnerId === 'all' ? 'All learners' : labels.learnerName ?? 'Learner not found in this scope'],
    ['Status', scope.status === 'all' ? 'All statuses' : scope.status.replace('_', ' ')],
    ...(scope.focus && scope.focus !== 'all' ? [['Review focus', reviewLabels[scope.focus]] as [string,string]] : []),
    ['Test/sandbox data', scope.includeTest ? 'Included' : 'Excluded'],
  ];
};

export const formatScopeDescription = (parts: Array<[string, string]>): string => parts.map(([key, value]) => `${key}: ${value}`).join('; ');

export const ANALYTICS_PATH = '/admin/analytics';
export const ATTEMPT_REVIEW_PATH = '/admin/assignments';
export type AttemptReviewPanel = 'feedback' | 'evidence';

/** Only same-app Analytics paths are accepted as a return target (no open redirects, no protocol-relative URLs). */
export const safeAnalyticsReturnPath = (value: string | null | undefined): string | null => {
  if (!value || !value.startsWith(ANALYTICS_PATH)) return null;
  const rest = value.slice(ANALYTICS_PATH.length);
  if (rest && !rest.startsWith('?')) return null;
  if (/[\s\\]/.test(value)) return null;
  return value;
};

/**
 * Evidence links from Analytics open the authorized admin review flow (Case Assignments) for the exact attempt,
 * never the learner-owned /assignment/:id route. `returnTo` carries the Analytics scope back.
 */
export const buildAttemptReviewPath = (attemptId: string, panel: AttemptReviewPanel = 'evidence', returnTo?: string | null): string => {
  const params = new URLSearchParams({ attempt: attemptId, panel });
  const back = safeAnalyticsReturnPath(returnTo ?? null);
  if (back) params.set('returnTo', back);
  return `${ATTEMPT_REVIEW_PATH}?${params.toString()}`;
};
