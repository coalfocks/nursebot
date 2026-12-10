import { describe, expect, it } from 'vitest';
import { ROOM_00_ID, UNAVAILABLE_CARD, loadPracticeCard, parseStudentCard, practiceAttemptPath, startPracticeAttempt } from './practiceCases';
import { mockClient } from '../test/practiceCaseFixtures';

const ROOM = 9101;
const missing = { message: 'Could not find the function public.get_learning_library_practice_card in the schema cache', code: 'PGRST202' };

describe('parseStudentCard', () => {
  it('start / resume / unavailable', () => {
    expect(parseStudentCard({ available: true, locked: false, roomId: ROOM, roomNumber: '101', openAttemptId: null, completedAttempts: 1 }).state)
      .toEqual({ kind: 'start', roomId: ROOM, roomNumber: '101', completedAttempts: 1 });
    expect(parseStudentCard({ available: true, roomId: ROOM, roomNumber: '101', openAttemptId: 'open' }).state)
      .toEqual({ kind: 'resume', roomId: ROOM, roomNumber: '101', attemptId: 'open' });
    expect(parseStudentCard({ available: false }).state.kind).toBe('unavailable');
    expect(parseStudentCard(null)).toEqual(UNAVAILABLE_CARD);
    expect(parseStudentCard({ available: true, roomId: 'x' }).state.kind).toBe('unavailable');
  });

  it('never offers Room 00 (by id or number), even if the server returned it', () => {
    expect(parseStudentCard({ available: true, roomId: ROOM_00_ID, roomNumber: '00' }).state.kind).toBe('unavailable');
    expect(parseStudentCard({ available: true, roomId: 5, roomNumber: ' 00 ' }).state.kind).toBe('unavailable');
    expect(parseStudentCard({ available: false, earlierAttempts: [{ assignmentId: 'x', roomId: ROOM_00_ID }] }).earlierAttempts).toEqual([]);
  });

  it('keeps well-formed earlier attempts and drops malformed ones', () => {
    const card = parseStudentCard({ available: false, earlierAttempts: [{ assignmentId: 'a', roomId: 43, roomNumber: '201' }, { roomId: 44 }, 'junk'] });
    expect(card.earlierAttempts).toEqual([{ assignmentId: 'a', roomId: 43, roomNumber: '201' }]);
  });
});

describe('playback gate (locked)', () => {
  it('student: locked with coverage; an open attempt still resumes; a pre-gate server never offers Start', () => {
    expect(parseStudentCard({ available: false, locked: true, roomId: ROOM, roomNumber: '101', playback: { covered: 6, total: 7 } }).state)
      .toEqual({ kind: 'locked', roomId: ROOM, roomNumber: '101', covered: 6, total: 7 });
    expect(parseStudentCard({ available: false, locked: true, roomId: ROOM, roomNumber: '101', openAttemptId: 'open' }).state)
      .toEqual({ kind: 'resume', roomId: ROOM, roomNumber: '101', attemptId: 'open' });
    expect(parseStudentCard({ available: true, roomId: ROOM, roomNumber: '101', openAttemptId: null }).state.kind).toBe('unavailable');
    expect(parseStudentCard({ available: true, roomId: ROOM, roomNumber: '101', openAttemptId: 'open' }).state.kind).toBe('resume');
    expect(parseStudentCard({ available: false, locked: true, roomId: ROOM_00_ID, roomNumber: '00' }).state.kind).toBe('unavailable');
  });

  it('test_user: locked reads no table; a pre-gate server (no locked key) never offers Start but still resumes', async () => {
    const locked = mockClient(() => ({ data: [], error: null }), () => ({ data: { role: 'test_user', available: false, locked: true, roomId: ROOM, roomNumber: '101', playback: { covered: 0, total: 7 } }, error: null }));
    expect((await loadPracticeCard(locked.client, 'test_user', 't')).state).toEqual({ kind: 'locked', roomId: ROOM, roomNumber: '101', covered: 0, total: 7 });
    expect(locked.log).toHaveLength(0);
    const rooms = { data: [{ id: ROOM, room_number: '101', is_active: true }], error: null };
    const preGate = mockClient((t) => t === 'rooms' ? rooms : { data: [], error: null }, () => ({ data: { role: 'test_user', available: true, roomId: ROOM }, error: null }));
    expect((await loadPracticeCard(preGate.client, 'test_user', 't')).state.kind).toBe('unavailable');
    const preGateOpen = mockClient((t) => t === 'rooms' ? rooms : { data: [{ id: 'open', room_id: ROOM, status: 'bedside', completed_at: null, created_at: null }], error: null }, () => ({ data: { role: 'test_user', available: true, roomId: ROOM }, error: null }));
    expect((await loadPracticeCard(preGateOpen.client, 'test_user', 't')).state).toEqual({ kind: 'resume', roomId: ROOM, roomNumber: '101', attemptId: 'open' });
  });

  it('student start refused by the gate becomes a friendly message', async () => {
    const { client } = mockClient(() => ({ data: [], error: null }), () => ({ data: null, error: { message: 'PRACTICE_PLAYBACK_INCOMPLETE' } }));
    await expect(startPracticeAttempt(client, { role: 'student', userId: 'u', schoolId: 's', roomId: ROOM, assignmentId: 'a' })).rejects.toThrow(/Watch all/);
  });
});

