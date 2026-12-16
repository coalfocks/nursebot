import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Synthetic data only. A small in-memory fake of the Supabase client that records every call.
type Row = Record<string, unknown> & { id: string };
type Filter = { op: 'eq' | 'in' | 'is'; column: string; value: unknown };
type Call = { table: string; action: 'select' | 'delete' | 'update' | 'insert'; filters: Filter[]; columns?: string };
type RpcCall = { name: string; args: Record<string, unknown> };
type RpcReply = { data: unknown; error: { code?: string; message: string } | null };

const T1 = 'syn-test-user-1';
const T2 = 'syn-test-user-2';

const fake = vi.hoisted(() => ({
  db: {} as Record<string, Row[]>,
  calls: [] as Call[],
  rpcCalls: [] as RpcCall[],
  rowDeleteErrors: {} as Record<string, { message: string }>,
  verifyReadError: false,
  reconcileReadError: false,
  failReadbackOnce: false,
  reconcileEmpty: false,
  createFailures: 0,
  resetReply: null as null | ((args: Record<string, unknown>) => RpcReply | null),
  libraryReply: null as null | ((args: Record<string, unknown>) => RpcReply),
  libraryCard: null as unknown,
  navigate: vi.fn(),
}));

vi.mock('../stores/authStore', () => {
  const auth = { user: { id: 'syn-test-user-1' }, profile: { role: 'test_user', school_id: 'syn-school' } };
  return { useAuthStore: () => auth };
});
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../lib/roomHelpers', () => ({ fetchSpecialtiesForRoom: async () => [] }));
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => fake.navigate,
}));

vi.mock('../lib/supabase', () => {
  const matches = (row: Row, filters: Filter[]) => filters.every((f) => {
    if (f.op === 'eq') return row[f.column] === f.value;
    if (f.op === 'in') return (f.value as unknown[]).includes(row[f.column]);
    return (row[f.column] ?? null) === f.value;
  });
  const from = (table: string) => {
    const call: Call = { table, action: 'select', filters: [] };
    let single = false;
    let returning = false;
    const run = () => {
      fake.calls.push(call);
      const rows = fake.db[table] ?? [];
      if (call.action === 'select') {
        if (table === 'student_room_assignments' && single && fake.verifyReadError && call.columns?.includes('student_id')) {
          return { data: null, error: { message: 'synthetic network failure' } };
        }
        if (table === 'student_room_assignments' && fake.reconcileReadError && call.filters.some((f) => f.op === 'in' && f.column === 'id')) {
          return { data: null, error: { message: 'synthetic reconcile read failure' } };
        }
        if (table === 'student_room_assignments' && fake.reconcileEmpty && call.filters.some((f) => f.op === 'in' && f.column === 'id')) {
          return { data: [], error: null };
        }
        if (table === 'student_room_assignments' && single && fake.failReadbackOnce && !call.columns?.includes('student_id')) {
          fake.failReadbackOnce = false;
  fake.reconcileEmpty = false;
          return { data: null, error: { message: 'synthetic readback failure' } };
        }
        if (table === failListOnce && !single) {
          failListOnce = '';
          return { data: null, error: { message: 'synthetic list failure' } };
        }
        const found = rows.filter((row) => matches(row, call.filters)).map((row) => ({ ...row }));
        return { data: single ? found[0] ?? null : found, error: null };
      }
      if (call.action === 'delete') {
        const injected = fake.rowDeleteErrors[table];
        if (injected) return { data: null, error: injected };
        const removed = rows.filter((row) => matches(row, call.filters));
        fake.db[table] = rows.filter((row) => !removed.includes(row));
        return { data: returning ? removed.map((row) => ({ id: row.id })) : null, error: null };
      }
      return { data: null, error: { message: `unexpected ${call.action}` } };
    };
    const query = {
      select: (columns?: string) => { if (call.action === 'select') call.columns = columns; else returning = true; return query; },
      delete: () => { call.action = 'delete'; return query; },
      update: () => { call.action = 'update'; return query; },
      insert: () => { call.action = 'insert'; return query; },
      eq: (column: string, value: unknown) => { call.filters.push({ op: 'eq', column, value }); return query; },
      in: (column: string, value: unknown) => { call.filters.push({ op: 'in', column, value }); return query; },
      is: (column: string, value: unknown) => { call.filters.push({ op: 'is', column, value }); return query; },
      order: () => query,
      maybeSingle: () => { single = true; return Promise.resolve(run()); },
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    };
    return query;
  };
  const rpc = async (name: string, args: Record<string, unknown>): Promise<RpcReply> => {
    fake.rpcCalls.push({ name, args });
    if (name === 'get_learning_library_practice_card') return { data: fake.libraryCard, error: null };
    if (name === 'get_mar_eligible_case_version') return { data: { caseVersion: 'syn-v1' }, error: null };
    if (name === 'get_manual_mar_readiness') return { data: { ready: true, available: true }, error: null };
    if (name === 'start_learning_library_test_room_practice') {
      return fake.libraryReply ? fake.libraryReply(args) : { data: null, error: { message: 'PRACTICE_NOT_AVAILABLE' } };
    }
    if (name === 'clear_test_user_sandbox_session') {
      const injected = fake.resetReply?.(args);
      if (injected) return injected;
      const id = String(args.p_assignment_id);
      const old = fake.db.student_room_assignments.find((row) => row.id === id);
      if (old && (old.student_id !== 'syn-test-user-1' || old.is_sandbox !== true || old.room_id !== args.p_room_id)) {
        return { data: null, error: { code: '42501', message: 'TEST_CLEAR_SESSION_NOT_FOUND' } };
      }
      for (const table of [...ROW_TABLES, 'manual_mar_assignment_snapshots']) fake.db[table] = (fake.db[table] ?? []).filter((row) => row.assignment_id !== id);
      fake.db.student_room_assignments = fake.db.student_room_assignments.filter((row) => row.id !== id);
      return { data: { assignmentId: id, roomId: args.p_room_id, cleared: true }, error: null };
    }
    if (name === 'reset_test_user_active_session') {
      // Models the server transaction: either everything happens or nothing does.
      const injected = fake.resetReply?.(args);
      if (injected) return injected;
      const oldId = String(args.p_old_assignment_id);
      const newId = String(args.p_new_assignment_id);
      const old = fake.db.student_room_assignments.find((row) => row.id === oldId);
      if (!old) {
        const replacement = fake.db.student_room_assignments.find((row) => row.id === newId);
        if (replacement) return { data: { assignmentId: newId, replayed: true }, error: null };
        return { data: null, error: { code: '42501', message: 'TEST_RESET_SESSION_NOT_FOUND' } };
      }
      if (old.student_id !== 'syn-test-user-1' || old.is_sandbox !== true) return { data: null, error: { code: '42501', message: 'TEST_RESET_SESSION_NOT_FOUND' } };
      if (!['assigned', 'in_progress', 'bedside'].includes(String(old.status)) || old.completed_at) {
        return { data: null, error: { code: '42501', message: 'TEST_RESET_SESSION_NOT_ACTIVE' } };
      }
      const assessed = old.grade != null || old.communication_score != null || old.mdm_score != null
        || (typeof old.feedback === 'string' && old.feedback.trim() !== '')
        || ['processing', 'completed', 'failed'].includes(String(old.feedback_status));
      if (assessed) return { data: null, error: { code: '42501', message: 'TEST_RESET_ASSESSED_WORK' } };
      for (const table of ROW_TABLES) fake.db[table] = (fake.db[table] ?? []).filter((row) => row.assignment_id !== oldId);
      fake.db.student_room_assignments = fake.db.student_room_assignments.filter((row) => row.id !== oldId);
      fake.db.student_room_assignments.push({
        id: newId, student_id: 'syn-test-user-1', room_id: old.room_id, status: 'assigned', is_sandbox: true,
        created_at: '2026-12-15T12:00:00Z', case_key_version: 'syn-v1', completed_at: null,
      });
      return { data: { assignmentId: newId, replayed: false }, error: null };
    }
    if (name === 'create_test_user_assignment_with_manual_snapshot') {
      if (fake.createFailures > 0) {
        fake.createFailures -= 1;
        return { data: null, error: { code: '500', message: 'synthetic server error' } };
      }
      const id = String(args.p_assignment_id);
      if (!fake.db.student_room_assignments.some((row) => row.id === id)) {
        fake.db.student_room_assignments.push({
          id, student_id: 'syn-test-user-1', room_id: args.p_room_id, status: 'assigned', is_sandbox: true,
          created_at: '2026-12-15T12:00:00Z', case_key_version: args.p_case_version, completed_at: null,
        });
      }
      return { data: { assignmentId: id, replayed: false }, error: null };
    }
    return { data: null, error: { code: 'PGRST202', message: 'function missing' } };
  };
  return { supabase: { from, rpc } };
});

