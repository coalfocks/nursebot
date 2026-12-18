import { describe, expect, it } from 'vitest';
import { AnalyticsIncompleteError, dedupeByAssignmentId, fetchAnalyticsAttempts, fetchAnalyticsReport, keysetAfter, mapAnalyticsRecord, type AnalyticsFetchClient, type AnalyticsFetchOptions, type AnalyticsFetchResult } from './analyticsFetch';
import { computeDashboardMetrics } from './analyticsMetrics';
import { buildAnalyticsWorkbook } from './analyticsExport';
import { legacyFetchAnalyticsAttempts } from '../test/legacyAnalyticsFetch';
import { createPagingMock, mockId, syntheticAttempts, type MockRow } from '../test/postgrestPagingMock';
import { analyticsFixture, rawAnalyticsRecord } from '../test/analyticsFixture';

// Failing-first evidence: ANALYTICS_FETCH_IMPL=legacy runs the completeness specs against the pre-fix loop (they fail).
const underTest = (client: AnalyticsFetchClient, options: AnalyticsFetchOptions): Promise<Pick<AnalyticsFetchResult, 'rows' | 'caseStartAvailable'>> =>
  process.env.ANALYTICS_FETCH_IMPL === 'legacy' ? legacyFetchAnalyticsAttempts(client, options) : fetchAnalyticsAttempts(client, options);

const SCHOOL = 'school-synthetic-a';
const audit = (fetched: { id: string }[], truth: { id: string }[]) => {
  const ids = fetched.map((row) => row.id);
  const unique = new Set(ids);
  const truthIds = new Set(truth.map((row) => row.id));
  return {
    fetched: ids.length, unique: unique.size,
    missing: [...truthIds].filter((id) => !unique.has(id)).length,
    duplicates: ids.length - unique.size,
    extra: [...unique].filter((id) => !truthIds.has(id)).length,
  };
};
const complete = (n: number) => ({ fetched: n, unique: n, missing: 0, duplicates: 0, extra: 0 });

/** One school spanning >2 pages (2,350 rows; a 400-row created_at tie straddling offset 1000) plus two more schools. */
const allSchools = (): MockRow[] => [
  ...syntheticAttempts({ total: 2350, schoolId: SCHOOL, tieSize: 400, tieAt: 1000 }),
  ...syntheticAttempts({ total: 900, schoolId: 'school-b', tieSize: 350, tieAt: 450, idOffset: 10_000 }),
  ...syntheticAttempts({ total: 700, schoolId: 'school-c', tieSize: 0, tieAt: 0, idOffset: 20_000 }),
];

