import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  // Per-lookup errors keyed by `${rpcName}:${roomId}` or `${rpcName}:*` (e.g. PGRST202 schema-cache miss).
  lookupErrors: {} as Record<string, { code: string; message: string }>,
  // While set, every MAR lookup waits for it (simulates a slow lookup so a second click can land mid-run).
  lookupGate: null as Promise<void> | null,
  // Emulates PostgREST db-max-rows: a single read never returns more than this many rows.
  maxRowsPerRead: Number.POSITIVE_INFINITY,
  readInSizes: [] as number[],
  readRowCounts: [] as number[],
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
  rpc: async (name: string, args: Record<string, unknown> = {}) => {
    if (name === 'list_class_assignable_rooms') return { data: mocks.rooms.map(room => ({ room_id: room.id })), error: null };
    mocks.rpcCalls.push({ name, args });
    if (name === 'get_mar_published_case_version' || name === 'get_manual_mar_packet') {
      if (mocks.lookupGate) await mocks.lookupGate;
      const forced = mocks.lookupErrors[`${name}:${Number(args.p_room_id)}`] ?? mocks.lookupErrors[`${name}:*`];
      if (forced) return { data: null, error: forced };
    }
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
    let limit: number | null = null;
    ['eq', 'order', 'or', 'range', 'neq', 'is'].forEach((name) => { query[name] = () => query; });
    query.limit = (count: number) => { limit = count; return query; };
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
        const wanted = new Set(inIds);
        const matched = mocks.rows.filter((row) => wanted.has(row.id)).map((row) => ({ id: row.id, case_key_version: row.case_key_version }));
        const capped = matched.slice(0, Math.min(mocks.maxRowsPerRead, limit ?? Number.POSITIVE_INFINITY));
        mocks.readInSizes.push(inIds.length);
        mocks.readRowCounts.push(capped.length);
        data = capped;
      }
      return Promise.resolve({ data, count: Array.isArray(data) ? data.length : 0, error: null }).then(resolve);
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
  mocks.lookupErrors = {};
  mocks.lookupGate = null;
  mocks.maxRowsPerRead = Number.POSITIVE_INFINITY;
  mocks.readInSizes = [];
  mocks.readRowCounts = [];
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
    room(404, 'L&D 04 A', 'syn-school-a', null),
  ];
  mocks.published = { 11: 'room-11-mar-v1', 204: 'room-204-manual-r1', 404: 'room-404-mar-v1' };
  mocks.packets = { 12: 'room-12-mar-v1', 204: 'room-204-mar-v1' };
  mocks.packetScopeRefused = new Set();
});

const openAssign = async () => {
  render(<MemoryRouter><AssignmentManager /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /Assign Cases/ }));
  await screen.findByRole('heading', { name: 'Assign Cases' });
  await waitFor(() => expect(screen.queryAllByRole('button', { name: /^Room / }).length).toBeGreaterThan(0));
};
const pickRooms = (labels: RegExp[]) => labels.forEach((label) => fireEvent.click(screen.getByRole('button', { name: label })));
const setWindow = () => {
  const inputs = document.querySelectorAll('input[type="datetime-local"]');
  fireEvent.change(inputs[0], { target: { value: '2031-03-03T09:00' } });
  fireEvent.change(inputs[1], { target: { value: '2031-03-03T15:00' } });
};
const submit = () => fireEvent.click(screen.getByRole('button', { name: /^(Create \d+ assignment|Retry original assignment request)/ }));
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

  it('stops before saving the rest of a cohort if a recovered row has the wrong version', async () => {
    mocks.loseNextMaterialize = 'commit-then-lose';
    await openAssign();
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Student A1/ }));
    pickRooms([/Room SYN-AUTO/, /Room SYN-MANUAL/]);
    setWindow();
    submit();
    await screen.findByText(/original request is retained/);
    expect(mocks.rows).toHaveLength(1);
    mocks.rows[0].case_key_version = 'different-version';
    submit();
    await screen.findByText(/ASSIGNMENT_MAR_VERSION_MISMATCH/);
    expect(mocks.rows).toHaveLength(1);
    expect(materializeCalls()).toHaveLength(1);
    expect(mocks.inserts).toHaveLength(0);
  });

  it('stops before the next room lookup when leaving during the first one', async () => {
    const gate = deferred();
    mocks.lookupGate = gate.promise;
    await openAssign();
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Student A1/ }));
    pickRooms([/Room SYN-AUTO/, /Room SYN-MANUAL/]);
    setWindow();
    submit();
    await waitFor(() => expect(mocks.rpcCalls.some(c => c.name === 'get_mar_published_case_version')).toBe(true));
    cleanup();
    mocks.lookupGate = null;
    gate.release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(mocks.rpcCalls.filter(c => c.name === 'get_mar_published_case_version')).toHaveLength(1);
    expect(writes()).toBe(0);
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

