import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AdminPatients from './AdminPatients';

const env = vi.hoisted(() => ({
  auth: {user:{id:'staff'},profile:{id:'staff',role:'super_admin',school_id:'school-a'},activeSchoolId:'school-a' as string|null},
  schools:vi.fn(), call:vi.fn(), write:vi.fn(), check:vi.fn(),
}));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => env.auth }));
vi.mock('../lib/supabase', () => ({supabase:{rpc:env.call, from:(table: string) => {
  if (table !== 'schools') return env.write(table);
  const query = { select: () => query, order: () => query, range: env.schools };
  return query;
}}}));
vi.mock('../components/admin/AdminLayout', () => ({default:({children}:{children:ReactNode})=><main>{children}</main>}));
const campuses = ['a', 'b'].map(key => ({
  id: 'school-' + key, name: 'Campus ' + key, display_name: 'College', slug: 'campus-' + key,
}));
const directory = { data: campuses, count: campuses.length, error: null };
const row = {id:'chart-31',mrn:'SIM-31',first_name:'Ada',last_name:'Demo',room_labels:['210'],access:'owned',editable:true,school_id:'school-a'};
const proposal = {...row,result:'eligible',confirmation:'b'.repeat(32),room_count:2};
const page = <MemoryRouter><AdminPatients/></MemoryRouter>;
const rpcName='delete_simulation_patient';
beforeEach(()=>{
  env.schools.mockReset().mockResolvedValue(directory);
  env.auth={user:{id:'staff'},profile:{id:'staff',role:'super_admin',school_id:'school-a'},activeSchoolId:'school-a'};
  env.call.mockReset().mockImplementation(async (name,args) => {
    if (name===rpcName) return env.check(args);
    return {data:name==='patient_teaching_chart_ids' ? [row.id] : [row],error:null};
  });
  env.check.mockReset().mockImplementation(async args=>({data:args.p_confirmation?{result:'deleted'}:proposal,error:null}));
  env.write.mockReset().mockImplementation(()=>{throw Error('Unexpected direct table mutation');});
  vi.stubGlobal('confirm',vi.fn(() => true)); vi.stubGlobal('alert', vi.fn());
});
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
const remove = async()=>fireEvent.click(await screen.findByRole('button',{name:'Delete'}));
it('puts charts, add patient and exact chart links in the EMR workspace',async()=>{
  render(page);
  await screen.findByText(row.mrn);
  expect(screen.getByRole('link',{name:'Charts'})).toHaveAttribute('href','/ehr');
  expect(screen.getByRole('link',{name:'Add Patient'})).toHaveAttribute('aria-current','page');
  expect(screen.getByRole('link',{name:/Open chart.*SIM-31/i})).toHaveAttribute('href','/ehr?patientId=chart-31');
});
it('does not assign an unowned patient from the all schools view',async()=>{
  env.auth.activeSchoolId=null;render(page);
  await screen.findByText(row.mrn);
  expect(screen.getByRole('button',{name:'Create patient'})).toBeDisabled();
  expect(screen.getByText(/choose a school/i)).toBeInTheDocument();
});
it.each(['id','role','school_id'])('blocks directory and writes for unverified %s',key=>{
  if (key==='id') env.auth.profile.id='other';
  if (key==='role') env.auth.profile.role='student';
  if (key==='school_id') { env.auth.profile.role='school_admin';env.auth.profile.school_id=''; }
  render(page);
  expect(env.call).not.toHaveBeenCalled();
  expect(screen.queryByRole('button',{name:'Create patient'})).toBeNull();
});
it.each(['has_history','protected_reference','stale','already_deleted','not_found','unrecognized'])('no confirmation or write on %s',async result=>{
  env.check.mockResolvedValue({data:{result},error:null});
  render(page);await remove();
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(window.confirm).not.toHaveBeenCalled();
  expect(env.check).toHaveBeenCalledTimes(1);
  expect(env.write).not.toHaveBeenCalled();
});
it.each([{id:'other'},{mrn:'other'},{last_name:'Other'},{confirmation:null},{room_count:-1}])('refuses changed or malformed chart preview %j',async patch=>{
  env.check.mockResolvedValue({data:{...proposal,...patch},error:null});
  render(page);await remove();
  await screen.findByRole('alert');
  expect(window.confirm).not.toHaveBeenCalled();
  expect(env.check).toHaveBeenCalledTimes(1);
});
it('lets a Super Admin cancel without submitting the token',async()=>{
  vi.mocked(window.confirm).mockReturnValue(false);
  render(page);await remove();await waitFor(()=>expect(window.confirm).toHaveBeenCalled());
  expect(env.check).toHaveBeenCalledTimes(1);
  expect(env.write).not.toHaveBeenCalled();
});
it('checks exact chart, school, room count and confirmation, then reopens the list',async()=>{
  render(page);await remove();
  await waitFor(()=>expect(env.check).toHaveBeenCalledTimes(2));
  expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/Ada Demo.*SIM-31.*2 rooms/i));
  const args={p_patient_id:row.id,p_expected_school_id:row.school_id};
  expect(env.check.mock.calls).toEqual([[{...args,p_confirmation:null}],[{...args,p_confirmation:proposal.confirmation}]]);
  expect(env.call.mock.calls.filter(([fn])=>fn==='admin_list_school_patients')).toHaveLength(2);
  expect(env.write).not.toHaveBeenCalled();
});
it('stops pending deletion checks after an account change in the same school',async()=>{
  let resolve!:(value:unknown)=>void;
  env.check.mockReturnValueOnce(new Promise(done=>{resolve=done;}));
  const view=render(page);await remove();
  await waitFor(()=>expect(env.check).toHaveBeenCalledTimes(1));
  env.auth.user.id=env.auth.profile.id='other';
  view.rerender(<MemoryRouter><AdminPatients/></MemoryRouter>);
  await act(async()=>resolve({data:proposal,error:null}));
  expect(window.confirm).not.toHaveBeenCalled();
  expect(env.check).toHaveBeenCalledTimes(1);
});
it('reconciles a lost reply without a second mutation',async()=>{
  env.check.mockResolvedValueOnce({data:proposal,error:null}).mockRejectedValueOnce(Error('response lost'));
  render(page);await remove();
  expect(await screen.findByRole('alert')).toHaveTextContent(/could not confirm/i);
  await waitFor(()=>expect(env.call.mock.calls.filter(([fn])=>fn==='admin_list_school_patients')).toHaveLength(2));
  expect(env.check).toHaveBeenCalledTimes(2);
  expect(env.write).not.toHaveBeenCalled();
});

