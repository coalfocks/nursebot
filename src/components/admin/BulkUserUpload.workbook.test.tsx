import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createBulkUserHandler } from '../../../supabase/functions/bulk-create-users/handler';

const demo = vi.hoisted(() => ({
  invoke: vi.fn(),
  actor: 'staff',
  twins: false,
  school: { id: 'qa-school', name: 'School, Test', display_name: 'School, Test SOM', slug: 'school-test', timezone: 'UTC', enabled_programs: ['medical'] },
}));
vi.mock('../../stores/authStore', () => ({ useAuthStore: () => ({ user: {id:demo.actor}, profile: { id:'staff', role: 'super_admin' }, activeSchoolId: demo.twins ? null : demo.school.id }) }));
vi.mock('../../hooks/useSchools', () => ({
  useSchools: () => ({ schools: demo.twins ? [demo.school, {
    ...demo.school, id: 's2', slug: 'east-campus', name: 'East Campus',
  }] : [demo.school], loading: false, error: null }),
  getSchoolDisplayName: () => demo.school.display_name,
}));
vi.mock('../../lib/supabase', () => ({ supabase: { functions: { invoke: demo.invoke } } }));

import BulkUserUpload from './BulkUserUpload';

beforeEach(() => {
  demo.actor='staff';
  demo.twins = false;
  demo.invoke.mockReset().mockImplementation(async (_fn,{body})=>({
    data: { schoolId:demo.school.id,learnerProgram:'medical',message: '1 student created', results: [{success:true, email:body.users[0].email}], summary: { total: 1, success: 1, skipped: 0, failed: 0 } },
    error: null,
  }));
});

