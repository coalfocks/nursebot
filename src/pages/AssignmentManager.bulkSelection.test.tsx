import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

const data = vi.hoisted(() => ({
  auth: {
    user: { id: 'super-admin-fixture' },
    profile: { role: 'super_admin', school_id: 'qa-school' as string | null },
    activeSchoolId: 'qa-school' as string | null,
  },
  rows: [] as Array<{ id: string; room_id: number; student_id: string; effective_date: string }>,
  readSizes: [] as number[],
  writeSizes: [] as number[],
  noTags: false,
  sharedLabels: false,
  hideLabel: false,
  requestedLabels: [] as string[][],
  tagScopes: [] as Array<string | undefined>,
  interruptAfter: 0,
  afterWrite: undefined as (() => void) | undefined,
  largeCohort: false,
  fullCatalog: false,
  cap: Infinity,
  reads: [] as string[],
  incomplete: false,
  aliases: false,
}));

vi.mock('../stores/authStore', () => ({ useAuthStore: () => data.auth }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('../lib/supabase', () => {
  const config = { labs: [{ name: 'CBC', type: 'instant' }] };
  const groups = ['Internal Medicine', 'Psychiatry', 'Pediatrics', 'Surgery', 'Emergency Medicine', 'Obstetrics and Gynecology'];
  const liveLabels = [
    ...[2, 3, 4, 5].flatMap(h => Array.from({length:10}, (_,i) => String(h*100+i+1))),
    ...Array.from({length:10}, (_,i) => 'ED '+(20+i)),
    ...['01','02','03','04 A','04 B','04 C','05 A','05 B','05 C','06'].map(label => 'L&D '+label),
  ];
  const catalog = liveLabels.map((room_number,i)=>({
    id: i+501, room_number, school_id: 'content', available_school_ids: [] as string[], patient_id: 'sim-'+i,
    specialty_id: groups[Math.floor(i/10)], orders_config: config,
  }));
  const rooms = [
    { id: 201, room_number: '101', specialty_id: 'im', orders_config: config },
    { id: 202, room_number: '0101', specialty_id: 'im', orders_config: config },
    { id: 203, room_number: '00', specialty_id: 'im', orders_config: config },
    { id: 204, room_number: 'QA-TEMP', specialty_id: 'im', orders_config: config },
    { id: 205, room_number: 'SERVER-EXCLUDED', specialty_id: 'im', orders_config: config },
    { id: 1, room_number: 'IM-1', specialty_ids: ['im'], orders_config: config, room_clinical_tags: { labels: ['Cardiology'] } },
    { id: 2, room_number: 'OB-2', specialty_id: 'ob', orders_config: config },
    { id: 3, room_number: 'IM-3', specialty_id: 'im' },
    { id: 4, room_number: 'DUAL-4', specialty_id: 'im', specialty_ids: ['im', 'ob'], orders_config: config },
    { id: 5, room_number: 'ARCHIVED-5', specialty_id: 'im', is_active: false, orders_config: config },
    { id: 6, room_number: 'EM-6', specialty_id: 'em', orders_config: config, room_clinical_tags: { labels: ['cardiology', 'Pulmonary', ' pulmonary ', ' '] } },
    { id: 7, room_number: 'OTHER-SCHOOL', specialty_id: 'im', orders_config: config,
      school_id: 'other-school', available_school_ids: ['other-school'] },
    { id: 8, room_number: 'SHARED', specialty_id: 'psych', orders_config: config,
      school_id: 'other-school', available_school_ids: [] },
  ].map(room => ({ patient_id:'chart-'+room.id, school_id: 'qa-school', available_school_ids: null, ...room }));
  const students = [
    { id: 's1', full_name: 'First IM', specialization_interest: 'Internal Medicine', school_id: 'qa-school' },
    { id: 's2', full_name: 'Second IM', specialization_interest: 'internal medicine', school_id: 'qa-school' },
    { id: 's3', full_name: 'Third OB', specialization_interest: 'OBGYN', school_id: 'qa-school' },
    { id: 's4', full_name: 'Out of scope IM', specialization_interest: 'Internal Medicine', school_id: 'other-school' },
    { id: 's5', study_year: null, full_name: 'Other OB spelling', specialization_interest: ' OB/GYN ', school_id: 'qa-school' },
  ].map(student => ({ study_year: 3, ...student, created_at: new Date().toISOString() }));
  const specialties = [
    { id: 'im', name: 'Internal Medicine' }, { id: 'ob', name: 'OBGYN' },
    { id: 'em', name: 'Emergency Medicine' }, { id: 'psych', name: 'Psychiatry' },
  ];
  return {
    supabase: {
      rpc: async () => ({ data: (data.fullCatalog?catalog:rooms).filter(r=>r.id!==205).map(r=>({room_id:r.id})), error:null }),
      from: (table: string) => {
        let idFilter: string[] | undefined;
        let school: string | undefined;
        let roomScope: string | undefined;
        data.reads.push(table);
        let exact = false;
        let withTags = false;
        let start = 0;
        let end = 999;
        const query = {
          select: (_columns: string, opts?: { count?: string }) => {
            withTags = _columns.includes('room_clinical_tags');
            exact = opts?.count === 'exact';
            return query;
          },
          eq: (column: string, value: string) => {
            if (column === 'school_id') school = value;
            return query;
          },
          or: (filter: string) => { roomScope = filter; return query; },
          order: () => query,
          range: (first: number, last: number) => { start = first; end = last; return query; },
          in: (column: string, values: string[]) => {
            if (column === 'id') {
              idFilter = values;
              if (table === 'specialties') data.requestedLabels.push(values);
              else data.readSizes.push(values.length);
            }
            return query;
          },
          insert: async (rows: typeof data.rows) => {
            data.rows.push(...rows);
            data.writeSizes.push(rows.length);
            data.afterWrite?.();
            if (data.interruptAfter === data.writeSizes.length) return { error: data.cap === 37 ? { message: 'No acknowledgement' } : new Error('Response interrupted') };
            return { error: null };
          },
          then: (resolve: (result: unknown) => void) => {
            if (table === 'rooms') {
              data.tagScopes.push(roomScope);
              if (data.noTags && withTags) return resolve({ data: null, count: null,
                error: { code: 'PGRST200', message: 'room_clinical_tags relation unavailable' } });
            }
            const picked = roomScope?.match(/school_id\.eq\.([^,]+)/)?.[1];
            const cohort = data.largeCohort
              ? Array.from({ length: 1001 }, (_, i) => ({
                  ...students[0], id: 'cohort-' + i, full_name: 'Cohort Learner ' + i,
                }))
              : data.aliases ? ['IM', 'I.M.', 'IM2', 'Not OBGYN', 'Obstetrics & Gynecology', 'OB-GYN'].map((interest, i) => ({
                  ...students[0], id: 'alias-' + i, full_name: 'Alias ' + i, specialization_interest: interest,
                })) : students;
            const directory = data.sharedLabels ? rooms.map(room => {
              if (room.id === 8) return { ...room, specialty_ids: ['psych', 'second-im'] };
              if (room.id === 7) return { ...room, specialty_id: 'private' };
              return room;
            }) : rooms;
            const labels = data.sharedLabels ? [...specialties, { id: 'second-im', name: 'IM' },
              { id: 'private', name: 'Private specialty' }].filter(item =>
                (!picked || !['psych', 'second-im', 'private'].includes(item.id)) &&
                (!idFilter || idFilter.includes(item.id)) && (!data.hideLabel || item.id !== 'psych')) : specialties;
            const rows = table === 'rooms' ? (data.fullCatalog ? catalog : directory).filter(room =>
              !picked || room.school_id === picked || room.available_school_ids?.includes(picked)
              || (roomScope?.includes('available_school_ids.cs.{}') && room.available_school_ids != null)
              || room.available_school_ids?.length === 0)
              : table === 'profiles' ? cohort.filter(student => !school || school === student.school_id)
              : table === 'specialties' ? (data.fullCatalog?groups.map(name=>({id:name,name})):labels)
              : table === 'schools' ? [{ id: 'qa-school', name: 'Example School' }]
              : table === 'student_room_assignments' && idFilter ? data.rows.filter(row => idFilter?.includes(row.id))
              : [];
            const limit = Math.min(end + 1, start + data.cap);
            const total = rows.length + Number(data.incomplete && table === 'profiles');
            return resolve({ data: rows.slice(start, limit).map(row => table === 'rooms' && !withTags ? { ...row, room_clinical_tags: undefined } : row), count: exact ? total : null, error: null });
          },
        };
        return query;
      },
    },
  };
});

import AssignmentManager from './AssignmentManager';

beforeEach(() => {
  data.noTags = false;
  data.sharedLabels = false;
  data.hideLabel = false;
  data.requestedLabels.length = 0;
  data.tagScopes.length = 0;
  data.rows.length = 0;
  data.readSizes.length = 0;
  data.writeSizes.length = 0;
  data.interruptAfter = 0;
  data.afterWrite = undefined;
  data.auth.activeSchoolId = 'qa-school';
  data.auth.profile = { role: 'super_admin', school_id: 'qa-school' };
  data.largeCohort = false;
  data.fullCatalog = false;
  data.reads.length = 0;
  data.cap = Infinity;
  data.incomplete = false;
  data.aliases = false;
  localStorage.clear();
});

async function openAssignmentDialog() {
  const user = userEvent.setup();
  const route = () => <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AssignmentManager /></MemoryRouter>;
  const view = render(route());
  await user.click(await screen.findByRole('button', { name: 'Assign Cases' }));
  return { user, dialog: within(screen.getByRole('dialog', { name: 'Assign Cases' })), redraw: () => view.rerender(route()), unmount: view.unmount };
}

function fillWindow(dialog: ReturnType<typeof within>) {
  fireEvent.change(dialog.getByRole('combobox', { name: 'Timezone' }), { target: { value: 'UTC' } });
  const start = new Date(Date.now() + 2 * 86400_000);
  const end = new Date(start.getTime() + 3600_000);
  fireEvent.change(dialog.getByLabelText(/^Window Start/), { target: { value: start.toISOString().slice(0, 16) } });
  fireEvent.change(dialog.getByLabelText(/^Window End/), { target: { value: end.toISOString().slice(0, 16) } });
}

it('keeps the original school scope and case selection if tag storage has not rolled out', async () => {
  data.noTags = true;
  const { dialog } = await openAssignmentDialog();
  expect(data.tagScopes).toHaveLength(2);
  expect(data.tagScopes[0]).toContain('school_id.eq.qa-school');
  expect(data.tagScopes[1]).toBe(data.tagScopes[0]);
  expect(dialog.queryByRole('combobox', { name: 'Filter by clinical tag' })).toBeNull();
  expect(dialog.getByRole('button', { name: /Room IM-1/ })).toBeVisible();
  expect(dialog.queryByRole('button', { name: /Room OTHER-SCHOOL/ })).toBeNull();
});

it('filters clinical tags across specialties and combines them with the specialty selector', async () => {
  const { user, dialog } = await openAssignmentDialog();
  const tagFilter = dialog.getByRole('combobox', { name: 'Filter by clinical tag' });
  await user.selectOptions(tagFilter, 'cardiology');
  expect(dialog.getAllByRole('option', { name: /^Cardiology$/i })).toHaveLength(1);
  expect(dialog.getByRole('button', { name: /Room IM-1/ })).toBeVisible();
  expect(dialog.getByRole('button', { name: /Room EM-6/ })).toBeVisible();
  expect(dialog.queryByRole('button', { name: /Room OB-2/ })).toBeNull();
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Filter cases by specialty' }), 'Internal Medicine');
  expect(dialog.queryByRole('button', { name: /Room EM-6/ })).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Select all matching cases' }));
  expect(dialog.getByText(/#1.*Room IM-1/)).toBeVisible();
  expect(dialog.getByText('Select Rooms (1 selected)')).toBeVisible();
});

it('labels legacy and multi-specialty cases, while selecting only assignable matches in order', async () => {
  const { user, dialog } = await openAssignmentDialog();
  expect(dialog.getByRole('button', { name: /Room OB-2.*OBGYN/ })).toBeVisible();
  expect(dialog.getByRole('button', { name: /Room DUAL-4.*Internal Medicine, OBGYN/ })).toBeVisible();
  expect(dialog.queryByRole('button', { name: /Room ARCHIVED-5/ })).toBeNull();
  expect(dialog.queryByRole('button', { name: /Room OTHER-SCHOOL/ })).toBeNull();
  expect(dialog.getByRole('button', { name: /Room SHARED.*Psychiatry/ })).toBeVisible();

  await user.selectOptions(dialog.getByRole('combobox', { name: 'Filter cases by specialty' }), 'Internal Medicine');
  expect(dialog.queryByRole('button', { name: /Room OB-2/ })).toBeNull();
  expect(dialog.getByRole('button', { name: /Room IM-3.*No orders configured/ })).toBeDisabled();
  await user.click(dialog.getByRole('button', { name: 'Select all matching cases' }));
  expect(dialog.getByText('#1 • Room IM-1')).toBeVisible();
  expect(dialog.getByText('#2 • Room DUAL-4')).toBeVisible();
  expect(dialog.queryByText(/#\d+ • Room IM-3/)).toBeNull();

  await user.selectOptions(dialog.getByRole('combobox', { name: 'Filter cases by specialty' }), '');
  await user.click(dialog.getByRole('button', { name: 'Select all cases' }));
  expect(dialog.getByText('#3 • Room OB-2')).toBeVisible();
  expect(dialog.getByText('#4 • Room EM-6')).toBeVisible();
  expect(dialog.getByText('#5 • Room SHARED')).toBeVisible();
  expect(dialog.getByRole('button', { name: 'Select all cases' })).toBeDisabled();
});

it('includes OB/GYN spelling variants and resets selected learners on a filter change', async () => {
  const { user, dialog } = await openAssignmentDialog();
  await user.click(dialog.getByRole('radio', { name: 'Bulk by School/Specialty' }));
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Filter by Specialty Interest' }), 'OBGYN');
  await user.click(dialog.getByRole('button', { name: 'Select all students' }));
  expect(dialog.getByRole('checkbox', { name: /Third OB/ })).toBeChecked();
  expect(dialog.getByRole('checkbox', { name: /Other OB spelling/ })).not.toHaveAccessibleName(/Year/);
  expect(dialog.getByRole('checkbox', { name: /Other OB spelling/ })).toBeChecked();
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Filter by Specialty Interest' }), 'Internal Medicine');
  expect(dialog.getByText('Select Students (0 selected)')).toBeVisible();
  expect(dialog.queryByRole('checkbox', { name: /Third OB/ })).toBeNull();
});

it('selects every matching learner beyond one REST page and verifies writes in bounded requests', async () => {
  data.largeCohort = true;
  const { dialog } = await openAssignmentDialog();
  fireEvent.change(dialog.getByRole('combobox', { name: 'Filter cases by specialty' }), { target: { value: 'Emergency Medicine' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Select all matching cases' }));
  fireEvent.click(dialog.getByRole('radio', { name: 'Bulk by School/Specialty' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Select all students' }));
  expect(dialog.getByText('Select Students (1001 selected)')).toBeVisible();
  fillWindow(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Create 1001 assignments for 1001 students' }));
  expect(await screen.findByText(/Assignment creation confirmed \(1001 assignments\)/)).toBeVisible();
  expect(data.rows).toHaveLength(1001);
  expect(new Set(data.rows.map(row => row.student_id)).size).toBe(1001);
  expect(Math.max(...data.writeSizes)).toBeLessThanOrEqual(100);
  expect(Math.max(...data.readSizes)).toBeLessThanOrEqual(100);
});

it('prevents a school-restricted room from being assigned to an all-schools student selection', async () => {
  data.auth.activeSchoolId = null;
  const { user, dialog } = await openAssignmentDialog();
  await user.click(dialog.getByRole('button', { name: /Room OTHER-SCHOOL/ }));
  await user.click(dialog.getByRole('radio', { name: 'Bulk by School/Specialty' }));
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Filter by Specialty Interest' }), 'Internal Medicine');
  await user.click(dialog.getByRole('button', { name: 'Select all students' }));
  fillWindow(dialog);
  await user.click(dialog.getByRole('button', { name: 'Create 3 assignments for 3 students' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent("Room OTHER-SCHOOL is not available to the learner's school.");
  expect(data.rows).toHaveLength(0);
});

it('closes a draft when the school changes and restores a pending request only in its original scope', async () => {
  const pending = { requestId: 'saved-qa-request', assignments: [{ id: 'pending-assignment' }] };
  localStorage.setItem('assignment-create-pending:super-admin-fixture:qa-school', JSON.stringify(pending));
  const { user, dialog, redraw } = await openAssignmentDialog();
  expect(dialog.getByRole('button', { name: 'Retry original assignment request' })).toBeVisible();

  data.auth.activeSchoolId = 'other-school';
  redraw();
  expect(screen.queryByRole('dialog', { name: 'Assign Cases' })).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'Assign Cases' }));
  const secondSchool = within(screen.getByRole('dialog', { name: 'Assign Cases' }));
  expect(secondSchool.queryByRole('button', { name: 'Retry original assignment request' })).toBeNull();
  expect(secondSchool.queryByRole('button', { name: /Room IM-1/ })).toBeNull();

  data.auth.activeSchoolId = 'qa-school';
  redraw();
  await user.click(await screen.findByRole('button', { name: 'Assign Cases' }));
  expect(within(screen.getByRole('dialog', { name: 'Assign Cases' })).getByRole('button', { name: 'Retry original assignment request' })).toBeVisible();
  expect(data.rows).toHaveLength(0);
});

it('assigns only school-scoped students selected by specialty and reads each new assignment back', async () => {
  const { user, dialog } = await openAssignmentDialog();
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Filter cases by specialty' }), 'Emergency Medicine');
  await user.click(dialog.getByRole('button', { name: 'Select all matching cases' }));
  await user.click(dialog.getByRole('radio', { name: 'Bulk by School/Specialty' }));
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Filter by Specialty Interest' }), 'Internal Medicine');
  await user.click(dialog.getByRole('button', { name: 'Select all students' }));
  expect(dialog.getByRole('checkbox', { name: /First IM/ })).toBeChecked();
  expect(dialog.getByRole('checkbox', { name: /Second IM/ })).toBeChecked();
  expect(dialog.queryByRole('checkbox', { name: /Out of scope|Third OB/ })).toBeNull();

  await user.selectOptions(dialog.getByRole('combobox', { name: 'Timezone' }), 'UTC');
  const start = new Date(Date.now() + 2 * 86400_000);
  const end = new Date(start.getTime() + 3600_000);
  fireEvent.change(dialog.getByLabelText(/^Window Start/), { target: { value: start.toISOString().slice(0, 16) } });
  fireEvent.change(dialog.getByLabelText(/^Window End/), { target: { value: end.toISOString().slice(0, 16) } });
  await user.click(dialog.getByRole('button', { name: 'Create 2 assignments for 2 students' }));
  await waitFor(() => expect(screen.getByText(/Assignment creation confirmed \(2 assignments\)/)).toBeVisible());
  expect(screen.getByText(/1 case for 2 students/)).toBeVisible();
  expect(data.rows.map(({student_id, room_id}) => [student_id, room_id])).toEqual([['s1', 6], ['s2', 6]]);
});

it('uses the actual page length for capped results and lets an admin undo bulk case selection', async () => {
  data.cap = 2;
  const { dialog, user } = await openAssignmentDialog();
  expect(dialog.getByRole('button', { name: /Room SHARED.*Psychiatry/ })).toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'Select all cases' }));
  expect(dialog.getByText('#5 • Room SHARED')).toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'Clear cases' }));
  expect(dialog.queryByText(/#\d+ • Room/)).toBeNull();
  await user.click(dialog.getByRole('radio', { name: 'Bulk by School/Specialty' }));
  await user.click(dialog.getByRole('button', { name: 'Select all students' }));
  expect(dialog.getByText('Select Students (4 selected)')).toBeVisible();
});

it('rejects an incomplete roster and recovers only when a retry returns all records', async () => {
  data.incomplete = true;
  render(<MemoryRouter><AssignmentManager /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent(/incomplete/i);
  expect(screen.queryByRole('button', { name: 'Assign Cases' })).toBeNull();
  data.incomplete = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('button', { name: 'Assign Cases' })).toBeVisible();
  expect(data.rows).toHaveLength(0);
});

it('blocks every request when a school admin has no school, even on a saved feedback link', async () => {
  data.auth.profile = { role: 'school_admin', school_id: null };
  render(<MemoryRouter initialEntries={['/admin/assignments?attempt=qa&panel=feedback']}><AssignmentManager /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent(/school assignment/i);
  expect(data.reads).toHaveLength(0);
  expect(data.rows).toHaveLength(0);
});

it('locks a school admin to the profile school despite a different active school', async () => {
  data.auth.profile.role = 'school_admin';
  data.auth.activeSchoolId = 'other-school';
  const { dialog, user } = await openAssignmentDialog();
  expect(dialog.queryByRole('button', { name: /Room OTHER-SCHOOL/ })).toBeNull();
  await user.click(dialog.getByRole('radio', { name: 'Bulk by School/Specialty' }));
  const school = dialog.getByRole('combobox', { name: 'Filter by School' });
  expect(school).toHaveValue('qa-school');
  expect(school).toBeDisabled();
  expect(dialog.queryByRole('checkbox', { name: /Out of scope/ })).toBeNull();
});

it('matches whole specialty aliases without merging unrelated free text', async () => {
  data.aliases = true;
  const { dialog, user } = await openAssignmentDialog();
  await user.click(dialog.getByRole('radio', { name: 'Bulk by School/Specialty' }));
  for (const [label, names] of [['Internal Medicine', ['Alias 0', 'Alias 1']], ['OBGYN', ['Alias 4', 'Alias 5']]] as const) {
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Filter by Specialty Interest' }), label);
    expect(dialog.getAllByRole('checkbox')).toHaveLength(2);
    for (const name of names) expect(dialog.getByRole('checkbox', { name: new RegExp(name) })).toBeVisible();
  }
});

it('keeps the displayed minimum and order consistent for a three-case schedule', async () => {
  const { dialog, user } = await openAssignmentDialog();
  for (const name of [/Room IM-1/, /Room OB-2/, /Room DUAL-4/]) {
    await user.click(dialog.getByRole('button', { name }));
  }
  expect(dialog.getByText(/Minimum window length is 40 minutes for 3 rooms/)).toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'Move room OB-2 up' }));
  expect(dialog.getByText('#1 • Room OB-2')).toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'Move room OB-2 down' }));
  await user.click(dialog.getByRole('button', { name: 'Remove room DUAL-4' }));
  expect(dialog.getByText(/Minimum window length is 20 minutes for 2 rooms/)).toBeVisible();
  await user.click(dialog.getByRole('radio', { name: 'Bulk by School/Specialty' }));
  await user.click(dialog.getByRole('button', { name: 'Select all students' }));
  await user.click(dialog.getByRole('button', { name: 'Clear students' }));
  expect(dialog.getByText('Select Students (0 selected)')).toBeVisible();
  expect(dialog.getByText('#2 • Room OB-2')).toBeVisible();
  expect(data.rows).toHaveLength(0);
});

it('keeps Library, test and server-excluded rooms out of school bulk selection across specialties',async()=>{
  data.auth.profile = {role:'school_admin',school_id:'qa-school'};
  const {user,dialog}=await openAssignmentDialog();
  await user.selectOptions(dialog.getByRole('combobox',{name:'Filter cases by specialty'}),'Internal Medicine');
  await user.click(dialog.getByRole('button',{name:'Select all matching cases'}));
  await user.selectOptions(dialog.getByRole('combobox',{name:'Filter cases by specialty'}),'');
  await user.click(dialog.getByRole('button',{name:'Select all cases'}));
  expect(dialog.queryAllByText(/Room (101|0101|00|QA-TEMP|SERVER-EXCLUDED|ARCHIVED-5|OTHER-SCHOOL)/)).toHaveLength(0);
  expect(dialog.getAllByText(/^#\d+ • Room /)).toHaveLength(5);
  expect(data.rows).toHaveLength(0);
});

it('selects ten cases per specialty and all 60 without duplicates, preserving the sequence of both labor cases',async()=>{
  data.fullCatalog=true;
  data.auth.profile.role='school_admin';
  data.cap=7;
  const {user,dialog}=await openAssignmentDialog();
  const filter=dialog.getByRole('combobox',{name:'Filter cases by specialty'});
  for(const name of ['Internal Medicine','Psychiatry','Pediatrics','Surgery','Emergency Medicine','Obstetrics and Gynecology']){
    await user.selectOptions(filter,name);
    const cases=dialog.getAllByRole('button',{name:/^Room /});
    expect(cases).toHaveLength(10);
    for(const item of cases)expect(item.textContent).toContain(name);
    await user.click(dialog.getByRole('button',{name:'Select all matching cases'}));
    expect(dialog.getAllByText(/^#\d+ • Room /)).toHaveLength(10);
    await user.click(dialog.getByRole('button',{name:'Clear cases'}));
  }
  await user.selectOptions(filter,'');
  await user.click(dialog.getByRole('button',{name:'Select all cases'}));
  const selected=dialog.getAllByText(/^#\d+ • Room /).map(el=>el.textContent!.split('Room ')[1]);
  expect(new Set(selected).size).toBe(60);
  expect(selected.slice(-7)).toEqual(['L&D 04 A','L&D 04 B','L&D 04 C','L&D 05 A','L&D 05 B','L&D 05 C','L&D 06']);
  expect(data.rows).toHaveLength(0);
},12000);

it.each([Infinity, 37])('resumes a partially confirmed cohort without duplicates or changed dates with a page cap of %s', async cap => {
  data.cap = cap;
  data.largeCohort = true;
  data.interruptAfter = 2;
  const { dialog } = await openAssignmentDialog();
  fireEvent.change(dialog.getByRole('combobox', { name: 'Filter cases by specialty' }), { target: { value: 'Emergency Medicine' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Select all matching cases' }));
  fireEvent.click(dialog.getByRole('radio', { name: 'Bulk by School/Specialty' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Select all students' }));
  fillWindow(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Create 1001 assignments for 1001 students' }));
  const retry = await screen.findByRole('button', { name: 'Retry original assignment request' });
  await waitFor(() => expect(retry).toBeEnabled());
  if (cap === 37) {
    expect(dialog.getByText(/Could not confirm the assignments/)).toBeVisible();
    expect(dialog.queryByText(/Assignment creation failed/i)).toBeNull();
  }
  expect(data.rows.length).toBe(200);
  const initial = data.rows.map(row => ({ ...row }));
  fireEvent.click(retry);
  expect(await screen.findByText(/Assignment creation confirmed \(1001 assignments\)/)).toBeVisible();
  expect(data.rows.slice(0, initial.length)).toEqual(initial);
  expect(data.rows).toHaveLength(1001);
  expect(new Set(data.rows.map(row => row.student_id)).size).toBe(1001);
});

it('stops the cohort after the in-flight batch if the admin leaves the page', async () => {
  data.largeCohort = true;
  const { dialog, unmount } = await openAssignmentDialog();
  data.afterWrite = () => {
    data.afterWrite = undefined;
    unmount();
  };
  fireEvent.change(dialog.getByRole('combobox', { name: 'Filter cases by specialty' }), { target: { value: 'Emergency Medicine' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Select all matching cases' }));
  fireEvent.click(dialog.getByRole('radio', { name: 'Bulk by School/Specialty' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Select all students' }));
  fillWindow(dialog);
  fireEvent.click(dialog.getByRole('button', { name: 'Create 1001 assignments for 1001 students' }));
  await waitFor(() => expect(data.afterWrite).toBeUndefined());
  expect(data.writeSizes).toEqual([100]);
  expect(localStorage.getItem('assignment-create-pending:super-admin-fixture:qa-school')).toBeTruthy();
});

it('explains skipped cases in bulk selection and clears the count when filters change', async () => {
  const { user, dialog } = await openAssignmentDialog();
  const specialty = dialog.getByRole('combobox', { name: 'Filter cases by specialty' });
  await user.selectOptions(specialty, 'Internal Medicine');
  expect(dialog.getByText(/1 case needs orders/)).toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'Select all matching cases' }));
  expect(dialog.getByText('Select Rooms (2 selected)')).toBeVisible();
  await user.selectOptions(specialty, 'Emergency Medicine');
  expect(dialog.queryByText(/needs orders/)).toBeNull();
  expect(dialog.getByText('cardiology · Pulmonary')).toBeVisible();
  expect(data.rows).toHaveLength(0);
});

it.each(['school_admin', 'super_admin'])('resolves specialty labels only from shared room IDs for %s', async role => {
  data.sharedLabels = true;
  data.auth.profile.role = role;
  data.cap = 1;
  const { user, dialog } = await openAssignmentDialog();
  const filter = dialog.getByRole('combobox', { name: 'Filter cases by specialty' });
  expect(dialog.getByRole('button', { name: /Room SHARED.*Psychiatry, Internal Medicine/ })).toBeEnabled();
  expect(within(filter).getAllByRole('option', { name: 'Internal Medicine' })).toHaveLength(1);
  await user.selectOptions(filter, 'Internal Medicine');
  await user.click(dialog.getByRole('button', { name: 'Select all matching cases' }));
  expect(dialog.getByText('#3 • Room SHARED')).toBeVisible();
  expect(dialog.queryByText(/OTHER-SCHOOL|Private specialty/)).toBeNull();
  expect(data.requestedLabels).toEqual([['psych', 'second-im']]);
  expect(data.writeSizes).toEqual([]);
});

it('distinguishes an inaccessible shared label from a room with no specialty', async () => {
  data.sharedLabels = true;
  data.hideLabel = true;
  data.auth.profile.role = 'school_admin';
  const { dialog } = await openAssignmentDialog();
  expect(dialog.getByRole('button', { name: /Room SHARED.*Internal Medicine.*Specialty unavailable/ })).toBeEnabled();
  expect(dialog.queryByText(/Private specialty/)).toBeNull();
  expect(data.writeSizes).toEqual([]);
});

it('deduplicates specialty aliases on the assignment list and matches both room IDs', async () => {
  data.sharedLabels = true;
  data.auth.activeSchoolId = null;
  render(<MemoryRouter><AssignmentManager /></MemoryRouter>);
  const select = await screen.findByRole('combobox', { name: 'Specialty' });
  expect(within(select).getAllByRole('option', { name: /^(Internal Medicine|IM)$/ })).toHaveLength(1);
  fireEvent.change(select, { target: { value: 'Internal Medicine' } });
  const rooms = within(screen.getByRole('combobox', { name: 'Room' }));
  expect(rooms.getByRole('option', { name: 'Room SHARED' })).toBeVisible();
  expect(rooms.getByRole('option', { name: 'Room IM-1' })).toBeVisible();
  expect(rooms.queryByRole('option', { name: 'Room EM-6' })).toBeNull();
  expect(data.requestedLabels).toEqual([]);
});

it('counts only actual recipients and explains missing inputs until ready', async () => {
  const { user, dialog } = await openAssignmentDialog();
  const submit = () => dialog.getByRole('button', { name: /^Create / });
  expect(submit()).toBeDisabled();
  expect(submit()).toHaveAccessibleDescription(/select a student/i);
  await user.click(dialog.getByRole('button', { name: /Room IM-1/ }));
  expect(submit()).toBeDisabled();
  expect(submit()).not.toHaveTextContent('Create 1 assignment');
  await user.click(dialog.getByRole('button', { name: /First IM/ }));
  expect(submit()).toHaveTextContent('Create 1 assignment');
  expect(submit()).toHaveAccessibleDescription(/window start and end/i);
  expect(submit()).toBeDisabled();
  fillWindow(dialog);
  expect(submit()).toBeEnabled();
  await user.click(dialog.getByRole('button', { name: 'Clear cases' }));
  expect(submit()).toBeDisabled();
  expect(submit()).toHaveAccessibleDescription(/select at least one case/i);
  expect(data.rows).toHaveLength(0);
});

it('removes the bulk count and disables submission as soon as the students are cleared', async () => {
  const { user, dialog } = await openAssignmentDialog();
  await user.click(dialog.getByRole('radio', { name: 'Bulk by School/Specialty' }));
  await user.click(dialog.getByRole('button', { name: /Room IM-1/ }));
  fillWindow(dialog);
  const submit = () => dialog.getByRole('button', { name: /^Create / });
  expect(submit()).toBeDisabled();
  await user.click(dialog.getByRole('button', { name: 'Select all students' }));
  expect(submit()).toBeEnabled();
  expect(submit()).toHaveTextContent(/for \d+ students/);
  await user.click(dialog.getByRole('button', { name: 'Clear students' }));
  expect(submit()).toBeDisabled();
  expect(submit()).toHaveAccessibleDescription(/select at least one student/i);
  expect(data.rows).toHaveLength(0);
});