// Hardening for three defects reproduced on 6ee4a46 with synthetic data (failing-first).
const selectBulk = (names: string[]) => {
  fireEvent.click(screen.getByRole('radio', { name: /Bulk/ }));
  for (const name of names) {
    const label = screen.getAllByText(name).map((node) => node.closest('label')).find(Boolean)!;
    fireEvent.click(within(label).getByRole('checkbox'));
  }
};
const deferred = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
};
const createButton = () => screen.getByRole('button', { name: /^(Create \d+ assignment|Creating)/ });
const writes = () => mocks.rows.length + materializeCalls().length + mocks.inserts.length;

describe('Assign Cases: double submit during the MAR lookup', () => {
  it('single: a second click while the lookup is pending is ignored (204 and L&D 04 A created once)', async () => {
    const gate = deferred();
    mocks.lookupGate = gate.promise;
    await openAssign();
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Student A1/ }));
    pickRooms([/Room 204/, /Room L&D 04 A/]);
    setWindow();
    const button = createButton();
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    gate.release();
    mocks.lookupGate = null;
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/);
    expect(rowsFor(204)).toHaveLength(1);
    expect(rowsFor(404)).toHaveLength(1);
    expect(mocks.rpcCalls.filter((call) => call.name === 'get_mar_published_case_version')).toHaveLength(2);
  });

  it('bulk: a double click during the lookup creates each learner x room exactly once', async () => {
    const gate = deferred();
    mocks.lookupGate = gate.promise;
    mocks.auth.user = { id: 'syn-super' };
    mocks.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    await openAssign();
    selectBulk(['Synthetic Student A1', 'Synthetic Student A2']);
    pickRooms([/Room 204/, /Room L&D 04 A/]);
    setWindow();
    const button = createButton();
    fireEvent.click(button);
    fireEvent.click(button);
    gate.release();
    mocks.lookupGate = null;
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/);
    expect(mocks.rows).toHaveLength(4);
    expect(rowsFor(204)).toHaveLength(2);
    expect(rowsFor(404)).toHaveLength(2);
    expect(materializeCalls()).toHaveLength(4);
  });
});

describe('Assign Cases: any MAR lookup error stops the whole run before any write', () => {
  const failsThenRetries = async (key: string, roomLabel: RegExp, roomId: number, expected: Record<string, unknown>) => {
    mocks.lookupErrors = { [key]: { code: 'PGRST202', message: 'Could not find the function in the schema cache' } };
    await openAssign();
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Student A1/ }));
    pickRooms([roomLabel]);
    setWindow();
    submit();
    expect((await screen.findAllByText(/MAR_HISTORY_LOOKUP_FAILED/)).length).toBeGreaterThan(0);
    expect(writes()).toBe(0);
    expect(screen.queryByText(/original request is retained/)).not.toBeInTheDocument();
    // The draft is intact: same selection, Create still enabled, so the admin can retry.
    expect(createButton()).toHaveTextContent('Create 1 assignment');
    expect(createButton()).toBeEnabled();
    mocks.lookupErrors = {};
    submit();
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/);
    expect(rowsFor(roomId)).toHaveLength(1);
    expect(rowsFor(roomId)[0]).toMatchObject(expected);
  };

  it('PGRST202 on get_mar_published_case_version: nothing written, draft kept, retry works', async () => {
    await failsThenRetries('get_mar_published_case_version:*', /Room SYN-AUTO/, 11, { via: 'rpc', case_key_version: 'room-11-mar-v1' });
  });

  it('first lookup succeeds, PGRST202 on get_manual_mar_packet: nothing written, retry keeps the manual version', async () => {
    await failsThenRetries('get_manual_mar_packet:*', /Room SYN-MANUAL/, 12, { via: 'insert', case_key_version: 'room-12-mar-v1' });
    expect(mocks.rpcCalls.filter((call) => call.name === 'get_mar_published_case_version').length).toBeGreaterThanOrEqual(2);
  });

  it('42883 and a non-2xx without a code also fail closed', async () => {
    mocks.lookupErrors = { 'get_manual_mar_packet:13': { code: '42883', message: 'function get_manual_mar_packet does not exist' } };
    await openAssign();
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Student A1/ }));
    pickRooms([/Room SYN-NOMAR/]);
    setWindow();
    submit();
    expect((await screen.findAllByText(/MAR_HISTORY_LOOKUP_FAILED/)).length).toBeGreaterThan(0);
    expect(writes()).toBe(0);
  });

  it('bulk: one case lookup fails -> no partial writes for ANY case or learner', async () => {
    mocks.auth.user = { id: 'syn-super' };
    mocks.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    mocks.lookupErrors = { 'get_manual_mar_packet:13': { code: 'PGRST202', message: 'Could not find the function in the schema cache' } };
    await openAssign();
    selectBulk(['Synthetic Student A1', 'Synthetic Student A2']);
    pickRooms([/Room SYN-AUTO/, /Room SYN-MANUAL/, /Room 204/, /Room SYN-NOMAR/]);
    setWindow();
    submit();
    expect((await screen.findAllByText(/MAR_HISTORY_LOOKUP_FAILED/)).length).toBeGreaterThan(0);
    expect(writes()).toBe(0);
    expect(createButton()).toHaveTextContent('Create 8 assignments for 2 students');
    mocks.lookupErrors = {};
    submit();
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/);
    expect(mocks.rows).toHaveLength(8);
    expect(rowsFor(13).every((row) => row.case_key_version === null)).toBe(true);
  });
});

