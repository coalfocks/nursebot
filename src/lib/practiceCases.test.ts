import { describe, expect, it } from 'vitest';
import {
  PRACTICE_CASE_ROOMS_BY_VIDEO, ROOM_00_ID, loadPracticeEligibility, parseServerOptions, practiceAttemptPath, resolvePracticeCase, startPracticeAttempt,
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

  it('student: asks the server (list_learning_library_practice) and reads no table directly', async () => {
    const { client, log, rpcLog } = mockClient(() => ({ data: [], error: null }), (name) => name === 'list_learning_library_practice'
      ? { data: [
        { videoId: SEVEN_VIDEO_IDS[0], roomId: 43, openAttemptId: 'open-201', completedAttempts: 1 },
        { videoId: SEVEN_VIDEO_IDS[2], roomId: 45, openAttemptId: null, completedAttempts: 2 },
        { videoId: SEVEN_VIDEO_IDS[3], roomId: ROOM_00_ID, openAttemptId: null, completedAttempts: 0 },
        { videoId: 42, roomId: 'x' },
      ], error: null }
      : { data: null, error: null });
    const result = await loadPracticeEligibility(client, 'student', 'u1');
    expect(rpcLog.map((call) => call.name)).toEqual(['list_learning_library_practice']);
    expect(log).toHaveLength(0);
    expect(resolvePracticeCase(SEVEN_VIDEO_IDS[0], result)).toEqual({ kind: 'resume', roomId: 43, attemptId: 'open-201' });
    expect(resolvePracticeCase(SEVEN_VIDEO_IDS[2], result)).toEqual({ kind: 'start', roomId: 45, completedAttempts: 2 });
    expect(resolvePracticeCase(SEVEN_VIDEO_IDS[3], result).kind).toBe('unavailable'); // Room 00 dropped
    expect(resolvePracticeCase(SEVEN_VIDEO_IDS[1], result).kind).toBe('unavailable'); // not listed
  });

  it('student: server list is authoritative over the client mapping', () => {
    const options = parseServerOptions([{ videoId: SEVEN_VIDEO_IDS[4], roomId: 999, openAttemptId: null, completedAttempts: 0 }]);
    expect(resolvePracticeCase(SEVEN_VIDEO_IDS[4], { eligibleRooms: allRooms(), attempts: [], serverOptions: options })).toEqual({ kind: 'start', roomId: 999, completedAttempts: 0 });
    expect(resolvePracticeCase(SEVEN_VIDEO_IDS[5], { eligibleRooms: allRooms(), attempts: [], serverOptions: options }).kind).toBe('unavailable');
  });

  it('student before the migration is applied: function missing -> every video unavailable, no error', async () => {
    const { client } = mockClient(() => ({ data: [], error: null }), () => ({ data: null, error: { message: 'Could not find the function public.list_learning_library_practice without parameters in the schema cache', code: 'PGRST202' } as never }));
    const result = await loadPracticeEligibility(client, 'student', 'u1');
    for (const id of SEVEN_VIDEO_IDS) expect(resolvePracticeCase(id, result).kind).toBe('unavailable');
  });

  it('student: other list errors surface', async () => {
    const { client } = mockClient(() => ({ data: [], error: null }), () => ({ data: null, error: { message: 'boom' } }));
    await expect(loadPracticeEligibility(client, 'student', 'u1')).rejects.toThrow('boom');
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

  it('student: one server call (start_learning_library_practice) with the video and stable id; no table writes', async () => {
    const { client, log, rpcLog } = mockClient(() => ({ data: null, error: null }), () => ({ data: { assignmentId: 'sid', created: true }, error: null }));
    const id = await startPracticeAttempt(client, { role: 'student', userId: 'u2', schoolId: 's2', learnerProgram: 'medical', roomId: 25, videoId: SEVEN_VIDEO_IDS[4], assignmentId: 'sid', now });
    expect(id).toBe('sid');
    expect(rpcLog).toEqual([{ name: 'start_learning_library_practice', args: { p_video_id: SEVEN_VIDEO_IDS[4], p_attempt_id: 'sid' } }]);
    expect(log).toHaveLength(0);
  });

  it('student: a resumed attempt id from the server is what opens', async () => {
    const { client } = mockClient(() => ({ data: null, error: null }), () => ({ data: { assignmentId: 'older-open', resumed: true }, error: null }));
    await expect(startPracticeAttempt(client, { role: 'student', userId: 'u2', schoolId: 's2', learnerProgram: 'medical', roomId: 25, videoId: SEVEN_VIDEO_IDS[4], assignmentId: 'fresh' })).resolves.toBe('older-open');
  });

  it('student: refusals become a friendly message; no video means no call', async () => {
    const refused = mockClient(() => ({ data: null, error: null }), () => ({ data: null, error: { message: 'PRACTICE_NOT_AVAILABLE' } }));
    await expect(startPracticeAttempt(refused.client, { role: 'student', userId: 'u2', schoolId: 's2', learnerProgram: null, roomId: 25, videoId: 'v', assignmentId: 'x' })).rejects.toThrow('not available right now');
    const noVideo = mockClient(() => ({ data: null, error: null }));
    await expect(startPracticeAttempt(noVideo.client, { role: 'student', userId: 'u2', schoolId: 's2', learnerProgram: null, roomId: 25, assignmentId: 'x' })).rejects.toThrow('not available');
    expect(noVideo.rpcLog).toHaveLength(0);
  });

  it('practice route: students open /practice/:id, test users keep /assignment/:id', () => {
    expect(practiceAttemptPath('student', 'a1')).toBe('/practice/a1');
    expect(practiceAttemptPath('test_user', 'a1')).toBe('/assignment/a1');
  });

  it('refuses without a school', async () => {
    const { client } = mockClient(() => ({ data: null, error: null }));
    await expect(startPracticeAttempt(client, { role: 'student', userId: 'u2', schoolId: null, learnerProgram: null, roomId: 25, assignmentId: 'x' })).rejects.toThrow('school');
  });
});
