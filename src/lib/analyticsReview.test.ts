import { expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { analyticsFixture } from '../test/analyticsFixture';
import { buildAnalyticsXlsx } from './analyticsExport';
import { DEFAULT_ANALYTICS_SCOPE, filterAnalyticsRows, parseAnalyticsScope, serializeAnalyticsScope } from './analyticsScope';
import { reviewCounts } from './analyticsReview';

const noScores = { communicationScore: null, mdmScore: null, overallScore: null, legacyGrade: null };
const critical = {level:'critical', rationale:'Synthetic review item'};
const rows = [
  analyticsFixture(0,{ ...noScores, communicationScore:0, safetyResult:critical }),
  analyticsFixture(1,{ ...noScores, technicalIncomplete:true, feedbackDebrief:{reason:'no_learner_activity'} }),
  analyticsFixture(2,{ ...noScores, feedbackStatus:'pending',caseStartedAt:null }),
  analyticsFixture(3,{ ...noScores, feedbackStatus:'failed',caseStartedAt:'2026-11-01T10:00:00Z' }),
  analyticsFixture(4,{ ...noScores, safetyResult:{level:'concern'}, feedbackDebrief:{summary:'Historical feedback'} }),
  analyticsFixture(5,{ status:'cancelled', safetyResult:critical }),
  analyticsFixture(6,{ status:'bedside', safetyResult:critical }),
  analyticsFixture(7,{ ...noScores,legacyGrade:0 }),
];

it.each([
  ['all',[0,1,2,3,4,5,6,7]],['critical',[0]],['concern',[4]],['scored',[0,7]],
  ['unscored',[1]],['other',[4]],['waiting',[2,3]],['noTime',[2,3]],['statusMismatch',[6]],
] as const)('keeps the %s selection on a round trip', (focus, indices) => {
  const requested = {...DEFAULT_ANALYTICS_SCOPE,focus};
  const scope = parseAnalyticsScope(serializeAnalyticsScope(requested));
  expect(scope).toEqual(requested);
  expect(filterAnalyticsRows(rows,scope).map(row=>row.id)).toEqual(indices.map(n=>rows[n].id));
});

it('matches Excel to the completed-attempt breakdown and separates flags and timing', async () => {
  const expected = {scored:2, unscored:1, other:1, waiting:2, critical:1, concern:1, noTime:2, statusMismatch:1};
  expect(reviewCounts(rows)).toEqual(expected);
  const xlsx = new ExcelJS.Workbook();
  await xlsx.xlsx.load(await buildAnalyticsXlsx(rows,'https://qa.invalid','Synthetic school'));
  const summary = xlsx.getWorksheet('Review summary')!;
  const entries = new Map<string,unknown>();
  summary.eachRow(row=>entries.set(row.getCell(1).text,row.getCell(2).value));
  expect(Object.fromEntries(entries)).toMatchObject({
    'Attempts in scope':8, 'Completed':6, 'Saved scores':2, 'Explicitly unscored':1, 'Other saved feedback':1,
    'Feedback outstanding':2,'Critical safety flags':1,'Safety concerns':1,'Missing or invalid timing':2,
    'Timed completions':4, 'Median minutes':20,
  });
  const attempts=xlsx.getWorksheet('Learner attempts')!;
  const headers = attempts.getRow(1).values as string[];
  for (const i of [5,6]) {
    expect(attempts.getRow(i+2).getCell(headers.indexOf('Safety flag')).value).toBeNull();
  }
});

it('keeps open attempts with saved feedback outside the completed outcomes and marks their evidence in Excel', async () => {
  const cases = [
    analyticsFixture(10, {status: 'bedside', completedAt: null}),
    analyticsFixture(11, {status: 'bedside', communicationScore: 0}),
    analyticsFixture(12, {status: 'in_progress', feedbackStatus: 'pending'}),
    analyticsFixture(13, {status: 'cancelled'}),
    analyticsFixture(14),
  ];
  const query = new URLSearchParams('focus=statusMismatch&case=2');
  const filtered = filterAnalyticsRows(cases, parseAnalyticsScope(query));
  expect(filtered.map(row => row.id)).toEqual([cases[1].id]);
  const back = '/admin/analytics?focus=statusMismatch';
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await buildAnalyticsXlsx(cases,'https://qa.invalid','Synthetic',back));
  const summary = new Map<string, unknown>();
  book.getWorksheet('Review summary')!.eachRow(row => summary.set(row.getCell(1).text,row.getCell(2).value));
  expect(summary.get('Completion status mismatch')).toBe(2);
  expect(summary.get('Completed')).toBe(1);
  expect(summary.get('Saved scores')).toBe(1);
  const sheet = book.getWorksheet('Learner attempts')!;
  const col = (sheet.getRow(1).values as string[]).indexOf('Review note');
  expect(col).toBeGreaterThan(25);
  for (const i of [2, 3]) {
    const row = sheet.getRow(i);
    expect(row.getCell(col).text).toContain('Excluded from completed averages');
    expect(row.getCell(6).value).toBe('bedside');
    expect(row.getCell(7).value).toBe('completed');
    expect(row.getCell(25).value).toBeNull();
    expect(new URL(row.getCell(24).hyperlink).searchParams.get('returnTo')).toBe(back);
  }
  expect(sheet.getRow(3).getCell(8).value).toBe(0);
  for (const i of [4, 5, 6]) expect(sheet.getRow(i).getCell(col).value).toBeNull();
});
