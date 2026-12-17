import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Synthetic only. Ordinary class assignment picker (item 15): eligible active teaching cases only.
// Categories mirror supabase/tests/fixtures/class-assignment-eligibility-seed.sql + admin-patients-seed.sql.
const recent = new Date().toISOString();
const orders = { labs: [{ name: 'CBC', type: 'lab' }] };
const A = 'syn-school-a', B = 'syn-school-b', C = 'syn-school-content', F = 'syn-school-restricted', QA = 'syn-school-qa';
const mocks = vi.hoisted(() => ({
  auth: {
    user: { id: 'syn-admin-a' },
    profile: { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' } as Record<string, unknown>,
    activeSchoolId: null as string | null,
    setActiveSchoolId: () => undefined,
  },
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rpcMode: 'server' as 'server' | 'missing' | 'error',
  serverLists: {} as Record<string, string[]>,
  inserts: [] as Array<Record<string, unknown>[]>,
  inserted: [] as Array<Record<string, unknown>>,
  profiles: [] as Array<Record<string, unknown>>,
  rooms: [] as Array<Record<string, unknown>>,
  schools: [] as Array<Record<string, unknown>>,
}));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('../lib/supabase', () => ({ supabase: {
  rpc: (fn: string, args: Record<string, unknown>) => {
    mocks.rpcCalls.push({ fn, args });
    if (fn !== 'list_class_assignable_rooms') return Promise.resolve({ data: null, error: null });
    if (mocks.rpcMode === 'missing') return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    if (mocks.rpcMode === 'error') return Promise.resolve({ data: null, error: { code: '500', message: 'synthetic outage' } });
    const key = (args.p_school_id as string | null) ?? 'all';
    const numbers = mocks.serverLists[key] ?? [];
    const data = mocks.rooms.filter((room) => numbers.includes(room.room_number as string)).map((room) => ({ room_id: room.id }));
    return Promise.resolve({ data, error: null });
  },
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
      if (table === 'schools') data = mocks.schools;
      if (table === 'student_room_assignments') data = selected === 'id, case_key_version' ? mocks.inserted.map(row => ({ id: row.id, case_key_version: row.case_key_version ?? null })) : [];
      return Promise.resolve({ data, count:Array.isArray(data)?data.length:0, error: null }).then(resolve);
    };
    return query;
  },
} }));
import AssignmentManager from './AssignmentManager';

let nextId = 1;
const room = (room_number: string, school_id: string, available_school_ids: string[] | null, extra: Record<string, unknown> = {}) =>
  ({ id: room_number === '00' ? 113 : nextId++, room_number, school_id, available_school_ids, is_active: true, patient_id: `chart-${room_number}`,
    orders_config: orders, learner_program: 'medical', difficulty_level: 'beginner', ...extra });

const REGULAR = ['204', 'ED 21', 'L&D 04 A', 'L&D 04 B', 'L&D 04 C'];
// Expected lists = the server rule (same expectations as supabase/tests/class-assignment-eligibility.integration.sql).
const EXPECTED = {
  A: [...REGULAR, 'A-LOCAL-1', 'R-LIST'],
  B: [...REGULAR, 'B-PRIV'],
  F: [...REGULAR, 'R-LIST', 'R-PRIM'],
  all: [...REGULAR, 'A-LOCAL-1', 'B-PRIV', 'R-LIST', 'R-PRIM'],
};
const NEVER = ['00', '0101', 'QA-LIB-1', 'Q-101', '101', 'ARCH-1', 'DEL-1', 'EMPTY-1', 'LIB-77', 'QA-OWN-A'];

beforeEach(() => {
  window.localStorage.clear();
  nextId = 1;
  mocks.inserts = [];
  mocks.inserted = [];
  mocks.rpcCalls = [];
  mocks.rpcMode = 'server';
  mocks.serverLists = { [A]: EXPECTED.A, [B]: EXPECTED.B, [F]: EXPECTED.F, all: EXPECTED.all, [C]: REGULAR };
  mocks.auth.profile = { id: 'syn-admin-a', role: 'school_admin', school_id: A };
  mocks.auth.user = { id: 'syn-admin-a' };
  mocks.auth.activeSchoolId = null;
  mocks.schools = [
    { id: A, name: 'Synthetic Academy A' }, { id: B, name: 'Synthetic Academy B' }, { id: C, name: 'Synthetic Content Library' },
    { id: F, name: 'Synthetic Restricted Partner' }, { id: QA, name: 'Synthetic QA Campus (Synthetic)' },
  ];
  mocks.profiles = [
    { id: 'syn-student-a', full_name: 'Synthetic Student A', role: 'student', school_id: A, study_year: 1, created_at: recent },
    { id: 'syn-student-b', full_name: 'Synthetic Student B', role: 'student', school_id: B, study_year: 1, created_at: recent },
  ];
  mocks.rooms = [
    ...REGULAR.map((n) => room(n, C, [], n.startsWith('L&D 04') ? { patient_id: 'chart-ld04-staged' } : {})),
    room('101', C, []),
    room('00', C, []),
    room('0101', C, []),
    room('QA-LIB-1', C, []),
    room('Q-101', QA, []),
    room('ARCH-1', C, [], { is_active: false }),
    room('DEL-1', C, []), // chart deleted: only the server can see it
    room('EMPTY-1', C, [], { patient_id: null }),
    room('LIB-77', C, []), // chart owned by a QA school: only the server can see it
    room('R-PRIM', F, null),
    room('R-LIST', F, [F, A]),
    room('B-PRIV', B, [B]),
    room('A-LOCAL-1', A, null),
    room('QA-OWN-A', A, null, { patient_id: null }),
  ];
});