describe('analytics attempt retrieval: every authorized attempt exactly once', () => {
  describe.each([
    { scope: 'single school (2,350 rows, >2 pages)', schoolId: SCHOOL, visible: (row: MockRow) => row.school_id === SCHOOL },
    { scope: 'All Schools as super_admin (3,950 rows, >3 pages)', schoolId: null, visible: () => true },
  ])('$scope', ({ schoolId, visible }) => {
    const truthFor = (rows: MockRow[]) => rows.filter((row) => visible(row) && (!schoolId || row.school_id === schoolId) && !row.is_sandbox);

    it('(a) tie-order instability across a page boundary loses nothing and repeats nothing', async () => {
      for (const tieSeed of [1, 2, 3]) {
        const mock = createPagingMock({ rows: allSchools(), tieSeed, maxRows: 1000, visible });
        const { rows } = await underTest(mock.client, { schoolId, includeTest: false });
        expect(audit(rows, truthFor(mock.rows))).toEqual(complete(truthFor(mock.rows).length));
      }
    });

    it('(b) a row inserted mid-load does not shift later pages (no duplicates, no skipped rows)', async () => {
      const truth = truthFor(allSchools());
      const mock = createPagingMock({ rows: allSchools(), tieSeed: false, maxRows: 1000, visible, beforeRequest: (n, rows) => {
        if (n === 1) rows.unshift(...[1, 2, 3].map((k) => ({ id: mockId(90_000 + k), created_at: '2026-12-31T00:00:00+00:00', school_id: SCHOOL, is_sandbox: false })));
      } });
      const { rows } = await underTest(mock.client, { schoolId, includeTest: false });
      // The snapshot at load start is returned whole; rows created after the load started appear on the next load.
      expect(audit(rows, truth)).toEqual(complete(truth.length));
    });

    it('(b2) a row deleted mid-load is detected and the load retried instead of returning a partial set', async () => {
      let deleted = false;
      const mock = createPagingMock({ rows: allSchools(), tieSeed: false, maxRows: 1000, visible, beforeRequest: (n, rows) => {
        // deletes an attempt not yet read (beyond the first page) so the first pass comes up one short of its count
        if (n === 1 && !deleted) { rows.splice(1500, 1); deleted = true; }
      } });
      const { rows } = await underTest(mock.client, { schoolId, includeTest: false });
      expect(audit(rows, truthFor(mock.rows))).toEqual(complete(truthFor(mock.rows).length));
      if (process.env.ANALYTICS_FETCH_IMPL !== 'legacy') expect(mock.log.filter((entry) => entry.count)).toHaveLength(2);
    });

    it('(c) a server page cap smaller than the client page size does not end the load early', async () => {
      const mock = createPagingMock({ rows: allSchools(), tieSeed: false, maxRows: 500, visible });
      const { rows } = await underTest(mock.client, { schoolId, includeTest: false, pageSize: 1000 });
      expect(audit(rows, truthFor(mock.rows))).toEqual(complete(truthFor(mock.rows).length));
    });
  });

  it('(d) exactly N × pageSize rows: complete, with no trailing empty-page request', async () => {
    const mock = createPagingMock({ rows: syntheticAttempts({ total: 3000, schoolId: SCHOOL, tieSize: 400, tieAt: 2000 }), tieSeed: 5, maxRows: 1000 });
    const { rows } = await underTest(mock.client, { schoolId: SCHOOL, includeTest: false });
    expect(audit(rows, mock.rows)).toEqual(complete(3000));
    if (process.env.ANALYTICS_FETCH_IMPL !== 'legacy') expect(mock.log).toHaveLength(3);
  });

  it('school_admin RLS: All Schools request returns only the own school, completely', async () => {
    const visible = (row: MockRow) => row.school_id === SCHOOL;
    const mock = createPagingMock({ rows: allSchools(), tieSeed: 4, maxRows: 1000, visible });
    const { rows } = await underTest(mock.client, { schoolId: SCHOOL, includeTest: false });
    expect(audit(rows, mock.rows.filter(visible))).toEqual(complete(2350));
  });

  it('keeps the school scope and includeTest filter exactly', async () => {
    const rows = syntheticAttempts({ total: 1200, schoolId: SCHOOL, tieSize: 300, tieAt: 1000, sandboxEvery: 10 });
    const official = await fetchAnalyticsAttempts(createPagingMock({ rows: [...rows, ...allSchools().slice(2350)], tieSeed: 9 }).client, { schoolId: SCHOOL, includeTest: false });
    expect(official.rows).toHaveLength(1080);
    expect(official.rows.every((row) => row.school_id === SCHOOL && !row.is_sandbox)).toBe(true);
    const withTest = await fetchAnalyticsAttempts(createPagingMock({ rows, tieSeed: 9 }).client, { schoolId: SCHOOL, includeTest: true });
    expect(withTest.rows).toHaveLength(1200);
    expect(withTest.expectedCount).toBe(1200);
  });

  it('orders by the unique total order created_at desc (nulls first), id desc — same newest-first UI order', async () => {
    const rows = syntheticAttempts({ total: 2100, schoolId: SCHOOL, tieSize: 500, tieAt: 1000 });
    rows.push(...[1, 2, 3].map((k) => ({ id: mockId(80_000 + k), created_at: null, school_id: SCHOOL, is_sandbox: false })));
    const mock = createPagingMock({ rows, tieSeed: 3, maxRows: 1000 });
    const result = await fetchAnalyticsAttempts(mock.client, { schoolId: SCHOOL, includeTest: false });
    expect(audit(result.rows, rows)).toEqual(complete(2103));
    expect(result.rows.slice(0, 3).map((row) => row.created_at)).toEqual([null, null, null]);
    const time = result.rows.slice(3).map((row) => Date.parse(row.created_at!));
    expect(time.every((t, i) => i === 0 || t <= time[i - 1])).toBe(true);
    expect(mock.log[0]).toMatchObject({ count: true, orders: ['created_at.desc', 'id.desc'], limit: 1000, or: null });
    expect(mock.log.slice(1).every((entry) => !entry.count && entry.or)).toBe(true);
  });

  it('after one failed retry shows a visible load error instead of computing partial totals', async () => {
    const mock = createPagingMock({ rows: allSchools(), tieSeed: false, maxRows: 1000, beforeRequest: (n, rows) => { if (n % 3 === 1) rows.pop(); } });
    const error = await fetchAnalyticsAttempts(mock.client, { schoolId: null, includeTest: false }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AnalyticsIncompleteError);
    expect((error as Error).message).toMatch(/^Could not retrieve all attempts: retrieved \d+ of \d+ attempts in scope/);
  });

  it('refuses to report totals when the server gives no exact count', async () => {
    const mock = createPagingMock({ rows: allSchools().slice(0, 10) });
    const client: AnalyticsFetchClient = { from: (table) => { const base = mock.client.from(table); return { select: (columns) => base.select(columns) }; } };
    await expect(fetchAnalyticsAttempts(client, { schoolId: null, includeTest: true })).rejects.toThrow('Could not retrieve all attempts');
  });

  it('pre-migration database: retries without case_started_at, keeps every row, marks timing unavailable', async () => {
    const mock = createPagingMock({ rows: allSchools(), tieSeed: 2, maxRows: 1000, missingColumns: ['case_started_at'] });
    const result = await fetchAnalyticsAttempts(mock.client, { schoolId: null, includeTest: false });
    expect(result.caseStartAvailable).toBe(false);
    expect(audit(result.rows, mock.rows)).toEqual(complete(3950));
    expect(mock.log[0].select).toContain('case_started_at');
    expect(mock.log.slice(1).every((entry) => !entry.select.includes('case_started_at'))).toBe(true);
  });

  it('keyset filter quotes values for the PostgREST or() tree', () => {
    expect(keysetAfter({ id: 'a', created_at: '2026-11-01T00:00:00.123456+00:00' }))
      .toBe('created_at.lt."2026-11-01T00:00:00.123456+00:00",and(created_at.eq."2026-11-01T00:00:00.123456+00:00",id.lt."a")');
    expect(keysetAfter({ id: 'b', created_at: null })).toBe('created_at.not.is.null,and(created_at.is.null,id.lt."b")');
  });
});