import TestRooms from './TestRooms';

const ROW_TABLES = ['lab_results', 'medical_orders', 'vital_signs', 'clinical_notes', 'imaging_studies', 'chat_messages'];
const COMPLETED_CONFIRM = 'Start a fresh session? Your completed session, grades, feedback and MAR history stay unchanged.';
const ACTIVE_CONFIRM = 'Reset this room? This clears labs, orders, vitals, notes, imaging, and chat for your test session.';

const session = (id: string, room: number, status: string, extra: Partial<Row> = {}): Row => ({
  id, student_id: T1, room_id: room, status, is_sandbox: true, created_at: '2026-12-01T10:00:00Z',
  case_key_version: 'syn-v1', completed_at: status === 'completed' ? '2026-12-02T10:00:00Z' : null,
  grade: status === 'completed' ? 'A' : null, feedback: status === 'completed' ? 'synthetic feedback' : null,
  student_progress_note: status === 'completed' ? 'synthetic progress note' : null,
  // Real column defaults of an ordinary (unassessed) session (read from production): a zero-score template, false, 'pending'.
  feedback_status: status === 'completed' ? 'completed' : 'pending', completion_token_matched: false,
  communication_breakdown: { information_sharing: { score: 0, feedback: '' } }, mdm_breakdown: { safety_deduction: { score: 0, feedback: '' } },
  ...extra,
});

