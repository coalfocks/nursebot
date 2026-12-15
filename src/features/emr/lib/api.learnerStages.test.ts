import { beforeEach, expect, it, vi } from 'vitest';
const { query, result }=vi.hoisted(()=>({query:{select:vi.fn(),eq:vi.fn(),in:vi.fn(),order:vi.fn(),then:vi.fn()},result:{data:[] as unknown[],error:null as unknown}}));
vi.mock('../../../lib/supabase',()=>({supabase:{from:()=>query}}));
import {emrApi} from './api';
const row=(id:string,room:number,over:Record<string,unknown>={})=>({id,room_id:room,student_id:'own',school_id:'school',status:'in_progress',created_at:'2030-01-01T00:00:00Z',effective_date:null,is_sandbox:true,case_key_version:'version',room:{id:room,room_number:`L&D 05 ${room===59?'A':'B'}`,patient:{id:'shared-patient',first_name:'Synthetic',last_name:'Stage',mrn:'QA',date_of_birth:'2000-01-01',gender:'Female',allergies:[],room_id:61}},...over});
beforeEach(()=>{
 vi.clearAllMocks();result.data=[];result.error=null;
 query.then.mockImplementation((resolve: (value: unknown)=>unknown) => Promise.resolve(result).then(resolve));
 query.select.mockReturnValue(query);query.eq.mockReturnValue(query);query.in.mockImplementation((field: string, ids: number[]) => field === 'id' ? Promise.resolve({data:Array.isArray(result.data) ? result.data.map((value)=>{const row=value as {room?: {id:number}};return row.room;}).filter(room=>room && ids.includes(room.id)) : null,error:result.error}) : query);query.order.mockImplementation(async()=>result);
});
it('keeps each forward-linked stage and exact attempt, not patients.room_id or patient deduplication',async()=>{
 result.data=[row('a',59),row('b',60)];const patients=await emrApi.listPatientsForStudent('own');
 expect(patients.map(p=>[p.roomId,p.assignmentId])).toEqual([[59,'a'],[60,'b']]);
 expect(query.eq).toHaveBeenCalledWith('student_id','own');
 expect(query.in).toHaveBeenCalledWith('id',[60,59]);
});
it('matches sandbox latest, even if completed and not MAR-versioned',async()=>{
 result.data=[row('old',60),row('new',60,{status:'completed',created_at:'2030-01-02T00:00:00Z',case_key_version:null})];
 const resultRows=await emrApi.listPatientsForStudent('own',{sandboxOnly:true});expect(resultRows[0].assignmentId).toBe('new');
});
it('retains explicitly pinned completed history',async()=>{
 result.data=[row('old',60,{status:'completed'}),row('new',60,{created_at:'2030-01-02T00:00:00Z'})];
 expect((await emrApi.listPatientsForStudent('own',{pinnedAssignmentId:'old'}))[0].assignmentId).toBe('old');
});
it('hides future, foreign-owner, wrong-school and unreadable forward-room rows',async()=>{
 result.data=[row('future',59,{effective_date:'2099-01-01T00:00:00Z'}),row('other',59,{student_id:'other'}),row('other-school',59,{school_id:'other'}),row('bad-room',60,{room:null})];
 expect(await emrApi.listPatientsForStudent('own',{schoolId:'school'})).toEqual([]);
});
it.each([null,{bad:'shape'}])('null/malformed data is unavailable, not confirmed empty',async data=>{
 result.data=data as never;await expect(emrApi.listPatientsForStudent('own')).rejects.toThrow();
});
it('a list error is unavailable',async()=>{result.error={message:'unavailable'};await expect(emrApi.listPatientsForStudent('own')).rejects.toThrow();});
