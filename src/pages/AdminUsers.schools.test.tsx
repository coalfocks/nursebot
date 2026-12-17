import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  role: 'super_admin',
  actor: 'actor',
  profileId: 'actor',
  invoke: vi.fn(),
  setActiveSchoolId: vi.fn(),
  activeSchoolId: 'empty-school' as string | null,
  schools: [] as Array<{ id: string; name: string; slug: string }>,
}));

vi.mock('../stores/authStore', () => {
  const state = () => ({
    user: { id: fixture.actor },
    profile: { id: fixture.profileId, role: fixture.role },
    activeSchoolId: fixture.activeSchoolId,
    setActiveSchoolId: fixture.setActiveSchoolId,
  });
  return { useAuthStore: Object.assign(state, { getState: state }) };
});
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../lib/supabase', () => ({ supabase: { functions: { invoke: fixture.invoke } } }));

import AdminUsers from './AdminUsers';

beforeEach(() => {
  fixture.role = 'super_admin';
  fixture.actor = fixture.profileId = 'actor';
  fixture.setActiveSchoolId.mockReset();
  fixture.activeSchoolId = 'empty-school';
  fixture.schools = [
    { id: 'empty-school', name: 'Empty School', slug: 'empty-school' },
    { id: 'used-school', name: 'School With Cases', slug: 'school-with-cases' },
  ];
  fixture.invoke.mockReset().mockImplementation(async (_name, { body }) => {
    if (body.action === 'list') return { data: { users: [], schools: [...fixture.schools], audit: [] }, error: null };
    if (body.action === 'create_school') {
      const school = { id: 'new-new-school', name: body.name, slug: 'new-school' };
      fixture.schools.push(school);
      return { data: { school }, error: null };
    }
    if (body.action === 'delete_school' && body.school_id === 'empty-school') {
      fixture.schools = fixture.schools.filter(school => school.id !== body.school_id);
      return { data: { deleted: true, school_id: body.school_id }, error: null };
    }
    return { data: null, error: { context: new Response(JSON.stringify({ error: 'This school still has linked records.', code: 'SCHOOL_IN_USE' }), { status: 409 }) } };
  });
});

it('adds a school without initiating a separate invitation', async () => {
  render(<AdminUsers />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Create school' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Create school' }));
  await user.type(dialog.getByRole('textbox', { name: 'School name' }), 'New School');
  await user.click(dialog.getByRole('button', { name: 'Create school' }));
  expect(await screen.findByText('New School created.')).toBeVisible();
  expect(screen.getByText('/new-school')).toBeVisible();
  expect(screen.queryByRole('dialog', { name: 'Invite educator/admin' })).toBeNull();
  expect(fixture.invoke.mock.calls.some(([, { body }]) => body.action === 'invite')).toBe(false);
});

it('confirms removal, refreshes the list and clears the removed school scope', async () => {
  render(<AdminUsers />);
  const user = userEvent.setup();
  const remove = await screen.findByRole('button', { name: 'Delete Empty School' });
  await user.click(remove);
  await user.click(within(screen.getByRole('dialog', { name: 'Delete school' })).getByRole('button', { name: 'Cancel' }));
  expect(fixture.invoke.mock.calls.some(([, { body }]) => body.action === 'delete_school')).toBe(false);
  await user.click(remove);
  const dialog = within(screen.getByRole('dialog', { name: 'Delete school' }));
  expect(dialog.getByText(/Empty School/)).toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'Delete school' }));
  expect(await screen.findByText('Empty School deleted.')).toBeVisible();
  await waitFor(() => expect(screen.queryByText('/empty-school')).toBeNull());
  expect(fixture.setActiveSchoolId).toHaveBeenCalledExactlyOnceWith(null);
  expect(screen.getByText('/school-with-cases')).toBeVisible();
});

