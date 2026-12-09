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
> & { case_key_version?: string | null; is_sandbox?: boolean };

export default function TestRooms() {
  const { user, profile } = useAuthStore();
  const navigate = useNavigate();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [assignmentsByRoom, setAssignmentsByRoom] = useState<Map<number, AssignmentSummary>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openingRoomId, setOpeningRoomId] = useState<number | null>(null);
  const [resettingRoomIds, setResettingRoomIds] = useState<Set<number>>(new Set());
  const [marReadinessByRoom, setMarReadinessByRoom] = useState<Map<number, MarReadinessCheck>>(new Map());
  const [checkingMarRoomIds, setCheckingMarRoomIds] = useState<Set<number>>(new Set());
  const [checkingRoomId, setCheckingRoomId] = useState<number | null>(null);
  const pendingAssignmentsRef = useRef<Map<number, AssignmentCreateRow>>(new Map());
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
          .select('id, room_id, status, created_at, case_key_version, is_sandbox')
          .eq('student_id', user.id)
          .order('created_at', { ascending: false });

        if (assignmentsError) throw assignmentsError;

        if (isMounted) {
          const nextMap = new Map<number, AssignmentSummary>();
          (data ?? []).forEach((assignment) => {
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

    void loadRooms();
    void loadAssignments();

    return () => {
      isMounted = false;
    };
  }, [user, canAccess, navigate]);

  const ensureTestAssignment = async (roomId: number, forceNew = false) => {
    if (!user) return null;
    const existing = assignmentsByRoom.get(roomId);
    if (!forceNew && existing?.case_key_version) return existing;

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

    const { data, error: readbackError } = await supabase
      .from('student_room_assignments')
      .select('id, room_id, status, created_at, case_key_version, is_sandbox')
      .eq('id', assignment.id)
      .maybeSingle();
    if (readbackError || !data) {
      console.error('Test assignment committed but readback failed', readbackError);
      setError('The test session may have been created, but its readback failed. Retry the same room to reconcile it.');
      return null;
    }

    pendingAssignmentsRef.current.delete(roomId);
    const nextMap = new Map(assignmentsByRoom);
    nextMap.set(roomId, data as AssignmentSummary);
    setAssignmentsByRoom(nextMap);
    return data as AssignmentSummary;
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

  const handleOpenRoom = async (roomId: number) => {
    setOpeningRoomId(roomId);
    setError(null);
    try {
      const assignment = await ensureTestAssignment(roomId);
      if (assignment) {
        navigate(`/assignment/${assignment.id}`);
      }
    } finally {
      setOpeningRoomId(null);
    }
  };

  const handleStartFreshRoom = async (roomId: number) => {
    setOpeningRoomId(roomId);
    setError(null);
    try {
      const assignment = await ensureTestAssignment(roomId, true);
      if (assignment) {
        navigate(`/assignment/${assignment.id}`);
      }
    } finally {
      setOpeningRoomId(null);
    }
  };

  const handleResetRoom = async (roomId: number) => {
    const assignment = assignmentsByRoom.get(roomId);
    if (!assignment) return;
    if (!user) {
      setError('You must be signed in to reset a test session.');
      return;
    }
    if (!window.confirm('Reset this room? This clears labs, orders, vitals, notes, imaging, and chat for your test session.')) {
      return;
    }

    setResettingRoomIds((prev) => new Set(prev).add(roomId));
    setError(null);

    try {
      const results = await Promise.all([
        supabase.from('lab_results').delete().eq('assignment_id', assignment.id),
        supabase.from('medical_orders').delete().eq('assignment_id', assignment.id),
        supabase.from('vital_signs').delete().eq('assignment_id', assignment.id),
        supabase.from('clinical_notes').delete().eq('assignment_id', assignment.id),
        supabase.from('imaging_studies').delete().eq('assignment_id', assignment.id),
        supabase.from('chat_messages').delete().eq('assignment_id', assignment.id),
      ]);

      const firstError = results.find((result) => result.error);
      if (firstError?.error) {
        console.error('Failed to reset test session', firstError.error);
        setError('Reset failed. Please try again.');
      }

      const { error: deleteError } = await supabase
        .from('student_room_assignments')
        .delete()
        .eq('id', assignment.id);

      if (deleteError) {
        console.error('Failed to remove old test session', deleteError);
        setError('Reset failed. Please try again.');
        return;
      }

      setAssignmentsByRoom((prev) => {
        const next = new Map(prev);
        next.delete(roomId);
        return next;
      });
      const newAssignment = await ensureTestAssignment(roomId);

      if (!newAssignment) {
        console.error('Failed to create fresh test session');
        setError('Reset succeeded, but a fresh session could not be created.');
        setAssignmentsByRoom((prev) => {
          const next = new Map(prev);
          next.delete(roomId);
          return next;
        });
        return;
      }

      setAssignmentsByRoom((prev) => {
        const next = new Map(prev);
        next.set(roomId, newAssignment as AssignmentSummary);
        return next;
      });
    } catch (err) {
      console.error('Failed to reset test session', err);
      setError('Reset failed. Please try again.');
    } finally {
      setResettingRoomIds((prev) => {
        const next = new Set(prev);
        next.delete(roomId);
        return next;
      });
    }
  };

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
            test session only.
          </p>
        </div>

        {error && (
          <div className="mb-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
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
                      disabled={isOpening}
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
                      disabled={!assignment || isResetting}
                    >
                      {isResetting ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <RefreshCw className="mr-2 h-4 w-4" />
                      )}
                      Reset session
                    </button>
                    <button
                      type="button"
                      onClick={() => handleStartFreshRoom(room.id)}
                      className="inline-flex items-center rounded-md border border-blue-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={isOpening}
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
