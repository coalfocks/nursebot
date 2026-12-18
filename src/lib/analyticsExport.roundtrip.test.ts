// @vitest-environment node
import { expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import writeXlsxFile from 'write-excel-file/node';
import { analyticsFixture, rawAnalyticsRecord } from '../test/analyticsFixture';
import { createPagingMock, mockId } from '../test/postgrestPagingMock';
import { fetchAnalyticsAttempts, fetchAnalyticsReport, mapAnalyticsRecord } from './analyticsFetch';
import { buildAnalyticsWorkbook } from './analyticsExport';
import { computeDashboardMetrics } from './analyticsMetrics';
import { describeAnalyticsScope, formatScopeDescription, DEFAULT_ANALYTICS_SCOPE, filterAnalyticsRows, serializeAnalyticsScope } from './analyticsScope';

const source = Array.from({length: 1207}, (_, i) => {
  const schoolId = ['red', 'blue', 'outside'][i % 3];
  const assigned = analyticsFixture(i, {
    id: mockId(i + 1), schoolId, schoolName: schoolId, roomId: 1, roomNumber: '305',
    communicationScore: i % 6, mdmScore: 5 - i % 6,
    completedAt: i % 7 === 0 ? '2026-10-04T10:20:00Z' : '2026-10-03T10:20:00Z',
  });
  const raw = rawAnalyticsRecord(assigned);
  return { ...raw, is_sandbox: i % 11 === 0, room: {...raw.room, specialty_ids: i % 5 ? ['im', 'em'] : ['em']} };
});

it.each([null, 'blue'])('preserves school attribution, counts, scores, timing and links through a real Excel round trip (%s)', async schoolId => {
  const expected = source.filter((_, i) => i%3!==2 && (!schoolId || i%3===1) && i%11 && i%7 && i%5);
  const api = createPagingMock({rows:source, maxRows:49, visible: r=>r.school_id!=='outside'});
  const loaded = await fetchAnalyticsAttempts(api.client, {schoolId,includeTest:false});
  expect(api.log.length).toBeGreaterThan(1);
  const scope = { ...DEFAULT_ANALYTICS_SCOPE, time:'custom' as const, from:'2026-10-03', to:'2026-10-03', specialty:'Medicine', status:'completed' };
  const returnTo='/admin/analytics?'+serializeAnalyticsScope(scope,schoolId ?? 'all');
  const mapped=loaded.rows.map(r=>mapAnalyticsRecord(r,new Map([['im','Medicine'],['em','Emergency']]),true));
  const rows=filterAnalyticsRows(mapped,scope);
  const dashboard=computeDashboardMetrics(rows,rows.length);
  expect(dashboard.completedAssignments).toBe(expected.length);
  expect(dashboard.assessedAssignments).toBe(expected.length);
  expect(dashboard.caseTiming.validSamples).toBe(expected.length);
  expect(dashboard.medianCompletionMinutes).toBe(20);
  const sheets=buildAnalyticsWorkbook(rows,'https://example.test','Synthetic filtered scope',returnTo);
  const bytes=await writeXlsxFile(sheets).toBuffer();
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  const attempts=book.getWorksheet('Learner attempts')!;
  const cases=book.getWorksheet('Case performance')!;
  expect(attempts.rowCount-1).toBe(expected.length);
  expect(cases.getCell('E2').value).toBe(expected.length);
  expect(cases.getCell('F2').value).toBe(expected.length);
  expect(cases.getCell('G2').value).toBe(expected.length);
  const mean = (field: 'communication_score' | 'mdm_score') =>
    Number((expected.reduce((sum, r) => sum + Number(r[field]), 0) / expected.length).toFixed(2));
  expect(cases.getCell('H2').value).toBe(mean('communication_score'));
  expect(cases.getCell('J2').value).toBe(mean('mdm_score'));
  expect(cases.getCell('L2').value).toBe(20);
  expect(cases.getCell('M2').value).toBe(20);
  expect(cases.getCell('N2').value).toBe(expected.length);
  const ids=new Set<string>();
  const reference=new Map(expected.map(r=>[r.id,r]));
  attempts.eachRow((row,n)=>{
    if(n===1) return;
    const id=String(row.getCell(1).value);
    const record=reference.get(id)!;
    expect(record).toBeDefined();
    ids.add(id);
    expect(row.getCell(3).value).toBe(record.school_id);
    expect(row.getCell(8).value).toBe(record.communication_score);
    expect(row.getCell(9).value).toBe(record.mdm_score);
    const link=new URL(String(row.getCell(attempts.columnCount).value));
    expect(link.searchParams.get('attempt')).toBe(id);
    expect(link.searchParams.get('returnTo')).toBe(returnTo);
  });
  expect(ids.size).toBe(expected.length);
  const label = schoolId ?? 'Multiple schools (2)';
  expect(cases.getCell('C2').value).toBe(label);
  expect(dashboard.caseHeatmap[0].schoolName).toBe(label);
  expect(filterAnalyticsRows(mapped,{...scope,from:'2026-12-11',to:'2026-12-11'})).toEqual([]);
},15000);

it('keeps no-activity, missing-page and zero-score attempts distinct in the reopened workbook', async()=>{
  const noScore = {communicationScore:null,mdmScore:null,overallScore:null,communicationBreakdown:null,mdmBreakdown:null,roomId:1};
  const rows = [
    analyticsFixture(0,{...noScore,feedbackDebrief:{technical_incomplete:true,reason:'no_learner_activity'}}),
    analyticsFixture(1,{...noScore,feedbackDebrief:{technical_incomplete:true,summary:'This attempt is technically incomplete because no first nurse page was recorded. No learner score was assigned.'}}),
    analyticsFixture(2,{roomId:1,communicationScore:0,mdmScore:4}),
    analyticsFixture(3,{...noScore,feedbackDebrief:null}),
  ];
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(await writeXlsxFile(buildAnalyticsWorkbook(rows,'https://example.test','Scoped')).toBuffer());
  const cases=book.getWorksheet('Case performance')!;
  const attempts=book.getWorksheet('Learner attempts')!;
  expect(cases.getCell('G2').value).toBe(4);
  expect(cases.getCell('H2').value).toBe(0);
  expect(cases.getCell('I2').value).toBe(1);
  expect(cases.getCell('J2').value).toBe(4);
  expect(attempts.getCell('H4').value).toBe(0);
  const reason=attempts.columnCount-1;
  expect(attempts.getRow(1).getCell(reason).value).toBe('Reason not scored');
  expect(attempts.getRow(2).getCell(reason).value).toBe('No learner activity');
  expect(attempts.getRow(3).getCell(reason).value).toBe('Missing first nurse page');
  for(const i of [4,5])expect(attempts.getRow(i).getCell(reason).value??'').toBe('');
});

it('keeps the same UTC calendar day and IDs across the dashboard and Excel at midnight', async()=>{
  const now = new Date('2026-12-01T07:01:00Z');
  const scope = {...DEFAULT_ANALYTICS_SCOPE,time:'custom' as const,from:'2026-12-01'};
  const rows = filterAnalyticsRows([
    analyticsFixture(1,{roomId:1,completedAt:'2026-11-30T17:00:00-07:00'}),
    analyticsFixture(2,{roomId:1,completedAt:'2026-12-01T23:59:59Z'}),
    analyticsFixture(3,{roomId:1,completedAt:'2026-12-01T17:00:00-07:00'}),
    analyticsFixture(4,{roomId:1,completedAt:'2026-12-01T01:00:00+03:00'}),
  ],scope,now);
  const labels = {schoolName:'Synthetic school',caseLabel:null,learnerName:null};
  const description = formatScopeDescription(describeAnalyticsScope(scope,labels,now));
  expect(description).toContain('2026-12-01 to 2026-12-01 UTC');
  const metrics=computeDashboardMetrics(rows,2);
  expect(metrics.assessedAssignments).toBe(2);
  const book=new ExcelJS.Workbook();
  const sheets=buildAnalyticsWorkbook(rows,'https://example.test',description);
  await book.xlsx.load(await writeXlsxFile(sheets).toBuffer());
  const attempts=book.getWorksheet('Learner attempts')!;
  expect(attempts.rowCount).toBe(3);
  expect(['A2','A3'].map(c=>attempts.getCell(c).value)).toEqual(['synthetic-attempt-1','synthetic-attempt-2']);
  expect(book.getWorksheet('Case performance')!.getCell('G2').value).toBe(metrics.assessedAssignments);
  expect(book.getWorksheet('Definitions')!.getCell('B2').value).toBe(description);
});

it('exports exactly the two matching attempts after a filtered return with no saved scores', async () => {
  const learnerId = mockId(4555);
  const returnTo = '/admin/analytics?school=all&case=80&learner=' + learnerId + '&test=1';
  const target = [0, 1].map(i => ({
    ...rawAnalyticsRecord(analyticsFixture(i, {
      id: mockId(5000 + i), studentId: learnerId, studentName: 'Practice account',
      roomId: 80, roomNumber: '210', status: i ? 'bedside' : 'completed',
      feedbackStatus: i ? 'pending' : 'failed', feedbackDebrief: null,
      communicationScore: null, mdmScore: null, overallScore: null,
      communicationBreakdown: null, mdmBreakdown: null, completedAt: i ? null : '2026-10-03T10:20:00Z',
    })),
    is_sandbox: true,
  }));
  const api = createPagingMock({ rows: [...source, ...target], maxRows: 250 });
  const result = await fetchAnalyticsReport(api.client, { schoolId: null, includeTest: true }, '80', learnerId);
  const rows = result.rows.map(row => mapAnalyticsRecord(row, new Map(), true));
  expect(rows).toHaveLength(2);
  const metrics = computeDashboardMetrics(rows, 1);
  expect(metrics.completedAssignments).toBe(1);
  expect(metrics.assessedAssignments).toBe(0);
  const workbook = new ExcelJS.Workbook();
  const sheets = buildAnalyticsWorkbook(rows, 'https://example.test', 'Filtered practice', returnTo);
  await workbook.xlsx.load(await writeXlsxFile(sheets).toBuffer());
  const cases = workbook.getWorksheet('Case performance')!;
  expect(cases.getCell('E2').value).toBe(2);
  expect(cases.getCell('F2').value).toBe(1);
  const attempts = workbook.getWorksheet('Learner attempts')!;
  expect(attempts.rowCount).toBe(3);
  for (const i of [2, 3]) {
    const row = attempts.getRow(i);
    const expected = target.find(record => record.id === row.getCell(1).value)!;
    expect(row.getCell(6).value).toBe(expected.status);
    expect(row.getCell(7).value).toBe(expected.feedback_status);
    expect(row.getCell(8).text).toBe('');
    expect(row.getCell(9).text).toBe('');
    const link = new URL(row.getCell(attempts.columnCount).text);
    expect(link.searchParams.get('attempt')).toBe(expected.id);
    expect(link.searchParams.get('returnTo')).toBe(returnTo);
  }
});
