import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Synthetic only. School A admin; rooms owned by A, shared with all ('{}'), Room 101 (shared),
// restricted to school B (NULL list = primary only) and listed for B only.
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
  rpc: () => Promise.resolve({ data: null, error: null }),
  functions: { invoke: vi.fn() },
  from: (table: string) => {
    let selected = '';
    const query: Record<string, unknown> = {};
    ['eq', 'order', 'or', 'in', 'range', 'neq', 'is', 'limit'].forEach((name) => { query[name] = () => query; });
    query.select = (cols?: string) => { selected = cols ?? ''; return query; };
    query.maybeSingle = () => Promise.resolve({ data: null, error: null });
    query.insert = (rows: Record<string, unknown>[]) => { mocks.inserts.push(rows); mocks.inserted.push(...rows); return Promise.resolve({ error: null }); };
    query.then = (resolve: (value: unknown) => unknown) => {
      let data: unknown = [];
      if (table === 'profiles') data = mocks.profiles;
      if (table === 'rooms') data = mocks.rooms;
      if (table === 'student_room_assignments') data = selected === 'id' ? mocks.inserted.map((row) => ({ id: row.id })) : [];
      return Promise.resolve({ data, error: null }).then(resolve);
    };
    return query;
  },
} }));
import AssignmentManager from './AssignmentManager';

const room = (id: number, room_number: string, school_id: string, available_school_ids: string[] | null) =>
  ({ id, room_number, school_id, available_school_ids, is_active: true, orders_config: orders, learner_program: 'medical', difficulty_level: 'beginner' });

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
    room(1, 'QA-OWN-A', 'syn-school-a', null),
    room(2, 'QA-SHARED-ALL', 'syn-school-c', []),
    room(3, '101', 'syn-school-c', []),
    room(4, 'QA-RESTRICTED-B', 'syn-school-b', null),
    room(5, 'QA-LISTED-B', 'syn-school-c', ['syn-school-b']),
  ];
});

const openAssign = async () => {
  render(<MemoryRouter><AssignmentManager /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /Assign Cases/ }));
  return screen.findByRole('heading', { name: 'Assign Case' });
};
const roomButtons = () => screen.queryAllByRole('button', { name: /^Room / }).map((b) => b.textContent ?? '');

const fillAndSubmit = async (studentName: string, roomLabel: RegExp) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(studentName) }));
  fireEvent.click(screen.getByRole('button', { name: roomLabel }));
  const inputs = document.querySelectorAll('input[type="datetime-local"]');
  fireEvent.change(inputs[0], { target: { value: '2031-03-03T09:00' } });
  fireEvent.change(inputs[1], { target: { value: '2031-03-03T12:00' } });
  fireEvent.click(screen.getByRole('button', { name: /^Create 1 assignment$/ }));
};

describe('Assignment path for school admins', () => {
  it('lists only cases visible to the admin school (owned, all-schools, Room 101), never other schools’ restricted cases', async () => {
    await openAssign();
    const labels = roomButtons().join('\n');
    expect(labels).toMatch(/Room QA-OWN-A/);
    expect(labels).toMatch(/Room QA-SHARED-ALL/);
    expect(labels).toMatch(/Room 101/);
    expect(labels).not.toMatch(/QA-RESTRICTED-B/);
    expect(labels).not.toMatch(/QA-LISTED-B/);
  });

  it('super admin still sees every room (unchanged)', async () => {
    mocks.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    await openAssign();
    expect(roomButtons()).toHaveLength(5);
  });

  it('assigns a shared case to an own-school student: exactly one row, school = student school', async () => {
    await openAssign();
    await fillAndSubmit('Synthetic Student A', /Room QA-SHARED-ALL/);
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    expect(mocks.inserts[0]).toHaveLength(1);
    expect(mocks.inserts[0][0]).toMatchObject({ student_id: 'syn-student-a', room_id: 2, school_id: 'syn-school-a', assigned_by: 'syn-admin-a' });
  });

  it('refuses a cross-school assignment before any write', async () => {
    await openAssign();
    await fillAndSubmit('Synthetic Student B', /Room QA-SHARED-ALL/);
    expect(await screen.findByText(/only assign cases to students at your own school/)).toBeInTheDocument();
    expect(screen.getByText(/ASSIGNMENT_CROSS_SCHOOL/)).toBeInTheDocument();
    expect(mocks.inserts).toHaveLength(0);
  });
});
