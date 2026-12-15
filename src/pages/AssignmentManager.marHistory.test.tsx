import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Synthetic only. The Assign Cases form (ordinary and bulk) must create every new assignment through the explicit
// versioned path so the assignment keeps its frozen MAR history:
//   * a room with a published authored MAR version (automatic source, also used for packets published by a
//     Super Admin) -> create_assignment_with_mar_materialization with that version;
//   * a room with only an accepted manual packet -> insert pinned to the packet case version (the AFTER INSERT
//     trigger freezes the packet into manual_mar_assignment_snapshots);
//   * a room without MAR -> the unchanged unversioned insert.
const recent = new Date().toISOString();
const orders = { labs: [{ name: 'CBC', type: 'lab' }] };
type Row = Record<string, unknown>;
const mocks = vi.hoisted(() => ({
  auth: {
    user: { id: 'syn-admin-a' },
    profile: { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' } as Record<string, unknown>,
    activeSchoolId: null as string | null,
    setActiveSchoolId: () => undefined,
  },
  inserts: [] as Array<Array<Record<string, unknown>>>,
  rows: [] as Array<Record<string, unknown>>,
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  profiles: [] as Array<Record<string, unknown>>,
  rooms: [] as Array<Record<string, unknown>>,
  published: {} as Record<number, string>,
  packets: {} as Record<number, string>,
  packetScopeRefused: new Set<number>(),
  lookupFails: false,
  // 'commit-then-lose': the RPC commits but the response is lost; 'lose-before-commit': nothing is committed.
  loseNextMaterialize: null as null | 'commit-then-lose' | 'lose-before-commit',
  loseNextInsert: null as null | 'commit-then-lose',
  operations: new Map<string, { envelope: string; result: unknown }>(),
}));

const err = (code: string, message: string) => ({ data: null, error: { code, message } });
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('../lib/supabase', () => ({ supabase: {
  rpc: (name: string, args: Record<string, unknown> = {}) => {
    mocks.rpcCalls.push({ name, args });
    if (name === 'get_mar_published_case_version') {
      if (mocks.lookupFails) return Promise.resolve(err('', 'TypeError: Failed to fetch'));
      const version = mocks.published[Number(args.p_room_id)];
      return Promise.resolve({ data: version ? { caseVersion: version, contentHash: 'h', orderCount: 0, eventCount: 2 } : {}, error: null });
    }
    if (name === 'get_manual_mar_packet') {
      const roomId = Number(args.p_room_id);
      if (mocks.packetScopeRefused.has(roomId)) return Promise.resolve(err('P0001', 'MANUAL_MAR_SCHOOL_SCOPE_MISMATCH'));
      const version = mocks.packets[roomId];
      return Promise.resolve({ data: version && version === args.p_case_version ? { id: `packet-${roomId}`, caseVersion: version, revision: 1, events: [{}] } : null, error: null });
    }
    if (name === 'create_assignment_with_mar_materialization') {
      const envelope = JSON.stringify({ ...args, p_request_id: undefined });
      const prior = mocks.operations.get(String(args.p_request_id));
      if (mocks.loseNextMaterialize === 'lose-before-commit') {
        mocks.loseNextMaterialize = null;
        return Promise.resolve(err('', 'TypeError: Failed to fetch'));
      }
      if (prior) {
        if (prior.envelope !== envelope) return Promise.resolve(err('P0001', 'MAR_MATERIALIZATION_RETRY_MISMATCH'));
        return Promise.resolve({ data: prior.result, error: null });
      }
      if (mocks.rows.some((row) => row.id === args.p_assignment_id)) return Promise.resolve(err('P0001', 'MAR_ASSIGNMENT_ALREADY_EXISTS'));
      const result = { assignmentId: args.p_assignment_id, caseVersion: args.p_case_version, eventCount: 2 };
      mocks.rows.push({
        id: args.p_assignment_id, student_id: args.p_student_id, room_id: args.p_room_id, assigned_by: mocks.auth.user.id, status: 'assigned',
        effective_date: args.p_effective_date, window_start: args.p_window_start, window_end: args.p_window_end, school_id: args.p_school_id,
        case_key_version: args.p_case_version, via: 'rpc',
      });
      mocks.operations.set(String(args.p_request_id), { envelope, result });
      if (mocks.loseNextMaterialize === 'commit-then-lose') {
        mocks.loseNextMaterialize = null;
        return Promise.resolve(err('', 'TypeError: Failed to fetch'));
      }
      return Promise.resolve({ data: result, error: null });
    }
    return Promise.resolve(err('PGRST202', 'function missing'));
  },
  functions: { invoke: vi.fn() },
  from: (table: string) => {
    let selected = '';
    let inIds: unknown[] | null = null;
    const query: Record<string, unknown> = {};
    ['eq', 'order', 'or', 'range', 'neq', 'is', 'limit'].forEach((name) => { query[name] = () => query; });
    query.in = (_col: string, ids: unknown[]) => { inIds = ids; return query; };
    query.select = (cols?: string) => { selected = cols ?? ''; return query; };
    query.maybeSingle = () => Promise.resolve({ data: null, error: null });
    query.insert = (rows: Row[]) => {
      const duplicate = rows.find((row) => mocks.rows.some((existing) => existing.id === row.id));
      if (duplicate) return Promise.resolve({ error: { code: '23505', message: 'duplicate key value violates unique constraint' } });
      mocks.inserts.push(rows);
      mocks.rows.push(...rows.map((row) => ({ ...row, case_key_version: row.case_key_version ?? null, via: 'insert' })));
      if (mocks.loseNextInsert === 'commit-then-lose') {
        mocks.loseNextInsert = null;
        return Promise.resolve({ error: { code: '', message: 'TypeError: Failed to fetch' } });
      }
      return Promise.resolve({ error: null });
    };
    query.then = (resolve: (value: unknown) => unknown) => {
      let data: unknown = [];
      if (table === 'profiles') data = mocks.profiles;
      if (table === 'rooms') data = mocks.rooms;
      if (table === 'student_room_assignments' && inIds && /^id/.test(selected)) {
        data = mocks.rows.filter((row) => inIds!.includes(row.id)).map((row) => ({ id: row.id, case_key_version: row.case_key_version }));
      }
      return Promise.resolve({ data, error: null }).then(resolve);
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
  mocks.rows = [];
  mocks.rpcCalls = [];
  mocks.operations = new Map();
  mocks.loseNextMaterialize = null;
  mocks.loseNextInsert = null;
  mocks.lookupFails = false;
  mocks.auth.user = { id: 'syn-admin-a' };
  mocks.auth.profile = { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' };
  mocks.profiles = [
    { id: 'syn-student-a1', full_name: 'Synthetic Student A1', role: 'student', school_id: 'syn-school-a', study_year: 1, created_at: recent },
    { id: 'syn-student-a2', full_name: 'Synthetic Student A2', role: 'student', school_id: 'syn-school-a', study_year: 1, created_at: recent },
  ];
  mocks.rooms = [
    room(11, 'SYN-AUTO', 'syn-school-a', null),
    room(12, 'SYN-MANUAL', 'syn-school-a', null),
    room(13, 'SYN-NOMAR', 'syn-school-a', null),
    room(204, '204', 'syn-school-c', []),
  ];
  mocks.published = { 11: 'room-11-mar-v1', 204: 'room-204-manual-r1' };
  mocks.packets = { 12: 'room-12-mar-v1', 204: 'room-204-mar-v1' };
  mocks.packetScopeRefused = new Set();
});

const openAssign = async () => {
  render(<MemoryRouter><AssignmentManager /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /Assign Cases/ }));
  await screen.findByRole('heading', { name: 'Assign Case' });
  await waitFor(() => expect(screen.queryAllByRole('button', { name: /^Room / }).length).toBeGreaterThan(0));
};
const pickRooms = (labels: RegExp[]) => labels.forEach((label) => fireEvent.click(screen.getByRole('button', { name: label })));
const setWindow = () => {
  const inputs = document.querySelectorAll('input[type="datetime-local"]');
  fireEvent.change(inputs[0], { target: { value: '2031-03-03T09:00' } });
  fireEvent.change(inputs[1], { target: { value: '2031-03-03T15:00' } });
};
const submit = () => fireEvent.click(screen.getByRole('button', { name: /^Create \d+ assignment/ }));
const materializeCalls = () => mocks.rpcCalls.filter((call) => call.name === 'create_assignment_with_mar_materialization');
const rowsFor = (roomId: number) => mocks.rows.filter((row) => row.room_id === roomId);

describe('Assign Cases keeps frozen MAR history for new assignments', () => {
  it('ordinary: automatic, manual and no-MAR rooms each take their versioned (or unchanged) path', async () => {
    await openAssign();
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Student A1/ }));
    pickRooms([/Room SYN-AUTO/, /Room SYN-MANUAL/, /Room SYN-NOMAR/]);
    setWindow();
    submit();
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/);

    expect(mocks.rows).toHaveLength(3);
    const [auto] = rowsFor(11);
    expect(auto).toMatchObject({ via: 'rpc', case_key_version: 'room-11-mar-v1', student_id: 'syn-student-a1', school_id: 'syn-school-a' });
    expect(materializeCalls()).toHaveLength(1);
    expect(materializeCalls()[0].args).toMatchObject({ p_assignment_id: auto.id, p_room_id: 11, p_case_version: 'room-11-mar-v1', p_student_id: 'syn-student-a1', p_school_id: 'syn-school-a' });
    expect(materializeCalls()[0].args.p_request_id).toEqual(expect.any(String));
    expect(materializeCalls()[0].args.p_window_start).toBe(auto.window_start);

    const [manual] = rowsFor(12);
    expect(manual).toMatchObject({ via: 'insert', case_key_version: 'room-12-mar-v1', assigned_by: 'syn-admin-a', status: 'assigned' });
    const [plain] = rowsFor(13);
    expect(plain).toMatchObject({ via: 'insert', case_key_version: null });
    const plainInsert = mocks.inserts.flat().find((row) => row.room_id === 13)!;
    expect(Object.keys(plainInsert).sort()).toEqual(['assigned_by', 'effective_date', 'id', 'room_id', 'school_id', 'status', 'student_id', 'window_end', 'window_start']);
    // Windows are the form's window for every row, whichever path created it.
    expect(new Set(mocks.rows.map((row) => `${row.window_start}|${row.window_end}`)).size).toBe(1);
  });

  it('bulk: every learner x room gets its versioned path, shared case 204 included', async () => {
    mocks.auth.user = { id: 'syn-super' };
    mocks.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    await openAssign();
    fireEvent.click(screen.getByRole('radio', { name: /Bulk/ }));
    for (const name of ['Synthetic Student A1', 'Synthetic Student A2']) {
      const label = screen.getAllByText(name).map((node) => node.closest('label')).find(Boolean)!;
      fireEvent.click(within(label).getByRole('checkbox'));
    }
    pickRooms([/Room SYN-AUTO/, /Room SYN-MANUAL/, /Room SYN-NOMAR/, /Room 204/]);
    setWindow();
    submit();
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/);
    expect(mocks.rows).toHaveLength(8);
    expect(materializeCalls()).toHaveLength(4);
    expect(rowsFor(204).map((row) => [row.via, row.case_key_version])).toEqual([['rpc', 'room-204-manual-r1'], ['rpc', 'room-204-manual-r1']]);
    expect(rowsFor(11).every((row) => row.via === 'rpc' && row.case_key_version === 'room-11-mar-v1')).toBe(true);
    expect(rowsFor(12).every((row) => row.via === 'insert' && row.case_key_version === 'room-12-mar-v1')).toBe(true);
    expect(rowsFor(13).every((row) => row.via === 'insert' && row.case_key_version === null)).toBe(true);
    expect(new Set(materializeCalls().map((call) => call.args.p_request_id)).size).toBe(4);
  });

  it('lost response after commit: retry reads back and creates no duplicate', async () => {
    mocks.loseNextMaterialize = 'commit-then-lose';
    await openAssign();
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Student A1/ }));
    pickRooms([/Room SYN-AUTO/, /Room SYN-MANUAL/]);
    setWindow();
    submit();
    expect(await screen.findByText(/original request is retained/)).toBeInTheDocument();
    const committed = mocks.rows.length;
    submit();
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/);
    expect(mocks.rows).toHaveLength(2);
    expect(committed).toBeGreaterThanOrEqual(1);
    expect(new Set(mocks.rows.map((row) => row.id)).size).toBe(2);
    expect(rowsFor(11)).toHaveLength(1);
    expect(rowsFor(11)[0]).toMatchObject({ via: 'rpc', case_key_version: 'room-11-mar-v1' });
  });

  it('lost response before commit: retry repeats the SAME request id and envelope', async () => {
    mocks.loseNextMaterialize = 'lose-before-commit';
    await openAssign();
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Student A1/ }));
    pickRooms([/Room SYN-AUTO/]);
    setWindow();
    submit();
    expect(await screen.findByText(/original request is retained/)).toBeInTheDocument();
    expect(mocks.rows).toHaveLength(0);
    submit();
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/);
    expect(mocks.rows).toHaveLength(1);
    const calls = materializeCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1].args).toEqual(calls[0].args);
  });

  it('lost insert response for a manual-packet room: retry creates no duplicate and keeps the version', async () => {
    mocks.loseNextInsert = 'commit-then-lose';
    await openAssign();
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Student A1/ }));
    pickRooms([/Room SYN-MANUAL/]);
    setWindow();
    submit();
    expect(await screen.findByText(/original request is retained/)).toBeInTheDocument();
    submit();
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/);
    expect(mocks.rows).toHaveLength(1);
    expect(mocks.rows[0]).toMatchObject({ case_key_version: 'room-12-mar-v1' });
  });

  it('a failed MAR lookup creates nothing and keeps the draft', async () => {
    mocks.lookupFails = true;
    await openAssign();
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Student A1/ }));
    pickRooms([/Room SYN-AUTO/]);
    setWindow();
    submit();
    expect((await screen.findAllByText(/MAR_HISTORY_LOOKUP_FAILED/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/original request is retained/)).not.toBeInTheDocument();
    expect(mocks.rows).toHaveLength(0);
    expect(materializeCalls()).toHaveLength(0);
  });

  it('school admin of another school on a shared case without a published version: pinned to the room case key', async () => {
    mocks.published = {};
    mocks.packetScopeRefused = new Set([204]);
    await openAssign();
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Student A1/ }));
    pickRooms([/Room 204/]);
    setWindow();
    submit();
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/);
    expect(mocks.rows).toHaveLength(1);
    // The server trigger freezes the packet if it exists; the admin never needs to read it.
    expect(mocks.rows[0]).toMatchObject({ via: 'insert', case_key_version: 'room-204-mar-v1' });
    expect(materializeCalls()).toHaveLength(0);
  });
});
