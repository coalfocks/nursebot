import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { act, within, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    let ids:string[]=[];let id=''
    let selected = '';
    let start=0, end=999, scoped='',sandbox=true, exact=false
    const sort:string[]=[]
    const query: Record<string, unknown> = {};
    ['eq', 'order', 'or', 'in', 'range', 'neq', 'is', 'limit'].forEach((name) => { query[name] = () => query; });
    query.in=(k:string,v:string[])=>{if(k==='assignment_id')ids=v;return query}
    query.range=(a:number,b:number)=>{start=a;end=b;return query}
    query.eq=(k:string,v:unknown)=>{if(k==='assignment_id'||k==='id')id=String(v);if(k==='school_id')scoped=String(v);if(k==='is_sandbox')sandbox=Boolean(v);return query}
    query.order=(k:string,opt:{ ascending?: boolean })=>{sort.push(k+':'+opt?.ascending);return query}
    query.select = (cols?: string,opts?:{count?: string}) => {exact=opts?.count==='exact'; selected = cols ?? ''; return query; };
    query.maybeSingle = () => Promise.resolve({
      data: table==='student_room_assignments' ? rows.find(row=>row.id===id && row.school_id===scoped) ?? null : null,
      error: null,
    });
    query.insert = (rows: Record<string, unknown>[]) => { mocks.inserts.push(rows); mocks.inserted.push(...rows); return Promise.resolve({ error: null }); };
    query.then = (resolve: (value: unknown) => unknown) => {
      if(table==='student_room_assignments' && selected.includes('student:')){
        pages.push({start,end,scoped,sandbox,sort,exact})
        const part=rows.slice(start,Math.min(start+1000,end+1))

        return Promise.resolve({data:part,count:exact?rows.length:null,
          error:null}).then(resolve)
      }
      if(table==='chat_messages'){
        const detail=selected==='*'
        if(!detail) checks.push(ids)
        else detailReads.push({id,start,end,sort})
        const found=messages.filter(m=>detail?m.assignment_id===id:ids.includes(m.assignment_id))
        const error=detail && fault==='lost'&&start?new Error('lost final page'):null
        const data=found.slice(start,Math.min(start+cap,end+1))
        const response={data:detail?data:data.map(m=>({assignment_id:m.assignment_id})),error,count:exact?found.length:null}
        if((detail&&fault==='delay'&&id==='a-0')||(!detail&&fault==='hold'&&ids.includes('a-0')))
          return new Promise(r=>{resume=()=>r(response)}).then(resolve)
        return Promise.resolve(response).then(resolve)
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



const rows=Array.from({length:4001},(_,i)=>({id:'a-'+i,school_id:'syn-school-a',room:{id:1,room_number:'204'},room_id:1,student_id:'s-'+i,student:{id:'s-'+i,study_year:1,full_name:'Fixture '+i},created_at:recent,is_sandbox:false,status:'completed',window_start:recent,window_end:recent}))
const pages:unknown[]=[]
const checks:string[][]=[]
const detailReads:unknown[]=[]
const messages=[...Array.from({length:1001},()=>'a-0'),'a-49','a-50','a-4000'].map((assignment_id,i)=>({assignment_id,id:'m-'+i,role:i===1003?'assistant':'student',content:'Saved message '+i,created_at:recent}))
let cap=1000, fault='',resume:(()=>void)|undefined
beforeEach(()=>{cap=1000;fault='';resume=undefined;pages.length=0;checks.length=0;detailReads.length=0})
const start=async(path='/admin/assignments')=>{
  const view=render(<MemoryRouter initialEntries={[path]}><AssignmentManager /></MemoryRouter>)
  await screen.findByText('Fixture 0',{}, {timeout:3500})
  return view
}
const row=(i:number)=>within(screen.getByText('Fixture '+i).closest('tr')!)
const chat=(i:number)=>fireEvent.click(row(i).getByRole('button',{name:'View Chat'}))
const missing=/No persisted chat evidence/
const settled=()=>waitFor(()=>expect(screen.queryAllByText(/Checking chat evidence/)).toHaveLength(0))
it('finds and opens record 4001 from nine scoped reads and limits message checks to displayed assignments',async()=>{
  await start()
  expect(pages).toEqual(Array.from({length:9},(_,i)=>({start:500*i,end:500*i+499,scoped:'syn-school-a',sandbox:false,sort:['created_at:false','id:false'],exact:true})))
  fireEvent.change(screen.getByPlaceholderText(/Search by name/),{target:{value:'Fixture 4000'}})
  await settled()
  expect(row(4000).queryByText(missing)).toBeNull()
  chat(4000)
  expect(await screen.findByText('Saved message 1003')).toBeVisible()
  expect(screen.getByText('Nurse Althea')).toBeVisible()
  expect(checks.every(ids=>ids.length<=50)).toBe(true)
  expect(checks.at(-1)).toEqual(['a-4000'])
})
it('a long thread cannot hide chat for the 50th assignment',async()=>{
  cap=35
  await start()
  await settled()
  expect(row(1).getByText(missing)).toBeVisible()
  expect(row(49).queryByText(missing)).toBeNull()
  expect(row(49).queryByText(/unavailable/)).toBeNull()
  expect(checks.length).toBeLessThanOrEqual(3)
})
it('page change while first page chat check pending checks only the new visible rows',async()=>{
  fault='hold'
  await start()
  await waitFor(()=>expect(resume).toBeDefined())
  fireEvent.click(screen.getByRole('button',{name:'Next page'}))
  await waitFor(()=>expect(row(51).getByText(missing)).toBeVisible())
  await act(async()=>resume!())
  expect(row(50).queryByText(missing)).toBeNull()
  expect(row(51).getByText(missing)).toBeVisible()
})
it('loads every event in a transcript in deterministic order across response cap',async()=>{
  await start()
  chat(0)
  expect(await screen.findByText('Saved message 1000',{}, {timeout:3500})).toBeVisible()
  expect(screen.getAllByText(/^Saved message /)).toHaveLength(1001)
  expect(detailReads).toEqual([0,500,1000].map(start=>({id:'a-0',start,end:start+499,sort:['created_at:true','id:true']})))
})
it('withholds a partial transcript after a later page failed',async()=>{
  fault='lost'
  await start()
  chat(0)
  expect(await screen.findByText(/lost final page/)).toBeVisible()
  expect(screen.queryByText('Saved message 0')).toBeNull()
  expect(screen.queryByText(/No chat events were persisted/)).toBeNull()
})
it('closing a pending chat and opening another cannot show the old transcript',async()=>{
  fault='delay'
  await start()
  chat(0)
  await waitFor(()=>expect(resume).toBeDefined())
  const close=screen.queryByRole('button',{name:'Close'})
  if(close)fireEvent.click(close)
  chat(49)
  expect(await screen.findByText('Saved message 1001')).toBeVisible()
  await act(async()=>resume!())
  expect(screen.queryByText('Saved message 0')).toBeNull()
  expect(screen.getByText('Saved message 1001')).toBeVisible()
})
it('opens saved feedback for the exact last assignment via analytics',async()=>{
  await start('/admin/assignments?attempt=a-4000&panel=feedback')
  expect(await screen.findByRole('dialog',{name:'Review feedback'})).toBeVisible()
  expect(screen.queryByText(/linked attempt is not available/i)).toBeNull()
})
