import { atCaseStart } from '../lib/coursePatient';
import { useState, useEffect, useRef, useCallback } from 'react';
import { Navigate, useParams, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { supabase } from '../lib/supabase';
import Navbar from '../components/Navbar';
import { Loader2, ArrowLeft, Clock, Book, CheckCircle } from 'lucide-react';
import { ChatInterface } from '../components/ChatInterface';
import { FeedbackSidebar } from '../components/FeedbackSidebar';
import { ConsultantPortal } from '../components/ConsultantPortal';
import type { Database } from '../lib/database.types';
import { fetchSpecialtiesForRoom } from '../lib/roomHelpers';
import { resolveAssignmentRoom } from '../lib/assignmentBaseline';
import { generateFeedback, isFeedbackDenied } from '../lib/feedbackService';
import { clearDeniedRetry, isDeniedRetryCurrent, recordDeniedRetry, savedFeedbackState } from '../lib/feedbackDisplay';
import { isWaitingForFeedback, mergeFeedbackRow } from '../lib/feedbackStatusFallback';
import { useFeedbackStatusFallback, type FeedbackRow } from '../hooks/useFeedbackStatusFallback';
import { isAssignmentWindowOpen } from '../lib/assignmentWindow';
import { CasePatientBanner } from '../components/CasePatientBanner';
import { isCompactViewport, useVisualViewportHeight } from '../hooks/useVisualViewportHeight';
import type { Patient } from '../features/emr/lib/types';
import { useResolvedPatientWeight } from '../hooks/useResolvedPatientWeight';

type Assignment = Database['public']['Tables']['student_room_assignments']['Row'] & {
  room: Database['public']['Tables']['rooms']['Row'];
};

export default function AssignmentView() {
  const { assignmentId } = useParams<{ assignmentId: string }>();
  const { user } = useAuthStore();
  if (!user) return <Navigate to="/login" replace />;
  if (!assignmentId) return <Navigate to="/assignments" replace />;
  // Do not let the previous chart, patient, or feedback survive a route or account switch.
  return <AttemptView key={JSON.stringify([user.id, assignmentId])} assignmentId={assignmentId} ownerId={user.id} />;
}

function AttemptView({ assignmentId, ownerId }: { assignmentId: string; ownerId: string }) {
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [assignment, setAssignment] = useState<Assignment | null>(null);
  // Labels belong to completed reviews only. Loading them must never delay the saved result.
  const [caseContext, setCaseContext] = useState<string>();
  const reviewedRoom = assignment?.status === 'completed' ? assignment.room : null;
  useEffect(() => {
    if (!reviewedRoom) {
      setCaseContext(undefined);
      return;
    }
    let current = true;
    const difficulty = reviewedRoom.difficulty_level || 'Standard';
    void fetchSpecialtiesForRoom(reviewedRoom).then(items => {
      if (!current) return;
      const label = items.map(item => item.name).join(', ');
      setCaseContext(label ? `${label} - ${difficulty} difficulty` : `${difficulty} difficulty`);
    }).catch(() => {
      if (current) setCaseContext(`${difficulty} difficulty`);
    });
    return () => { current = false; };
  }, [reviewedRoom]);
  const [consultantOpen, setConsultantOpen] = useState(false);
  const [retryingFeedback, setRetryingFeedback] = useState(false);
  const [loadedPatient, setCasePatient] = useState<Patient | null>(null);
  const casePatient = atCaseStart(loadedPatient, assignment?.case_started_at, assignment?.created_at);
  const compactViewport = isCompactViewport(useVisualViewportHeight());
  // AttemptView remounts on either account or attempt change. Match the Vitals scope.
  const { weight: casePatientWeight, retry: retryCasePatientWeight } = useResolvedPatientWeight(
    assignment?.id === assignmentId ? casePatient : null,
    assignment?.id,
    assignment?.room?.id ?? null,
  );

  const request = useRef(0);
  const [checking, setChecking] = useState(false);
  const [readError, setReadError] = useState(false);
  const mounted = useRef(false);

  const activeId = assignment?.id;
  // Subscribe to assignment updates (for feedback generation)
  useEffect(() => {
    if (assignmentId !== activeId) return;

    const channel = supabase
      .channel(`assignment:${assignmentId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'student_room_assignments',
          filter: `id=eq.${assignmentId}`,
        },
        (payload) => {
          if (payload.new) {
            // Same freshness / attempt / owner checks as the fallback read: a delayed or mismatched event is ignored,
            // a genuinely newer one (including a retry) is applied.
            setAssignment((prev) => mergeFeedbackRow(prev, payload.new as Partial<Assignment> & { id: string }) as Assignment | null);
          }
        }
      )
      .subscribe();

    return () => {
      channel.unsubscribe();
    };
  }, [assignmentId, activeId]);

  // If the realtime update above is missed, re-read the same owner's row on a bounded backoff until feedback is terminal.
  // Read-only: no scorer call, no write. Stale answers are dropped by mergeFeedbackRow.
  useFeedbackStatusFallback({
    assignmentId,
    ownerId,
    waiting: !checking && !(assignment && savedFeedbackState(assignment).scored) && isWaitingForFeedback(assignment as { status?: string | null; feedback_status?: 'pending' | 'processing' | 'completed' | 'failed' | null } | null),
    onRow: (row: FeedbackRow) => setAssignment((prev) => mergeFeedbackRow(prev, row as Partial<Assignment> & { id: string }) as Assignment | null),
  });

  const pendingTimeout = useRef<number>();
  const cancelRead = useCallback(() => {
    request.current++;
    window.clearTimeout(pendingTimeout.current);
  }, []);
  const fetchAssignment = useCallback(async (initial = false) => {
    if (!mounted.current) return;
    cancelRead();
    const id = request.current;
    const current = () => mounted.current && id === request.current;
    setReadError(false);
    setChecking(true);
    const timeout = window.setTimeout(() => {
      if (!current()) return;
      request.current++;
      setReadError(true);
      setChecking(false);
      setLoading(false);
    }, 15000);
    pendingTimeout.current = timeout;
    try {
      const { data, error, status } = await supabase.from('student_room_assignments')
        .select('*, student:student_id (id, full_name, study_year), room:room_id (*)')
        .eq('id', assignmentId).eq('student_id', ownerId).single();
      if (!current()) return;
      if (error && error.code !== 'PGRST116' && status !== 401 && status !== 403) throw error;
      if (error || !data || data.id !== assignmentId || data.student_id !== ownerId
        || !data.room || data.room.id !== data.room_id) {
        navigate('/assignments', { replace: true });
        return;
      }

      const row = { ...data, room: resolveAssignmentRoom(data.room, data.scenario_baseline) };
      if (initial && data.status === 'assigned' && isAssignmentWindowOpen(data)) {
        const { error: updateError } = await supabase.from('student_room_assignments')
          .update({ status: 'in_progress' })
          .eq('id', assignmentId).eq('student_id', ownerId).eq('status', 'assigned');
        if (!current()) return;
        if (updateError) throw updateError;
        row.status = 'in_progress';
      }
      setAssignment(prev => prev ? mergeFeedbackRow(prev, row) : row);
    } catch {
      if (current()) setReadError(true);
    } finally {
      window.clearTimeout(timeout);
      if (current()) {
        setLoading(false);
        setChecking(false);
      }
    }
  }, [assignmentId, ownerId, navigate, cancelRead]);

  useEffect(() => {
    mounted.current = true;
    void fetchAssignment(true);
    return () => {
      mounted.current = false;
      cancelRead();
    };
  }, [fetchAssignment, cancelRead]);

  const retryFeedback = async () => {
    if (!assignment || retryingFeedback || checking || assignment.feedback_status !== 'failed') return;
    const saved = savedFeedbackState(assignment);
    if (!saved.retryable) return;
    setRetryingFeedback(true);
    clearDeniedRetry(ownerId, assignmentId);
    try {
      await generateFeedback(assignmentId, { ownerId, updatedAt: assignment.updated_at });
    } catch (error) {
      if (mounted.current && isFeedbackDenied(error)) recordDeniedRetry(ownerId, assignment);
    } finally {
      if (mounted.current) {
        await fetchAssignment();
        if (mounted.current) setRetryingFeedback(false);
      }
    }
  };

  const getStatusBadge = (status: string | null) => {
    switch (status) {
      case 'assigned':
        return (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-yellow-100 text-yellow-800">
            <Clock className="w-3 h-3 mr-1" />
            Assigned
          </span>
        );
      case 'in_progress':
        return (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
            <Book className="w-3 h-3 mr-1" />
            In Progress
          </span>
        );
      case 'completed':
        return (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
            <CheckCircle className="w-3 h-3 mr-1" />
            Completed
          </span>
        );
      case 'bedside':
        return (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-800">
            <CheckCircle className="w-3 h-3 mr-1" />
            Bedside
          </span>
        );
      default:
        return null;
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-100">
        <Navbar />
        <div className="flex items-center justify-center h-[calc(100vh-64px)]">
          <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
        </div>
      </div>
    );
  }

  if (!assignment) {
    return <><Navbar /><main className="mx-auto max-w-3xl p-8">
      <p role="alert">We couldn’t load this case.</p>
      <button type="button" className="mr-4 underline" onClick={() => {
        setLoading(true);
        void fetchAssignment(true);
      }}>Reload case</button>
      <button type="button" onClick={() => navigate('/assignments')}>Back to assignments</button>
    </main></>;
  }

  const assignmentUpcoming = ['assigned', 'in_progress', 'bedside'].includes(assignment.status ?? '') && !isAssignmentWindowOpen(assignment);
  if (assignmentUpcoming) {
    return (
      <div className="min-h-screen bg-gray-100">
        <Navbar />
        <div className="mx-auto max-w-3xl px-4 py-12">
          <div className="rounded-lg bg-white p-8 text-center shadow">
            <Clock className="mx-auto mb-4 h-10 w-10 text-blue-600" />
            <h1 className="text-2xl font-bold text-gray-900">Room {assignment.room.room_number} is scheduled</h1>
            <p className="mt-2 text-gray-600">This case will be available at the scheduled start time.</p>
            {assignment.window_start && (
              <p className="mt-1 text-sm text-gray-500">Available {new Date(assignment.window_start).toLocaleString()}</p>
            )}
            <button onClick={() => navigate('/assignments')} className="mt-6 inline-flex items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white">
              <ArrowLeft className="mr-2 h-4 w-4" /> Back to Assignments
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (assignment.status === 'completed' && assignment.feedback_status === null &&
      !assignment.student_progress_note && !savedFeedbackState(assignment).scored) {
    return <main className="mx-auto my-12 max-w-xl p-6">
      <h1 className="text-xl font-semibold">Case completed</h1>
      <p className="my-4">Your completion has been recorded. There is no feedback for this case.</p>
      <button type="button" onClick={()=>navigate('/assignments?view=completed')}>Back to completed cases</button>
    </main>;
  }
  const showSidebar = assignment.status === 'completed';

  return (
    <div className="learner-theme app-viewport-shell flex flex-col overflow-hidden">
      {/* Short visible viewport (keyboard open / landscape phone): drop the app nav
          so the transcript keeps room; the banner back button still exits. */}
      <div className={compactViewport ? 'hidden' : 'shrink-0'}>
        <Navbar />
      </div>
      <CasePatientBanner
        roomNumber={assignment.room.room_number}
        statusBadge={getStatusBadge(assignment.status)}
        caseContext={reviewedRoom ? caseContext : undefined}
        patient={casePatient}
        weight={casePatientWeight}
        onRetryWeight={retryCasePatientWeight}
        compact={compactViewport}
        onBack={() => navigate(assignment.status === 'completed' ? '/assignments?view=completed' : '/assignments')}
      />
      <main
        data-testid="case-workspace"
        className={`mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col gap-3 sm:px-6 sm:py-4 lg:px-8 ${showSidebar ? 'lg:grid lg:grid-cols-3 lg:grid-rows-[minmax(0,1fr)] lg:gap-6' : ''}`}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-3 lg:col-span-2">
          {/* The review entry point lives only in the feedback card (FeedbackSidebar): one button, state-aware
              (graded / not scored / failed / refused retry). A second banner button here duplicated it. */}
          <div className="min-h-0 flex-1">
            <ChatInterface
              assignmentId={assignment.id}
              roomNumber={assignment.room.room_number}
              roomId={assignment.room.id}
              scenarioBaseline={assignment.scenario_baseline}
              assignmentStatus={assignment.status ?? undefined}
              onOpenConsult={() => setConsultantOpen(true)}
              onPatientLoaded={setCasePatient}
            />
          </div>
        </div>

        {showSidebar && (
          <aside aria-label="Case feedback" data-print="keep" className="max-h-[40%] shrink-0 space-y-4 overflow-y-auto px-2 pb-2 sm:px-0 lg:max-h-none lg:min-h-0 print:max-h-none print:overflow-visible">
            {/* Show feedback sidebar when completed */}
            {readError && <div role="alert" className="rounded-md bg-white p-3 text-sm">
              Couldn’t refresh the saved result. <button className="underline" type="button"
                onClick={() => void fetchAssignment()}>Reload saved feedback</button>
            </div>}
            <FeedbackSidebar assignment={assignment} onRetryFeedback={retryFeedback}
              onCheckFeedback={() => void fetchAssignment()} checking={checking}
              readError={readError} retryingFeedback={retryingFeedback || checking}
              retryDenied={!retryingFeedback && isDeniedRetryCurrent(ownerId, assignment)} />
          </aside>
        )}
      </main>
      {assignment && <ConsultantPortal assignmentId={assignment.id} readOnly={showSidebar} open={consultantOpen} onClose={() => setConsultantOpen(false)} />}
    </div>
  );
}
