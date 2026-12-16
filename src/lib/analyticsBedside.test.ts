// @vitest-environment node
import {expect,it} from 'vitest';
import ExcelJS from 'exceljs';
import {analyticsFixture,rawAnalyticsRecord} from '../test/analyticsFixture';
import {mockId} from '../test/postgrestPagingMock';
import {mapAnalyticsRecord} from './analyticsFetch';
import {buildAnalyticsXlsx} from './analyticsExport';
import {computeDashboardMetrics} from './analyticsMetrics';
import {DEFAULT_ANALYTICS_SCOPE,filterAnalyticsRows,parseAnalyticsScope,serializeAnalyticsScope} from './analyticsScope';
import {formatEvidenceTime} from './assignmentEventManifest';

// Sandbox distribution with shifted dates and synthetic IDs. No real links or student identifiers.
const scenario = [
  {"room":"L&D 02","status":"completed","start":"2026-12-21T15:13:14.462956+00:00","end":"2026-12-21T16:14:01.994691+00:00"},
  {"room":"L&D 02","status":"completed","start":"2026-12-21T15:05:21.214097+00:00","end":"2026-12-21T16:06:02.051999+00:00"},
  {"room":"L&D 03 ","status":"completed","start":"2026-12-21T15:04:59.359974+00:00","end":"2026-12-21T16:05:04.678080+00:00"},
  {"room":"L&D 02","status":"completed","start":"2026-12-21T03:16:41.213109+00:00","end":"2026-12-21T04:17:01.752693+00:00"},
  {"room":"L&D 02","status":"bedside","start":"2026-12-20T23:00:21.130561+00:00","end":null},
  {"room":"L&D 03 ","status":"completed","start":"2026-12-20T22:59:37.825724+00:00","end":"2026-12-21T00:00:05.214123+00:00"},
  {"room":"L&D 05 B","status":"completed","start":"2026-12-20T09:28:05.411419+00:00","end":"2026-12-20T10:29:02.102762+00:00"},
  {"room":"L&D 02","status":"completed","start":"2026-12-20T07:30:46.973661+00:00","end":"2026-12-20T08:31:01.222285+00:00"},
  {"room":"L&D 05 A","status":"completed","start":"2026-12-20T07:29:24.234642+00:00","end":"2026-12-20T08:30:04.993589+00:00"},
  {"room":"L&D 04 A","status":"bedside","start":"2026-12-19T22:39:29.220473+00:00","end":null},
  {"room":"L&D 02","status":"completed","start":"2026-12-19T22:37:14.238939+00:00","end":"2026-12-19T23:38:01.678645+00:00"},
  {"room":"L&D 01","status":"completed","start":"2026-12-19T22:36:44.730071+00:00","end":"2026-12-19T23:37:01.379155+00:00"}
];
const specialty = 'Obstetrics and Gynecology';
const names = new Map([['ob',specialty],['ob2',specialty+' ']]);
const rooms = [...new Set(scenario.map(x=>x.room.trim()))];
const source = scenario.map(({room,status,start,end},i)=>{
  const raw = rawAnalyticsRecord(analyticsFixture(i,{
    id:mockId(i+1),studentId:mockId(42),studentName:'Test learner',studentRole:'test_user',
    roomNumber:room,roomId:rooms.indexOf(room.trim())+1,status,createdAt:start,caseStartedAt:start,
    completedAt:end,feedbackStatus:'pending',communicationScore:null,mdmScore:null,overallScore:null,
    feedbackDebrief:null,feedbackGeneratedAt:null,scoringStartAt:null,
    communicationBreakdown:{efficiency_deduction:{score:0}},mdmBreakdown:{safety_deduction:{score:0}},
  }));
  return mapAnalyticsRecord({...raw, student_id:mockId(42),scoring_start_at:null,is_sandbox:true,grade:null,feedback_generated_at:null,
    case_difficulty:null,nurse_feedback:null,safety_result:null,feedback_debrief:null,
    school:{id:'synthetic-school',name:'Training School'},student:{id:mockId(42),full_name:'Test learner',role:'test_user'},
    room:{...raw.room,specialty_id:'ob',specialty_ids:['ob','ob2']}},names,true);
});
const scope = {...DEFAULT_ANALYTICS_SCOPE,time:'custom' as const,from:'2026-12-19',to:'2026-12-21',specialty,learnerId:mockId(42),includeTest:true};
const filtered = filterAnalyticsRows([...source,{...source[0],id:mockId(77),completedAt:'2026-12-22T00:00:00Z'}],scope);

it('filters bedside attempts through URL restoration without counting them as completed',()=>{
  const saved = serializeAnalyticsScope({...scope,status:'bedside'},'synthetic-school');
  const subset = filterAnalyticsRows(filtered,parseAnalyticsScope(saved));
  expect(subset.map(r=>r.roomNumber).sort()).toEqual(['L&D 02','L&D 04 A']);
  expect(computeDashboardMetrics(subset,subset.length).completedAssignments).toBe(0);
  expect(filterAnalyticsRows(filtered,{...scope,includeTest:false})).toHaveLength(0);
});

it('reopens six cases with all attempt links, accurate durations and pending deductions blank',async()=>{
  const back='/admin/analytics?'+serializeAnalyticsScope(scope,'synthetic-school');
  const m=computeDashboardMetrics(filtered,filtered.length);
  expect([filtered.length,m.completedAssignments,m.assessedAssignments,m.caseHeatmap.length]).toEqual([12,10,0,6]);
  expect(m.caseTiming).toMatchObject({validSamples:10,averageMinutes:60.53,medianMinutes:60.6});
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(await buildAnalyticsXlsx(filtered,'https://qa.invalid','Sandbox check',back));
  const attempts=book.getWorksheet('Learner attempts')!;
  const cases=book.getWorksheet('Case performance')!;
  const timing=book.getWorksheet('Timing summary')!;
  expect([cases.rowCount,attempts.rowCount,timing.getCell('B2').value,timing.getCell('B3').value]).toEqual([7,13,60.53,60.6]);
  const ids=new Set(source.map(x=>x.id));
  attempts.eachRow((r,n)=>{
    if(n===1)return;
    expect(ids.delete(r.getCell(1).text)).toBe(true);
    expect(r.getCell(5).text).toBe(r.getCell(5).text.trim());
    expect([8,9,12,15,25].map(c=>r.getCell(c).value)).toEqual([null,null,null,null,null]);
    const params = new URL(r.getCell(24).hyperlink).searchParams;
    expect([params.get('attempt'),params.get('panel'),params.get('returnTo')]).toEqual([r.getCell(1).text,'evidence',back]);
  });
  expect(ids.size).toBe(0);
  cases.eachRow((r,n)=>{
    if(n===1)return;
    const matches=source.filter(x=>x.roomId===r.getCell(1).value);
    expect(matches.length).toBeGreaterThan(0);
    expect([4,5,6,7].map(c=>r.getCell(c).value)).toEqual([specialty,matches.length,matches.filter(x=>x.status==='completed').length,0]);
  });
});

it('renders the same UTC completion instant in evidence, irrespective of viewer timezone',()=>{
  const stamp=filtered.find(x=>x.roomNumber==='L&D 05 B')!.completedAt!;
  expect(formatEvidenceTime({occurred_at:stamp,timezone:'UTC'})).toBe('2026-12-20 10:29:02 UTC');
});