const openAssign = async () => {
  render(<MemoryRouter><AssignmentManager /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /Assign Cases/ }));
  await screen.findByRole('heading', { name: 'Assign Cases' });
};
const pickerRooms = () => screen.queryAllByRole('button', { name: /^Room / })
  .map((button) => (button.querySelector('.font-medium')?.textContent ?? '').replace(/^Room /, ''))
  .sort();
const sorted = (list: string[]) => [...list].sort();

const fillAndSubmit = async (studentName: string, roomNumber: string) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(studentName) }));
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Room ${roomNumber}\\b`) }));
  const inputs = document.querySelectorAll('input[type="datetime-local"]');
  fireEvent.change(inputs[0], { target: { value: '2031-03-03T09:00' } });
  fireEvent.change(inputs[1], { target: { value: '2031-03-03T12:00' } });
  fireEvent.click(screen.getByRole('button', { name: /^Create 1 assignment$/ }));
};

describe('Ordinary class assignment picker: eligible active teaching cases only', () => {
  it('school admin A: exact list (all-school defaults + own local + listed), nothing ineligible', async () => {
    await openAssign();
    await waitFor(() => expect(pickerRooms()).toEqual(sorted(EXPECTED.A)));
    for (const n of NEVER) expect(pickerRooms()).not.toContain(n);
    expect(mocks.rpcCalls.find((call) => call.fn === 'list_class_assignable_rooms')?.args).toEqual({ p_school_id: A });
  });

  it('school admin B: exact list differs by scope (B-PRIV; no A-LOCAL-1 / R-LIST)', async () => {
    mocks.auth.profile = { id: 'syn-admin-b', role: 'school_admin', school_id: B };
    mocks.auth.user = { id: 'syn-admin-b' };
    await openAssign();
    await waitFor(() => expect(pickerRooms()).toEqual(sorted(EXPECTED.B)));
  });

  it.each([
    ['school A', A, EXPECTED.A],
    ['school B', B, EXPECTED.B],
    ['Restricted Partner', F, EXPECTED.F],
    ['Content Library', C, REGULAR],
    ['all schools', null, EXPECTED.all],
  ])('Super Admin selecting %s: exact list', async (_label, schoolId, expected) => {
    mocks.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    mocks.auth.user = { id: 'syn-super' };
    mocks.auth.activeSchoolId = schoolId;
    await openAssign();
    await waitFor(() => expect(pickerRooms()).toEqual(sorted(expected)));
    expect(mocks.rpcCalls.find((call) => call.fn === 'list_class_assignable_rooms')?.args).toEqual({ p_school_id: schoolId });
  });

  it('client mirror still removes 00/0101/QA/101 even if the server list contained them', async () => {
    mocks.serverLists[A] = [...EXPECTED.A, '00', '0101', 'QA-LIB-1', '101', 'EMPTY-1', 'ARCH-1', 'B-PRIV'];
    await openAssign();
    await waitFor(() => expect(pickerRooms()).toEqual(sorted(EXPECTED.A)));
  });

  it('server list unavailable: no rooms offered (fail closed), retry recovers', async () => {
    mocks.rpcMode = 'error';
    await openAssign();
    expect(await screen.findByText(/Eligible cases could not be loaded/)).toBeInTheDocument();
    expect(pickerRooms()).toEqual([]);
    mocks.rpcMode = 'server';
    fireEvent.click(screen.getByRole('button', { name: /Retry eligible cases/ }));
    await waitFor(() => expect(pickerRooms()).toEqual(sorted(EXPECTED.A)));
  });

  it('server rule not deployed (function missing): client mirror only, still no 00/0101/QA/101/no-chart/archived/invisible', async () => {
    mocks.rpcMode = 'missing';
    await openAssign();
    // DEL-1 (deleted chart) and LIB-77 (QA-owned chart) are only detectable on the server.
    await waitFor(() => expect(pickerRooms()).toEqual(sorted([...EXPECTED.A, 'DEL-1', 'LIB-77'])));
  });

  it('school admin A: valid own-school assignment creates exactly one row', async () => {
    await openAssign();
    await waitFor(() => expect(pickerRooms()).toContain('A-LOCAL-1'));
    await fillAndSubmit('Synthetic Student A', 'A-LOCAL-1');
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    expect(mocks.inserts[0]).toHaveLength(1);
    expect(mocks.inserts[0][0]).toMatchObject({ student_id: 'syn-student-a', school_id: A, assigned_by: 'syn-admin-a' });
  });

  it('Super Admin (all schools): a room not visible to the learner school is refused before any write', async () => {
    mocks.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    mocks.auth.user = { id: 'syn-super' };
    await openAssign();
    await waitFor(() => expect(pickerRooms()).toContain('A-LOCAL-1'));
    await fillAndSubmit('Synthetic Student B', 'A-LOCAL-1');
    expect(await screen.findByText(/ROOM_NOT_VISIBLE_TO_SCHOOL/)).toBeInTheDocument();
    expect(mocks.inserts).toHaveLength(0);
  });

  it('Super Admin (all schools): valid assignment uses the learner school, one row', async () => {
    mocks.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    mocks.auth.user = { id: 'syn-super' };
    await openAssign();
    await waitFor(() => expect(pickerRooms()).toContain('B-PRIV'));
    await fillAndSubmit('Synthetic Student B', 'B-PRIV');
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    expect(mocks.inserts[0][0]).toMatchObject({ student_id: 'syn-student-b', school_id: B });
  });
});
