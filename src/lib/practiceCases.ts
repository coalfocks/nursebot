import { testUserAssignmentRpcArgs, type AssignmentCreateRow } from './assignmentCreation';

/**
 * Learning Library practice: ONE shared practice card for the whole library
 * (beginner Room 101), not one action per video.
 *
 * The room is configuration, not code: the server reads the single
 * library-level row in learning_library_practice_card (migration
 * 20261209230000) through get_learning_library_practice_card(). Until that row
 * is enabled for a room with a published manual MAR packet, the card shows its
 * "not available yet" state. Room 00 is never offered (refused server-side and
 * again here, defensively).
 */
export const ROOM_00_ID = 113;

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

export type PracticeCardState =
  | { kind: 'unavailable' }
  /** Room is eligible but the learner has not yet played every current video (server gate). */
  | { kind: 'locked'; roomId: number; roomNumber: string | null; covered: number | null; total: number | null }
  | { kind: 'resume'; roomId: number; roomNumber: string | null; attemptId: string }
  | { kind: 'start'; roomId: number; roomNumber: string | null; completedAttempts: number };

/** A learner's own unfinished practice attempt in another room (e.g. a retired 201-207 mapping). */
export type EarlierPracticeAttempt = { assignmentId: string; roomId: number; roomNumber: string | null };

export type PracticeCard = { state: PracticeCardState; earlierAttempts: EarlierPracticeAttempt[] };

export const UNAVAILABLE_CARD: PracticeCard = Object.freeze({ state: { kind: 'unavailable' }, earlierAttempts: [] }) as PracticeCard;

export const isCompletedAttempt = (attempt: Pick<PracticeAttempt, 'status' | 'completed_at'>) =>
  attempt.status === 'completed' || Boolean(attempt.completed_at);

type QueryResult<T> = { data: T | null; error: { message?: string; code?: string } | null };
// Minimal structural client so the module is testable with a mocked Supabase client.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = any;

const ATTEMPT_COLUMNS = 'id, room_id, status, completed_at, created_at';

const isMissingFunction = (error: { message?: string; code?: string } | null) =>
  Boolean(error && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function|does not exist/i.test(error.message ?? '')));

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * Playback gate (migration 20261210200000): the card RPC adds `locked` and
 * `playback: {covered,total}`. A server without the gate omits `locked`; then
 * Start is never offered (fails closed) but an open attempt still resumes.
 */
function gateOf(card: Record<string, unknown>): { locked: boolean; known: boolean; covered: number | null; total: number | null } {
  const playback = (card.playback && typeof card.playback === 'object' ? card.playback : {}) as Record<string, unknown>;
  const count = (value: unknown) => (Number.isInteger(value) && (value as number) >= 0 ? (value as number) : null);
  const known = typeof card.locked === 'boolean';
  return { locked: card.locked === true, known, covered: count(playback.covered), total: count(playback.total) };
}

function parseEarlier(value: unknown): EarlierPracticeAttempt[] {
  if (!Array.isArray(value)) return [];
  const out: EarlierPracticeAttempt[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const assignmentId = text(entry.assignmentId);
    const roomId = Number(entry.roomId);
    if (!assignmentId || !Number.isInteger(roomId) || roomId === ROOM_00_ID) continue;
    out.push({ assignmentId, roomId, roomNumber: text(entry.roomNumber) });
  }
  return out;
}

/** Defensive parse of get_learning_library_practice_card() for a standard learner. */
export function parseStudentCard(data: unknown): PracticeCard {
  if (!data || typeof data !== 'object') return UNAVAILABLE_CARD;
  const card = data as Record<string, unknown>;
  const earlierAttempts = parseEarlier(card.earlierAttempts);
  const roomId = Number(card.roomId);
  const roomNumber = text(card.roomNumber);
  const gate = gateOf(card);
  const open = text(card.openAttemptId);
  if (gate.locked && Number.isInteger(roomId) && !isRoom00({ id: roomId, room_number: roomNumber })) {
    if (open) return { state: { kind: 'resume', roomId, roomNumber, attemptId: open }, earlierAttempts };
    return { state: { kind: 'locked', roomId, roomNumber, covered: gate.covered, total: gate.total }, earlierAttempts };
  }
  if (card.available !== true || !Number.isInteger(roomId) || isRoom00({ id: roomId, room_number: roomNumber })) {
    return { state: { kind: 'unavailable' }, earlierAttempts };
  }
  if (open) return { state: { kind: 'resume', roomId, roomNumber, attemptId: open }, earlierAttempts };
  if (!gate.known) return { state: { kind: 'unavailable' }, earlierAttempts };
  return { state: { kind: 'start', roomId, roomNumber, completedAttempts: Number(card.completedAttempts) || 0 }, earlierAttempts };
}

