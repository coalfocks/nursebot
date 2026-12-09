import { describe, expect, it } from 'vitest';
import {
  PRACTICE_CASE_ROOMS_BY_VIDEO, ROOM_00_ID, loadPracticeEligibility, resolvePracticeCase, startPracticeAttempt,
  type PracticeEligibility, type PracticeRoom,
} from './practiceCases';
import { SEVEN_VIDEO_IDS, mockClient } from '../test/practiceCaseFixtures';

const room = (id: number, extra: Partial<PracticeRoom> = {}): PracticeRoom => ({ id, room_number: String(id), is_active: true, ...extra });
const allRooms = () => new Map(Object.values(PRACTICE_CASE_ROOMS_BY_VIDEO).map((id) => [id, room(id)]));
const VIDEO = SEVEN_VIDEO_IDS[4];
const ROOM = PRACTICE_CASE_ROOMS_BY_VIDEO[VIDEO];

describe('practice-case mapping', () => {
  it('maps exactly the seven published library videos and never Room 00', () => {
    expect(SEVEN_VIDEO_IDS).toHaveLength(7);
    expect(Object.values(PRACTICE_CASE_ROOMS_BY_VIDEO)).not.toContain(ROOM_00_ID);
    expect(new Set(Object.values(PRACTICE_CASE_ROOMS_BY_VIDEO)).size).toBe(7);
  });
});

describe('resolvePracticeCase', () => {
  const base = (attempts: PracticeEligibility['attempts'] = []): PracticeEligibility => ({ eligibleRooms: allRooms(), attempts });

  it.each(SEVEN_VIDEO_IDS)('offers a new attempt for video %s when no attempt exists', (videoId) => {
    expect(resolvePracticeCase(videoId, base())).toEqual({ kind: 'start', roomId: PRACTICE_CASE_ROOMS_BY_VIDEO[videoId], completedAttempts: 0 });
  });

  it('resumes the in-progress sandbox attempt', () => {
    const state = resolvePracticeCase(VIDEO, base([
      { id: 'done', room_id: ROOM, status: 'completed', completed_at: '2026-12-01T00:00:00Z', created_at: '2026-12-02T00:00:00Z' },
      { id: 'open', room_id: ROOM, status: 'bedside', completed_at: null, created_at: '2026-12-01T00:00:00Z' },
    ]));
    expect(state).toEqual({ kind: 'resume', roomId: ROOM, attemptId: 'open' });
  });

  it('starts a new attempt (never reopens) when every attempt is completed', () => {
    const state = resolvePracticeCase(VIDEO, base([
      { id: 'a', room_id: ROOM, status: 'completed', completed_at: null, created_at: null },
      { id: 'b', room_id: ROOM, status: 'in_progress', completed_at: '2026-12-01T00:00:00Z', created_at: null },
    ]));
    expect(state).toEqual({ kind: 'start', roomId: ROOM, completedAttempts: 2 });
  });

  it('ignores attempts in other rooms', () => {
    expect(resolvePracticeCase(VIDEO, base([{ id: 'x', room_id: 999, status: 'assigned', completed_at: null, created_at: null }])).kind).toBe('start');
  });

  it('is unavailable for unmapped videos, unreachable rooms, archived rooms and Room 00', () => {
    expect(resolvePracticeCase('not-a-library-video', base()).kind).toBe('unavailable');
    expect(resolvePracticeCase(VIDEO, { eligibleRooms: new Map(), attempts: [] }).kind).toBe('unavailable');
    expect(resolvePracticeCase(VIDEO, { eligibleRooms: new Map([[ROOM, room(ROOM, { is_active: false })]]), attempts: [] }).kind).toBe('unavailable');
    expect(resolvePracticeCase(VIDEO, { eligibleRooms: new Map([[ROOM, room(ROOM, { room_number: '00' })]]), attempts: [] }).kind).toBe('unavailable');
  });
});

