// @vitest-environment node
import { expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import writeXlsxFile from 'write-excel-file/node';
import { analyticsFixture } from '../test/analyticsFixture';
import { unscoredOpener } from '../test/analyticsOpener';
import { buildAnalyticsWorkbook } from './analyticsExport';

it('reopens Excel with empty unscored cells, real zero deductions and valid sample sizes',async()=>{
  const rows = [unscoredOpener(1), analyticsFixture(2), analyticsFixture(3, {
    communicationBreakdown:{efficiency_deduction:{score:-2}},mdmBreakdown:{safety_deduction:{score:-1}},
  })];
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(await writeXlsxFile(buildAnalyticsWorkbook(rows,'https://example.test','Scoped')).toBuffer());
  const attempts=book.getWorksheet('Learner attempts')!;
  const components=book.getWorksheet('Domain subscores')!;
  for(const cell of ['L2','O2'])expect(attempts.getCell(cell).value??'').toBe('');
  for(const cell of ['L3','O3'])expect(attempts.getCell(cell).value).toBe(0);
  expect(attempts.getRow(2).getCell(attempts.columnCount-1).value).toBe('No learner activity');
  for(const [n,average] of [[4,-1],[7,-0.5]]){
    expect(components.getRow(n).getCell(5).value).toBe(average);
    expect(components.getRow(n).getCell(6).value).toBe(2);
    expect(components.getRow(n).getCell(7).value).toBe(3);
  }
});
