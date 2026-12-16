import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Synthetic only. School A admin; rooms owned by A, shared with all ('{}'), Library Room 101 (shared, never
// offered by the ordinary picker since item 15), restricted to school B (NULL list = primary only) and listed for B only.
const recent = new Date().toISOString();
const orders = { labs: [{ name: 'CBC', type: 'lab' }] };
const mocks = vi.hoisted(() => ({
  auth: {
    user: { id: 'syn-admin-a' },
    profile: { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' } as Record<string, unknown>,
    activeSchoolId: null as string | null,
    setActiveSchoolId: () => undefined,
  },
  inserts: [] as Array<Record<string, unknown>[]>,
  inserted: [] as Array<Record<string, unknown>>,
  profiles: [] as Array<Record<string, unknown>>,
  rooms: [] as Array<Record<string, unknown>>,
}));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('../lib/supabase', () => ({ supabase: {
  // Item 15 eligibility list: the server rule is not deployed here (function missing) -> client mirror only.
  // MAR lookups answer "confirmed: no MAR" (a PGRST202 there is a lookup failure, not "no MAR"); other RPCs are absent.
  rpc: (name: string) => Promise.resolve(
    name === 'get_mar_published_case_version' ? { data: {}, error: null }
      : name === 'get_manual_mar_packet' ? { data: null, error: null }
        : { data: null, error: { code: 'PGRST202', message: 'function missing' } },
  ),
  functions: { invoke: vi.fn() },
  from: (table: string) => {
    let selected = '';
    let action = ''; let values: Record<string, unknown> = {};
    const filters:Record<string,unknown>={}
    let start=0, end=999, scoped='',sandbox=true, exact=false
    const sort:string[]=[]
    const query: Record<string, unknown> = {};
    ['eq', 'order', 'or', 'in', 'range', 'neq', 'is', 'limit'].forEach((name) => { query[name] = () => query; });
    query.range=(a:number,b:number)=>{start=a;end=b;return query}
    query.eq=(k:string,v:unknown)=>{filters[k]=v;if(k==='school_id')scoped=String(v);if(k==='is_sandbox')sandbox=Boolean(v);return query}
    query.order=(k:string,opt:{ ascending?: boolean })=>{sort.push(k+':'+opt?.ascending);return query}
    query.select = (cols?: string,opts?:{count?: string}) => {exact=opts?.count==='exact'; selected = cols ?? ''; return query; };
    query.update=(v:Record<string, unknown>)=>{action='update';values=v;return query}
    query.delete=()=>{action='delete';return query}
    query.is=(key:string,v:unknown)=>{filters[key]=v;return query}
    query.gt=(key:string,v:unknown)=>{filters['gt_'+key]=v;return query}
    query.maybeSingle=()=>query
    query.single=()=>query
    query.insert = (rows: Record<string, unknown>[]) => { mocks.inserts.push(rows); mocks.inserted.push(...rows); return Promise.resolve({ error: null }); };
    query.then = (resolve: (value: unknown) => unknown) => {
      if(action){
        writes.push({action,values,filters,selected})
        const result={data:refuse?null:{...rows[0],...values,...patchReply},error:null}
        return Promise.resolve(defer?.()).then(()=>result).then(resolve)
      }
      if(table==='student_room_assignments' && selected.includes('student:')){
        pages.push({start,end,scoped,sandbox,sort,exact})
        const part=rows.filter(r=>!scoped||r.school_id===scoped)

        return Promise.resolve({data:part,count:exact?part.length:null,
          error:null}).then(resolve)
      }
      let data: unknown = [];
      if (table === 'profiles') data = mocks.profiles;
      if (table === 'rooms') data = mocks.rooms;
      if (table === 'student_room_assignments') data = selected === 'id, case_key_version' ? mocks.inserted.map((row) => ({ id: row.id, case_key_version:row.case_key_version ?? null })) : [];
      return Promise.resolve({ data, count:Array.isArray(data)?data.length:0, error: null }).then(resolve);
    };
    return query;
  },
} }));
import AssignmentManager from './AssignmentManager';

const room = (id: number, room_number: string, school_id: string, available_school_ids: string[] | null) =>
  ({ id, room_number, school_id, available_school_ids, is_active: true, patient_id: `chart-${id}`, orders_config: orders, learner_program: 'medical', difficulty_level: 'beginner' });

beforeEach(() => {
  window.localStorage.clear();
  mocks.inserts = [];
  mocks.inserted = [];
  mocks.auth.profile = { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' };
  mocks.auth.activeSchoolId = null;
  // The live query is school-scoped; school B's learner is included here to prove the client guard.
  mocks.profiles = [
    { id: 'syn-student-a', full_name: 'Synthetic Student A', role: 'student', school_id: 'syn-school-a', study_year: 1, created_at: recent },
    { id: 'syn-student-b', full_name: 'Synthetic Student B', role: 'student', school_id: 'syn-school-b', study_year: 1, created_at: recent },
  ];
  mocks.rooms = [
    room(1, 'SYN-OWN-A', 'syn-school-a', null),
    room(2, 'SYN-SHARED-ALL', 'syn-school-c', []),
    room(3, '101', 'syn-school-c', []),
    room(4, 'SYN-RESTRICTED-B', 'syn-school-b', null),
    room(5, 'SYN-LISTED-B', 'syn-school-c', ['syn-school-b']),
  ];
});



import {cleanup,act} from '@testing-library/react'
import {afterEach} from 'vitest'
const rows: Record<string,unknown>[] = [];
const writes: { action:string; values:Record<string,unknown>; filters:Record<string,unknown>; selected:string }[] = [];
const pages: unknown[] = [];
let patchReply:Record<string,unknown>={},refuse=false,defer:(()=>Promise<void>)|undefined
const first={id:'case-b',room:{id:1,room_number:'L&D 04 B'},room_id:1,student_id:'s-a',student:{id:'s-a',study_year:1,full_name:'Student A'},created_at:recent,school_id:'syn-school-a',status:'assigned',window_start:'2032-01-22T16:00:00.000Z',window_end:'2032-01-22T18:00:00.000Z',effective_date:'2032-01-22T16:47:38.001Z',is_sandbox:false}
const second={...first,id:'case-c',room:{id:2,room_number:'L&D 04 C'},room_id:2,student_id:'s-b',student:{id:'s-b',study_year:1,full_name:'Student B'},school_id:'syn-school-b'}
beforeEach(()=>{
 cleanup()
 writes.length=0;patchReply={};refuse=false;defer=undefined
 rows.splice(0,rows.length,{...first},{...second})
 vi.stubGlobal('alert',vi.fn())
 vi.stubGlobal('confirm',vi.fn(()=>true))
})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals()})
const page=()=> <MemoryRouter><AssignmentManager /></MemoryRouter>
const open=async(superuser=false)=>{
 if(superuser){mocks.auth.profile.role='super_admin';mocks.auth.activeSchoolId='syn-school-a'}
 const ui=render(page())
 await screen.findByText('Student A')
 return ui
}
const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}))
const change=()=>{
 const inputs=document.querySelectorAll('input[type="datetime-local"]')
 expect(inputs.length).toBeGreaterThanOrEqual(2)
 fireEvent.change(inputs[1],{target:{value:'2032-01-22T22:30'}})
}
const commit=async()=>{await act(async()=>{click('Save Changes')})}
it('opening and saving unchanged must preserve the scheduled release including milliseconds',async()=>{
 await open();click('Edit')
 vi.spyOn(Math,'random').mockReturnValue(0.01)
 await commit()
 expect(writes).toHaveLength(0)
 expect(screen.queryByText('Edit Assignment')).toBeNull()
})
it('closes school A edit on switch and never restores it after switching back',async()=>{
 const u=await open(true);click('Edit');change()
 mocks.auth.activeSchoolId='syn-school-b';u.rerender(page())
 await screen.findByText('Student B')
 expect(screen.queryByText('Edit Assignment')).toBeNull()
 mocks.auth.activeSchoolId='syn-school-a';u.rerender(page())
 await screen.findByText('Student A')
 expect(screen.queryByText('Edit Assignment')).toBeNull()
 expect(writes).toHaveLength(0)
})
it.each(['completed','bedside','in_progress',null])('withholds update and removal for %s even with inconsistent future date',async status=>{
 rows[0].status=status
 await open()
 for(const name of ['Edit','Delete'])expect(screen.queryByRole('button',{name})).toBeNull()
})
it.each(['update','delete'])('guards %s against a changed school, attempt or start',async kind=>{
 await open()
 if(kind==='delete'){await act(async()=>{click('Delete')})}
 else{click('Edit');change();await commit()}
 expect(writes).toHaveLength(1)
 expect(writes[0].action).toBe(kind)
 expect(writes[0].filters).toMatchObject({id:first.id,school_id:first.school_id,status:'assigned',effective_date:first.effective_date,is_sandbox:false})
 expect(writes[0].selected).toContain('id')
 if(kind==='update')expect(writes[0].values.effective_date).toBe(first.effective_date)
})
it('does not silently confirm an edit that returned zero rows',async()=>{
 refuse=true;await open();click('Edit');change();await commit()
 expect(writes).toHaveLength(1)
 expect(screen.getByText('Edit Assignment')).toBeVisible()
 expect(await screen.findByRole('alert')).toHaveTextContent(/not confirmed|changed|reload/i)
})
it('blocks double save and ignores late success from another school',async()=>{
 let done!:()=>void;const slow=new Promise<void>(r=>done=r);defer=()=>slow
 const u=await open(true);click('Edit');change()
 await commit();await commit()
 await waitFor(()=>expect(writes).toHaveLength(1))
 mocks.auth.activeSchoolId='syn-school-b';u.rerender(page());await screen.findByText('Student B')
 click('Edit')
 await act(async()=>done())
 expect(screen.getByText('Edit Assignment')).toBeVisible()
 expect(screen.getByText('Student B')).toBeVisible()
})

