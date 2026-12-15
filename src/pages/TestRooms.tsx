import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Loader2, Play, RefreshCw } from 'lucide-react';
import Navbar from '../components/Navbar';
import { supabase } from '../lib/supabase';
import { useAuthStore } from '../stores/authStore';
import { isTestUser } from '../lib/roles';
import type { Database } from '../lib/database.types';
import { fetchSpecialtiesForRoom } from '../lib/roomHelpers';
import { testUserAssignmentRpcArgs, type AssignmentCreateRow } from '../lib/assignmentCreation';
import { isLibraryRoom } from '../lib/classAssignmentEligibility';
import { PRACTICE_LOCKED_MESSAGE, PracticeLockedError, startPracticeAttempt } from '../lib/practiceCases';

type RpcError = {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
};

type RpcResult = { data: unknown; error: RpcError | null };
const callGeneratedRpc = (name: string, args: Record<string, unknown>) =>
  (supabase as unknown as { rpc: (rpcName: string, rpcArgs: Record<string, unknown>) => Promise<RpcResult> }).rpc(name, args);

type MarReadinessCheck =
  | { kind: 'rpc-error'; rpcName: string; error: RpcError }
  | { kind: 'empty-case-version' }
  | { kind: 'not-ready'; caseVersion: string; ready: boolean; available: boolean | undefined }
  | { kind: 'ready'; caseVersion: string };

type Room = Database['public']['Tables']['rooms']['Row'] & {
  specialties?: Database['public']['Tables']['specialties']['Row'][];
};

type AssignmentSummary = Pick<
  Database['public']['Tables']['student_room_assignments']['Row'],
  'id' | 'room_id' | 'status' | 'created_at'
> & { case_key_version?: string | null; is_sandbox?: boolean; completed_at?: string | null };

type VerifiedSession = AssignmentSummary & { student_id: string | null; completed_at: string | null };

const SESSION_COLUMNS = 'id, room_id, status, created_at, case_key_version, is_sandbox, completed_at';
const VERIFY_COLUMNS = `${SESSION_COLUMNS}, student_id`;

/** Same statuses the attempt-orders guard treats as writable (assigned, in_progress, bedside). */
const WRITABLE_TEST_SESSION_STATUSES = ['assigned', 'in_progress', 'bedside'] as const;

const isWritableTestSession = (session: Pick<AssignmentSummary, 'status' | 'completed_at'>) =>
  (WRITABLE_TEST_SESSION_STATUSES as readonly string[]).includes(String(session.status ?? '')) && !session.completed_at;

const RESET_ACTIVE_CONFIRM = 'Reset this room? This clears labs, orders, vitals, notes, imaging, and chat for your test session.';
const RESET_COMPLETED_CONFIRM = 'Start a fresh session? Your completed session, grades, feedback and MAR history stay unchanged.';
const STATUS_UNCONFIRMED_MESSAGE = 'Could not confirm the session status. Nothing was changed.';
const RECONCILE_UNCONFIRMED_MESSAGE = 'Could not confirm whether the last reset went through. Nothing was opened or created; try again.';
const RESET_UNRESOLVED_MESSAGE = 'Could not find your session or its replacement right now. Nothing was opened or created. Try again in a moment, or reload the page to see your current sessions.';
const RESET_ALREADY_DONE_NOTICE = 'The earlier reset had already gone through. Your fresh session is ready; nothing was created again.';
const COMPLETED_NOTE = 'Completed sessions are kept; Reset starts a new one.';

