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
    let start=0, end=999, scoped='',sandbox=true, exact=false
    const sort:string[]=[]
    const query: Record<string, unknown> = {};
    ['eq', 'order', 'or', 'in', 'range', 'neq', 'is', 'limit'].forEach((name) => { query[name] = () => query; });
    query.range=(a:number,b:number)=>{start=a;end=b;return query}
    query.eq=(k:string,v:unknown)=>{if(k==='school_id')scoped=String(v);if(k==='is_sandbox')sandbox=Boolean(v);return query}
    query.order=(k:string,opt:{ ascending?: boolean })=>{sort.push(k+':'+opt?.ascending);return query}
    query.select = (cols?: string,opts?:{count?: string}) => {exact=opts?.count==='exact'; selected = cols ?? ''; return query; };
    query.maybeSingle = () => Promise.resolve({ data: null, error: null });
    query.insert = (rows: Record<string, unknown>[]) => { mocks.inserts.push(rows); mocks.inserted.push(...rows); return Promise.resolve({ error: null }); };
    query.then = (resolve: (value: unknown) => unknown) => {
      if(table==='student_room_assignments' && selected.includes('student:')){
        pages.push({start,end,scoped,sandbox,sort,exact})
        const part = rows.slice(start, Math.min(start + (fault === 'capped' ? 200 : 1000), end + 1))
        if (fault === 'capped' && start === 200) {
          return gate.then(() => resolve({ data:part, count:rows.length, error:null }))
        }
        if (fault === 'gap' && start === 500) part.pop()
        if(start && fault==='repeat')part[0]=rows[0]
        return Promise.resolve({data:part,count:exact?rows.length+(start&&fault==='shift'?1:0):null,
          error:start&&fault==='fail'?new Error('page interrupted'):null}).then(resolve)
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


const rows=Array.from({length:1020},(_,i)=>({id:'a-'+i,room:{id:1,room_number:'204'},room_id:1,student_id:'s-'+i,student:{id:'s-'+i,study_year:1,full_name:'Fixture '+i},created_at:recent,status:'assigned',window_start:recent,window_end:recent}))
const pages:unknown[]=[]
let gate = Promise.resolve()
let fault=''
beforeEach(()=>{pages.length=0;fault=''})
it('lists, pages and searches 1,020 assignments with deterministic ordering and scope on every request',async()=>{
  render(<MemoryRouter><AssignmentManager /></MemoryRouter>)
  await screen.findByText('Fixture 0',{}, {timeout:3500})
  expect(pages).toEqual([0,500,1000].map(start=>({start,end:start+499,scoped:'syn-school-a',sandbox:false,sort:['created_at:false','id:false'],exact:true})))
  expect(document.querySelectorAll('tbody tr')).toHaveLength(50)
  fireEvent.click(screen.getByRole('button',{name:'Next page'}))
  expect(screen.getByText('Fixture 50')).toBeVisible()
  fireEvent.change(screen.getByPlaceholderText(/Search by name/),{target:{value:'Fixture 1019'}})
  expect(screen.getByText('Fixture 1019')).toBeVisible()
  expect(screen.queryByText('Fixture 0')).toBeNull()
})
it.each(['repeat','fail','shift'])('withholds partial results if later pages %s',async mode=>{
  fault=mode
  render(<MemoryRouter><AssignmentManager /></MemoryRouter>)
  await waitFor(()=>expect(pages.length).toBeGreaterThan(1))
  expect(await screen.findByText(/page interrupted|incomplete or changed/)).toBeVisible()
  expect(screen.queryByText('Fixture 0')).toBeNull()
})

it('limits concurrent reads, preserves server page caps and withholds the list until every range arrives', async () => {
  fault = 'capped'
  let release!: () => void
  gate = new Promise<void>(resolve => { release = resolve })
  const offsets = () => pages.map(page => (page as {start:number}).start)
  render(<MemoryRouter><AssignmentManager /></MemoryRouter>)
  try {
    await waitFor(() => expect(offsets()).toEqual([0, 200, 400, 600]))
    expect(screen.queryByText('Fixture 0')).toBeNull()
  } finally {
    release()
  }
  expect(await screen.findByText('Fixture 0')).toBeVisible()
  expect(offsets()).toEqual([0, 200, 400, 600, 800, 1000])
  fireEvent.change(screen.getByPlaceholderText(/Search by name/), {target:{value:'Fixture 1019'}})
  expect(screen.getByText('Fixture 1019')).toBeVisible()
})

it('rejects a short middle range even if a later range succeeds', async () => {
  fault = 'gap'
  render(<MemoryRouter><AssignmentManager /></MemoryRouter>)
  expect(await screen.findByText(/incomplete or changed/)).toBeVisible()
  expect(screen.queryByText('Fixture 0')).toBeNull()
})
