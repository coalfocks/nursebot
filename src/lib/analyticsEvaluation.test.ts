// @vitest-environment node
import { expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import writeXlsxFile from 'write-excel-file/node';
import { analyticsFixture, rawAnalyticsRecord } from '../test/analyticsFixture';
import { unscoredOpener } from '../test/analyticsOpener';
import { mapAnalyticsRecord, type RawAnalyticsRecord } from './analyticsFetch';
import { buildAnalyticsSelect } from './analyticsQuery';
import { buildLearnerOverview, computeDashboardMetrics, unscoredFeedbackReason } from './analyticsMetrics';
import { buildAnalyticsWorkbook } from './analyticsExport';

const opener = unscoredOpener(1);
const zero = analyticsFixture(2, { studentId: opener.studentId, studentName: opener.studentName,
  communicationScore: 0, mdmScore: 0, overallScore: 0, completedAt: '2026-10-07T08:00:00Z' });

it('retains a saved explanation for coverage but not as a performance evaluation', () => {
  expect(computeDashboardMetrics([opener, zero], 1).assessedAssignments).toBe(2);
  const overview = buildLearnerOverview([opener, zero, opener]);
  expect(overview).toMatchObject({evaluatedCases: 1, basedOnOneEvaluation: true,
    firstDate: '2026-10-07', lastDate: '2026-10-07', unscoredCases: 1});
  expect(overview.sources.map(s => s.assignmentId)).toEqual([zero.id]);
  expect(buildLearnerOverview([opener])).toMatchObject({evaluatedCases:0, unscoredCases:1, firstDate:null,lastDate:null});
});

it('reads the technical result even when stored only on the assignment and preserves an actual grade', () => {
  const data = { ...rawAnalyticsRecord(opener), feedback_debrief:{reason:'no_learner_activity'},
    technical_incomplete:true, grade:null, nurse_feedback:null, case_difficulty:null, feedback_generated_at:null,
    safety_result:null } as RawAnalyticsRecord;
  const map = (overrides: Partial<RawAnalyticsRecord>) => mapAnalyticsRecord({...data,...overrides},new Map(),true);
  expect(unscoredFeedbackReason(map({}))).toBe('No learner activity');
  expect(unscoredFeedbackReason(map({grade:0}))).toBeNull();
  expect(unscoredFeedbackReason(map({communication_score:0}))).toBeNull();
  expect(unscoredFeedbackReason(map({feedback_status:'failed'}))).toBeNull();
  for (const withCaseStart of [false,true]) expect(buildAnalyticsSelect(withCaseStart)).toContain('technical_incomplete');
});

it('reopens the learner summary with the same evaluation count and keeps the unscored record discoverable', async () => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await writeXlsxFile(buildAnalyticsWorkbook([opener,zero],'https://example.test','Test')).toBuffer());
  const summary = book.getWorksheet('Learner overview')!.getCell('B2').text;
  expect(summary).toContain('1 evaluated case');
  expect(summary).toContain('1 unscored attempt');
  expect(summary).not.toContain('2026-10-03');
  const attempts = book.getWorksheet('Learner attempts')!;
  expect(attempts.rowCount).toBe(3);
  expect(attempts.getCell('A2').text).toBe(opener.id);
  expect(attempts.getCell('H2').text).toBe('');
  expect(attempts.getCell('H3').value).toBe(0);
  expect(attempts.getRow(2).getCell(attempts.columnCount-1).text).toBe('No learner activity');
});

it('keeps a legacy evaluation without converting the empty schema rubric into deductions', () => {
  const legacy = {...opener, feedbackDebrief:null, technicalIncomplete:false, legacyGrade:0};
  const overview = buildLearnerOverview([legacy]);
  expect(overview.evaluatedCases).toBe(1);
  expect(overview.components.flatMap(c => c.entries)).toEqual([]);
  const observed = {...legacy, mdmBreakdown: {...legacy.mdmBreakdown,
    safety_deduction:{score:0,feedback:'Safety evaluated.'}}};
  const safety = buildLearnerOverview([observed]).components.find(c=>c.key==='safety_deduction');
  expect(safety?.entries.map(entry=>entry.score)).toEqual([0]);
});

it('matches the production failure and keeps a real zero in a mixed workbook', async () => {
  const failed = {...opener, feedbackStatus:'failed',feedbackDebrief:null,caseStartedAt:null,
    scoringStartAt:null,completedAt:null,feedbackGeneratedAt:null};
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await writeXlsxFile(buildAnalyticsWorkbook([failed,zero],'https://example.test','Scoped')).toBuffer());
  const attempts = book.getWorksheet('Learner attempts')!;
  expect(attempts.getCell('G2').text).toBe('failed');
  for (const col of 'HIJKLMNO') expect(attempts.getCell(col+'2').text).toBe('');
  for (const col of 'HILO') expect(attempts.getCell(col+'3').value).toBe(0);
  expect(book.getWorksheet('Learner overview')!.getCell('B2').text).toContain('based on one evaluation');
  expect(book.getWorksheet('Learner overview')!.getCell('B2').text).not.toContain('unscored attempt');
});