export default function TestRooms() {
  const { user, profile } = useAuthStore();
  const navigate = useNavigate();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [assignmentsByRoom, setAssignmentsByRoom] = useState<Map<number, AssignmentSummary>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [offerReload, setOfferReload] = useState(false);
  const [openingRoomId, setOpeningRoomId] = useState<number | null>(null);
  const [resettingRoomIds, setResettingRoomIds] = useState<Set<number>>(new Set());
  const [marReadinessByRoom, setMarReadinessByRoom] = useState<Map<number, MarReadinessCheck>>(new Map());
  const [checkingMarRoomIds, setCheckingMarRoomIds] = useState<Set<number>>(new Set());
  const [checkingRoomId, setCheckingRoomId] = useState<number | null>(null);
  const pendingAssignmentsRef = useRef<Map<number, AssignmentCreateRow>>(new Map());
  // Pending Library (gated) attempt ids per room: reused on retry so a lost response replays instead of duplicating.
  const pendingLibraryAttemptRef = useRef<Map<number, string>>(new Map());
  // Pending ACTIVE-session reset per room (old id -> replacement id): a lost response is retried with the same ids so the
  // server replays instead of resetting twice.
  const pendingResetRef = useRef<Map<number, { oldId: string; newId: string }>>(new Map());
  // Synchronous per-room lock: a double click or rapid clicks run exactly one reset / fresh start / open.
  const roomActionLockRef = useRef<Set<number>>(new Set());
  const assignmentsRef = useRef<Map<number, AssignmentSummary>>(assignmentsByRoom);
  assignmentsRef.current = assignmentsByRoom;
  const [libraryRoomId, setLibraryRoomId] = useState<number | null>(null);
  const marReadinessRequestRef = useRef<Map<number, number>>(new Map());
  const pendingMarReadinessRef = useRef<Set<string>>(new Set());

  const canAccess = useMemo(() => isTestUser(profile), [profile]);

  useEffect(() => {
    if (!user) return;
    if (!canAccess) {
      navigate('/dashboard');
      return;
    }

    let isMounted = true;

    const loadRooms = async () => {
      setLoading(true);
      setError(null);
      try {
        const { data, error: roomsError } = await supabase
          .from('rooms')
          .select('*')
          .order('room_number');

        if (roomsError) throw roomsError;

        // Fetch specialties for each room
        const roomsWithSpecialties = await Promise.all(
          (data ?? []).filter((room) => room.is_active !== false).map(async (room) => ({
            ...room,
            specialties: await fetchSpecialtiesForRoom(room),
          }))
        );

        if (isMounted) {
          setRooms(roomsWithSpecialties as Room[]);
        }
      } catch (err) {
        console.error('Failed to load rooms', err);
        if (isMounted) {
          setError('Unable to load rooms.');
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    const loadAssignments = async () => {
      if (!user) return;
      try {
        const { data, error: assignmentsError } = await supabase
          .from('student_room_assignments')
          .select(SESSION_COLUMNS)
          .eq('student_id', user.id)
          // Test Rooms only ever lists, opens or resets this user's own SANDBOX sessions (never classroom attempts).
          .eq('is_sandbox', true)
          .order('created_at', { ascending: false });

        if (assignmentsError) throw assignmentsError;

        if (isMounted) {
          const nextMap = new Map<number, AssignmentSummary>();
          (data ?? []).forEach((assignment) => {
            const row = assignment as AssignmentSummary & { student_id?: string | null };
            if (row.is_sandbox !== true || (row.student_id !== undefined && row.student_id !== user.id)) return;
            if (!nextMap.has(assignment.room_id)) {
              nextMap.set(assignment.room_id, assignment as AssignmentSummary);
            }
          });
          setAssignmentsByRoom(nextMap);
        }
      } catch (err) {
        console.error('Failed to load test assignments', err);
        if (isMounted) {
          setError('Unable to load existing test sessions.');
        }
      }
    };

    // The Learning Library room is started only through its gated server RPC (seven-video playback gate).
    const loadLibraryRoom = async () => {
      try {
        const { data, error: cardError } = await callGeneratedRpc('get_learning_library_practice_card', {});
        const roomId = Number((data as { roomId?: unknown } | null)?.roomId);
        if (!cardError && Number.isInteger(roomId) && isMounted) setLibraryRoomId(roomId);
      } catch {
        // Older servers: fall back to the Room 101 naming rule.
      }
    };

    void loadRooms();
    void loadAssignments();
    void loadLibraryRoom();

    return () => {
      isMounted = false;
    };
  }, [user, canAccess, navigate]);

  const isLibraryRoomId = (roomId: number) => {
    if (libraryRoomId !== null && roomId === libraryRoomId) return true;
    const room = rooms.find((candidate) => candidate.id === roomId);
    return room ? isLibraryRoom(room) : false;
  };

  const readSandboxSession = async (assignmentId: string) => {
    if (!user) return null;
    const { data, error: readError } = await supabase
      .from('student_room_assignments')
      .select(SESSION_COLUMNS)
      .eq('id', assignmentId)
      .eq('student_id', user.id)
      .eq('is_sandbox', true)
      .maybeSingle();
    if (readError || !data) return null;
    return data as AssignmentSummary;
  };

  const setRoomSession = (roomId: number, session: AssignmentSummary | null) => {
    setAssignmentsByRoom((prev) => {
      const next = new Map(prev);
      if (session) next.set(roomId, session);
      else next.delete(roomId);
      assignmentsRef.current = next;
      return next;
    });
  };

  /** Learning Library room: one gated server call (replay, resume, seven-video gate, create). Never the ungated chain. */
  const startLibraryAttempt = async (roomId: number) => {
    if (!user) return null;
    const pendingId = pendingLibraryAttemptRef.current.get(roomId) ?? crypto.randomUUID();
    pendingLibraryAttemptRef.current.set(roomId, pendingId);
    let startedId: string;
    try {
      const started = await startPracticeAttempt(supabase as unknown as Parameters<typeof startPracticeAttempt>[0], {
        role: 'test_user', userId: user.id, schoolId: profile?.school_id ?? null, roomId, assignmentId: pendingId,
      });
      startedId = started.assignmentId;
    } catch (err) {
      console.error('Library test session start refused', err);
      setError(err instanceof PracticeLockedError
        ? `${PRACTICE_LOCKED_MESSAGE} Nothing was changed.`
        : `${err instanceof Error ? err.message : 'The Library session could not be started.'} Nothing was changed.`);
      return null;
    }
    const data = await readSandboxSession(startedId);
    if (!data || data.room_id !== roomId) {
      setError('The test session may have been created, but its readback failed. Retry the same room to reconcile it.');
      return null;
    }
    pendingLibraryAttemptRef.current.delete(roomId);
    setRoomSession(roomId, data);
    return data;
  };

  /** Server view of the seven-video gate (get_learning_library_practice_card playback coverage). Fails closed. */
  const libraryGateOpen = async () => {
    try {
      const { data, error: cardError } = await callGeneratedRpc('get_learning_library_practice_card', {});
      const playback = (data as { playback?: { covered?: unknown; total?: unknown } } | null)?.playback;
      const covered = Number(playback?.covered);
      const total = Number(playback?.total);
      return !cardError && Number.isFinite(covered) && Number.isFinite(total) && total > 0 && covered >= total;
    } catch {
      return false;
    }
  };

  const ensureTestAssignment = async (roomId: number, forceNew = false) => {
    if (!user) return null;
    const existing = assignmentsRef.current.get(roomId);
    if (!forceNew && existing?.case_key_version) return existing;
    if (isLibraryRoomId(roomId)) return startLibraryAttempt(roomId);

    const { data: published, error: publishedError } = await callGeneratedRpc('get_mar_eligible_case_version', { p_room_id: roomId });
    const caseVersion = typeof (published as { caseVersion?: unknown } | null)?.caseVersion === 'string'
      ? (published as { caseVersion: string }).caseVersion.trim()
      : '';
    if (publishedError || !caseVersion) {
      setError(`Room ${roomId} has no published immutable MAR version. Publish the authored packet before starting a fresh test session.`);
      return null;
    }

    const { data: readiness, error: readinessError } = await callGeneratedRpc('get_manual_mar_readiness', {});
    const readinessValue = readiness as { ready?: boolean; available?: boolean } | null;
    if (readinessError || !readinessValue?.ready || readinessValue.available === false) {
      setError('Test-room MAR snapshots are not installed. Apply the reviewed manual MAR packet and assignment-snapshot prerequisites before starting a fresh session.');
      return null;
    }

    const pending = pendingAssignmentsRef.current.get(roomId);
    const assignment: AssignmentCreateRow = pending ?? {
      id: crypto.randomUUID(), student_id: user.id, room_id: roomId, assigned_by: user.id, status: 'assigned',
      effective_date: new Date().toISOString(), window_start: new Date().toISOString(), window_end: null,
      school_id: profile.school_id, case_key_version: caseVersion,
    };
    pendingAssignmentsRef.current.set(roomId, assignment);

    const { error: insertError } = await callGeneratedRpc('create_test_user_assignment_with_manual_snapshot', testUserAssignmentRpcArgs(assignment));

    if (insertError) {
      console.error('Failed to create test assignment', insertError);
      setError('Unable to start a test session for this room.');
      return null;
    }

    const data = await readSandboxSession(assignment.id);
    if (!data) {
      console.error('Test assignment committed but readback failed');
      setError('The test session may have been created, but its readback failed. Retry the same room to reconcile it.');
      return null;
    }

    pendingAssignmentsRef.current.delete(roomId);
    setRoomSession(roomId, data);
    return data;
  };

  /**
   * A reset whose reply was lost (or whose readback failed) may or may not have committed. Look at BOTH pending ids
   * together, scoped to this tester, sandbox and room:
   *  - replacement exists, original gone -> the reset went through: adopt the replacement (never create another);
   *  - original exists, no replacement   -> nothing happened: the same ids can be retried safely;
   *  - neither id is visible             -> unknown too (transient empty read, or another tab already replaced it with a
   *                                         different id): keep BOTH ids, the caller must not open or create anything;
   *  - the read fails                    -> unknown: the caller must not open or create anything.
   */
  type PendingReset = { kind: 'none' } | { kind: 'original' } | { kind: 'replacement'; session: AssignmentSummary } | { kind: 'empty' } | { kind: 'unknown' };
  const reconcilePendingReset = async (roomId: number): Promise<PendingReset> => {
    const pending = pendingResetRef.current.get(roomId);
    if (!pending || !user) return { kind: 'none' };
    const { data, error: lookupError } = await supabase
      .from('student_room_assignments')
      .select(SESSION_COLUMNS)
      .in('id', [pending.oldId, pending.newId])
      .eq('student_id', user.id)
      .eq('is_sandbox', true)
      .eq('room_id', roomId);
    if (lookupError || !Array.isArray(data)) {
      if (lookupError) console.error('Failed to reconcile a pending reset', lookupError);
      return { kind: 'unknown' };
    }
    const rows = data as AssignmentSummary[];
    const original = rows.find((row) => row.id === pending.oldId);
    const replacement = rows.find((row) => row.id === pending.newId);
    if (original && replacement) return { kind: 'unknown' };
    if (replacement) {
      pendingResetRef.current.delete(roomId);
      setRoomSession(roomId, replacement);
      return { kind: 'replacement', session: replacement };
    }
    if (original) return { kind: 'original' };
    // Neither id is visible. That can be a transient empty read, or another tab/session that already replaced this
    // session with a DIFFERENT id. Either way the real state is unknown: keep both pending ids and let the caller block
    // creation and navigation until a retry or a reload shows the truth.
    return { kind: 'empty' };
  };

  const blockUnresolvedReset = () => { setError(RESET_UNRESOLVED_MESSAGE); setOfferReload(true); };

  /** After a reset whose outcome is unknown: look at both ids and tell the truth without opening or creating anything. */
  const explainUnconfirmedReset = async (roomId: number) => {
    const outcome = await reconcilePendingReset(roomId);
    if (outcome.kind === 'replacement') setNotice(RESET_ALREADY_DONE_NOTICE);
    else if (outcome.kind === 'original') setError('Reset could not be confirmed. Your test session is unchanged; click Reset again to retry safely.');
    else if (outcome.kind === 'empty') blockUnresolvedReset();
    else setError('Reset could not be confirmed. Nothing was opened or created; check again in a moment.');
  };

  /** Runs one creation/reset action per room at a time; extra clicks while it runs are ignored. */
  const withRoomLock = async (roomId: number, action: () => Promise<void>) => {
    if (roomActionLockRef.current.has(roomId)) return;
    roomActionLockRef.current.add(roomId);
    try {
      await action();
    } finally {
      roomActionLockRef.current.delete(roomId);
    }
  };

  const handleCheckMarReadiness = async (roomId: number) => {
    const requestId = (marReadinessRequestRef.current.get(roomId) ?? 0) + 1;
    marReadinessRequestRef.current.set(roomId, requestId);
    const requestKey = `${roomId}:${requestId}`;
    pendingMarReadinessRef.current.add(requestKey);
    setCheckingMarRoomIds((prev) => new Set(prev).add(roomId));
    setCheckingRoomId(roomId);

    let result: MarReadinessCheck;
    try {
      const { data: published, error: publishedError } = await callGeneratedRpc('get_mar_eligible_case_version', { p_room_id: roomId });
      if (publishedError) {
        result = { kind: 'rpc-error', rpcName: 'get_mar_eligible_case_version', error: publishedError };
      } else {
        const caseVersion = typeof (published as { caseVersion?: unknown } | null)?.caseVersion === 'string'
          ? (published as { caseVersion: string }).caseVersion.trim()
          : '';
        if (!caseVersion) {
          result = { kind: 'empty-case-version' };
        } else {
          const { data: readiness, error: readinessError } = await callGeneratedRpc('get_manual_mar_readiness', {});
          if (readinessError) {
            result = { kind: 'rpc-error', rpcName: 'get_manual_mar_readiness', error: readinessError };
          } else {
            const readinessValue = readiness as { ready?: unknown; available?: unknown } | null;
            const ready = readinessValue?.ready === true;
            const available = typeof readinessValue?.available === 'boolean' ? readinessValue.available : undefined;
            result = ready && available !== false
              ? { kind: 'ready', caseVersion }
              : { kind: 'not-ready', caseVersion, ready, available };
          }
        }
      }
    } catch (err) {
      result = {
        kind: 'rpc-error',
        rpcName: 'MAR readiness check',
        error: { message: err instanceof Error ? err.message : String(err) },
      };
    } finally {
      pendingMarReadinessRef.current.delete(requestKey);
      if (marReadinessRequestRef.current.get(roomId) === requestId) {
        setCheckingMarRoomIds((prev) => {
          const next = new Set(prev);
          next.delete(roomId);
          return next;
        });
      }
      setCheckingRoomId((current) => {
        if (pendingMarReadinessRef.current.size === 0) return null;
        if (current !== null && [...pendingMarReadinessRef.current].some((key) => key.startsWith(`${current}:`))) return current;
        const nextKey = pendingMarReadinessRef.current.values().next().value;
        return typeof nextKey === 'string' ? Number(nextKey.split(':')[0]) : null;
      });
    }

    if (marReadinessRequestRef.current.get(roomId) !== requestId) return;
    setMarReadinessByRoom((prev) => {
      const next = new Map(prev);
      next.set(roomId, result);
      return next;
    });
  };

  const handleOpenRoom = (roomId: number) => withRoomLock(roomId, async () => {
    if (pendingClearRef.current.has(roomId)) { setError('Clear is unconfirmed. Retry Clear for the selected session before continuing.'); return; }
    setOpeningRoomId(roomId);
    setError(null);
    setNotice(null);
    setOfferReload(false);
    try {
      const pendingReset = await reconcilePendingReset(roomId);
      if (pendingReset.kind === 'unknown') { setError(RECONCILE_UNCONFIRMED_MESSAGE); return; }
      if (pendingReset.kind === 'empty') { blockUnresolvedReset(); return; }
      if (pendingReset.kind === 'replacement') { navigate(`/assignment/${pendingReset.session.id}`); return; }
      const assignment = await ensureTestAssignment(roomId);
      if (assignment) {
        navigate(`/assignment/${assignment.id}`);
      }
    } finally {
      setOpeningRoomId(null);
    }
  });

  const handleStartFreshRoom = (roomId: number) => withRoomLock(roomId, async () => {
    if (pendingClearRef.current.has(roomId)) { setError('Clear is unconfirmed. Retry Clear for the selected session before continuing.'); return; }
    setOpeningRoomId(roomId);
    setError(null);
    setNotice(null);
    setOfferReload(false);
    try {
      const pendingReset = await reconcilePendingReset(roomId);
      if (pendingReset.kind === 'unknown') { setError(RECONCILE_UNCONFIRMED_MESSAGE); return; }
      if (pendingReset.kind === 'empty') { blockUnresolvedReset(); return; }
      if (pendingReset.kind === 'replacement') { navigate(`/assignment/${pendingReset.session.id}`); return; }
      const assignment = await ensureTestAssignment(roomId, true);
      if (assignment) {
        navigate(`/assignment/${assignment.id}`);
      }
    } finally {
      setOpeningRoomId(null);
    }
  });

  /**
   * Reset is decided ONLY by the session status re-read from the server (never the cached list):
   *  - not this user's sandbox session, or the read fails -> nothing changes;
   *  - completed / any non-writable status -> a NEW attempt is started; the completed attempt, its rows, grades,
   *    feedback, chat and frozen MAR snapshot are never deleted or updated;
   *  - active (assigned / in_progress / bedside) -> the destructive sandbox reset, stopping at the first error.
   */
  const handleResetRoom = (roomId: number) => withRoomLock(roomId, async () => {
    if (pendingClearRef.current.has(roomId)) { setError('Clear is unconfirmed. Retry Clear for the selected session before continuing.'); return; }
    const cached = assignmentsRef.current.get(roomId);
    if (!cached) return;
    if (!user) {
      setError('You must be signed in to reset a test session.');
      return;
    }

    setResettingRoomIds((prev) => new Set(prev).add(roomId));
    setError(null);
    setNotice(null);
    setOfferReload(false);

    try {
      const pendingReset = await reconcilePendingReset(roomId);
      if (pendingReset.kind === 'unknown') { setError(RECONCILE_UNCONFIRMED_MESSAGE); return; }
      if (pendingReset.kind === 'replacement') { setNotice(RESET_ALREADY_DONE_NOTICE); return; }
      if (pendingReset.kind === 'empty') { blockUnresolvedReset(); return; }

      const { data, error: verifyError } = await supabase
        .from('student_room_assignments')
        .select(VERIFY_COLUMNS)
        .eq('id', cached.id)
        .eq('student_id', user.id)
        .eq('is_sandbox', true)
        .maybeSingle();
      const session = data as VerifiedSession | null;
      if (verifyError || !session) {
        if (verifyError) console.error('Failed to confirm test session status', verifyError);
        setError(STATUS_UNCONFIRMED_MESSAGE);
        return;
      }
      if (session.id !== cached.id || session.student_id !== user.id || session.is_sandbox !== true || session.room_id !== roomId) {
        setError('This is not your test session. Nothing was changed.');
        return;
      }

      if (!isWritableTestSession(session)) {
        // Completed attempt: keep it exactly as it is and start a new one.
        if (!window.confirm(RESET_COMPLETED_CONFIRM)) return;
        const fresh = await ensureTestAssignment(roomId, true);
        if (!fresh) {
          console.error('Failed to start a fresh test session');
          setError((current) => (current?.includes('Nothing was changed')
            ? current
            : `${current ?? 'A fresh session could not be started.'} Your completed session was not changed.`));
        }
        return;
      }

      if (isLibraryRoomId(roomId) && !(await libraryGateOpen())) {
        // The replacement Library attempt would be refused by the server gate: do not clear the active one first.
        setError(`${PRACTICE_LOCKED_MESSAGE} Nothing was changed.`);
        return;
      }
      if (!window.confirm(RESET_ACTIVE_CONFIRM)) return;

      // ONE atomic server call: locks this ACTIVE sandbox session, clears its rows, removes it and creates the replacement
      // in a single transaction. Any failure (a step, the replacement, the Library gate, a completion that landed first)
      // rolls everything back, so the original session and its rows are exactly as they were.
      const pending = pendingResetRef.current.get(roomId);
      const ids = pending && pending.oldId === session.id ? pending : { oldId: session.id, newId: crypto.randomUUID() };
      pendingResetRef.current.set(roomId, ids);
      const { data: reset, error: resetError } = await callGeneratedRpc('reset_test_user_active_session', {
        p_old_assignment_id: ids.oldId,
        p_new_assignment_id: ids.newId,
      });
      if (resetError) {
        console.error('Failed to reset test session', resetError);
        const message = resetError.message ?? '';
        const definitive = /TEST_RESET_|PRACTICE_|MAR_/.test(message);
        if (definitive) pendingResetRef.current.delete(roomId);
        if (/TEST_RESET_SESSION_NOT_ACTIVE/.test(message)) {
          // Completed while the reset was starting: the server refused and changed nothing. Show its real state.
          const current = await readSandboxSession(session.id);
          if (current) setRoomSession(roomId, current);
          setError('This session was completed before the reset could start, so it was kept unchanged. Click Reset again to start a fresh session.');
        } else if (/TEST_RESET_ASSESSED_WORK/.test(message)) {
          setError('This session already has saved grading or feedback, so it was not cleared. It is unchanged. Use "Start fresh (preserve history)" for a new attempt.');
        } else if (/PRACTICE_PLAYBACK_INCOMPLETE/.test(message)) {
          setError(`${PRACTICE_LOCKED_MESSAGE} Nothing was changed.`);
        } else if (definitive) {
          setError('Reset could not be done. Your test session was kept unchanged.');
        } else {
          // The reply may have been lost after the reset committed. Check both ids before saying anything.
          await explainUnconfirmedReset(roomId);
        }
        return;
      }
      const replacementId = String((reset as { assignmentId?: unknown } | null)?.assignmentId ?? ids.newId);
      const fresh = await readSandboxSession(replacementId);
      if (!fresh || fresh.room_id !== roomId) {
        // Committed, but the readback failed. Keep both ids: the next Open / Start / Reset finds the replacement and
        // opens it instead of creating another one. The deleted original is dropped from the page so Continue can
        // never point at it.
        pendingResetRef.current.set(roomId, ids);
        setRoomSession(roomId, null);
        setError('The reset went through, but the new session could not be read back. Click "Start session" to open it (nothing will be created twice).');
        return;
      }
      pendingResetRef.current.delete(roomId);
      setRoomSession(roomId, fresh);
    } catch (err) {
      console.error('Failed to reset test session', err);
      if (pendingResetRef.current.has(roomId)) await explainUnconfirmedReset(roomId);
      else setError('Reset failed. Please try again.');
    } finally {
      setResettingRoomIds((prev) => {
        const next = new Set(prev);
        next.delete(roomId);
        return next;
      });
    }
  });

  const pendingClearRef = useRef(new Map<number, string>());
  const handleClearRoom = (roomId: number) => withRoomLock(roomId, async () => {
    const selectedId = pendingClearRef.current.get(roomId) ?? assignmentsRef.current.get(roomId)?.id;
    if (!user || !selectedId) return;
    if (!pendingClearRef.current.has(roomId) && !window.confirm('Permanently clear ONLY this selected sandbox attempt, including grades, feedback, frozen MAR and admin history? This cannot be undone. No replacement is created.')) return;
    pendingClearRef.current.set(roomId, selectedId);
    setResettingRoomIds((prev) => new Set(prev).add(roomId));
    setError(null);
    try {
      const { data, error: clearError } = await callGeneratedRpc('clear_test_user_sandbox_session', {
        p_assignment_id: selectedId, p_room_id: roomId,
      });
      const reply = data as { assignmentId?: string; roomId?: number; cleared?: boolean } | null;
      if (clearError || reply?.assignmentId !== selectedId || reply?.roomId !== roomId || reply?.cleared !== true) {
        setError('Clear could not be confirmed. Retry Clear for the same selected session; do not start a replacement.');
        return;
      }
      pendingClearRef.current.delete(roomId);
      pendingResetRef.current.delete(roomId);
      setRoomSession(roomId, null);
      setNotice('The selected sandbox attempt was permanently cleared. No replacement was created.');
    } catch {
      setError('Clear could not be confirmed. Retry Clear for the same selected session; do not start a replacement.');
    } finally {
      setResettingRoomIds((prev) => { const next = new Set(prev); next.delete(roomId); return next; });
    }
  });

  if (!user) {
    return null;
  }

  return (
    <div className="min-h-screen bg-gray-100">
      <Navbar />
      <div className="max-w-6xl mx-auto px-4 py-6">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900">Test Rooms</h1>
          <p className="mt-2 text-sm text-gray-600">
            Launch a sandbox session for any room without needing an admin assignment. Reset clears all data for your
            active test session only; completed sessions are kept and Reset starts a new one.
          </p>
        </div>

        {notice && (
          <div className="mb-6 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700">
            {notice}
          </div>
        )}

        {error && (
          <div className="mb-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
            {offerReload && (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="ml-3 rounded border border-red-300 bg-white px-2 py-0.5 text-xs font-medium text-red-700 hover:bg-red-100"
              >
                Reload page
              </button>
            )}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 className="h-8 w-8 animate-spin text-blue-600" />
          </div>
        ) : rooms.length === 0 ? (
          <div className="rounded-lg border border-dashed border-gray-300 bg-white p-8 text-center text-gray-500">
            No rooms available yet.
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {rooms.map((room) => {
              const assignment = assignmentsByRoom.get(room.id);
              const isOpening = openingRoomId === room.id;
              const isResetting = resettingRoomIds.has(room.id);
              const isCheckingMarReadiness = checkingMarRoomIds.has(room.id) || checkingRoomId === room.id;
              const marReadiness = marReadinessByRoom.get(room.id);
              return (
                <div key={room.id} className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
                  <div className="flex items-start justify-between">
                    <div>
                      <h2 className="text-lg font-semibold text-gray-900">Room {room.room_number}</h2>
                      <p className="mt-1 text-sm text-gray-500">
                        {room.specialties && room.specialties.length > 0
                          ? room.specialties.map(s => s.name).join(', ')
                          : 'General Practice'}
                        {room.difficulty_level ? ` • ${room.difficulty_level}` : ''}
                      </p>
                    </div>
                    {assignment ? (
                      <span className="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-700">
                        Session ready
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
                        New
                      </span>
                    )}
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpenRoom(room.id)}
                      className="inline-flex items-center rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={isOpening || isResetting}
                    >
                      {isOpening ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <Play className="mr-2 h-4 w-4" />
                      )}
                      {assignment ? 'Continue session' : 'Start session'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleResetRoom(room.id)}
                      className="inline-flex items-center rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={!assignment || isResetting || isOpening}
                    >
                      {isResetting ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <RefreshCw className="mr-2 h-4 w-4" />
                      )}
                      Reset session
                    </button>
                    <button type="button" onClick={() => handleClearRoom(room.id)}
                      disabled={!assignment || isResetting || isOpening}
                      className="rounded-md border border-red-300 px-3 py-2 text-sm text-red-700 disabled:opacity-60">
                      Clear selected session
                    </button>
                    <button
                      type="button"
                      onClick={() => handleStartFreshRoom(room.id)}
                      className="inline-flex items-center rounded-md border border-blue-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={isOpening || isResetting}
                      title="Creates a new immutable attempt and leaves this session's history unchanged"
                    >
                      Start fresh (preserve history)
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCheckMarReadiness(room.id)}
                      className="inline-flex items-center rounded-md border border-emerald-200 px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isCheckingMarReadiness && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      Check MAR readiness
                    </button>
                    {!assignment && (
                      <span className="inline-flex items-center text-xs text-gray-400">
                        <AlertTriangle className="mr-1 h-3 w-3" />
                        Start a session to enable reset
                      </span>
                    )}
                  </div>
                  {assignment && !isWritableTestSession(assignment) && (
                    <p className="mt-2 text-xs text-gray-500">{COMPLETED_NOTE}</p>
                  )}
                  {marReadiness && (
                    <div className="mt-3 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-700" role="status">
                      {marReadiness.kind === 'rpc-error' && (
                        <div>
                          <p className="font-semibold text-red-700">MAR readiness check RPC error ({marReadiness.rpcName})</p>
                          <p>Code: {marReadiness.error.code ?? '—'}</p>
                          <p>Message: {marReadiness.error.message ?? '—'}</p>
                          <p>Details: {marReadiness.error.details ?? '—'}</p>
                          <p>Hint: {marReadiness.error.hint ?? '—'}</p>
                        </div>
                      )}
                      {marReadiness.kind === 'empty-case-version' && (
                        <p className="font-semibold text-amber-700">MAR readiness unavailable: the case version is empty.</p>
                      )}
                      {marReadiness.kind === 'not-ready' && (
                        <div>
                          <p className="font-semibold text-amber-700">MAR is not ready.</p>
                          <p>Case version: {marReadiness.caseVersion}</p>
                          <p>Ready: {String(marReadiness.ready)}; Available: {String(marReadiness.available ?? 'unknown')}</p>
                        </div>
                      )}
                      {marReadiness.kind === 'ready' && (
                        <p className="font-semibold text-emerald-700">MAR is ready (case version: {marReadiness.caseVersion}).</p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
