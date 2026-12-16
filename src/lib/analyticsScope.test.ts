import { describe, expect, it } from 'vitest';
import { analyticsFixture } from '../test/analyticsFixture';
import { buildAttemptReviewPath, DEFAULT_ANALYTICS_SCOPE, describeAnalyticsScope, effectiveFromDate, filterAnalyticsRows, formatScopeDescription, parseAnalyticsScope, safeAnalyticsReturnPath, serializeAnalyticsScope } from './analyticsScope';

const NOW = new Date('2026-12-01T12:00:00Z');

describe('analytics scope URL params', () => {
  it('round-trips every filter through the URL', () => {
    const scope = { ...DEFAULT_ANALYTICS_SCOPE, time: 'custom' as const, from: '2026-09-01', to: '2026-10-31', specialty: 'Medicine', caseId: '2', status: 'completed', learnerId: 'synthetic-learner-1', includeTest: true, minTheme: 5 as const };
    const params = serializeAnalyticsScope(scope, 'synthetic-school');
    expect(params.get('school')).toBe('synthetic-school');
    expect(parseAnalyticsScope(new URLSearchParams(params.toString()))).toEqual(scope);
  });
  it('omits defaults and rejects malformed values instead of applying hidden filters', () => {
    expect(serializeAnalyticsScope(DEFAULT_ANALYTICS_SCOPE).toString()).toBe('');
    expect(parseAnalyticsScope(new URLSearchParams('time=forever&from=yesterday&status=deleted&min=4&test=yes'))).toEqual(DEFAULT_ANALYTICS_SCOPE);
    expect(parseAnalyticsScope(new URLSearchParams('time=custom&from=2026-02-30')).from).toBe('');
  });
});

describe('filterAnalyticsRows', () => {
  const rows = [
    analyticsFixture(0, { completedAt: '2026-11-20T10:00:00Z' }),
    analyticsFixture(1, { completedAt: '2026-03-01T10:00:00Z' }),
    analyticsFixture(2, { completedAt: null, createdAt: '2026-11-25T00:00:00Z', status: 'assigned' }),
    analyticsFixture(3, { studentRole: 'test_user' }),
  ];
  it('applies relative and custom date windows inclusively', () => {
    expect(filterAnalyticsRows(rows, { ...DEFAULT_ANALYTICS_SCOPE, time: '3m' }, NOW).map((r) => r.id)).toEqual(['synthetic-attempt-0', 'synthetic-attempt-2']);
    expect(filterAnalyticsRows(rows, { ...DEFAULT_ANALYTICS_SCOPE, time: 'custom', from: '2026-03-01', to: '2026-03-01' }, NOW).map((r) => r.id)).toEqual(['synthetic-attempt-1']);
  });
  it('uses the same UTC day for equivalent timestamps on opposite calendar dates', () => {
    const activity = [
      analyticsFixture(11, { completedAt: '2026-11-30T23:45:00-07:00' }),
      analyticsFixture(12, { completedAt: '2026-12-01T06:45:00Z' }),
      analyticsFixture(13, { completedAt: '2026-12-01T01:00:00+03:00' }),
      analyticsFixture(14, { completedAt:null, createdAt:'2026-11-30T22:30:00-07:00' }),
    ];
    expect(filterAnalyticsRows(activity, {...DEFAULT_ANALYTICS_SCOPE, time:'custom', from:'2026-12-01', to:'2026-12-01'}, NOW)
      .map(r=>r.id)).toEqual([11,12,14].map(n=>'synthetic-attempt-'+n));
  });
  it('excludes missing dates in an upper-bound-only filter and preserves them for all time', () => {
    const activity = [analyticsFixture(9, {completedAt:null,createdAt:null}),analyticsFixture(10,{completedAt:'bad'})];
    expect(filterAnalyticsRows(activity, {...DEFAULT_ANALYTICS_SCOPE,time:'custom',to:'2026-12-01'},NOW)).toEqual([]);
    expect(filterAnalyticsRows(activity,DEFAULT_ANALYTICS_SCOPE,NOW)).toEqual(activity);
  });
  it('cuts off relative and open-ended windows on the stated as-of day', () => {
    const activity = [analyticsFixture(7,{completedAt:'2026-12-02T00:00:00Z'})];
    for (const time of ['3m','6m','1y','custom'] as const) {
      expect(filterAnalyticsRows(activity,{...DEFAULT_ANALYTICS_SCOPE,time},NOW)).toEqual([]);
    }
    expect(filterAnalyticsRows(activity,{...DEFAULT_ANALYTICS_SCOPE,time:'custom',to:'2026-12-02'},NOW)).toEqual(activity);
  });
  it('keeps the shorter target month in a rolling calendar window', () => {
    expect(effectiveFromDate({ ...DEFAULT_ANALYTICS_SCOPE, time: '3m' }, new Date('2026-05-31T23:45:00Z'))).toBe('2026-02-28');
    expect(effectiveFromDate({ ...DEFAULT_ANALYTICS_SCOPE, time: '1y' }, new Date('2024-02-29T00:15:00Z'))).toBe('2023-02-28');
  });
  it('finds a multi-specialty case by either specialty and preserves older combined links', () => {
    const dual = { ...rows[0], specialty: 'Medicine, Surgery', specialties: ['Medicine', 'Surgery'] };
    const fixture = [dual, rows[1]];
    expect(filterAnalyticsRows(fixture, { ...DEFAULT_ANALYTICS_SCOPE, specialty: 'Surgery' }, NOW)).toEqual([dual]);
    expect(filterAnalyticsRows(fixture, { ...DEFAULT_ANALYTICS_SCOPE, specialty: 'Medicine' }, NOW)).toEqual(fixture);
    expect(filterAnalyticsRows(fixture, { ...DEFAULT_ANALYTICS_SCOPE, specialty: 'Medicine, Surgery' }, NOW)).toEqual([dual]);
  });
  it('restores a saved legacy duplicate specialty label without broadening the scope', () => {
    const pediatric = analyticsFixture(0, { specialty: 'Pediatrics' });
    const mixed = analyticsFixture(1, { specialty: 'Pediatrics, Medicine' });
    const fixture = [pediatric, mixed];
    expect(filterAnalyticsRows(fixture, { ...DEFAULT_ANALYTICS_SCOPE, specialty: 'Pediatrics, Pediatrics' }, NOW)).toEqual([pediatric]);
  });
  it('applies case, learner, status and test exclusion', () => {
    expect(filterAnalyticsRows(rows, DEFAULT_ANALYTICS_SCOPE, NOW)).toHaveLength(3);
    expect(filterAnalyticsRows(rows, { ...DEFAULT_ANALYTICS_SCOPE, includeTest: true }, NOW)).toHaveLength(4);
    expect(filterAnalyticsRows(rows, { ...DEFAULT_ANALYTICS_SCOPE, caseId: '2' }, NOW).map((r) => r.id)).toEqual(['synthetic-attempt-1']);
    expect(filterAnalyticsRows(rows, { ...DEFAULT_ANALYTICS_SCOPE, learnerId: 'synthetic-learner-2', status: 'assigned' }, NOW).map((r) => r.id)).toEqual(['synthetic-attempt-2']);
  });
});