describe('legacy offset loop (reference copy) reproduces the defect deterministically', () => {
  it('tie instability across a page boundary: missing and duplicate ids', async () => {
    const mock = createPagingMock({ rows: allSchools(), tieSeed: 1, maxRows: 1000, visible: (row) => row.school_id === SCHOOL });
    const { rows } = await legacyFetchAnalyticsAttempts(mock.client, { schoolId: SCHOOL, includeTest: false });
    const result = audit(rows, mock.rows.filter((row) => row.school_id === SCHOOL));
    expect(result.fetched).toBe(2350);
    expect(result.missing).toBeGreaterThan(0);
    expect(result.duplicates).toBe(result.missing);
  });
  it('insert mid-load: duplicates the rows pushed across the boundary', async () => {
    const mock = createPagingMock({ rows: allSchools(), tieSeed: false, maxRows: 1000, beforeRequest: (n, rows) => {
      if (n === 1) rows.unshift(...[1, 2, 3].map((k) => ({ id: mockId(90_000 + k), created_at: '2026-12-31T00:00:00+00:00', school_id: SCHOOL, is_sandbox: false })));
    } });
    const { rows } = await legacyFetchAnalyticsAttempts(mock.client, { schoolId: SCHOOL, includeTest: false });
    expect(audit(rows, mock.rows.filter((row) => row.school_id === SCHOOL)).duplicates).toBe(3);
  });
  it('server cap below the page size: stops after the first page', async () => {
    const mock = createPagingMock({ rows: allSchools(), tieSeed: false, maxRows: 500 });
    const { rows } = await legacyFetchAnalyticsAttempts(mock.client, { schoolId: null, includeTest: false });
    expect(rows).toHaveLength(500);
  });
});