describe('Assign Cases: read-backs stay under a 1,000-row API cap (17 learners x 60 cases)', () => {
  const big = () => {
    mocks.auth.user = { id: 'syn-super' };
    mocks.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    mocks.profiles = Array.from({ length: 17 }, (_, index) => ({
      id: `syn-learner-${index + 1}`, full_name: `Synthetic Learner ${String(index + 1).padStart(2, '0')}`, role: 'student', school_id: 'syn-school-a', study_year: 1, created_at: recent,
    }));
    mocks.rooms = Array.from({ length: 60 }, (_, index) => room(1000 + index, `BIG-${String(index).padStart(2, '0')}`, 'syn-school-a', null));
    mocks.published = {};
    mocks.packets = {};
    // 20 automatic, 20 manual, 20 no-MAR.
    for (let index = 0; index < 20; index += 1) mocks.published[1000 + index] = `room-${1000 + index}-mar-v1`;
    for (let index = 20; index < 40; index += 1) mocks.packets[1000 + index] = `room-${1000 + index}-mar-v1`;
    mocks.maxRowsPerRead = 1000;
  };
  const fill = async () => {
    await openAssign();
    selectBulk(mocks.profiles.map((profile) => String(profile.full_name)));
    pickRooms(mocks.rooms.map((entry) => new RegExp(`Room ${String(entry.room_number)}\\b`)));
    const inputs = document.querySelectorAll('input[type="datetime-local"]');
    fireEvent.change(inputs[0], { target: { value: '2031-03-03T00:00' } });
    fireEvent.change(inputs[1], { target: { value: '2031-03-04T23:00' } });
  };

  it('1,020 created rows are all confirmed; no read asks for or returns more than 100 rows', async () => {
    big();
    await fill();
    submit();
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/, undefined, { timeout: 20000 });
    expect(mocks.rows).toHaveLength(1020);
    expect(Math.max(...mocks.readInSizes)).toBeLessThanOrEqual(100);
    expect(Math.max(...mocks.readRowCounts)).toBeLessThanOrEqual(100);
    expect(mocks.rows.filter((row) => row.via === 'rpc')).toHaveLength(340);
    // Writes are bounded too: no single insert request carries more than 100 rows.
    expect(Math.max(...mocks.inserts.map((batch) => batch.length))).toBeLessThanOrEqual(100);
    expect(mocks.inserts.flat()).toHaveLength(680);
  }, 60000);

  it('lost response on the large bulk: retry confirms all 1,020 with no duplicates and unchanged windows', async () => {
    big();
    mocks.loseNextInsert = 'commit-then-lose';
    await fill();
    submit();
    expect(await screen.findByText(/original request is retained/, undefined, { timeout: 20000 })).toBeInTheDocument();
    // The frozen plan persisted with the pending request: every row (committed or not) and its window.
    const pendingKey = Object.keys(window.localStorage).find((key) => key.startsWith('assignment-create-pending:'))!;
    const planned = JSON.parse(window.localStorage.getItem(pendingKey)!) as { assignments: Array<Record<string, unknown>> };
    expect(planned.assignments).toHaveLength(1020);
    const windowsBefore = new Map(planned.assignments.map((row) => [row.id, `${row.window_start}|${row.window_end}|${row.effective_date}`]));
    for (const row of mocks.rows) expect(`${row.window_start}|${row.window_end}|${row.effective_date}`).toBe(windowsBefore.get(row.id));
    const insertsBefore = mocks.inserts.length;
    submit();
    await screen.findByText(/ASSIGNMENT_CREATE_CONFIRMED/, undefined, { timeout: 20000 });
    expect(mocks.rows).toHaveLength(1020);
    expect(new Set(mocks.rows.map((row) => row.id)).size).toBe(1020);
    expect(new Set(mocks.rows.map((row) => `${row.student_id}:${row.room_id}`)).size).toBe(1020);
    // The retry inserted only rows that were missing (the mock rejects any duplicate id with 23505).
    expect(mocks.inserts.flat()).toHaveLength(680);
    expect(mocks.inserts.length).toBeGreaterThanOrEqual(insertsBefore);
    for (const row of mocks.rows) expect(`${row.window_start}|${row.window_end}|${row.effective_date}`).toBe(windowsBefore.get(row.id));
    expect(Math.max(...mocks.readInSizes)).toBeLessThanOrEqual(100);
  }, 60000);
});
