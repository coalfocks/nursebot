import { testUserAssignmentRpcArgs, type AssignmentCreateRow } from './assignmentCreation';

/**
 * Learning Library -> practice room mapping.
 *
 * OPEN QUESTION (Cole): there is no existing per-video room config, so this is a
 * reviewable, reversible client constant keyed by the immutable
 * walkthrough_videos.id. Proposed: the seven Test Room Learning Library videos
 * map, in course order, to Internal Medicine rooms 201-207 (all active, shared
 * with every school via available_school_ids = '{}', each with a published
 * manual MAR packet). Room 00 is intentionally absent and is also rejected at
 * runtime below. Removing an entry hides the action for that video (the UI
 * shows the "not configured" message instead).
 */
export const PRACTICE_CASE_ROOMS_BY_VIDEO: Readonly<Record<string, number>> = Object.freeze({
  '8d70f650-bfad-40d8-b52e-bf39f549db62': 43, // Getting an Account -> Room 201
  'ef3cf2ec-2091-4db7-86ac-5910aaced43c': 44, // Starting a trial case -> Room 202
  '623d49a5-3400-4d32-9a84-3a82b536841c': 45, // Opening an assigned student case -> Room 203
  'a25d3424-afdf-42a4-b8e3-ea8652c78e2e': 24, // Nurse and bedside conversations -> Room 204
  '1a004bd9-a257-4fd5-a285-f72ddd501e78': 25, // Reviewing the EMR and ordering a CBC -> Room 205
  '06216dc8-3420-49c3-a10c-dee8455a47db': 26, // Completing a case and reviewing feedback -> Room 206
  '4580468f-2aec-4fff-9444-6a7ed50ddc9e': 27, // Full start-to-finish sandbox walkthrough -> Room 207
});

/** Room 00 (ATSU-SOMA) is never a practice-case fallback. */
export const ROOM_00_ID = 113;
export const ROOM_00_LAUNCH_SLUG = 'practice-room-00';

export const isRoom00 = (room: { id: number; room_number?: string | null }) =>
  room.id === ROOM_00_ID || (room.room_number ?? '').trim() === '00';

export type PracticeRole = 'student' | 'test_user';

export type PracticeAttempt = {
  id: string;
  room_id: number;
  status: string | null;
  completed_at: string | null;
  created_at: string | null;
};

export type PracticeRoom = { id: number; room_number: string | null; is_active: boolean | null };

export type ServerPracticeOption = {
  videoId: string;
  roomId: number;
  openAttemptId: string | null;
  completedAttempts: number;
};

export type PracticeEligibility = {
  /** Rooms this learner may start a sandbox attempt in, keyed by room id. */
  eligibleRooms: Map<number, PracticeRoom>;
  /** This learner's own sandbox attempts in mapped rooms, newest first. */
  attempts: PracticeAttempt[];
  /**
   * Standard learners only: the server's answer (list_learning_library_practice),
   * keyed by video id. When present it is authoritative; the client mapping is
   * not consulted. Absent for test users (Test Room path unchanged).
   */
  serverOptions?: Map<string, ServerPracticeOption>;
};

export type PracticeCaseState =
  | { kind: 'unavailable' }
  | { kind: 'resume'; roomId: number; attemptId: string }
  | { kind: 'start'; roomId: number; completedAttempts: number };

export const isCompletedAttempt = (attempt: Pick<PracticeAttempt, 'status' | 'completed_at'>) =>
  attempt.status === 'completed' || Boolean(attempt.completed_at);