describe('loadPracticeCard', () => {
  it('student: one server call, reads no table directly', async () => {
    const { client, log, rpcLog } = mockClient(() => ({ data: [], error: null }), (name) => name === 'get_learning_library_practice_card'
      ? { data: { role: 'student', available: true, locked: false, roomId: ROOM, roomNumber: '101', openAttemptId: null, completedAttempts: 0, earlierAttempts: [] }, error: null }
      : { data: null, error: { message: 'unexpected' } });
    const card = await loadPracticeCard(client, 'student', 'learner-1');
    expect(card.state).toEqual({ kind: 'start', roomId: ROOM, roomNumber: '101', completedAttempts: 0 });
    expect(rpcLog.map((c) => c.name)).toEqual(['get_learning_library_practice_card']);
    expect(log).toHaveLength(0);
  });

  it('before the migration is applied: function missing -> unavailable, no error', async () => {
    const { client } = mockClient(() => ({ data: [], error: null }), () => ({ data: null, error: missing as never }));
    await expect(loadPracticeCard(client, 'student', 'learner-1')).resolves.toEqual(UNAVAILABLE_CARD);
    await expect(loadPracticeCard(client, 'test_user', 'learner-1')).resolves.toEqual(UNAVAILABLE_CARD);
  });

  it('other RPC errors surface', async () => {
    const { client } = mockClient(() => ({ data: [], error: null }), () => ({ data: null, error: { message: 'boom' } }));
    await expect(loadPracticeCard(client, 'student', 'learner-1')).rejects.toThrow('boom');
  });

  it('test_user: reads the configured room and own sandbox attempts through existing RLS', async () => {
    const { client, log } = mockClient((table) => {
      if (table === 'rooms') return { data: [{ id: ROOM, room_number: '101', is_active: true }], error: null };
      if (table === 'student_room_assignments') return { data: [
        { id: 'done', room_id: ROOM, status: 'completed', completed_at: '2026-12-01', created_at: '2026-12-02' },
        { id: 'open', room_id: ROOM, status: 'bedside', completed_at: null, created_at: '2026-12-01' },
      ], error: null };
      return { data: [], error: null };
    }, () => ({ data: { role: 'test_user', available: true, roomId: ROOM, roomNumber: '101' }, error: null }));
    const card = await loadPracticeCard(client, 'test_user', 'tester-1');
    expect(card.state).toEqual({ kind: 'resume', roomId: ROOM, roomNumber: '101', attemptId: 'open' });
    const attempts = log.find((e) => e.table === 'student_room_assignments')!;
    expect(attempts.calls).toContainEqual(['eq', ['student_id', 'tester-1']]);
    expect(attempts.calls).toContainEqual(['eq', ['is_sandbox', true]]);
    expect(attempts.calls).toContainEqual(['eq', ['room_id', ROOM]]);
  });

  it('test_user: completed-only attempts start a new one; archived / unreadable / Room 00 are unavailable', async () => {
    const rpc = (roomId: number) => () => ({ data: { role: 'test_user', available: true, locked: false, roomId }, error: null });
    const done = mockClient((t) => t === 'rooms' ? { data: [{ id: ROOM, room_number: '101', is_active: true }], error: null }
      : { data: [{ id: 'a', room_id: ROOM, status: 'completed', completed_at: null, created_at: null }], error: null }, rpc(ROOM));
    expect((await loadPracticeCard(done.client, 'test_user', 't')).state).toEqual({ kind: 'start', roomId: ROOM, roomNumber: '101', completedAttempts: 1 });
    const archived = mockClient((t) => t === 'rooms' ? { data: [{ id: ROOM, room_number: '101', is_active: false }], error: null } : { data: [], error: null }, rpc(ROOM));
    expect((await loadPracticeCard(archived.client, 'test_user', 't')).state.kind).toBe('unavailable');
    const unreadable = mockClient(() => ({ data: [], error: null }), rpc(ROOM));
    expect((await loadPracticeCard(unreadable.client, 'test_user', 't')).state.kind).toBe('unavailable');
    const room00 = mockClient(() => ({ data: [{ id: ROOM_00_ID, room_number: '00', is_active: true }], error: null }), rpc(ROOM_00_ID));
    expect((await loadPracticeCard(room00.client, 'test_user', 't')).state.kind).toBe('unavailable');
    expect(room00.log).toHaveLength(0);
  });
});