it('filters the same authorized directory by name, room or MRN', async () => {
  render(page);
  await screen.findByText(row.mrn);
  const search = screen.getByRole('searchbox');
  for (const phrase of ['demo, ada', '210', 'sim-31']) {
    fireEvent.change(search, { target: { value: phrase } });
    expect(screen.getAllByTestId('admin-patient-row')).toHaveLength(1);
  }
  fireEvent.change(search, { target: { value: 'missing' } });
  expect(screen.queryByTestId('admin-patient-row')).toBeNull();
  expect(env.call.mock.calls.filter(([fn]) => fn === 'admin_list_school_patients')).toHaveLength(1);
});

it('clears a chart-specific warning when the user searches again', async () => {
  env.check.mockResolvedValue({data:{result:'has_history'},error:null});
  render(page);
  await remove();
  await screen.findByRole('alert');
  fireEvent.change(screen.getByRole('searchbox'), {target:{value:'another patient'}});
  expect(screen.queryByRole('alert')).toBeNull();
});

it('requires a creation school before accepting a draft and keeps the directory available', async () => {
  env.auth.activeSchoolId = null;
  const view = render(page);
  await screen.findByText(row.mrn);
  expect(screen.getByLabelText('First name')).toBeDisabled();
  expect(screen.getByLabelText('MRN')).toBeDisabled();
  expect(screen.getByRole('searchbox')).toBeEnabled();
  expect(screen.getByRole('link', {name:/Open chart.*SIM-31/i})).toBeVisible();
  env.auth.activeSchoolId = 'school-a';
  view.rerender(<MemoryRouter><AdminPatients /></MemoryRouter>);
  await screen.findByText(row.mrn);
  expect(screen.getByLabelText('First name')).toBeEnabled();
  expect(env.write).not.toHaveBeenCalled();
});

it('waits for school verification, keeping chart search available during failure and retry', async () => {
  let fail!: () => void;
  env.schools.mockImplementationOnce(() => new Promise(resolve => {
    fail = () => resolve({ data: null, count: null, error: new Error('offline') });
  }));
  render(page);
  await screen.findByText(row.mrn);
  expect(screen.getByLabelText('First name')).toBeDisabled();
  expect(screen.getByRole('searchbox')).toBeEnabled();
  await act(async () => fail());
  expect(screen.getByRole('button', { name: 'Create patient' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry schools' }));
  await waitFor(() => expect(screen.getByLabelText('First name')).toBeEnabled());
  expect(screen.getByRole('combobox', { name: 'School scope' })).toHaveDisplayValue('College (campus-a)');
  expect(env.schools).toHaveBeenCalledTimes(2);
  expect(env.write).not.toHaveBeenCalled();
});

it('rejects a stale saved campus without substituting another school', async () => {
  env.schools.mockResolvedValue({ data: [campuses[1]], count: 1, error: null });
  render(page);
  await screen.findByText('Selected school unavailable');
  await screen.findByText(row.mrn);
  expect(screen.getByLabelText('First name')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Create patient' })).toBeDisabled();
  expect(env.write).not.toHaveBeenCalled();
});

it('matches the campus shown in the picker and filters by that label without another read', async () => {
  env.auth.activeSchoolId = null;
  render(page);
  const patient = await screen.findByTestId('admin-patient-row');
  expect(within(patient).getByText('College (campus-a)')).toBeVisible();
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'campus-b' } });
  expect(screen.queryByText(row.mrn)).toBeNull();
  fireEvent.change(search, { target: { value: 'Campus-A' } });
  expect(screen.getByText(row.mrn)).toBeVisible();
  expect(env.schools).toHaveBeenCalledTimes(1);
});

it('keeps a shared chart’s outside campus out of school admin search', async () => {
  env.auth.profile.role = 'school_admin';
  env.auth.activeSchoolId = 'school-b';
  env.call.mockResolvedValueOnce({ data: [{ ...row, school_id: 'school-b', access: 'shared', editable: false }], error: null });
  render(page);
  const patient = await screen.findByTestId('admin-patient-row');
  expect(patient).toHaveTextContent('Shared');
  expect(patient).not.toHaveTextContent('campus-b');
  expect(screen.getByLabelText('First name')).toBeEnabled();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'campus-b' } });
  expect(screen.queryByText(row.mrn)).toBeNull();
});