let failListOnce = '';
const seed = () => {
  failListOnce = '';
  fake.db = {
    rooms: [
      { id: 1, room_number: 'SYN-1', is_active: true },
      { id: 2, room_number: 'SYN-2', is_active: true },
      { id: 3, room_number: 'SYN-3', is_active: true },
      { id: 4, room_number: '101', is_active: true },
      { id: 5, room_number: 'SYN-5', is_active: true },
    ].map((room) => ({ ...room, id: room.id as unknown as string })) as Row[],
    student_room_assignments: [
      session('syn-completed-1', 1, 'completed'),
      session('syn-active-2', 2, 'in_progress'),
      // Classroom (non-sandbox) attempt of the same test user, newer than anything else.
      session('syn-classroom-3', 3, 'in_progress', { is_sandbox: false, created_at: '2026-12-10T10:00:00Z' }),
      session('syn-library-4', 4, 'completed'),
      // Another user's sandbox session.
      session('syn-t2-5', 5, 'in_progress', { student_id: T2 }),
    ],
  };
  for (const table of ROW_TABLES) {
    fake.db[table] = ['syn-completed-1', 'syn-active-2', 'syn-classroom-3', 'syn-t2-5'].map((assignment) => ({
      id: `${table}-${assignment}`, assignment_id: assignment,
    }));
  }
  fake.db.manual_mar_assignment_snapshots = [{ id: 'snap-1', assignment_id: 'syn-completed-1', events: '[]' }];
};

const snapshot = () => JSON.stringify(fake.db);
const card = (room: string) => screen.getByRole('heading', { name: `Room ${room}` }).closest('[class*="shadow-sm"]') as HTMLElement;
const button = (room: string, name: RegExp) => within(card(room)).getByRole('button', { name });
const writes = () => fake.calls.filter((call) => call.action !== 'select');
const resets = () => fake.rpcCalls.filter((call) => call.name === 'reset_test_user_active_session');
const creates = () => fake.rpcCalls.filter((call) => call.name === 'create_test_user_assignment_with_manual_snapshot');
const routerFuture = { v7_startTransition: true, v7_relativeSplatPath: true };

const renderPage = async () => {
  render(<MemoryRouter future={routerFuture}><TestRooms /></MemoryRouter>);
  await screen.findByRole('heading', { name: 'Room SYN-1' });
  await waitFor(() => expect(within(card('SYN-1')).getByRole('button', { name: /Continue session/ })).toBeInTheDocument());
};

let confirmSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  seed();
  fake.calls = [];
  fake.rpcCalls = [];
  fake.rowDeleteErrors = {};
  fake.verifyReadError = false;
  fake.reconcileReadError = false;
  fake.failReadbackOnce = false;
  fake.createFailures = 0;
  fake.resetReply = null;
  fake.libraryReply = null;
  fake.libraryCard = { role: 'test_user', available: true, roomId: 4, roomNumber: '101', playback: { covered: 7, total: 7 } };
  fake.navigate.mockReset();
  confirmSpy = vi.fn(() => true);
  Object.defineProperty(window, 'confirm', { value: confirmSpy, configurable: true, writable: true });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Test Rooms reset of a COMPLETED session', () => {
  it('starts exactly one fresh attempt and never deletes or updates the completed attempt', async () => {
    await renderPage();
    const before = JSON.stringify(fake.db.student_room_assignments.find((row) => row.id === 'syn-completed-1'));
    const rowsBefore = JSON.stringify(ROW_TABLES.map((table) => fake.db[table]));
    fireEvent.click(button('SYN-1', /Reset session/));
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(confirmSpy).toHaveBeenCalledWith(COMPLETED_CONFIRM);
    expect(writes()).toEqual([]);
    expect(JSON.stringify(fake.db.student_room_assignments.find((row) => row.id === 'syn-completed-1'))).toBe(before);
    expect(JSON.stringify(ROW_TABLES.map((table) => fake.db[table]))).toBe(rowsBefore);
    expect(fake.db.manual_mar_assignment_snapshots).toHaveLength(1);
    // The fresh attempt is now the room's current session.
    const freshId = String(creates()[0].args.p_assignment_id);
    expect(freshId).not.toBe('syn-completed-1');
    await waitFor(() => expect(within(card('SYN-1')).queryByText('Completed sessions are kept; Reset starts a new one.')).toBeNull());
    fireEvent.click(button('SYN-1', /Continue session/));
    await waitFor(() => expect(fake.navigate).toHaveBeenCalledWith(`/assignment/${freshId}`));
    expect(creates()).toHaveLength(1);
  });

  it('uses the server status, not a stale cached "active" status', async () => {
    fake.db.student_room_assignments[1].status = 'in_progress';
    await renderPage();
    // Completed elsewhere after the list loaded.
    Object.assign(fake.db.student_room_assignments[1], { status: 'completed', completed_at: '2026-12-15T09:00:00Z' });
    const before = snapshot();
    fireEvent.click(button('SYN-2', /Reset session/));
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(confirmSpy).toHaveBeenCalledWith(COMPLETED_CONFIRM);
    expect(writes()).toEqual([]);
    const after = JSON.parse(snapshot());
    after.student_room_assignments = after.student_room_assignments.filter((row: Row) => row.id !== creates()[0].args.p_assignment_id);
    expect(JSON.stringify(after)).toBe(before);
  });

  it('changes nothing when the status re-read fails', async () => {
    await renderPage();
    fake.verifyReadError = true;
    const before = snapshot();
    fireEvent.click(button('SYN-2', /Reset session/));
    expect(await screen.findByText('Could not confirm the session status. Nothing was changed.')).toBeInTheDocument();
    expect(writes()).toEqual([]);
    expect(creates()).toHaveLength(0);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(snapshot()).toBe(before);
  });

  it('a failed fresh create leaves the completed session untouched and a retry reuses the same pending id', async () => {
    await renderPage();
    fake.createFailures = 1;
    const before = snapshot();
    fireEvent.click(button('SYN-1', /Reset session/));
    await waitFor(() => expect(screen.getByText(/Your completed session was not changed/)).toBeInTheDocument());
    expect(snapshot()).toBe(before);
    expect(writes()).toEqual([]);
    await waitFor(() => expect(button('SYN-1', /Reset session/)).not.toBeDisabled());
    fireEvent.click(button('SYN-1', /Reset session/));
    await waitFor(() => expect(creates()).toHaveLength(2));
    expect(creates()[1].args.p_assignment_id).toBe(creates()[0].args.p_assignment_id);
    await waitFor(() => expect(fake.db.student_room_assignments.filter((row) => row.room_id === 1)).toHaveLength(2));
    expect(writes()).toEqual([]);
  });

  it('shows the completed-session note only for completed sessions', async () => {
    await renderPage();
    expect(within(card('SYN-1')).getByText('Completed sessions are kept; Reset starts a new one.')).toBeInTheDocument();
    expect(within(card('SYN-2')).queryByText('Completed sessions are kept; Reset starts a new one.')).toBeNull();
    expect(button('SYN-1', /Start fresh \(preserve history\)/)).toBeInTheDocument();
    expect(button('SYN-1', /Check MAR readiness/)).toBeInTheDocument();
  });
});