describe('startPracticeAttempt', () => {
  const base = { userId: 'u1', schoolId: 's1', roomId: ROOM, assignmentId: 'id-1', now: () => new Date('2026-12-09T00:00:00Z') };

  it('test_user: reuses the Test Room MAR-snapshot RPC chain and writes no table rows directly', async () => {
    const { client, log, rpcLog } = mockClient(() => ({ data: [], error: null }), (name) => {
      if (name === 'get_mar_eligible_case_version') return { data: { caseVersion: 'v1' }, error: null };
      if (name === 'get_manual_mar_readiness') return { data: { ready: true, available: true }, error: null };
      return { data: { assignmentId: 'id-1' }, error: null };
    });
    await expect(startPracticeAttempt(client, { ...base, role: 'test_user' })).resolves.toBe('id-1');
    expect(rpcLog.map((c) => c.name)).toEqual(['get_mar_eligible_case_version', 'get_manual_mar_readiness', 'create_test_user_assignment_with_manual_snapshot']);
    expect(rpcLog[2].args).toMatchObject({ p_assignment_id: 'id-1', p_room_id: ROOM, p_case_version: 'v1' });
    expect(log).toHaveLength(0);
  });

  it('student: one server call (start_learning_library_practice_card) with only the stable id', async () => {
    const { client, log, rpcLog } = mockClient(() => ({ data: [], error: null }), () => ({ data: { assignmentId: 'resumed-9' }, error: null }));
    await expect(startPracticeAttempt(client, { ...base, role: 'student' })).resolves.toBe('resumed-9');
    expect(rpcLog).toEqual([{ name: 'start_learning_library_practice_card', args: { p_attempt_id: 'id-1' } }]);
    expect(log).toHaveLength(0);
  });

  it('student: refusals become a friendly message', async () => {
    const { client } = mockClient(() => ({ data: [], error: null }), () => ({ data: null, error: { message: 'PRACTICE_NOT_AVAILABLE' } }));
    await expect(startPracticeAttempt(client, { ...base, role: 'student' })).rejects.toThrow('not available right now');
  });

  it('refuses without a school, and refuses Room 00 without any call', async () => {
    const { client, rpcLog } = mockClient(() => ({ data: [], error: null }));
    await expect(startPracticeAttempt(client, { ...base, role: 'student', schoolId: null })).rejects.toThrow('not linked to a school');
    await expect(startPracticeAttempt(client, { ...base, role: 'test_user', roomId: ROOM_00_ID })).rejects.toThrow('not available');
    expect(rpcLog).toHaveLength(0);
  });

  it('practice route: students open /practice/:id, test users keep /assignment/:id', () => {
    expect(practiceAttemptPath('student', 'x')).toBe('/practice/x');
    expect(practiceAttemptPath('test_user', 'x')).toBe('/assignment/x');
  });
});