/** Pure: decide what the action next to one video should do. */
export function resolvePracticeCase(videoId: string, eligibility: PracticeEligibility): PracticeCaseState {
  if (eligibility.serverOptions) {
    const option = eligibility.serverOptions.get(videoId);
    if (!option || option.roomId === ROOM_00_ID) return { kind: 'unavailable' };
    if (option.openAttemptId) return { kind: 'resume', roomId: option.roomId, attemptId: option.openAttemptId };
    return { kind: 'start', roomId: option.roomId, completedAttempts: option.completedAttempts };
  }
  const roomId = PRACTICE_CASE_ROOMS_BY_VIDEO[videoId];
  if (roomId === undefined) return { kind: 'unavailable' };
  const room = eligibility.eligibleRooms.get(roomId);
  if (!room || room.is_active === false || isRoom00(room)) return { kind: 'unavailable' };
  const roomAttempts = eligibility.attempts.filter((attempt) => attempt.room_id === roomId);
  const open = roomAttempts.find((attempt) => !isCompletedAttempt(attempt));
  if (open) return { kind: 'resume', roomId, attemptId: open.id };
  return { kind: 'start', roomId, completedAttempts: roomAttempts.length };
}

type QueryResult<T> = { data: T | null; error: { message?: string } | null };
// Minimal structural client so the module is testable with a mocked Supabase client.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = any;

const mappedRoomIds = () => [...new Set(Object.values(PRACTICE_CASE_ROOMS_BY_VIDEO))];

const ATTEMPT_COLUMNS = 'id, room_id, status, completed_at, created_at';

const isMissingFunction = (error: { message?: string; code?: string } | null) =>
  Boolean(error && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function|does not exist/i.test(error.message ?? '')));

/** Defensive parse of list_learning_library_practice(); drops malformed and Room 00 entries. */
export function parseServerOptions(data: unknown): Map<string, ServerPracticeOption> {
  const options = new Map<string, ServerPracticeOption>();
  if (!Array.isArray(data)) return options;
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const videoId = typeof entry.videoId === 'string' ? entry.videoId : '';
    const roomId = Number(entry.roomId);
    if (!videoId || !Number.isInteger(roomId) || roomId === ROOM_00_ID) continue;
    options.set(videoId, {
      videoId,
      roomId,
      openAttemptId: typeof entry.openAttemptId === 'string' ? entry.openAttemptId : null,
      completedAttempts: Number(entry.completedAttempts) || 0,
    });
  }
  return options;
}

/** Where an attempt opens: test users keep /assignment/:id; standard learners use the owned practice route. */
export const practiceAttemptPath = (role: PracticeRole, assignmentId: string) =>
  role === 'student' ? `/practice/${assignmentId}` : `/assignment/${assignmentId}`;

/**
 * Loads what the learner can already reach through existing RLS. Nothing here
 * grants access: rooms the learner cannot read, or that are archived, are simply
 * not eligible.
 *  - test_user: "Test users read eligible rooms" RLS (school / shared, active).
 *  - student: list_learning_library_practice() (server-side eligibility).
 */
export async function loadPracticeEligibility(client: Client, role: PracticeRole, userId: string): Promise<PracticeEligibility> {
  const roomIds = mappedRoomIds();
  const eligibleRooms = new Map<number, PracticeRoom>();

  if (role === 'test_user') {
    const rooms: QueryResult<PracticeRoom[]> = await client
      .from('rooms').select('id, room_number, is_active').in('id', roomIds);
    if (rooms.error) throw new Error(rooms.error.message || 'Practice rooms could not be loaded.');
    for (const room of rooms.data ?? []) {
      if (room.is_active !== false && !isRoom00(room)) eligibleRooms.set(room.id, room);
    }
  } else {
    // Standard learner: the server decides (approved room, audience, school,
    // program, active room, published MAR packet, no open formal case in the
    // room) and returns the learner's own open/completed practice attempts.
    const listed: QueryResult<unknown> = await client.rpc('list_learning_library_practice', {});
    if (listed.error) {
      // Until the migration is applied the function does not exist: show the
      // "not configured" message rather than an error.
      if (isMissingFunction(listed.error)) return { eligibleRooms, attempts: [], serverOptions: new Map() };
      throw new Error(listed.error.message || 'Practice cases could not be loaded.');
    }
    return { eligibleRooms, attempts: [], serverOptions: parseServerOptions(listed.data) };
  }

  const attempts: QueryResult<PracticeAttempt[]> = await client
    .from('student_room_assignments').select(ATTEMPT_COLUMNS)
    .eq('student_id', userId).eq('is_sandbox', true).in('room_id', roomIds)
    .order('created_at', { ascending: false });
  if (attempts.error) throw new Error(attempts.error.message || 'Practice attempts could not be loaded.');

  return { eligibleRooms, attempts: attempts.data ?? [] };
}