describe('dashboard and Excel totals come from the same de-duplicated authorized rows', () => {
  it('maps duplicate specialty IDs and names to one label per specialty', () => {
    const raw = rawAnalyticsRecord(analyticsFixture());
    const item = { ...raw, room: { ...raw.room, specialty_id: 'peds', specialty_ids: ['peds', 'surgery', 'peds-copy'] } };
    const names = new Map([['peds', 'Pediatrics'], ['peds-copy', 'Pediatrics'], ['surgery', 'Surgery']]);
    expect(mapAnalyticsRecord(item as Parameters<typeof mapAnalyticsRecord>[0], names, true)).toMatchObject({
      specialty: 'Pediatrics, Surgery',
    });
  });
  it('a repeated attempt id counts once on the dashboard and once in every workbook sheet', () => {
    const fixtures = Array.from({ length: 6 }, (_, i) => analyticsFixture(i, { status: i === 5 ? 'assigned' : 'completed' }));
    const raw = [...fixtures, fixtures[0], fixtures[2]].map((row) => rawAnalyticsRecord(row) as unknown as Parameters<typeof mapAnalyticsRecord>[0]);
    const rows = dedupeByAssignmentId(raw).map((item) => mapAnalyticsRecord(item, new Map(), true));
    expect(rows).toHaveLength(6);
    const metrics = computeDashboardMetrics(rows, new Set(rows.map((row) => row.studentId)).size);
    const sheets = Object.fromEntries(buildAnalyticsWorkbook(rows, 'https://example.test', 'scope').map((sheet) => [sheet.sheet, sheet.data]));
    expect(sheets['Learner attempts'].length - 1).toBe(metrics.eligibleAssignments);
    const casePerf = sheets['Case performance'].slice(1);
    const sum = (col: number) => casePerf.reduce((total, row) => total + Number((row[col] as { value: number }).value), 0);
    expect(sum(4)).toBe(metrics.eligibleAssignments);
    expect(sum(5)).toBe(metrics.completedAssignments);
    expect(sum(6)).toBe(metrics.assessedAssignments);
  });
});

describe('Focused Analytics reads', () => {
  const options = { schoolId: null, includeTest: true };
  const fixture = () => syntheticAttempts({ schoolId: SCHOOL, total: 4017, tieAt: 1000, tieSize: 400 })
    .map((row, index) => ({
      ...row, room_id: index % 2 + 1, student_id: index === 4000 || index < 2 ? 'target' : 'other',
      is_sandbox: index === 4000, feedback_debrief: { summary: 'Previously saved feedback' },
    }));

  it('loads only two full records while preserving all 4,017 filter entries across capped pages', async () => {
    const rows = fixture();
    const all = await fetchAnalyticsAttempts(createPagingMock({ rows }).client, options);
    const mock = createPagingMock({ rows, maxRows: 500 });
    const result = await fetchAnalyticsReport(mock.client, options, '1', 'target');
    expect(result.directory.map(row => row.id)).toEqual(all.rows.map(row => row.id));
    expect(result.rows).toEqual(all.rows.filter(row => row.room_id === 1 && row.student_id === 'target'));
    expect(mock.log.filter(p => p.select.includes('feedback_debrief')).map(p => p.returned)).toEqual([2]);
    expect(mock.log.filter(p => !p.select.includes('feedback_debrief'))).toHaveLength(9);
  });

  it('keeps a school boundary and sandbox exclusion through detail paging and fallback', async () => {
    const rows = fixture();
    const mock = createPagingMock({ rows: [...rows, { ...rows[0], id: 'foreign', school_id: 'another' }],
      maxRows: 420, missingColumns: ['case_started_at'] });
    const result = await fetchAnalyticsReport(mock.client, { schoolId: SCHOOL, includeTest: false }, '1', 'all');
    expect(result.caseStartAvailable).toBe(false);
    expect(result.directory).toHaveLength(4016);
    expect(result.rows).toHaveLength(2008);
    expect(result.rows.every(row => row.school_id === SCHOOL && row.room_id === 1 && !row.is_sandbox)).toBe(true);
  });

  it('does not broaden an empty selection or issue a detail request for an unrecognized ID', async () => {
    const mock = createPagingMock({ rows: fixture().slice(0, 3) });
    const result = await fetchAnalyticsReport(mock.client, options, '0001', 'target');
    expect(result.rows).toHaveLength(0);
    expect(result.directory).toHaveLength(3);
    expect(mock.log).toHaveLength(1);
    expect(mock.log[0].select).not.toContain('feedback_debrief');
  });

  it('rejects a changed learner even if the count and assignment ID match', async () => {
    const mock = createPagingMock({ rows: fixture().slice(0, 3), beforeRequest: (n, data) => {
      if (n === 1) data[0].student_id = 'replacement';
    } });
    await expect(fetchAnalyticsReport(mock.client, options, '1', 'all')).rejects.toThrow(/changed/);
  });
});
