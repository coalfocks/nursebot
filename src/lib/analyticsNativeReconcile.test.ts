// @vitest-environment node
import {expect,it} from 'vitest';
import ExcelJS from 'exceljs';
import {analyticsFixture,rawAnalyticsRecord} from '../test/analyticsFixture';
import {createPagingMock,mockId} from '../test/postgrestPagingMock';
import {fetchAnalyticsAttempts,mapAnalyticsRecord,type RawAnalyticsRecord} from './analyticsFetch';
import {buildAnalyticsXlsx} from './analyticsExport';
import {computeDashboardMetrics} from './analyticsMetrics';
import {DEFAULT_ANALYTICS_SCOPE,filterAnalyticsRows,serializeAnalyticsScope} from './analyticsScope';

it.each([null,'blue'])('matches raw rows to a reopened native workbook for %s', async schoolId => {
  const source=Array.from({length:1207},(_,i)=>{
    const school=['blue','red','out'][i%3];
    const graded=i%13!==0;
    const row=rawAnalyticsRecord(analyticsFixture(i,{
      id:mockId(i+1),schoolId:school,schoolName:school,roomId:80,roomNumber:'210',
      communicationScore:graded?i%6:null,mdmScore:graded?5-i%6:null,
      ...(graded?{}:{feedbackStatus:'failed',communicationBreakdown:null,mdmBreakdown:null,feedbackDebrief:null}),
      completedAt:i%7?'2026-10-03T10:20:00Z':'2026-10-04T00:00:00Z',
    }));
    return {...row,is_sandbox:!(i%11),room:{...row.room,specialty_id:i%5?'im':'em',specialty_ids:i%5?['im2','im']:['em']}};
  });
  const expected=source.filter((_,i)=>i%3!==2 && (!schoolId||i%3===0) && i%11 && i%7 && i%5);
  const reference=new Map(expected.map(r=>[r.id,r]));
  const graded=expected.filter(r=>r.communication_score!=null);
  const api=createPagingMock({rows:source,maxRows:49,visible:r=>r.school_id!=='out'});
  const fetched=await fetchAnalyticsAttempts(api.client,{schoolId,includeTest:false});
  const names=new Map([['im','Internal Medicine'],['im2',' Internal Medicine '],['em','Emergency']]);
  const scope={...DEFAULT_ANALYTICS_SCOPE,time:'custom' as const,from:'2026-10-03',to:'2026-10-03',specialty:'Internal Medicine',caseId:'80',status:'completed'};
  const back='/admin/analytics?'+serializeAnalyticsScope(scope,schoolId??'all');
  const rows=filterAnalyticsRows(fetched.rows.map(row=>mapAnalyticsRecord(row,names,true)),scope);
  const dashboard=computeDashboardMetrics(rows,rows.length);
  expect([dashboard.completedAssignments,dashboard.assessedAssignments,dashboard.caseTiming.validSamples]).toEqual([expected.length,graded.length,expected.length]);
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(await buildAnalyticsXlsx(rows,'https://qa.invalid','QA',back));
  const detail=book.getWorksheet('Learner attempts')!;
  const summary=book.getWorksheet('Case performance')!;
  expect(summary.rowCount).toBe(2);
  const mean=(field:'communication_score'|'mdm_score')=>Number((graded.reduce((s,r)=>s+Number(r[field]),0)/graded.length).toFixed(2));
  expect(['D','E','F','G','H','I','J','K','L','M','N'].map(c=>summary.getCell(c+'2').value)).toEqual(['Internal Medicine',expected.length,expected.length,graded.length,mean('communication_score'),graded.length,mean('mdm_score'),graded.length,20,20,expected.length]);
  expect(detail.rowCount).toBe(expected.length+1);
  detail.eachRow((r,n)=>{
    if(n===1)return;
    const id=r.getCell(1).text;
    const raw=reference.get(id)!;
    expect(raw).toBeDefined();
    reference.delete(id);
    expect([3,8,9].map(c=>r.getCell(c).value)).toEqual([raw.school_id,raw.communication_score,raw.mdm_score]);
    if(raw.communication_score==null)expect([12,15,25].map(c=>r.getCell(c).value)).toEqual([null,null,null]);
    for(const col of raw.communication_score==null?[24]:[24,25]){
      const url=new URL(r.getCell(col).hyperlink);
      expect([url.origin,url.searchParams.get('attempt'),url.searchParams.get('returnTo')]).toEqual(['https://qa.invalid',id,back]);
    }
  });
  expect(reference.size).toBe(0);
  console.log('scope',schoolId,'pages',api.log.length,'attempts',expected.length,'graded',graded.length);
},20000);


it('keeps both live and completed pending attempts blank and preserves an actual scored zero', async () => {
  const rows = ['in_progress', 'completed', 'completed'].map((status, i) => {
    const scored = i === 2;
    const raw = rawAnalyticsRecord(analyticsFixture(i, {
      id: mockId(10 + i), roomId: 32, roomNumber: 'L&D 02', status,
      feedbackStatus: scored ? 'completed' : 'pending',
      completedAt: i ? '2026-12-12T23:38:01Z' : null,
      communicationScore: scored ? 0 : null, mdmScore: scored ? 0 : null,
      communicationBreakdown: { efficiency_deduction: { score: 0 } },
      mdmBreakdown: { safety_deduction: { score: 0 } },
      feedbackDebrief: null, feedbackGeneratedAt: scored ? '2026-12-12T23:39:00Z' : null,
    }));
    const record: RawAnalyticsRecord = { ...raw,
      school: { id: 'synthetic-school', name: 'Synthetic Training School' },
      student_id: 'synthetic-learner', student: { id: 'synthetic-learner', full_name: 'Test Account', role: 'student' },
      safety_result: null, feedback_debrief: null, scoring_start_at: raw.scoring_start_at ?? null, case_started_at: raw.case_started_at ?? null,
      room: { ...raw.room, specialty_id: 'ob', specialty_ids: ['ob'] },
      grade: null, feedback_generated_at: null, case_difficulty: null, nurse_feedback: null };
    return mapAnalyticsRecord(record, new Map([['ob', 'Obstetrics and Gynecology']]), true);
  });
  const book = new ExcelJS.Workbook();
  const back = '/admin/analytics?school=synthetic-school&test=1&case=32';
  await book.xlsx.load(await buildAnalyticsXlsx(rows, 'https://qa.invalid', 'Synthetic', back));
  const attempts = book.getWorksheet('Learner attempts')!;
  expect(book.getWorksheet('Case performance')!.getCell('D2').value).toBe('Obstetrics and Gynecology');
  for (const index of [2, 3, 4]) {
    const row = attempts.getRow(index);
    const id = row.getCell(1).text;
    const scored = id === mockId(12);
    expect([8, 9, 12, 15].map(i => row.getCell(i).value)).toEqual(Array(4).fill(scored ? 0 : null));
    const url = new URL(row.getCell(24).hyperlink);
    expect(['attempt', 'panel', 'returnTo'].map(k => url.searchParams.get(k))).toEqual([id, 'evidence', back]);
    expect(Boolean(row.getCell(25).hyperlink)).toBe(scored);
  }
});
