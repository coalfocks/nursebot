// @vitest-environment node
import { expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { analyticsFixture, rawAnalyticsRecord } from '../test/analyticsFixture';
import { createPagingMock, mockId } from '../test/postgrestPagingMock';
import { fetchAnalyticsAttempts, mapAnalyticsRecord } from './analyticsFetch';
import { buildAnalyticsXlsx } from './analyticsExport';
import { buildAnalyticsSelect } from './analyticsQuery';
import { computeDashboardMetrics } from './analyticsMetrics';
import { describeAnalyticsScope, filterAnalyticsRows, formatScopeDescription, parseAnalyticsScope, serializeAnalyticsScope } from './analyticsScope';

it('requests staff-readable clinical tags in both timing schemas', () => {
  for (const migrated of [true, false]) expect(buildAnalyticsSelect(migrated)).toMatch(/room_clinical_tags\s*\(labels\)/);
});

it.each([null, 'blue'])('reopens a tagged native workbook for %s with every authorized matching record', async schoolId => {
  const source = Array.from({ length: 1207 }, (_, i) => {
    const bucket = i % 4;
    const row = rawAnalyticsRecord(analyticsFixture(i, {
      id: mockId(i + 1), schoolId: ['blue', 'red', 'out'][i % 3],
      roomId: bucket + 1, roomNumber: String(bucket + 200),
      completedAt: i % 7 ? '2026-10-03T22:00:00Z' : '2026-10-04T00:00:00Z',
    }));
    return { ...row, is_sandbox: !(i % 11), room: { ...row.room, specialty_id: 'im',
      specialty_ids: bucket === 2 ? [] : ['em'],
      room_clinical_tags: bucket === 3 ? null : { labels: bucket === 1 ? ['COPD'] : ['OB & GYN', 'ob & gyn'] },
    } };
  });
  const expected = source.filter((_, i) => i % 3 !== 2 && (!schoolId || i % 3 === 0) && i % 11 && i % 7 && i % 4 === 0);
  const truth = new Set(expected.map(row => row.id));
  const client = createPagingMock({ rows: source, maxRows: 42, visible: row => row.school_id !== 'out' });
  const fetched = await fetchAnalyticsAttempts(client.client, {schoolId, includeTest: false});
  const scope = parseAnalyticsScope(new URLSearchParams('tag=OB+%26+GYN&specialty=Emergency&time=custom&from=2026-10-03&to=2026-10-03'));
  const back = '/admin/analytics?' + serializeAnalyticsScope(scope, schoolId ?? 'all');
  const names = new Map([['em', 'Emergency'], ['im', 'Medicine']]);
  const rows = filterAnalyticsRows(fetched.rows.map(row => mapAnalyticsRecord(row, names, true)), scope);
  expect(computeDashboardMetrics(rows, rows.length).completedAssignments).toBe(truth.size);
  const label = formatScopeDescription(describeAnalyticsScope(scope, {schoolName: schoolId ?? 'All schools', caseLabel: null, learnerName: null}));
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await buildAnalyticsXlsx(rows, 'https://qa.invalid', label, back));
  expect(book.getWorksheet('Definitions')!.getCell('B2').text).toContain('Clinical tag: OB & GYN');
  const detail = book.getWorksheet('Learner attempts')!;
  expect(detail.rowCount).toBe(expected.length + 1);
  detail.eachRow((r, index) => {
    if (index === 1) return;
    expect(truth.delete(r.getCell(1).text)).toBe(true);
    for (const column of [24, 25]) {
      const link = new URL(r.getCell(column).hyperlink);
      expect(link.searchParams.get('returnTo')).toBe(back);
      expect(new URL(back, link.origin).searchParams.get('tag')).toBe('OB & GYN');
    }
  });
  expect(truth.size).toBe(0);
}, 20000);

it('keeps explicit tag metadata readable in Excel alongside both review links and treats user labels as text',async () => {
  const record = analyticsFixture(1, { clinicalTags:['=1+1','OB & GYN', 'ob  & Gyn','Diabetes'] });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await buildAnalyticsXlsx([record], 'https://qa.invalid', 'Filtered', '/admin/analytics?tag=Diabetes'));
  const sheet = book.getWorksheet('Learner attempts')!;
  expect(sheet.getCell('Z1').value).toBe('Current clinical tags');
  expect(sheet.getCell('Z2').type).toBe(ExcelJS.ValueType.String);
  expect(sheet.getCell('Z2').text).toBe('=1+1 · OB & GYN · Diabetes');
  expect(sheet.getCell('Z2').hyperlink).toBeUndefined();
  expect(sheet.getCell('X2').text).toBe('Open evidence');
  expect(sheet.getCell('Y2').text).toBe('Review feedback');
});

it('restarts with a new exact count after a later page loses its tag relation without resetting the timeout budget', async () => {
  const missing = { code:'PGRST200', message:"Could not find a relationship between 'rooms' and 'room_clinical_tags' in the schema cache" };
  const timeout = { code:'57014', message:'canceling statement due to statement timeout' };
  const records = Array.from({length:9},(_,i)=>rawAnalyticsRecord(analyticsFixture(i,{id:mockId(i+1)})));
  const {client,log} = createPagingMock({rows:records,maxRows:3,pageError:n=>n===1?timeout:n===2?missing:null});
  const result=await fetchAnalyticsAttempts(client,{schoolId:'synthetic-school',includeTest:false,pageSize:12});
  expect(result.clinicalTagsAvailable).toBe(false);
  expect(log[1].or).toBe(log[2].or);
  expect(log[3]).toMatchObject({count:true,or:null,limit:3});
  expect(log.slice(3).every(q=>!q.select.includes('room_clinical_tags'))).toBe(true);
  expect(result.rows.map(r=>r.id).sort()).toEqual(records.map(r=>r.id).sort());
  const second=createPagingMock({rows:records,maxRows:3,pageError:n=>n===1||n===3?timeout:n===2?missing:null});
  await expect(fetchAnalyticsAttempts(second.client,{schoolId:'synthetic-school',includeTest:false,pageSize:12})).rejects.toEqual(timeout);
  expect(second.log).toHaveLength(4);
});