it('shows why a linked school is protected and retains it in the list', async () => {
  render(<AdminUsers />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete School With Cases' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Delete school' }));
  await user.click(dialog.getByRole('button', { name: 'Delete school' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('This school still has linked records.');
  expect(fixture.schools.some(school => school.id === 'used-school')).toBe(true);
});

it('keeps the confirmed school visible if the refreshed directory is temporarily unavailable', async () => {
  let created = false;
  const createSchool = fixture.invoke.getMockImplementation()!;
  fixture.invoke.mockImplementation(async (name, options) => {
    if (options.body.action === 'list' && created) return { data: { error: 'Directory temporarily unavailable' }, error: null };
    const response = await createSchool(name, options);
    if (options.body.action === 'create_school') created = true;
    return response;
  });
  render(<AdminUsers />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Create school' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Create school' }));
  await user.type(dialog.getByRole('textbox', { name: 'School name' }), 'New School');
  await user.click(dialog.getByRole('button', { name: 'Create school' }));
  expect(await screen.findByText('New School created.')).toBeVisible();
  expect(screen.getByText('/new-school')).toBeVisible();
});

it('preserves a different active school chosen while the deletion request was resolving', async () => {
  const invoke = fixture.invoke.getMockImplementation()!;
  fixture.invoke.mockImplementation(async (name, options) => {
    if (options.body.action === 'delete_school') fixture.activeSchoolId = 'used-school';
    return invoke(name, options);
  });
  render(<AdminUsers />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Empty School' }));
  await user.click(within(screen.getByRole('dialog', { name: 'Delete school' })).getByRole('button', { name: 'Delete school' }));
  expect(await screen.findByText('Empty School deleted.')).toBeVisible();
  expect(fixture.setActiveSchoolId).not.toHaveBeenCalled();
});

it('sends no directory or mutation requests without Super Admin access', () => {
  fixture.role = 'school_admin';
  render(<AdminUsers />);
  expect(screen.getByText('Superadmin access required')).toBeVisible();
  expect(fixture.invoke).not.toHaveBeenCalled();
});

it('shows the slug on confirmation and checks the exact school before deleting', async () => {
  render(<AdminUsers />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button',{name:'Delete Empty School'}));
  const dialog = within(screen.getByRole('dialog',{name:'Delete school'}));
  expect(dialog.getByText('/empty-school')).toBeVisible();
  expect(dialog.getByRole('button',{name:'Cancel'})).toHaveFocus();
  await user.click(dialog.getByRole('button',{name:'Delete school'}));
  expect(fixture.invoke).toHaveBeenCalledWith('admin-user-management',{body:{
    action:'delete_school',school_id:'empty-school',expected_name:'Empty School',expected_slug:'empty-school',
  }});
});

it('closes confirmation with Escape and sends nothing', async () => {
  render(<AdminUsers />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button',{name:'Delete Empty School'}));
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(fixture.invoke).toHaveBeenCalledTimes(1);
});

it('keeps a duplicate warning inside the open create dialog and the draft intact',async () => {
  render(<AdminUsers />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button',{name:'Create school'}));
  const dialog = within(screen.getByRole('dialog',{name:'Create school'}));
  fixture.invoke.mockResolvedValueOnce({data:null,error:{context:new Response(JSON.stringify({error:'School already exists',code:'DUPLICATE_SCHOOL'}),{status:409})}});
  await user.type(dialog.getByRole('textbox'), 'Empty School');
  await user.click(dialog.getByRole('button',{name:'Create school'}));
  expect(await dialog.findByRole('alert')).toHaveTextContent('School already exists');
  expect(dialog.getByRole('textbox')).toHaveValue('Empty School');
  expect(screen.queryByRole('status')).toBeNull();
});

it('blocks invalid names before attempting to create a school or invite an admin',async () => {
  render(<AdminUsers />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button',{name:'Create school'}));
  const dialog = within(screen.getByRole('dialog',{name:'Create school'}));
  await user.type(dialog.getByRole('textbox'), '---');
  expect(dialog.getByRole('button',{name:'Create school'})).toBeDisabled();
  expect(dialog.getByRole('button',{name:'Create and add admin'})).toBeDisabled();
  expect(fixture.invoke).toHaveBeenCalledTimes(1);
});

it('keeps an unconfirmed delete visible if the returned school ID differs',async () => {
  render(<AdminUsers />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button',{name:'Delete Empty School'}));
  fixture.invoke.mockResolvedValueOnce({data:{deleted:true,school_id:'other-school'},error:null});
  const dialog = within(screen.getByRole('dialog',{name:'Delete school'}));
  await user.click(dialog.getByRole('button',{name:'Delete school'}));
  expect(await dialog.findByRole('alert')).toHaveTextContent(/unconfirmed/i);
  expect(fixture.setActiveSchoolId).not.toHaveBeenCalled();
  expect(screen.getByText('/school-with-cases')).toBeVisible();
});

it('keeps a deleted school audit row specific to that school after the link is cleared', async () => {
  fixture.invoke.mockResolvedValueOnce({data:{users:[],schools:[],audit:[
    {id:'event',action:'delete_school',email:'Retired School',school_id:null,before_state:{id:'old-school',name:'Retired School',slug:'retired-school'},created_at:'2026-12-12T12:00:00Z'},
  ]},error:null});
  render(<AdminUsers />);
  const action = await screen.findByText('delete school');
  expect(action.parentElement).toHaveTextContent('Retired School');
  expect(action.parentElement).toHaveTextContent('/retired-school');
  expect(action.parentElement).not.toHaveTextContent('All schools');
});

it('shows which schools can be removed before confirmation and filters the directory by name or slug', async () => {
  render(<AdminUsers />);
  const user = userEvent.setup();
  const list=within(await screen.findByRole('region',{name:'Schools'}));
  expect(await list.findByText(/Only unused schools/i)).toBeVisible();
  await user.type(list.getByRole('searchbox',{name:'Find a school'}),'school-with');
  expect(list.getByText('/school-with-cases')).toBeVisible();
  expect(list.queryByText('/empty-school')).toBeNull();
  await user.clear(list.getByRole('searchbox'));
  expect(list.getByText('/empty-school')).toBeVisible();
  expect(fixture.invoke).toHaveBeenCalledTimes(1);
});

it('prevents blind retries when the deletion response was lost', async () => {
  render(<AdminUsers />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Empty School' }));
  fixture.invoke.mockRejectedValueOnce(new Error('network disconnected'));
  const dialog = within(screen.getByRole('dialog', { name: 'Delete school' }));
  const confirm = dialog.getByRole('button', { name: 'Delete school' });
  await user.click(confirm);
  expect(await dialog.findByRole('alert')).toHaveTextContent(/unconfirmed.*refresh/i);
  expect(confirm).toBeDisabled();
  await user.click(confirm);
  expect(fixture.invoke).toHaveBeenCalledTimes(2);
  expect(fixture.setActiveSchoolId).not.toHaveBeenCalled();
});

it('withholds the directory while a different account is waiting for its profile', () => {
  fixture.actor = 'other';
  render(<AdminUsers />);
  expect(fixture.invoke).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Create school' })).toBeNull();
});

it('discards a pending delete confirmation when the signed-in administrator changes', async () => {
  const view = render(<AdminUsers />);
  await userEvent.click(await screen.findByRole('button', { name: 'Delete Empty School' }));
  expect(screen.getByRole('dialog')).toBeVisible();
  fixture.actor = fixture.profileId = 'other';
  view.rerender(<AdminUsers />);
  await screen.findByText('/empty-school');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(fixture.invoke.mock.calls.map(([, options]) => options.body.action)).toEqual(['list', 'list']);
});

it('shows linked accounts before confirmation and leaves unused schools available for deletion', async () => {
  fixture.invoke.mockResolvedValueOnce({ data: {
    schools: fixture.schools, audit: [],
    users: [{ auth: { id: 'learner', email: 'sample@example.test' },
      profile: { id: 'learner', role: 'student', school_id: 'used-school', full_name: 'Sample' } }],
  } });
  render(<AdminUsers />);
  const region = within(await screen.findByRole('region', { name: 'Schools' }));
  expect(await region.findByText('1 linked account')).toBeVisible();
  expect(region.getByRole('button', { name: 'Delete School With Cases' })).toBeDisabled();
  expect(region.getByRole('button', { name: 'Delete Empty School' })).toBeEnabled();
});
