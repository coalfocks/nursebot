import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import AdminStudents from './AdminStudents';

const fixture = vi.hoisted(() => ({
  school: { id: 'qa-school', name: 'QA School', enabled_programs: ['medical'] },
  user:'staff', role:'super_admin', schoolId:'qa-school',
  from: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('../lib/supabase', () => ({
  supabase: { from: fixture.from, functions: { invoke: fixture.invoke } },
}));
vi.mock('../stores/authStore', () => ({
  useAuthStore: () => ({ user:{id:fixture.user},profile: {id:'staff', role: fixture.role,school_id:fixture.schoolId }, activeSchoolId: fixture.school.id }),
}));
vi.mock('../hooks/useSchools', () => ({
  useSchools: () => ({ schools: [fixture.school], loading: false }),
  getSchoolDisplayName: (school: { name: string }) => school.name,
}));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));

it('refreshes the scoped student list without erasing upload progress or results', async () => {
  let created: Array<Record<string, string | number>> = [];
  const profileScope = vi.fn();
  fixture.from.mockImplementation((table: string) => {
    const read = {
      select: () => read,
      order: () => read,
      range: () => read,
      eq: (...args: unknown[]) => {
        if (table === 'profiles') profileScope(...args);
        return read;
      },
      in: () => read, abortSignal:()=>read,
      then: (resolve: (result: unknown) => void) => resolve({ data: table==='profiles' ? [...created] : [], count:table==='profiles' ? created.length : 0, error: null }),
    };
    return read;
  });
  fixture.invoke.mockImplementation(async (_name, { body }) => {
    if (fixture.invoke.mock.calls.length === 2) {
      return { data: null, error: { message: 'Connection interrupted' } };
    }
    const results = body.users.map(({ name, email, specialty }: { name: string; email: string; specialty: string }) => {
      created = [...created, {
        id: email, full_name: name, role: 'student', study_year: 1,
        specialization_interest: specialty, school_id: body.schoolId,
      }];
      return { email, success: true };
    });
    return {
      data: {
        schoolId:body.schoolId, learnerProgram:body.learnerProgram, message: `Created ${results.length} users.`, results,
        summary: { total: results.length, success: results.length, skipped: 0, failed: 0 },
      },
      error: null,
    };
  });
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  try {
    const user = userEvent.setup();
    render(<MemoryRouter><AdminStudents /></MemoryRouter>);
    await screen.findByText(/no users match the current filters/i);
    await user.click(screen.getByRole('button', { name: 'Bulk Upload Users' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Bulk Upload Users' }));
    const csv = ['school,name,email,password,specialty,learner_program'];
    for (let row = 1; row <= 26; row += 1) {
      csv.push(`QA School,QA Learner ${row},learner${row}@example.test,SyntheticOnly,OBGYN,medical`);
    }
    await user.upload(dialog.getByLabelText('Select student file'), new File([csv.join('\n')], 'learners.csv'));
    await user.click(dialog.getByRole('button', { name: 'Upload and Create Users' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('25 of 26 rows confirmed');
    expect(reload).not.toHaveBeenCalled();
    expect(await screen.findByText('QA Learner 25')).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Resume upload' }));
    expect(await dialog.findByText('Created 26 users. 0 skipped. 0 failed.')).toBeVisible();
    expect(await screen.findByText('QA Learner 26')).toBeVisible();
    expect(reload).not.toHaveBeenCalled();
    expect(profileScope.mock.calls).toEqual(Array.from({ length: 3 }, () => ['school_id', fixture.school.id]));
    expect(fixture.invoke.mock.calls.map(([, { body }]) => body.users.length)).toEqual([25, 1, 1]);
  } finally {
    reload.mockRestore();
  }
});

function mockRoster(n: number, issue='', cap=49) {
  fixture.from.mockReset();
  const profiles = Array.from({length:n}, (_,i)=>({
    id:'p'+i, school_id:'qa-school', role:'student', study_year:1,
    full_name:'Sample '+String(i).padStart(4,'0'), specialization_interest:i===n-1?'OB/GYN':'Pediatrics',
  }));
  if(issue==='wrong school') profiles[n-1].school_id='other';
  if(issue==='wrong role') profiles[n-1].role='super_admin';
  if(issue==='duplicate') profiles[n-1].id='p0';
  const assignments = ['assigned','bedside','completed','cancelled'].map((status,i)=>({
    id:'a'+i, school_id:'qa-school',is_sandbox:false, student_id:'p0',status,
  }));
  if(issue==='sandbox') assignments[0].is_sandbox=true;
  if(issue==='assignment scope') assignments[0].school_id='other';
  const log: Array<[string,number]>=[];
  fixture.from.mockImplementation((table:string)=>{
    const base = table==='profiles' ? profiles : assignments;
    let start = 0;
    const query = {
      select:()=>query,eq:()=>query,in:()=>query,order:()=>query,abortSignal:()=>query,
      range:(from:number)=>{start=from;return query;},
      then:(resolve:(value:unknown)=>void)=>{
        log.push([table,start]);
        const count=issue==='stale count'&&table==='profiles'&&start>0 ? n-1 : base.length;
        const data=issue==='missing page'&&start>0?[]:base.slice(start,start+cap);
        resolve({data,count,error:null});
      },
    };
    return query;
  });
  return log;
}
it('loads all 1,001 roster rows even when the server caps a page at 49 and searches across all pages',async()=>{
  const log=mockRoster(1001);
  render(<MemoryRouter><AdminStudents/></MemoryRouter>);
  await screen.findByText('Sample 0000');
  expect(log.filter(([table])=>table==='profiles')).toHaveLength(21);
  expect(screen.getByText(/Students: 1001/)).toBeInTheDocument();
  expect(screen.queryByText('Sample 1000')).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'obgyn'}});
  expect(screen.getByText('Sample 1000')).toBeInTheDocument();
  expect(screen.queryByText('Sample 0000')).toBeNull();
});
it('omits cancelled assignments and includes bedside in active attempts',async()=>{
  mockRoster(3,'',2);
  render(<MemoryRouter><AdminStudents/></MemoryRouter>);
  await screen.findByText('Sample 0000');
  expect(screen.getByText('Active Assignments').nextElementSibling).toHaveTextContent(/^2$/);
  expect(screen.getByText('Completed Assignments').nextElementSibling).toHaveTextContent(/^1$/);
});
it.each(['wrong school','wrong role','duplicate','missing page','stale count','sandbox','assignment scope'])('blocks partial roster totals on %s and offers retry',async issue=>{
  mockRoster(6,issue,3);
  render(<MemoryRouter><AdminStudents/></MemoryRouter>);
  await screen.findByText(/Retry roster|Sample 0000/);
  expect(screen.queryByText('Sample 0000')).toBeNull();
  mockRoster(1);
  fireEvent.click(screen.getByRole('button',{name:'Retry roster'}));
  expect(await screen.findByText('Sample 0000')).toBeVisible();
});
it.each(['wrong account','missing school'])('does not start a roster read for %s', async issue=>{
  mockRoster(2);
  if (issue==='wrong account') fixture.user='other';
  else {fixture.role='school_admin';fixture.schoolId='';}
  try{
    render(<MemoryRouter><AdminStudents/></MemoryRouter>);
    expect(fixture.from).not.toHaveBeenCalled();
  }finally{fixture.user='staff';fixture.role='super_admin';fixture.schoolId='qa-school';}
});

it('filters the entire roster by a canonical specialty and clears it again',async()=>{
  mockRoster(101);
  render(<MemoryRouter><AdminStudents/></MemoryRouter>);
  await screen.findByText('Sample 0000');
  const interest=screen.getByRole('combobox',{name:'Specialty interest'});
  fireEvent.click(screen.getByRole('button',{name:'Next'}));
  expect(screen.getByText('Sample 0050')).toBeVisible();
  fireEvent.change(interest,{target:{value:'OB/GYN'}});
  expect(screen.getByText('Sample 0100')).toBeVisible();
  expect(screen.getByText('1–1 of 1')).toBeVisible();
  fireEvent.change(interest,{target:{value:'all'}});
  expect(screen.getByText('Sample 0000')).toBeVisible();
});

it('imports a school admin workbook through the real handler and filters the refreshed paginated roster', async () => {
  const { createBulkUserHandler } = await import('../../supabase/functions/bulk-create-users/handler');
  const { buildStudentWorkbook } = await import('../lib/studentBulkWorkbook');
  const { Workbook } = await import('exceljs');
  const roster: Array<Record<string, string | number>> = [];
  const handler = createBulkUserHandler({
    resolveActor: async () => ({ role: 'school_admin', school_id: fixture.school.id }),
    loadSchools: async id => id === fixture.school.id ? [fixture.school] : [],
    create: async ({ name, email, specialty }, school, program) => {
      const id = 'synthetic-' + roster.length;
      roster.push({
        id, school_id: school.id, full_name: name, email, learner_program: program,
        role: 'student', specialization_interest: specialty, study_year: 1,
      });
      return { success: true, userId: id };
    },
  });
  fixture.from.mockReset().mockImplementation((table: string) => {
    if (!['profiles','student_room_assignments'].includes(table)) throw new Error('Unexpected table ' + table);
    const rows = table === 'profiles' ? roster : [];
    let start = 0;
    const page = {
      select: () => page, eq: () => page, in: () => page, order: () => page, abortSignal: () => page,
      range: (offset: number) => { start = offset; return page; },
      then: (resolve: (value: unknown) => void) =>
        resolve({ data: rows.slice(start, start + 2), count: rows.length, error: null }),
    };
    return page;
  });
  fixture.invoke.mockReset().mockImplementation(async (_name, { body }) => {
    const response = await handler(new Request('https://example.test/local', {
      method: 'POST', headers: { Authorization: 'Bearer synthetic' }, body: JSON.stringify(body),
    }));
    return { data: await response.json(), error: null };
  });
  fixture.role = 'school_admin';
  try {
    const user = userEvent.setup();
    render(<MemoryRouter><AdminStudents /></MemoryRouter>);
    await screen.findByText(/no users match the current filters/i);
    await user.click(screen.getByRole('button', { name: 'Bulk Upload Users' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Bulk Upload Users' }));
    const blob = await buildStudentWorkbook(fixture.school.name, 'medical', fixture.school.id);
    const book = new Workbook();
    await book.xlsx.load(await blob.arrayBuffer());
    const sheet = book.getWorksheet('Students')!;
    ['Obgyn', 'OB/GYN', 'Emergency Medicine', 'IM', 'Peds'].forEach((specialty, i) => {
      const row = i + 2;
      sheet.getCell('B' + row).value = 'Synthetic Student ' + (i + 1);
      sheet.getCell('C' + row).value = 'learner' + row + '@example.test';
      sheet.getCell('D' + row).value = 'ExampleOnly';
      sheet.getCell('E' + row).value = specialty;
    });
    const file = new File([await book.xlsx.writeBuffer()], 'students.xlsx');
    await user.upload(dialog.getByLabelText('Select student file'), file);
    expect(await dialog.findByText('5 students ready', {}, { timeout: 3000 })).toBeVisible();
    expect(dialog.getByText('OB/GYN · 2')).toBeVisible();
    expect(dialog.queryByText(/ExampleOnly/)).toBeNull();
    expect(fixture.invoke).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Upload and Create Users' }));
    expect(await dialog.findByText(/Created 5 .*0 skipped.*0 failed/i)).toBeVisible();
    expect(fixture.invoke).toHaveBeenCalledOnce();
    expect(roster.map(r => r.specialization_interest)).toEqual([
      'OB/GYN', 'OB/GYN', 'Emergency Medicine', 'Internal Medicine', 'Pediatrics',
    ]);
    expect(roster.every(r => r.school_id === 'qa-school' && r.learner_program === 'medical')).toBe(true);
    expect(await screen.findByText('Synthetic Student 5')).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Close upload' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Specialty interest' }), 'OB/GYN');
    expect(screen.getByText('Synthetic Student 1')).toBeVisible();
    expect(screen.getByText('Synthetic Student 2')).toBeVisible();
    expect(screen.queryByText('Synthetic Student 5')).toBeNull();
    expect(screen.getByText('1–2 of 2')).toBeVisible();
  } finally {
    fixture.role = 'super_admin';
  }
}, 10000);

it('refreshes the roster when the entire upload saved but its receipt was lost and every retry row is skipped', async () => {
  mockRoster(0);
  const user = userEvent.setup();
  render(<MemoryRouter><AdminStudents /></MemoryRouter>);
  await screen.findByText(/no users match the current filters/i);
  await user.click(screen.getByRole('button', { name: 'Bulk Upload Users' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Bulk Upload Users' }));
  const email = 'sample@example.test';
  const csv = ['name,email,password,specialty', `Sample 0000,${email},SyntheticOnly,obgyn`];
  await user.upload(dialog.getByLabelText('Select student file'), new File([csv.join('\n')], 'students.csv'));
  const upload = dialog.getByRole('button', { name: 'Upload and Create Users' });
  fixture.invoke.mockReset().mockImplementationOnce(async () => {
    mockRoster(1);
    return { data: null, error: { message: 'Connection interrupted' } };
  }).mockResolvedValueOnce({
    error: null,
    data: {
      schoolId: fixture.school.id, learnerProgram: 'medical', message: '0 created, 1 skipped.',
      results: [{ email, success: true, skipped: true }],
      summary: { total: 1, success: 0, skipped: 1, failed: 0 },
    },
  });
  await user.click(upload);
  expect(await dialog.findByRole('alert')).toHaveTextContent('Connection interrupted');
  await user.click(upload);
  expect(await dialog.findByText('0 created, 1 skipped.')).toBeVisible();
  expect(await screen.findByText('Sample 0000')).toBeVisible();
  expect(fixture.invoke).toHaveBeenCalledTimes(2);
});

it.each(['complete', 'failed', 'pending'])('applies the one-minute deadline only to a pending roster (%s)', async state => {
  vi.useFakeTimers();
  try {
    if (state === 'pending') {
      fixture.from.mockImplementation(() => {
        const read = {
          select: () => read, order: () => read, eq: () => read, in: () => read, range: () => read,
          abortSignal: () => new Promise(() => {}),
        };
        return read;
      });
    } else {
      mockRoster(1, state === 'failed' ? 'wrong school' : '');
    }
    const view = render(<MemoryRouter><AdminStudents /></MemoryRouter>);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    if (state === 'complete') expect(screen.getByText('Sample 0000')).toBeVisible();
    if (state === 'failed') expect(screen.getByText(/complete roster could not be verified/i)).toBeVisible();
    expect(screen.queryByText(/took too long/i)).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    if (state === 'complete') expect(screen.getByText('Sample 0000')).toBeVisible();
    if (state === 'failed') expect(screen.getByText(/complete roster could not be verified/i)).toBeVisible();
    if (state === 'pending') expect(screen.getByText(/took too long/i)).toBeVisible();
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});
