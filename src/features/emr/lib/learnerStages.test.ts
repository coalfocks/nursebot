import { describe, expect, it } from 'vitest';
import { releasedStageAttempts, type LearnerStageAttempt } from './learnerStages';
const now=Date.parse('2030-01-02T00:00:00Z');
const row=(id:string,room:number,patch:Partial<LearnerStageAttempt>={}):LearnerStageAttempt=>({id,room_id:room,school_id:'a',status:'assigned',is_sandbox:true,created_at:'2030-01-01T00:00:00Z',effective_date:null,...patch});
describe('released stage attempts',()=>{
 it('keeps A/B distinct despite the same chart, hiding unreleased C',()=>{
  const result=releasedStageAttempts([row('a',59),row('b',60),row('future-c',61,{effective_date:'2031-01-01T00:00:00Z'})],{now});
  expect(result.map(r=>r.room_id).sort()).toEqual([59,60]);
 });
 it('sandbox matches Test Rooms latest created attempt, including a completed retry',()=>{
  expect(releasedStageAttempts([row('old',59),row('new',59,{status:'completed',created_at:'2030-01-01T01:00:00Z'})],{now,sandboxOnly:true})[0].id).toBe('new');
 });
 it('does not prefer a versioned older attempt over a newer attempt',()=>{
  const old={...row('old',59),case_key_version:'v1'};const recent={...row('new',59,{created_at:'2030-01-01T01:00:00Z'}),case_key_version:null};
  expect(releasedStageAttempts([old,recent],{now})[0].id).toBe('new');
 });
 it('a historical completed link pins that attempt without dropping other stages',()=>{
  const result=releasedStageAttempts([row('old',59,{status:'completed'}),row('new',59,{created_at:'2030-01-01T01:00:00Z'}),row('b',60)],{now,pinnedAssignmentId:'old'});
  expect(result.map(r=>r.id).sort()).toEqual(['b','old']);
 });
 it('cannot pin a future or unrelated attempt',()=>{
  expect(releasedStageAttempts([row('future',59,{effective_date:'2031-01-01T00:00:00Z'})],{now,pinnedAssignmentId:'future'})).toEqual([]);
  expect(releasedStageAttempts([row('own',59)],{now,pinnedAssignmentId:'unrelated'})[0].id).toBe('own');
 });
 it('excludes classroom records for Test Rooms and another school',()=>{
  expect(releasedStageAttempts([row('formal',59,{is_sandbox:false}),row('other',60,{school_id:'b'}),row('own',61)],{now,sandboxOnly:true,schoolId:'a'}).map(r=>r.id)).toEqual(['own']);
 });
 it('fails closed for invalid dates/status, but allows released completed stages',()=>{
  expect(releasedStageAttempts([row('bad-date',59,{effective_date:'invalid'}),row('bad-status',60,{status:'locked'}),row('complete',61,{status:'completed'})],{now}).map(r=>r.id)).toEqual(['complete']);
 });
});
it('does not resurrect an older sandbox attempt when Test Rooms latest is unreleased',()=>{
 expect(releasedStageAttempts([row('old',59),row('future-retry',59,{created_at:'2030-01-01T02:00:00Z',effective_date:'2031-01-01T00:00:00Z'})],{now,sandboxOnly:true})).toEqual([]);
});
it('hides a scheduled classroom stage until its window opens, while sandbox keeps its existing exception',()=>{
 const futureWindow=row('scheduled',59,{is_sandbox:false,window_start:'2031-01-01T00:00:00Z'});
 expect(releasedStageAttempts([futureWindow],{now})).toEqual([]);
 expect(releasedStageAttempts([{...futureWindow,is_sandbox:true}],{now,sandboxOnly:true})[0].id).toBe('scheduled');
});
it('a completed link remains available if the old classroom window was moved',()=>{
 expect(releasedStageAttempts([row('completed',59,{status:'completed',is_sandbox:false,window_start:'2031-01-01T00:00:00Z',effective_date:'2031-01-01T00:00:00Z'})],{now,pinnedAssignmentId:'completed'})[0].id).toBe('completed');
});