describe('Test Rooms reset of an ACTIVE sandbox session (one atomic server call)', () => {
  it('uses exactly one atomic reset call and makes no client-side row or assignment writes', async () => {
    await renderPage();
    fireEvent.click(button('SYN-2', /Reset session/));
    await waitFor(() => expect(resets()).toHaveLength(1));
    expect(confirmSpy).toHaveBeenCalledWith(ACTIVE_CONFIRM);
    const args = resets()[0].args;
    expect(args.p_old_assignment_id).toBe('syn-active-2');
    expect(args.p_new_assignment_id).not.toBe('syn-active-2');
    // The old client sequence (six row deletes, then the assignment delete, then a separate create) is gone.
    expect(writes()).toEqual([]);
    expect(creates()).toHaveLength(0);
    await waitFor(() => expect(fake.db.student_room_assignments.some((row) => row.id === args.p_new_assignment_id)).toBe(true));
    for (const table of ROW_TABLES) {
      expect(fake.db[table].map((row) => row.assignment_id)).toEqual(['syn-completed-1', 'syn-classroom-3', 'syn-t2-5']);
    }
    // The fresh session is now the room's session.
    await waitFor(() => expect(button('SYN-2', /Continue session/)).toBeInTheDocument());
    fireEvent.click(button('SYN-2', /Continue session/));
    await waitFor(() => expect(fake.navigate).toHaveBeenCalledWith(`/assignment/${String(args.p_new_assignment_id)}`));
  });

  it.each([
    ['a failure while clearing orders (step 2 of 7)', { code: 'XX000', message: 'ATTEMPT_ORDERS_READ_ONLY (synthetic)' }],
    ['a failure while creating the replacement', { code: 'XX000', message: 'synthetic create failure' }],
  ])('%s: the server rolls back, the client reports it, and the original is untouched and still the room session', async (_label, failure) => {
    await renderPage();
    fake.resetReply = () => ({ data: null, error: failure });
    const before = snapshot();
    fireEvent.click(button('SYN-2', /Reset session/));
    expect(await screen.findByText(/Reset could not be confirmed/)).toBeInTheDocument();
    expect(snapshot()).toBe(before);
    expect(writes()).toEqual([]);
    expect(creates()).toHaveLength(0);
    await waitFor(() => expect(button('SYN-2', /Reset session/)).not.toBeDisabled());
    expect(button('SYN-2', /Continue session/)).toBeInTheDocument();
  });

  it('an unconfirmed failure is retried with the SAME ids (a lost response replays, never resets twice)', async () => {
    await renderPage();
    let calls = 0;
    fake.resetReply = () => (++calls === 1 ? { data: null, error: { message: 'Failed to fetch' } } : null);
    fireEvent.click(button('SYN-2', /Reset session/));
    expect(await screen.findByText(/Reset could not be confirmed/)).toBeInTheDocument();
    await waitFor(() => expect(button('SYN-2', /Reset session/)).not.toBeDisabled());
    fireEvent.click(button('SYN-2', /Reset session/));
    await waitFor(() => expect(resets()).toHaveLength(2));
    expect(resets()[1].args).toEqual(resets()[0].args);
    await waitFor(() => expect(fake.db.student_room_assignments.filter((row) => row.room_id === 2)).toHaveLength(1));
    expect(writes()).toEqual([]);
  });

  it('a definitive server refusal keeps the original and the next attempt uses a new replacement id', async () => {
    await renderPage();
    let calls = 0;
    fake.resetReply = () => (++calls === 1 ? { data: null, error: { code: 'P0001', message: 'MAR_MANUAL_PACKET_NOT_PUBLISHED' } } : null);
    fireEvent.click(button('SYN-2', /Reset session/));
    expect(await screen.findByText('Reset could not be done. Your test session was kept unchanged.')).toBeInTheDocument();
    await waitFor(() => expect(button('SYN-2', /Reset session/)).not.toBeDisabled());
    fireEvent.click(button('SYN-2', /Reset session/));
    await waitFor(() => expect(resets()).toHaveLength(2));
    expect(resets()[1].args.p_new_assignment_id).not.toBe(resets()[0].args.p_new_assignment_id);
  });

  it('a completion that lands first is refused by the server: nothing is deleted, the session is shown as completed', async () => {
    await renderPage();
    // The session is still active when the client re-reads it, then completes before the reset commits.
    fake.resetReply = () => {
      Object.assign(fake.db.student_room_assignments[1], { status: 'completed', completed_at: '2026-12-15T09:00:00Z', grade: 'A' });
      return { data: null, error: { code: '42501', message: 'TEST_RESET_SESSION_NOT_ACTIVE' } };
    };
    const rowsBefore = JSON.stringify(ROW_TABLES.map((table) => fake.db[table]));
    fireEvent.click(button('SYN-2', /Reset session/));
    expect(await screen.findByText(/completed before the reset could start/)).toBeInTheDocument();
    expect(JSON.stringify(ROW_TABLES.map((table) => fake.db[table]))).toBe(rowsBefore);
    expect(fake.db.student_room_assignments.find((row) => row.id === 'syn-active-2')).toMatchObject({ status: 'completed', grade: 'A' });
    expect(writes()).toEqual([]);
    expect(creates()).toHaveLength(0);
    // The page now treats it as completed: Reset starts a fresh attempt instead of anything destructive.
    await waitFor(() => expect(within(card('SYN-2')).getByText('Completed sessions are kept; Reset starts a new one.')).toBeInTheDocument());
  });

  it('a committed reset with a dropped reply: retry adopts the replacement, Continue never opens the deleted id, nothing is created twice', async () => {
    await renderPage();
    fake.resetReply = (args) => {
      // The server committed (old removed, replacement created) but the reply never arrived.
      fake.resetReply = null;
      fake.db.student_room_assignments = fake.db.student_room_assignments.filter((row) => row.id !== 'syn-active-2');
      for (const table of ROW_TABLES) fake.db[table] = fake.db[table].filter((row) => row.assignment_id !== 'syn-active-2');
      fake.db.student_room_assignments.push(session(String(args.p_new_assignment_id), 2, 'assigned', { created_at: '2026-12-15T12:00:00Z' }));
      return { data: null, error: { message: 'Failed to fetch' } };
    };
    fireEvent.click(button('SYN-2', /Reset session/));
    expect(await screen.findByText(/earlier reset had already gone through/)).toBeInTheDocument();
    const freshId = String(resets()[0].args.p_new_assignment_id);
    await waitFor(() => expect(button('SYN-2', /Continue session/)).toBeInTheDocument());
    fireEvent.click(button('SYN-2', /Continue session/));
    await waitFor(() => expect(fake.navigate).toHaveBeenCalledWith(`/assignment/${freshId}`));
    expect(fake.navigate).not.toHaveBeenCalledWith('/assignment/syn-active-2');
    expect(resets()).toHaveLength(1);
    expect(creates()).toHaveLength(0);
    expect(fake.db.student_room_assignments.filter((row) => row.room_id === 2)).toHaveLength(1);
    expect(writes()).toEqual([]);
  });

  it('while the outcome cannot be confirmed nothing is opened or created; once readable it opens the replacement', async () => {
    await renderPage();
    fake.resetReply = (args) => {
      fake.resetReply = null;
      fake.db.student_room_assignments = fake.db.student_room_assignments.filter((row) => row.id !== 'syn-active-2');
      fake.db.student_room_assignments.push(session(String(args.p_new_assignment_id), 2, 'assigned', { created_at: '2026-12-15T12:00:00Z' }));
      fake.reconcileReadError = true;
      return { data: null, error: { message: 'Failed to fetch' } };
    };
    fireEvent.click(button('SYN-2', /Reset session/));
    expect(await screen.findByText(/Nothing was opened or created/)).toBeInTheDocument();
    // Start session / Continue while still unconfirmed: still nothing opened or created.
    await waitFor(() => expect(button('SYN-2', /Reset session/)).not.toBeDisabled());
    fireEvent.click(button('SYN-2', /(Continue|Start) session/));
    await waitFor(() => expect(screen.getByText(/Could not confirm whether the last reset went through/)).toBeInTheDocument());
    expect(fake.navigate).not.toHaveBeenCalled();
    expect(creates()).toHaveLength(0);
    // Readable again: the replacement is adopted and opened.
    fake.reconcileReadError = false;
    fireEvent.click(button('SYN-2', /(Continue|Start) session/));
    await waitFor(() => expect(fake.navigate).toHaveBeenCalledWith(`/assignment/${String(resets()[0].args.p_new_assignment_id)}`));
    expect(creates()).toHaveLength(0);
    expect(fake.db.student_room_assignments.filter((row) => row.room_id === 2)).toHaveLength(1);
  });

  it('a failed readback after a committed reset: Start session opens the replacement instead of creating another', async () => {
    await renderPage();
    fake.failReadbackOnce = true;
    fireEvent.click(button('SYN-2', /Reset session/));
    expect(await screen.findByText(/could not be read back/)).toBeInTheDocument();
    const freshId = String(resets()[0].args.p_new_assignment_id);
    await waitFor(() => expect(within(card('SYN-2')).getByRole('button', { name: /Start session/ })).toBeInTheDocument());
    fireEvent.click(within(card('SYN-2')).getByRole('button', { name: /Start session/ }));
    await waitFor(() => expect(fake.navigate).toHaveBeenCalledWith(`/assignment/${freshId}`));
    expect(fake.navigate).not.toHaveBeenCalledWith('/assignment/syn-active-2');
    expect(creates()).toHaveLength(0);
    expect(resets()).toHaveLength(1);
    expect(fake.db.student_room_assignments.filter((row) => row.room_id === 2)).toHaveLength(1);
  });

  describe.each([
    ['Start session', /Start session/],
    ['Start fresh (preserve history)', /Start fresh/],
  ])('after a committed reset and a failed readback, an empty two-id lookup: %s', (_label, buttonName) => {
    const commitThenFailReadback = async () => {
      await renderPage();
      fake.failReadbackOnce = true;
      fireEvent.click(button('SYN-2', /Reset session/));
      expect(await screen.findByText(/could not be read back/)).toBeInTheDocument();
      await waitFor(() => expect(within(card('SYN-2')).getByRole('button', { name: /Start session/ })).toBeInTheDocument());
      return String(resets()[0].args.p_new_assignment_id);
    };
    const expectBlocked = async () => {
      expect(await screen.findByText(/Could not find your session or its replacement right now/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
      expect(creates()).toHaveLength(0);
      expect(fake.navigate).not.toHaveBeenCalled();
      expect(resets()).toHaveLength(1);
    };

    it('transient empty read: creates and opens nothing, keeps both ids, and a later retry opens the replacement', async () => {
      const freshId = await commitThenFailReadback();
      fake.reconcileEmpty = true;
      fireEvent.click(button('SYN-2', buttonName));
      await expectBlocked();
      // Still blocked on a second try (the pending ids were kept, not dropped).
      await waitFor(() => expect(button('SYN-2', buttonName)).not.toBeDisabled());
      fireEvent.click(button('SYN-2', buttonName));
      await waitFor(() => expect(screen.getAllByText(/Could not find your session or its replacement right now/).length).toBeGreaterThan(0));
      expect(creates()).toHaveLength(0);
      expect(fake.navigate).not.toHaveBeenCalled();
      // The lookup works again: the same two ids resolve to the replacement.
      fake.reconcileEmpty = false;
      fireEvent.click(button('SYN-2', buttonName));
      await waitFor(() => expect(fake.navigate).toHaveBeenCalledWith(`/assignment/${freshId}`));
      expect(creates()).toHaveLength(0);
      expect(fake.db.student_room_assignments.filter((row) => row.room_id === 2)).toHaveLength(1);
    });

    it('a second tab already replaced the session with a different id: creates and opens nothing until the page is reloaded', async () => {
      const freshId = await commitThenFailReadback();
      // The other tab's replacement (different id) supersedes the one this tab created.
      fake.db.student_room_assignments = fake.db.student_room_assignments.filter((row) => row.id !== freshId);
      fake.db.student_room_assignments.push(session('syn-other-tab-2', 2, 'assigned', { created_at: '2026-12-15T13:00:00Z' }));
      fireEvent.click(button('SYN-2', buttonName));
      await expectBlocked();
      expect(fake.db.student_room_assignments.filter((row) => row.room_id === 2).map((row) => row.id)).toEqual(['syn-other-tab-2']);
      // Reload: a fresh page lists the real current session and opens it, still creating nothing.
      cleanup();
      fake.navigate.mockReset();
      await renderPage();
      fireEvent.click(button('SYN-2', /Continue session/));
      await waitFor(() => expect(fake.navigate).toHaveBeenCalledWith('/assignment/syn-other-tab-2'));
      expect(creates()).toHaveLength(0);
    });
  });

  it('refuses to clear a stale active row that holds assessed work (grade 0), unchanged and with a clear message', async () => {
    Object.assign(fake.db.student_room_assignments[1], { grade: 0, feedback: 'saved feedback', feedback_status: 'completed' });
    await renderPage();
    const before = snapshot();
    fireEvent.click(button('SYN-2', /Reset session/));
    expect(await screen.findByText(/already has saved grading or feedback/)).toBeInTheDocument();
    expect(snapshot()).toBe(before);
    expect(writes()).toEqual([]);
    expect(creates()).toHaveLength(0);
    await waitFor(() => expect(button('SYN-2', /Reset session/)).not.toBeDisabled());
    fireEvent.click(button('SYN-2', /Reset session/));
    await waitFor(() => expect(resets()).toHaveLength(2));
    // A definitive refusal clears the pending ids: the second attempt uses a new replacement id.
    expect(resets()[1].args.p_new_assignment_id).not.toBe(resets()[0].args.p_new_assignment_id);
  });

  it('an ordinary active session with the real column defaults (pending, false, zero-score template) still resets', async () => {
    await renderPage();
    expect(fake.db.student_room_assignments[1]).toMatchObject({ feedback_status: 'pending', completion_token_matched: false });
    fireEvent.click(button('SYN-2', /Reset session/));
    await waitFor(() => expect(resets()).toHaveLength(1));
    await waitFor(() => expect(fake.db.student_room_assignments.some((row) => row.id === resets()[0].args.p_new_assignment_id)).toBe(true));
    expect(fake.db.student_room_assignments.map((row) => row.id)).not.toContain('syn-active-2');
  });

  it('the Library gate refusing the replacement leaves the active Library session and rows untouched', async () => {
    Object.assign(fake.db.student_room_assignments[3], { status: 'in_progress', completed_at: null });
    await renderPage();
    fake.resetReply = () => ({ data: null, error: { code: '42501', message: 'PRACTICE_PLAYBACK_INCOMPLETE' } });
    const before = snapshot();
    fireEvent.click(button('101', /Reset session/));
    expect(await screen.findByText(/Watch every Learning Library video to the end/)).toBeInTheDocument();
    expect(snapshot()).toBe(before);
    expect(writes()).toEqual([]);
  });
});

describe('Test Rooms repeat clicks', () => {
  it('three rapid Reset clicks run exactly one reset', async () => {
    await renderPage();
    const reset = button('SYN-1', /Reset session/);
    act(() => { reset.click(); reset.click(); reset.click(); });
    await waitFor(() => expect(creates()).toHaveLength(1));
    await waitFor(() => expect(button('SYN-1', /Reset session/)).not.toBeDisabled());
    expect(creates()).toHaveLength(1);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(writes()).toEqual([]);
  });

  it('three rapid Start fresh clicks create one attempt', async () => {
    await renderPage();
    const fresh = button('SYN-1', /Start fresh/);
    act(() => { fresh.click(); fresh.click(); fresh.click(); });
    await waitFor(() => expect(fake.navigate).toHaveBeenCalled());
    expect(creates()).toHaveLength(1);
  });
});

describe('Test Rooms isolation', () => {
  it('never lists or resets a classroom (non-sandbox) attempt or another user\'s session', async () => {
    await renderPage();
    expect(within(card('SYN-3')).getByRole('button', { name: /Start session/ })).toBeInTheDocument();
    expect(button('SYN-3', /Reset session/)).toBeDisabled();
    expect(within(card('SYN-5')).getByRole('button', { name: /Start session/ })).toBeInTheDocument();
    expect(button('SYN-5', /Reset session/)).toBeDisabled();
    const listQuery = fake.calls.find((call) => call.table === 'student_room_assignments' && call.action === 'select');
    expect(listQuery?.filters).toEqual(expect.arrayContaining([
      { op: 'eq', column: 'student_id', value: T1 },
      { op: 'eq', column: 'is_sandbox', value: true },
    ]));
    fireEvent.click(button('SYN-1', /Reset session/));
    await waitFor(() => expect(creates()).toHaveLength(1));
    const classroom = fake.db.student_room_assignments.find((row) => row.id === 'syn-classroom-3');
    const other = fake.db.student_room_assignments.find((row) => row.id === 'syn-t2-5');
    expect(classroom).toMatchObject({ status: 'in_progress', is_sandbox: false });
    expect(other).toMatchObject({ student_id: T2, status: 'in_progress' });
    for (const table of ROW_TABLES) expect(fake.db[table]).toHaveLength(4);
  });
});

describe('Test Rooms Learning Library gate', () => {
  it('a gate refusal on the Library room leaves everything unchanged and never calls the ungated create', async () => {
    await renderPage();
    fake.libraryReply = () => ({ data: null, error: { code: '42501', message: 'PRACTICE_PLAYBACK_INCOMPLETE' } });
    const before = snapshot();
    fireEvent.click(button('101', /Reset session/));
    expect(await screen.findByText(/Watch every Learning Library video to the end/)).toBeInTheDocument();
    expect(fake.rpcCalls.some((call) => call.name === 'start_learning_library_test_room_practice')).toBe(true);
    expect(creates()).toHaveLength(0);
    expect(writes()).toEqual([]);
    expect(snapshot()).toBe(before);
    expect(within(card('101')).getByText('Completed sessions are kept; Reset starts a new one.')).toBeInTheDocument();
  });

  it('the Library fresh attempt goes through the gated start RPC when the gate is open', async () => {
    await renderPage();
    fake.libraryReply = (args) => {
      fake.db.student_room_assignments.push(session(String(args.p_attempt_id), 4, 'assigned'));
      return { data: { assignmentId: args.p_attempt_id, resumed: false }, error: null };
    };
    fireEvent.click(button('101', /Reset session/));
    await waitFor(() => expect(within(card('101')).queryByText('Completed sessions are kept; Reset starts a new one.')).toBeNull());
    expect(creates()).toHaveLength(0);
    expect(writes()).toEqual([]);
    expect(fake.db.student_room_assignments.find((row) => row.id === 'syn-library-4')).toMatchObject({ status: 'completed' });
  });

  it('an ACTIVE Library session is not cleared when the gate would refuse its replacement', async () => {
    Object.assign(fake.db.student_room_assignments[3], { status: 'in_progress', completed_at: null });
    fake.libraryCard = { role: 'test_user', available: true, roomId: 4, roomNumber: '101', playback: { covered: 3, total: 7 } };
    await renderPage();
    const before = snapshot();
    fireEvent.click(button('101', /Reset session/));
    expect(await screen.findByText(/Watch every Learning Library video to the end/)).toBeInTheDocument();
    expect(writes()).toEqual([]);
    expect(snapshot()).toBe(before);
  });
});


describe('approved selected-attempt Clear', () => {
  it.each([['SYN-1', 'syn-completed-1'], ['SYN-2', 'syn-active-2']])('clears only selected %s with no replacement', async (room, id) => {
    await renderPage();
    const protectedRows = JSON.stringify(fake.db.student_room_assignments.filter((row) => row.id !== id));
    fireEvent.click(button(room, /Clear selected session/));
    await screen.findByText('The selected sandbox attempt was permanently cleared. No replacement was created.');
    expect(confirmSpy.mock.calls[0][0]).toContain('grades, feedback, frozen MAR and admin history');
    expect(fake.db.student_room_assignments.some((row) => row.id === id)).toBe(false);
    expect(JSON.stringify(fake.db.student_room_assignments)).toBe(protectedRows);
    expect(creates()).toHaveLength(0);
    expect(resets()).toHaveLength(0);
    expect(fake.navigate).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });
  it('retries exact selected ID after lost reply and blocks both creation buttons', async () => {
    await renderPage();
    let count = 0;
    fake.resetReply = () => {
      if (++count === 1) {
        fake.db.student_room_assignments = fake.db.student_room_assignments.filter((r) => r.id !== 'syn-completed-1');
        return { data: null, error: { message: 'lost reply' } };
      }
      return null;
    };
    fireEvent.click(button('SYN-1', /Clear selected session/));
    await screen.findByText(/Clear could not be confirmed/);
    await act(async () => { fireEvent.click(button('SYN-1', /Continue session/)); });
    await act(async () => { fireEvent.click(button('SYN-1', /Start fresh/)); });
    expect(creates()).toHaveLength(0);
    expect(fake.navigate).not.toHaveBeenCalled();
    fireEvent.click(button('SYN-1', /Clear selected session/));
    await screen.findByText('The selected sandbox attempt was permanently cleared. No replacement was created.');
    const calls = fake.rpcCalls.filter((c) => c.name === 'clear_test_user_sandbox_session');
    expect(calls).toHaveLength(2);
    expect(calls[0].args).toEqual(calls[1].args);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });
  it('refused or mismatched confirmation never drops the saved session', async () => {
    await renderPage();
    const before = snapshot();
    fake.resetReply = () => ({ data: { assignmentId: 'wrong', roomId: 1, cleared: true }, error: null });
    fireEvent.click(button('SYN-1', /Clear selected session/));
    await screen.findByText(/Clear could not be confirmed/);
    expect(snapshot()).toBe(before);
    expect(button('SYN-1', /Continue session/)).toBeInTheDocument();
  });
  it('Clear library history does not invoke or bypass gated Library start', async () => {
    await renderPage();
    fireEvent.click(button('101', /Clear selected session/));
    await screen.findByText('The selected sandbox attempt was permanently cleared. No replacement was created.');
    expect(fake.rpcCalls.some((c) => c.name === 'start_learning_library_test_room_practice')).toBe(false);
    expect(creates()).toHaveLength(0);
  });
});

describe('sandbox catalog', () => {
  it('combines specialty and stage, keeps practice separate and clears only filters', async () => {
    fake.db.specialties = [{ id: 'ob', name: 'Obstetrics and Gynecology' }];
    Object.assign(fake.db.rooms[1], { room_number: 'L&D 05 B', specialty_ids: ['ob'] });
    Object.assign(fake.db.rooms[2], { room_number: 'L&D 05 C', specialty_id: 'ob' });
    Object.assign(fake.db.rooms[3], { specialty_id: 'ob' });
    const before = snapshot();
    await renderPage();
    const select = screen.getByRole('combobox', { name: 'Specialty' });
    expect(select).toHaveValue('');
    fireEvent.change(select, { target: { value: 'OB/GYN' } });
    expect(screen.queryByRole('heading', { name: 'Room 101' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Room L&D 05 C' })).toBeInTheDocument();
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: '5B' } });
    expect(button('L&D 05 B', /Clear selected session/)).toBeEnabled();
    expect(screen.queryByRole('heading', { name: 'Room L&D 05 C' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(select).toHaveValue('');
    expect(search).toHaveValue('');
    expect(screen.getByRole('heading', { name: 'Room 101' })).toBeInTheDocument();
    expect(snapshot()).toBe(before);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });

  it.each([['rooms', 'Retry rooms'], ['student_room_assignments', 'Retry sessions']])(
    'retries failed %s without creating a replacement', async (table, label) => {
      failListOnce = table;
      const before = snapshot();
      render(<MemoryRouter future={routerFuture}><TestRooms /></MemoryRouter>);
      fireEvent.click(await screen.findByRole('button', { name: label }));
      await waitFor(() => expect(button('SYN-1', /Continue session/)).toBeEnabled());
      expect(writes()).toEqual([]);
      expect(creates()).toEqual([]);
      expect(snapshot()).toBe(before);
    }
  );
});
