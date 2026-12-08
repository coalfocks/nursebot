// Educator Analytics scope: one definition of "what the screen is showing", stored in URL search params so the
// same scope survives refresh, opening evidence, and coming back. The page, the scope summary, and the Excel export
// all read from this one object, so they cannot drift apart.
import { normalizeThemeMinimum, type AnalyticsRow, type ThemeMinimum } from './analyticsMetrics';

export const TIME_SCOPES = ['3m', '6m', '1y', 'all', 'custom'] as const;
export type TimeScope = (typeof TIME_SCOPES)[number];
export const TIME_SCOPE_LABELS: Record<TimeScope, string> = { '3m': 'Last 3 months', '6m': 'Last 6 months', '1y': 'Last year', all: 'All time', custom: 'Custom' };
export const ANALYTICS_STATUSES = ['assigned', 'in_progress', 'completed', 'cancelled'] as const;

export type AnalyticsScope = {
  time: TimeScope;
  from: string;
  to: string;
  specialty: string;
  caseId: string;
  status: string;
  learnerId: string;
  includeTest: boolean;
  minTheme: ThemeMinimum;
};

export const DEFAULT_ANALYTICS_SCOPE: AnalyticsScope = { time: 'all', from: '', to: '', specialty: 'all', caseId: 'all', status: 'all', learnerId: 'all', includeTest: false, minTheme: 3 };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const date = (value: string | null) => (value && ISO_DATE.test(value) ? value : '');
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
    caseId: text(params.get('case')),
    status: status && (ANALYTICS_STATUSES as readonly string[]).includes(status) ? status : 'all',
    learnerId: text(params.get('learner')),
    includeTest: params.get('test') === '1',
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
  if (scope.caseId !== 'all') params.set('case', scope.caseId);
  if (scope.status !== 'all') params.set('status', scope.status);
  if (scope.learnerId !== 'all') params.set('learner', scope.learnerId);
  if (scope.includeTest) params.set('test', '1');
  if (scope.minTheme !== 3) params.set('min', String(scope.minTheme));
  return params;
};

/** Inclusive lower date bound (YYYY-MM-DD) for the scope, or '' for no bound. */
export const effectiveFromDate = (scope: AnalyticsScope, now: Date = new Date()): string => {
  if (scope.time === 'custom') return scope.from;
  if (scope.time === 'all') return '';
  const start = new Date(now);
  start.setMonth(start.getMonth() - (scope.time === '3m' ? 3 : scope.time === '6m' ? 6 : 12));
  return start.toISOString().slice(0, 10);
};

/** Inclusive upper date bound, or '' for "through today". */
export const effectiveToDate = (scope: AnalyticsScope): string => (scope.time === 'custom' ? scope.to : '');

/** The one row filter used by every metric, panel, and the Excel workbook. */
export const filterAnalyticsRows = (rows: AnalyticsRow[], scope: AnalyticsScope, now: Date = new Date()): AnalyticsRow[] => {
  const from = effectiveFromDate(scope, now);
  const to = effectiveToDate(scope);
  return rows.filter((row) => {
    if (!scope.includeTest && row.studentRole === 'test_user') return false;
    if (scope.specialty !== 'all' && row.specialty !== scope.specialty) return false;
    if (scope.caseId !== 'all' && String(row.roomId) !== scope.caseId) return false;
    if (scope.status !== 'all' && row.status !== scope.status) return false;
    if (scope.learnerId !== 'all' && row.studentId !== scope.learnerId) return false;
    const day = (row.completedAt ?? row.createdAt)?.slice(0, 10) ?? '';
    if (from && day < from) return false;
    if (to && day > to) return false;
    return true;
  });
};

export type ScopeLabels = { schoolName: string; caseLabel: string | null; learnerName: string | null };

/** Human-readable scope parts, shared by the on-screen scope summary and the workbook "Scope" row. */
export const describeAnalyticsScope = (scope: AnalyticsScope, labels: ScopeLabels, now: Date = new Date()): Array<[string, string]> => {
  const from = effectiveFromDate(scope, now);
  const to = effectiveToDate(scope);
  const dates = scope.time === 'all' ? 'All time'
    : scope.time === 'custom' ? `${from || 'earliest'} to ${to || 'today'}`
      : `${TIME_SCOPE_LABELS[scope.time]} (since ${from})`;
  return [
    ['School', labels.schoolName],
    ['Dates', dates],
    ['Specialty', scope.specialty === 'all' ? 'All specialties' : scope.specialty],
    ['Case', scope.caseId === 'all' ? 'All cases' : `Room ${labels.caseLabel ?? scope.caseId}`],
    ['Learner', scope.learnerId === 'all' ? 'All learners' : labels.learnerName ?? 'Learner not found in this scope'],
    ['Status', scope.status === 'all' ? 'All statuses' : scope.status.replace('_', ' ')],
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