async function openUploader() {
  const user = userEvent.setup();
  const view = render(<BulkUserUpload />);
  await user.click(screen.getByRole('button', { name: 'Bulk Upload Users' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Bulk Upload Users' }));
  expect(await dialog.findByText('Selected: School, Test SOM')).toBeVisible();
  return { user, dialog, view };
}

it('downloads a school-filled Excel template with a specialty dropdown and Medical default', async () => {
  const { user, dialog } = await openUploader();
  expect(dialog.getByRole('combobox', { name: 'Learner program' })).toHaveValue('medical');
  const makeUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-template');
  const clickAnchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    await user.click(dialog.getByRole('button', { name: 'Download Excel template' }));
    await waitFor(() => expect(clickAnchor).toHaveBeenCalledOnce());
    const { Workbook } = await import('exceljs');
    const workbook = new Workbook();
    const file = makeUrl.mock.calls[0][0];
    expect(file).toBeInstanceOf(Blob);
    await workbook.xlsx.load(await (file as Blob).arrayBuffer());
    const sheet = workbook.getWorksheet('Students')!;
    expect(sheet.getRow(1).values).toEqual([undefined, 'school', 'name', 'email', 'password', 'specialty', 'learner_program']);
    expect(sheet.getCell('A2').value).toBe('School, Test SOM');
    expect(sheet.getCell('A1001').value).toBe('School, Test SOM');
    expect(sheet.getCell('E2').dataValidation.formulae?.[0]).toContain('OB/GYN');
    expect(sheet.getCell('E1001').dataValidation.type).toBe('list');
    expect(sheet.getCell('D2').numFmt).toBe('@');
    expect(sheet.getCell('D2').value).toBeNull();
    expect(sheet.getCell('F2').value).toBe('medical');
  } finally {
    clickAnchor.mockRestore();
    makeUrl.mockRestore();
  }
});

it('round-trips the downloaded workbook and normalizes a pasted specialty before calling bulk create', async () => {
  const { user, dialog } = await openUploader();
  const makeUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-template');
  const clickAnchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    await user.click(dialog.getByRole('button', { name: 'Download Excel template' }));
    await waitFor(() => expect(clickAnchor).toHaveBeenCalledOnce());
    const { Workbook } = await import('exceljs');
    const workbook = new Workbook();
    await workbook.xlsx.load(await (makeUrl.mock.calls[0][0] as Blob).arrayBuffer());
    const sheet = workbook.getWorksheet('Students')!;
    sheet.getCell('B2').value = 'Synthetic Learner';
    sheet.getCell('C2').value = 'synthetic-learner@example.test';
    sheet.getCell('D2').value = '00012345';
    sheet.getCell('E2').value = ' obgyn ';
    const uploaded = new File([await workbook.xlsx.writeBuffer()], 'students.xlsx');
    await user.upload(dialog.getByLabelText('Select student file'), uploaded);
    expect(await dialog.findByText('1 student ready')).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Upload and Create Users' }));
    await screen.findByText('1 student created');
    expect(demo.invoke).toHaveBeenCalledExactlyOnceWith('bulk-create-users', {
      body: {
        schoolId: 'qa-school',
        learnerProgram: 'medical',
        users: [{
          school: 'School, Test',
          name: 'Synthetic Learner',
          email: 'synthetic-learner@example.test',
          password: '00012345',
          specialty: 'OB/GYN',
        }],
      },
    });
  } finally {
    clickAnchor.mockRestore();
    makeUrl.mockRestore();
  }
});

it('keeps CSV compatibility and prevents a row for a different school from creating an account', async () => {
  const { user, dialog } = await openUploader();
  const select = dialog.getByLabelText('Select student file');
  const headers = 'school,name,email,password,specialty,learner_program\r\n';
  await user.upload(select, new File([headers + 'Another school,Learner,s@example.test,ExampleOnly,EM,medical'], 'other.csv'));
  await user.click(dialog.getByRole('button', { name: 'Upload and Create Users' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/does not match the selected school/i);
  expect(demo.invoke).not.toHaveBeenCalled();
  await user.upload(select, new File(['\uFEFF' + headers + '"School, Test",Learner,s@example.test,ExampleOnly,emergency medicine,medical'], 'selected.csv'));
  await user.click(dialog.getByRole('button', { name: 'Upload and Create Users' }));
  await screen.findByText('1 student created');
  expect(demo.invoke.mock.calls[0][1].body.users).toMatchObject([{ specialty: 'Emergency Medicine', school: 'School, Test' }]);
});

it('resumes a large roster after a lost batch response while preserving known results', async () => {
  const saved = new Set<string>();
  const handler = createBulkUserHandler({
    resolveActor: async () => ({ role: 'school_admin', school_id: demo.school.id }),
    loadSchools: async () => [demo.school],
    create: async (student) => {
      if (saved.has(student.email)) return { success: true, skipped: true };
      saved.add(student.email);
      return { success: true };
    },
  });
  let requestNumber = 0;
  demo.invoke.mockImplementation(async (_name, options: { body: { users: unknown[] } }) => {
    requestNumber += 1;
    const result = await handler(new Request('https://example.test/import', {
      method: 'POST',
      headers: { Authorization: 'Bearer mock-admin' },
      body: JSON.stringify(options.body),
    }));
    if (requestNumber === 2) return { data: null, error: { message: 'Connection interrupted' } };
    return { data: await result.json(), error: null };
  });

  const { user, dialog } = await openUploader();
  const rows = ['school,name,email,password,specialty,learner_program'];
  for (let row = 1; row <= 51; row++) {
    rows.push(`"School, Test",Learner ${row},learner${row}@example.test,SyntheticOnly,${row % 2 ? 'Obgyn' : 'EM'},medical`);
  }
  await user.upload(dialog.getByLabelText('Select student file'), new File([rows.join('\r\n')], 'cohort.csv'));
  await user.click(dialog.getByRole('button', { name: 'Upload and Create Users' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent(/25 of 51 rows confirmed/i);
  expect(demo.invoke.mock.calls.map(([, { body }]) => body.users.length)).toEqual([25, 25]);
  expect(saved.size).toBe(50);

  await user.click(dialog.getByRole('button', { name: 'Resume upload' }));
  expect(await dialog.findByText(/Created 26 users\. 25 skipped\. 0 failed/)).toBeVisible();
  expect(demo.invoke.mock.calls.map(([, { body }]) => body.users[0].email)).toEqual([
    'learner1@example.test', 'learner26@example.test', 'learner26@example.test', 'learner51@example.test',
  ]);
  expect(demo.invoke.mock.calls.every(([, { body }]) => body.schoolId === demo.school.id && body.learnerProgram === 'medical')).toBe(true);
  expect(saved.size).toBe(51);
});

it('validates the last row before sending the first batch', async () => {
  const { user, dialog } = await openUploader();
  const rows = ['school,name,email,password,specialty,learner_program'];
  for (let row = 1; row <= 25; row++) {
    rows.push(`"School, Test",Learner ${row},learner${row}@example.test,SyntheticOnly,EM,medical`);
  }
  rows.push('Another school,Other Learner,another@example.test,SyntheticOnly,EM,medical');
  await user.upload(dialog.getByLabelText('Select student file'), new File([rows.join('\r\n')], 'mixed-cohort.csv'));
  await user.click(dialog.getByRole('button', { name: 'Upload and Create Users' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('Row 27: School does not match the selected school.');
  expect(demo.invoke).not.toHaveBeenCalled();
});

it('clears a selected roster when the learner program changes', async () => {
  demo.school.enabled_programs.push('nursing');
  try {
    const { user, dialog } = await openUploader();
    await user.upload(dialog.getByLabelText('Select student file'), new File(['name,email,password,specialty\nA,a@example.test,ExampleOnly,IM'], 'medicine.csv'));
    await user.selectOptions(dialog.getByLabelText('Learner program'), 'nursing');
    expect(dialog.getByRole('button', { name: 'Upload and Create Users' })).toBeDisabled();
    expect(dialog.queryByText('medicine.csv')).not.toBeInTheDocument();
    expect(demo.invoke).not.toHaveBeenCalled();
  } finally {
    demo.school.enabled_programs.pop();
  }
});

it('abandons remaining batches and results when the active school changes', async () => {
  const id = demo.school.id;
  try {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    const view = render(<BulkUserUpload onSuccess={onSuccess}/>);
    await user.click(screen.getByRole('button', { name: 'Bulk Upload Users' }));
    const rows = Array.from({ length: 26 }, (_, i) => 'Learner,s' + i + '@example.test,ExampleOnly,EM');
    await user.upload(screen.getByLabelText('Select student file'), new File([['name,email,password,specialty', ...rows].join('\n')], 'first.csv'));
    demo.invoke.mockImplementationOnce(async () => {
      demo.school.id = 'second-school';
      view.rerender(<BulkUserUpload onSuccess={onSuccess}/>);
      return { data: { results: rows.slice(0, 25).map(() => ({ success: true })), summary: { total: 25, success: 25, skipped: 0, failed: 0 } } };
    });
    await user.click(screen.getByRole('button', { name: 'Upload and Create Users' }));
    await waitFor(() => expect(demo.invoke).toHaveBeenCalled());
    expect(demo.invoke).toHaveBeenCalledTimes(1);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.queryByText('first.csv')).not.toBeInTheDocument();
  } finally {
    demo.school.id = id;
  }
});

it('checks specialty labels, addresses and column counts before submitting any row', async () => {
  const { user, dialog } = await openUploader();
  for (const invalid of ['a@example.test,ExampleOnly,IM2', 'b@example.test,ExampleOnly,=EM', 'bad email,ExampleOnly,OB/GYN', 'a@example.test,ExampleOnly,FM,IM']) {
    const csv = 'name,email,password,specialty\nLearner,d@example.test,ExampleOnly,Peds\nLearner,' + invalid;
    await user.upload(dialog.getByLabelText('Select student file'), new File([csv], 'invalid.csv'));
    await user.click(dialog.getByRole('button', { name: 'Upload and Create Users' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Row 3');
    expect(demo.invoke).not.toHaveBeenCalled();
  }
});

it('stops on formula cells and retains the workbook cell address', async () => {
  const { user, dialog } = await openUploader();
  const { Workbook } = await import('exceljs');
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet('Students');
  sheet.addRow(['name', 'email', 'password', 'specialty']);
  sheet.addRow(['Sample', 'a@example.test', 'ExampleOnly', { formula: '"IM"', result: 'IM' }]);
  await user.upload(dialog.getByLabelText('Select student file'), new File([await workbook.xlsx.writeBuffer()], 'formula.xlsx'));
  await user.click(dialog.getByRole('button', { name: 'Upload and Create Users' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('Cell D2');
  expect(demo.invoke).not.toHaveBeenCalled();
});

const simpleCsv = (name = 'Learner') =>
  new File(['name,email,password,specialty\n'+name+',qa@example.test,SyntheticOnly,OBGYN'], 'test.csv');

it.each([
  {results:[]},
  {results:[{email:'other@example.test', success:true}]},
  {results:[{email:'qa@example.test', success:false}]},
  {results:[{email:'qa@example.test', success:true, skipped:true}]},
  {results:[{email:'qa@example.test', success:true}], summary:{total:1,success:2,failed:-1,skipped:0}},
  {results:[{email:'qa@example.test', success:true}], schoolId:'another-school'},
  {results:[{email:'qa@example.test', success:true}], learnerProgram:'nursing'},
])('does not mark an incorrect receipt as confirmed %#', async patch=>{
  demo.invoke.mockResolvedValueOnce({data:{schoolId:demo.school.id,learnerProgram:'medical',message:'Upload completed',summary:{total:1,success:1,failed:0,skipped:0},...patch},error:null});
  const {user,dialog}=await openUploader();
  await user.upload(dialog.getByLabelText('Select student file'),simpleCsv());
  await user.click(dialog.getByRole('button',{name:'Upload and Create Users'}));
  await waitFor(()=>expect(demo.invoke).toHaveBeenCalledTimes(1));
  expect(dialog.queryByText('Upload completed')).toBeNull();
  expect(dialog.getByRole('alert')).toHaveTextContent(/confirm/i);
});

it('blocks a roster if the admin account changes before the profile refreshes', async()=>{
  demo.actor='another';
  render(<BulkUserUpload/>);
  expect(screen.queryByText('Bulk Upload Users')).toBeNull();
});

it('shows counts by specialty without sending rows or displaying passwords',async()=>{
  const {user,dialog}=await openUploader();
  const sheet = ['name,email,password,specialty','Al,a@example.test,SyntheticOnly,ObGyn',
    'Bea,b@example.test,SyntheticOnly,OB/GYN','Chris,c@example.test,SyntheticOnly,EM'];
  await user.upload(dialog.getByLabelText('Select student file'),new File([sheet.join('\n')],'test.csv'));
  expect(await dialog.findByText('3 students ready')).toBeVisible();
  expect(dialog.getByText('OB/GYN · 2')).toBeVisible();
  expect(dialog.getByText('Emergency Medicine · 1')).toBeVisible();
  expect(dialog.queryByText(/SyntheticOnly/)).toBeNull();
  expect(demo.invoke).not.toHaveBeenCalled();
});

it('flags two different students sharing an email even across batch boundaries before creating anyone',async()=>{
  const {user,dialog}=await openUploader();
  const sheet = ['name,email,password,specialty',...Array.from({length:25},(_,i)=>'Learner '+i+',a'+i+'@example.test,SyntheticOnly,EM'),
    'Other,A0@example.test,SyntheticOnly,psych'];
  await user.upload(dialog.getByLabelText('Select student file'),new File([sheet.join('\n')],'test.csv'));
  await user.click(dialog.getByRole('button',{name:'Upload and Create Users'}));
  expect(demo.invoke).not.toHaveBeenCalled();
  expect(dialog.getByRole('alert')).toHaveTextContent(/row 27.*row 2/i);
});

it('rejects an old workbook from a different school with an identical name',async()=>{
  const {user,dialog,view}=await openUploader();
  const makeUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fictional');
  const click = vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  const old = demo.school.id;
  try {
    await user.click(dialog.getByRole('button',{name:'Download Excel template'}));
    await waitFor(()=>expect(click).toHaveBeenCalledOnce());
    const { Workbook } = await import('exceljs');
    const book = new Workbook();
    await book.xlsx.load(await (makeUrl.mock.calls[0][0] as Blob).arrayBuffer());
    book.getWorksheet('Students')!.getRow(2).values=[demo.school.display_name,'Student','a@example.test','SyntheticOnly','IM','medical'];
    const file=new File([await book.xlsx.writeBuffer()],'wrong-campus.xlsx');
    await user.click(dialog.getByRole('button',{name:'Close upload'}));
    demo.school.id='other-campus';
    view.rerender(<BulkUserUpload />);
    await user.click(screen.getByRole('button',{name:'Bulk Upload Users'}));
    await user.upload(screen.getByLabelText('Select student file'),file);
    await user.click(screen.getByRole('button',{name:'Upload and Create Users'}));
    expect(demo.invoke).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent(/different school/i);
  }finally{demo.school.id=old;makeUrl.mockRestore();click.mockRestore();}
});

it('requires a validated preview before enabling creation and keeps invalid files disabled', async () => {
  const { user, dialog } = await openUploader();
  const input = dialog.getByLabelText('Select student file');
  const submit = dialog.getByRole('button', { name: 'Upload and Create Users' });
  const file = new File([], 'slow.csv');
  let finish!: (text: string) => void;
  const delayed = new Promise<string>(resolve => { finish = resolve; });
  vi.spyOn(file, 'text').mockReturnValue(delayed);
  await user.upload(input, file);
  expect(submit).toBeDisabled();
  expect(dialog.getByRole('status')).toHaveTextContent('Checking student file');
  finish('name,email,password,specialty\nExample,bad,ExampleOnly,IM');
  expect(await dialog.findByRole('alert')).toHaveTextContent('Row 2');
  expect(submit).toBeDisabled();
  expect(demo.invoke).not.toHaveBeenCalled();
  await user.upload(input, new File(['name,email,password,specialty\nExample,a@example.test,ExampleOnly,IM'], 'ok.csv'));
  expect(await dialog.findByText('1 student ready')).toBeVisible();
  expect(submit).toBeEnabled();
  expect(demo.invoke).not.toHaveBeenCalled();
});

it('finds a campus by its code and exports the unambiguous school in CSV', async () => {
  demo.twins = true;
  const user = userEvent.setup();
  render(<BulkUserUpload />);
  await user.click(screen.getByRole('button', { name: 'Bulk Upload Users' }));
  const dialog = within(screen.getByRole('dialog'));
  await user.type(dialog.getByLabelText('Search schools'), 'east-campus');
  await user.click(dialog.getByRole('button', { name: /School, Test SOM \(east-campus\)/ }));
  expect(dialog.getByText('Selected: School, Test SOM (east-campus)')).toBeVisible();
  const makeUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic');
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    await user.click(dialog.getByRole('button', { name: 'Download CSV template' }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(await (makeUrl.mock.calls[0][0] as Blob).text()).toContain('"east-campus",,,,,medical');
  } finally {
    makeUrl.mockRestore();
    click.mockRestore();
  }
});

it('rejects a shared campus label before sending a CSV and accepts the selected code', async () => {
  demo.twins = true;
  const user = userEvent.setup();
  render(<BulkUserUpload />);
  await user.click(screen.getByRole('button', { name: 'Bulk Upload Users' }));
  const dialog = within(screen.getByRole('dialog'));
  await user.click(dialog.getAllByRole('button', { name: /School, Test SOM/ })[0]);
  const file = (school: string) => new File([
    'school,name,email,password,specialty\n"' + school + '",Student,a@example.test,SyntheticOnly,EM',
  ], 'students.csv');
  const input = dialog.getByLabelText('Select student file');
  await user.upload(input, file(demo.school.display_name));
  const submit = dialog.getByRole('button', { name: 'Upload and Create Users' });
  await waitFor(() => expect(dialog.getByRole('alert')).toHaveTextContent('school-test'));
  expect(submit).toBeDisabled();
  await user.upload(input, file('school-test'));
  await waitFor(() => expect(submit).toBeEnabled());
  expect(demo.invoke).not.toHaveBeenCalled();
});

it('identifies the originating campus in CSV even when only one school is visible', async () => {
  const { user, dialog } = await openUploader();
  const makeUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv-campus');
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    await user.click(dialog.getByRole('button', { name: 'Download CSV template' }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(await (makeUrl.mock.calls[0][0] as Blob).text()).toContain('"school-test",,,,,medical');
    const roster = (campus: string) => new File([
      'school,name,email,password,specialty\n' + campus + ',Student,b@example.test,SyntheticOnly,EM',
    ], 'students.csv');
    const input = dialog.getByLabelText('Select student file');
    await user.upload(input, roster('other-campus'));
    expect(await dialog.findByRole('alert')).toHaveTextContent('School does not match');
    await user.upload(input, roster('school-test'));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Upload and Create Users' })).toBeEnabled());
    expect(demo.invoke).not.toHaveBeenCalled();
  } finally {
    makeUrl.mockRestore();
    click.mockRestore();
  }
});