describe('describeAnalyticsScope', () => {
  it('names school, dates, case and learner in plain language', () => {
    const text = formatScopeDescription(describeAnalyticsScope({ ...DEFAULT_ANALYTICS_SCOPE, time: '6m', caseId: '1', learnerId: 'x' }, { schoolName: 'Synthetic Training School', caseLabel: '202', learnerName: 'Synthetic Learner 1' }, NOW));
    expect(text).toBe('School: Synthetic Training School; Dates: Last 6 months (2026-06-01 to 2026-12-01 UTC); Specialty: All specialties; Case: Room 202; Learner: Synthetic Learner 1; Status: All statuses; Test/sandbox data: Excluded');
  });
});

describe('evidence routing', () => {
  it('links to the admin review flow for the exact attempt and carries the Analytics scope back', () => {
    const path = buildAttemptReviewPath('attempt/1', 'feedback', '/admin/analytics?case=2&learner=l1');
    expect(path.startsWith('/admin/assignments?')).toBe(true);
    expect(path).not.toContain('/assignment/');
    const params = new URLSearchParams(path.split('?')[1]);
    expect(params.get('attempt')).toBe('attempt/1');
    expect(params.get('panel')).toBe('feedback');
    expect(params.get('returnTo')).toBe('/admin/analytics?case=2&learner=l1');
  });
  it('only accepts same-app Analytics return paths', () => {
    expect(safeAnalyticsReturnPath('/admin/analytics')).toBe('/admin/analytics');
    expect(safeAnalyticsReturnPath('https://evil.example/admin/analytics')).toBeNull();
    expect(safeAnalyticsReturnPath('//evil.example')).toBeNull();
    expect(safeAnalyticsReturnPath('/admin/analytics.evil')).toBeNull();
    expect(safeAnalyticsReturnPath('/admin/users')).toBeNull();
    expect(new URLSearchParams(buildAttemptReviewPath('a', 'evidence', 'https://evil.example').split('?')[1]).get('returnTo')).toBeNull();
  });
});