describe('loadPracticeEligibility', () => {
  it('test_user: uses RLS-visible active rooms only and excludes archived rooms and Room 00', async () => {
    const { client, log } = mockClient((table) => {
      if (table === 'rooms') return { data: [room(43), room(44, { is_active: false }), room(ROOM_00_ID, { room_number: '00' })], error: null };
      return { data: [], error: null };
    });
    const result = await loadPracticeEligibility(client, 'test_user', 'u1');
    expect([...result.eligibleRooms.keys()]).toEqual([43]);
    expect(log.map((entry) => entry.table)).toEqual(['rooms', 'student_room_assignments']);
    const attemptCalls = log[1].calls;
    expect(attemptCalls).toContainEqual(['eq', ['student_id', 'u1']]);
    expect(attemptCalls).toContainEqual(['eq', ['is_sandbox', true]]);
  });

  it('student: only rooms enabled in walkthrough_sandbox_launches, never the Room 00 launch', async () => {
    const { client, log } = mockClient((table) => {
      if (table === 'walkthrough_sandbox_launches') return { data: [
        { slug: 'practice-room-00', room_id: 45, enabled: true },
        { slug: 'library-205', room_id: 25, enabled: true },
        { slug: 'room00', room_id: ROOM_00_ID, enabled: true },
      ], error: null };
      return { data: [], error: null };
    });
    const result = await loadPracticeEligibility(client, 'student', 'u1');
    expect([...result.eligibleRooms.keys()]).toEqual([25]);
    expect(log.some((entry) => entry.table === 'rooms')).toBe(false);
  });

  it('student with no configured launch: every video is unavailable', async () => {
    const { client } = mockClient(() => ({ data: [], error: null }));
    const result = await loadPracticeEligibility(client, 'student', 'u1');
    for (const id of SEVEN_VIDEO_IDS) expect(resolvePracticeCase(id, result).kind).toBe('unavailable');
  });

  it('surfaces load errors', async () => {
    const { client } = mockClient(() => ({ data: null, error: { message: 'boom' } }));
    await expect(loadPracticeEligibility(client, 'test_user', 'u1')).rejects.toThrow('boom');
  });
});

describe('startPracticeAttempt', () => {
  const now = () => new Date('2026-12-09T18:00:00.000Z');

  it('test_user: reuses the Test Room MAR-snapshot RPC chain and writes no table rows directly', async () => {
    const { client, log, rpcLog } = mockClient(() => ({ data: null, error: null }), (name) => {
      if (name === 'get_mar_eligible_case_version') return { data: { caseVersion: ' v3 ' }, error: null };
      if (name === 'get_manual_mar_readiness') return { data: { ready: true, available: true }, error: null };
      return { data: { assignmentId: 'new-id' }, error: null };
    });
    const id = await startPracticeAttempt(client, { role: 'test_user', userId: 'u1', schoolId: 's1', learnerProgram: 'medical', roomId: 25, assignmentId: 'new-id', now });
    expect(id).toBe('new-id');
    expect(rpcLog.map((call) => call.name)).toEqual(['get_mar_eligible_case_version', 'get_manual_mar_readiness', 'create_test_user_assignment_with_manual_snapshot']);
    expect(rpcLog[2].args).toEqual({
      p_assignment_id: 'new-id', p_room_id: 25, p_case_version: 'v3',
      p_effective_date: '2026-12-09T18:00:00.000Z', p_window_start: '2026-12-09T18:00:00.000Z', p_window_end: null,
    });
    expect(log).toHaveLength(0);
  });

  it('test_user: stops before creating when the MAR packet is not published', async () => {
    const { client, rpcLog } = mockClient(() => ({ data: null, error: null }), () => ({ data: null, error: { message: 'MAR_MANUAL_PACKET_NOT_PUBLISHED' } }));
    await expect(startPracticeAttempt(client, { role: 'test_user', userId: 'u1', schoolId: 's1', learnerProgram: null, roomId: 25, assignmentId: 'id', now })).rejects.toThrow('not ready');
    expect(rpcLog.map((call) => call.name)).toEqual(['get_mar_eligible_case_version']);
  });

  it('student: inserts a new sandbox row through the configured-sandbox path; never updates', async () => {
    const { client, log, rpcLog } = mockClient(() => ({ data: [{ id: 'sid' }], error: null }));
    const id = await startPracticeAttempt(client, { role: 'student', userId: 'u2', schoolId: 's2', learnerProgram: 'medical', roomId: 25, assignmentId: 'sid', now });
    expect(id).toBe('sid');
    expect(rpcLog).toHaveLength(0);
    const methods = log[0].calls.map(([method]) => method);
    expect(methods).toContain('insert');
    expect(methods).not.toContain('update');
    expect(methods).not.toContain('upsert');
    expect(log[0].calls.find(([method]) => method === 'insert')?.[1][0]).toMatchObject({ id: 'sid', student_id: 'u2', assigned_by: 'u2', room_id: 25, school_id: 's2', is_sandbox: true, status: 'assigned' });
  });

  it('refuses without a school', async () => {
    const { client } = mockClient(() => ({ data: null, error: null }));
    await expect(startPracticeAttempt(client, { role: 'student', userId: 'u2', schoolId: null, learnerProgram: null, roomId: 25, assignmentId: 'x' })).rejects.toThrow('school');
  });
});