export class PracticeCaseError extends Error {}

type StartContext = {
  role: PracticeRole;
  userId: string;
  schoolId: string | null;
  learnerProgram: string | null;
  roomId: number;
  /** Learning Library video the action belongs to (standard learners: the server maps it to a room). */
  videoId?: string;
  /** Reused on retry so a lost response replays instead of duplicating. */
  assignmentId: string;
  now?: () => Date;
};

/**
 * Starts a NEW sandbox attempt through the existing creation path for the
 * learner's role. It never updates an existing assignment row.
 *  - test_user: get_mar_eligible_case_version -> get_manual_mar_readiness ->
 *    create_test_user_assignment_with_manual_snapshot (same as Test Rooms), which
 *    writes the row and its immutable manual MAR snapshot server-side.
 *  - student: start_learning_library_practice(video, id), the server function
 *    added in 20261209200000 (create-or-resume, snapshot pinned atomically).
 */
export async function startPracticeAttempt(client: Client, ctx: StartContext): Promise<string> {
  if (!ctx.schoolId) throw new PracticeCaseError('Your account is not linked to a school yet.');
  const now = (ctx.now ?? (() => new Date()))().toISOString();

  if (ctx.role === 'test_user') {
    const published: QueryResult<{ caseVersion?: unknown }> = await client.rpc('get_mar_eligible_case_version', { p_room_id: ctx.roomId });
    const caseVersion = typeof published.data?.caseVersion === 'string' ? published.data.caseVersion.trim() : '';
    if (published.error || !caseVersion) throw new PracticeCaseError('This practice case is not ready yet.');
    const readiness: QueryResult<{ ready?: boolean; available?: boolean }> = await client.rpc('get_manual_mar_readiness', {});
    if (readiness.error || !readiness.data?.ready || readiness.data.available === false) {
      throw new PracticeCaseError('This practice case is not ready yet.');
    }
    const assignment: AssignmentCreateRow = {
      id: ctx.assignmentId, student_id: ctx.userId, room_id: ctx.roomId, assigned_by: ctx.userId, status: 'assigned',
      effective_date: now, window_start: now, window_end: null, school_id: ctx.schoolId, case_key_version: caseVersion,
    };
    const created: QueryResult<unknown> = await client.rpc('create_test_user_assignment_with_manual_snapshot', testUserAssignmentRpcArgs(assignment));
    if (created.error) throw new PracticeCaseError('The practice case could not be started.');
    return ctx.assignmentId;
  }

  // Standard learner: one server call creates the sandbox assignment, its
  // manual MAR snapshot and the practice marker in the same transaction (or
  // resumes the newest unfinished attempt). Nothing is inserted client-side.
  if (!ctx.videoId) throw new PracticeCaseError('This practice case is not available.');
  const started: QueryResult<{ assignmentId?: unknown }> = await client.rpc('start_learning_library_practice', {
    p_video_id: ctx.videoId,
    p_attempt_id: ctx.assignmentId,
  });
  const startedId = typeof started.data?.assignmentId === 'string' ? started.data.assignmentId : '';
  if (started.error || !startedId) {
    if (/PRACTICE_NOT_AVAILABLE/.test(started.error?.message ?? '')) throw new PracticeCaseError('This practice case is not available right now.');
    throw new PracticeCaseError('The practice case could not be started.');
  }
  return startedId;
}