/** Where an attempt opens: test users keep /assignment/:id; standard learners use the owned practice route. */
export const practiceAttemptPath = (role: PracticeRole, assignmentId: string) =>
  role === 'student' ? `/practice/${assignmentId}` : `/assignment/${assignmentId}`;

/**
 * Loads the single Learning Library practice card for the caller.
 *  - student: get_learning_library_practice_card() decides everything
 *    server-side (approved room, school, program, active room, published MAR
 *    packet, no open formal case) and returns the learner's own attempts.
 *  - test_user: the same RPC returns the configured room; the room and the
 *    learner's own sandbox attempts are then read through the existing Test
 *    Room RLS, exactly as the Test Room path always has.
 * Until the migration is applied the RPC does not exist: the card is unavailable.
 */
export async function loadPracticeCard(client: Client, role: PracticeRole, userId: string): Promise<PracticeCard> {
  const result: QueryResult<unknown> = await client.rpc('get_learning_library_practice_card', {});
  if (result.error) {
    if (isMissingFunction(result.error)) return UNAVAILABLE_CARD;
    throw new Error(result.error.message || 'The practice case could not be checked.');
  }
  if (role === 'student') return parseStudentCard(result.data);

  const card = (result.data ?? {}) as Record<string, unknown>;
  const roomId = Number(card.roomId);
  const gate = gateOf(card);
  // Locked (server says no open sandbox attempt in the room and coverage is incomplete).
  if (gate.locked && Number.isInteger(roomId) && !isRoom00({ id: roomId, room_number: text(card.roomNumber) })) {
    return { state: { kind: 'locked', roomId, roomNumber: text(card.roomNumber), covered: gate.covered, total: gate.total }, earlierAttempts: [] };
  }
  if (card.available !== true || !Number.isInteger(roomId) || roomId === ROOM_00_ID) return UNAVAILABLE_CARD;
  const rooms: QueryResult<Array<{ id: number; room_number: string | null; is_active: boolean | null }>> = await client
    .from('rooms').select('id, room_number, is_active').eq('id', roomId);
  if (rooms.error) throw new Error(rooms.error.message || 'The practice case could not be checked.');
  const room = (rooms.data ?? [])[0];
  if (!room || room.is_active === false || isRoom00(room)) return UNAVAILABLE_CARD;
  const attempts: QueryResult<PracticeAttempt[]> = await client
    .from('student_room_assignments').select(ATTEMPT_COLUMNS)
    .eq('student_id', userId).eq('is_sandbox', true).eq('room_id', roomId)
    .order('created_at', { ascending: false });
  if (attempts.error) throw new Error(attempts.error.message || 'Practice attempts could not be loaded.');
  const rows = attempts.data ?? [];
  const roomNumber = text(room.room_number);
  const open = rows.find((attempt) => !isCompletedAttempt(attempt));
  if (open) return { state: { kind: 'resume', roomId, roomNumber, attemptId: open.id }, earlierAttempts: [] };
  // The Test Room creation chain is not gated server-side: Start only when the
  // server explicitly reports the gate as open.
  if (!gate.known) return UNAVAILABLE_CARD;
  return { state: { kind: 'start', roomId, roomNumber, completedAttempts: rows.length }, earlierAttempts: [] };
}

export class PracticeCaseError extends Error {}

type StartContext = {
  role: PracticeRole;
  userId: string;
  schoolId: string | null;
  roomId: number;
  /** Reused on retry so a lost response replays instead of duplicating. */
  assignmentId: string;
  now?: () => Date;
};

/**
 * Starts a NEW sandbox attempt in the card room through the existing creation
 * path for the learner's role. It never updates an existing assignment row.
 *  - test_user: get_mar_eligible_case_version -> get_manual_mar_readiness ->
 *    create_test_user_assignment_with_manual_snapshot (same as Test Rooms).
 *  - student: start_learning_library_practice_card(id) (create-or-resume,
 *    snapshot pinned atomically, server picks the room).
 */
export async function startPracticeAttempt(client: Client, ctx: StartContext): Promise<string> {
  if (!ctx.schoolId) throw new PracticeCaseError('Your account is not linked to a school yet.');
  if (ctx.roomId === ROOM_00_ID) throw new PracticeCaseError('This practice case is not available.');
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

  const started: QueryResult<{ assignmentId?: unknown }> = await client.rpc('start_learning_library_practice_card', {
    p_attempt_id: ctx.assignmentId,
  });
  const startedId = typeof started.data?.assignmentId === 'string' ? started.data.assignmentId : '';
  if (started.error || !startedId) {
    if (/PRACTICE_PLAYBACK_INCOMPLETE/.test(started.error?.message ?? '')) throw new PracticeCaseError('Watch all of the Learning Library videos to unlock this practice case.');
    if (/PRACTICE_NOT_AVAILABLE/.test(started.error?.message ?? '')) throw new PracticeCaseError('This practice case is not available right now.');
    throw new PracticeCaseError('The practice case could not be started.');
  }
  return startedId;
}