it.each([
 ['grade',0],['nurse_feedback',{}],['communication_score',0],['mdm_score',2],
 ['case_started_at',recent],['completed_at',recent],['student_progress_note','existing note'],
 ['feedback','saved'],['feedback_generated_at',recent],['is_sandbox',true],['effective_date',recent],
] as const)('never changes a protected attempt with %s despite stale assigned status',async(key,value)=>{
 rows[0][key]=value;await open()
 for(const name of ['Edit','Delete'])expect(screen.queryByRole('button',{name})).toBeNull()
 expect(writes).toHaveLength(0)
})
it.each(['id','school_id','student_id','room_id','window_end','window_start','effective_date'])('does not accept a mismatched returned %s',async key=>{
 patchReply[key]='unrelated';await open();click('Edit');change();await commit()
 expect(writes).toHaveLength(1)
 expect(screen.getByText('Edit Assignment')).toBeVisible()
 expect(screen.getByRole('alert')).toHaveTextContent(/not confirmed/i)
})
it('constrains the write to untouched school, case, timing and grading fields',async()=>{
 rows[0].updated_at=recent;await open();click('Edit');change();await commit()
 expect(writes).toHaveLength(1)
 expect(writes[0].filters).toMatchObject({student_id:first.student_id,room_id:first.room_id,updated_at:recent,window_start:first.window_start,window_end:first.window_end,grade:null,case_started_at:null,completed_at:null,nurse_feedback:null,mdm_score:null,communication_score:null,student_progress_note:null,feedback:null,feedback_generated_at:null})
 expect(Object.keys(writes[0].values).sort()).toEqual(['effective_date','updated_at','window_end','window_start'])
})
it('does not retry an uncertain deletion or report it as confirmed',async()=>{
 refuse=true;await open()
 await act(async()=>{click('Delete')})
 expect(writes).toHaveLength(1)
 expect(screen.getByRole('alert')).toHaveTextContent(/not confirmed/i)
 expect(screen.getByRole('button',{name:'Reload assignments'})).toBeVisible()
})
it('does not reinterpret a case release outside an edited window',async()=>{
 await open();click('Edit')
 const controls=document.querySelectorAll('input[type="datetime-local"]')
 fireEvent.change(controls[1],{target:{value:'2032-01-22T00:10'}})
 await commit()
 expect(screen.getByRole('alert')).toHaveTextContent(/within a window/)
 expect(writes).toHaveLength(0)
})
it('makes only an intentional, in-window release change',async()=>{
 await open();click('Edit')
 const field=screen.getByLabelText('Scheduled release') as HTMLInputElement
 const shift=new Date(Date.parse(first.effective_date)+60000)
 const text=new Date(shift.getTime()-shift.getTimezoneOffset()*60000).toISOString().slice(0,16)
 fireEvent.change(field,{target:{value:text}});await commit()
 expect(writes).toHaveLength(1)
 expect(writes[0].values.effective_date).toEqual('2032-01-22T16:48:00.000Z')
 expect(writes[0].values.window_start).toEqual(first.window_start)
 expect(writes[0].values.window_end).toEqual(first.window_end)
})
it('cannot save a case which started while the edit form was open',async()=>{
 await open();click('Edit');change()
 const clock=vi.spyOn(Date,'now').mockReturnValue(Date.parse(first.effective_date)+1)
 try {await commit();expect(writes).toHaveLength(0);expect(screen.getByRole('alert')).toBeVisible()}finally{clock.mockRestore()}
})
it('shows a lost-response warning after 20 seconds without sending a duplicate update',async()=>{
 const pending=new Promise<void>(()=>{});defer=()=>pending
 await open();click('Edit');change()
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
 try{
   await commit()
   await act(async()=>{await vi.advanceTimersByTimeAsync(20001)})
   expect(writes).toHaveLength(1)
   expect(screen.getByRole('alert')).toHaveTextContent(/not confirmed/i)
 }finally{vi.useRealTimers()}
})
