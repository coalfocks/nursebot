// @vitest-environment node
import { expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { analyticsFixture } from '../test/analyticsFixture';
import { unscoredOpener } from '../test/analyticsOpener';
import { buildAnalyticsXlsx } from './analyticsExport';
import { buildAttemptReviewPath, filterAnalyticsRows, parseAnalyticsScope } from './analyticsScope';

const origin = 'https://qa.invalid';
const back = '/admin/analytics?school=synthetic-school&case=80&specialty=Internal+Medicine&time=custom&from=2026-11-16&to=2026-11-16&status=completed&test=1';
const reopen = async (rows: ReturnType<typeof analyticsFixture>[], target = back) => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await buildAnalyticsXlsx(rows, origin, 'Scope test', target));
  return book;
};
const link = (cell: ExcelJS.Cell, id: string, kind: 'feedback' | 'evidence', target = back) => {
  expect(cell.hyperlink).toBe(origin + buildAttemptReviewPath(id, kind, target));
  expect(cell.text).toBe(kind === 'feedback' ? 'Review feedback' : 'Open evidence');
};
it('retains a failed Room 210 attempt once without fabricating feedback or zero deductions', async () => {
  const row = analyticsFixture(210, { roomId:80, roomNumber:'210', feedbackStatus:'failed',
    communicationScore:null, mdmScore:null, overallScore:null, feedbackDebrief:null });
  const book = await reopen([row, row]);
  const sheet = book.getWorksheet('Learner attempts')!;
  expect(sheet.rowCount).toBe(2);
  for (const col of ['H','I','L','O','Y']) expect(sheet.getCell(col + '2').value).toBeNull();
  link(sheet.getCell('X2'), row.id, 'evidence');
  expect(book.getWorksheet('Case performance')!.getRow(2).values).toEqual(expect.arrayContaining([80,'Medicine']));
  expect([5,6,7,9,11].map(i => book.getWorksheet('Case performance')!.getRow(2).getCell(i).value)).toEqual([1,1,0,0,0]);
  expect(book.getWorksheet('Definitions')!.getCell('B2').value).toBe('Scope test');
});
it('preserves numeric zeros, timing, exact attempt links and learner overview links', async () => {
  const row = analyticsFixture(1, {studentName:'=1+1',id:'attempt&panel=other'});
  const book = await reopen([row]);
  const sheet = book.getWorksheet('Learner attempts')!;
  expect(sheet.getCell('B2').type).toBe(ExcelJS.ValueType.String);
  expect(sheet.getCell('B2').text).toBe('=1+1');
  for (const col of ['L','O']) expect(sheet.getCell(col + '2').value).toBe(0);
  expect(sheet.getCell('S2').value).toBe(20);
  link(sheet.getCell('X2'), row.id, 'evidence');
  link(sheet.getCell('Y2'), row.id, 'feedback');
  const overview = book.getWorksheet('Learner overview')!;
  const comment = overview.getColumn(1).values.indexOf('Supported strength');
  expect(comment).toBeGreaterThan(0);
  link(overview.getCell('G' + comment), row.id, 'evidence');
  link(overview.getCell('H' + comment), row.id, 'feedback');
});
it('links the saved unscored explanation, never a pending review or an outside return path', async () => {
  const row = unscoredOpener(1);
  const pending = analyticsFixture(2, {status:'in_progress', studentName:'https://untrusted.invalid/'});
  const target = '//untrusted.invalid';
  const book = await reopen([row, pending], target);
  const sheet = book.getWorksheet('Learner attempts')!;
  expect(sheet.getCell('W2').text).toBe('No learner activity');
  expect(sheet.getCell('L2').value).toBeNull();
  link(sheet.getCell('Y2'), row.id, 'feedback', target);
  expect(sheet.getCell('Y2').hyperlink).not.toContain('returnTo');
  expect(sheet.getCell('Y3').value).toBeNull();
  expect(sheet.getCell('B3').type).toBe(ExcelJS.ValueType.String);
  expect(book.getWorksheet('Learner overview')).toBeUndefined();
});
it('keeps the last of 1207 records navigable in an all-learner export', async () => {
  const rows = Array.from({length:1207}, (_,i) => analyticsFixture(i));
  const book = await reopen(rows);
  const sheet = book.getWorksheet('Learner attempts')!;
  expect(sheet.rowCount).toBe(1208);
  link(sheet.getCell('Y1208'), rows[1206].id, 'feedback');
  expect(book.getWorksheet('Timing by attempt')!.rowCount).toBe(1208);
}, 20000);
it('reopens the exact dashboard dates, specialty, case and sandbox selection', async () => {
  const target = back;
  const selected = analyticsFixture(80, {roomId:80, roomNumber:'210', specialty:'Internal Medicine',
    completedAt:'2026-11-16T23:59:59Z', studentRole:'test_user'});
  const scope = parseAnalyticsScope(new URL(target, origin).searchParams);
  const scoped = filterAnalyticsRows([selected, {...selected,id:'wrong-day',completedAt:'2026-11-17T00:00:00Z'},
    {...selected,id:'wrong-specialty',specialty:'OB/GYN'}, {...selected,id:'wrong-case',roomId:81},
    {...selected,id:'wrong-status',status:'in_progress'}], scope);
  expect(scoped.map(r => r.id)).toEqual([selected.id]);
  expect(filterAnalyticsRows(scoped, {...scope,includeTest:false})).toHaveLength(0);
  const book = await reopen(scoped, target);
  const sheet = book.getWorksheet('Learner attempts')!;
  expect(sheet.rowCount).toBe(2);
  const params = new URL(sheet.getCell('X2').hyperlink).searchParams;
  const saved = new URL(params.get('returnTo')!, origin).searchParams;
  expect(saved.get('school')).toBe('synthetic-school');
  expect(parseAnalyticsScope(saved)).toEqual(scope);
});
