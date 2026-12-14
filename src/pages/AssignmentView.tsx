import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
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
import { clearDeniedRetry, isDeniedRetryCurrent, recordDeniedRetry } from '../lib/feedbackDisplay';
import { isWaitingForFeedback, mergeFeedbackRow } from '../lib/feedbackStatusFallback';
import { useFeedbackStatusFallback, type FeedbackRow } from '../hooks/useFeedbackStatusFallback';
import { isAssignmentWindowOpen } from '../lib/assignmentWindow';
import { CasePatientBanner } from '../components/CasePatientBanner';
import { isCompactViewport, useVisualViewportHeight } from '../hooks/useVisualViewportHeight';
import type { Patient } from '../features/emr/lib/types';

type Assignment = Database['public']['Tables']['student_room_assignments']['Row'] & {
  room: Database['public']['Tables']['rooms']['Row'] & {
    specialties?: Database['public']['Tables']['specialties']['Row'][];
  };
};

export default function AssignmentView() {
  const { assignmentId } = useParams<{ assignmentId: string }>();
  const { user } = useAuthStore();
  const navigate = useNavigate();
  
  const [loading, setLoading] = useState(true);
  const [assignment, setAssignment] = useState<Assignment | null>(null);
  const [consultantOpen, setConsultantOpen] = useState(false);
  const [retryingFeedback, setRetryingFeedback] = useState(false);
  const [casePatient, setCasePatient] = useState<Patient | null>(null);
  const compactViewport = isCompactViewport(useVisualViewportHeight());

  useEffect(() => {
    if (!user) {
      navigate('/login');
      return;
    }
    
    if (assignmentId) {
      fetchAssignment();
    }
  }, [assignmentId, user]);

  // Subscribe to assignment updates (for feedback generation)
  useEffect(() => {
    if (!assignmentId || !assignment) return;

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
          console.log('Assignment updated:', payload);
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
  }, [assignmentId, assignment?.id]);

  // If the realtime update above is missed, re-read the same owner's row on a bounded backoff until feedback is terminal.
  // Read-only: no scorer call, no write. Stale answers are dropped by mergeFeedbackRow.
  useFeedbackStatusFallback({
    assignmentId,
    ownerId: user?.id,
    waiting: isWaitingForFeedback(assignment as { status?: string | null; feedback_status?: 'pending' | 'processing' | 'completed' | 'failed' | null } | null),
    onRow: (row: FeedbackRow) => setAssignment((prev) => mergeFeedbackRow(prev, row as Partial<Assignment> & { id: string }) as Assignment | null),
  });

  const fetchAssignment = async () => {
    try {
      const { data, error } = await supabase
        .from('student_room_assignments')
        .select(`
          *,
          student:student_id (
            id,
            full_name,
            study_year
          ),
          room:room_id (
            *
          )
        `)
        .eq('id', assignmentId)
        .single();

      if (error) throw error;
      if (!data) throw new Error('Assignment not found');

      // Verify this assignment belongs to the current user
      if (data.student_id !== user?.id) {
        throw new Error('Unauthorized');
      }

      // Fetch specialties for the room
      const pinnedRoom = resolveAssignmentRoom(data.room, data.scenario_baseline);
      const roomWithSpecialties = {
        ...pinnedRoom,
        specialties: await fetchSpecialtiesForRoom(pinnedRoom),
      };

      const assignmentWithSpecialties = {
        ...data,
        room: roomWithSpecialties,
      };

      console.log('Fetched assignment data:', assignmentWithSpecialties);
      setAssignment(assignmentWithSpecialties);

      // If status is 'assigned', update it to 'in_progress'
      if (data.status === 'assigned' && isAssignmentWindowOpen(data)) {
        const { error: updateError } = await supabase
          .from('student_room_assignments')
          .update({ status: 'in_progress' })
          .eq('id', assignmentId);

        if (updateError) throw updateError;
        setAssignment({ ...assignmentWithSpecialties, status: 'in_progress' });
      }

    } catch (error) {
      console.error('Error fetching assignment:', error);
      navigate('/assignments');
    } finally {
      setLoading(false);
    }
  };

  const retryFeedback = async () => {
    if (!assignmentId || retryingFeedback) return;
    setRetryingFeedback(true);
    // A new attempt supersedes any earlier refusal.
    if (user?.id) clearDeniedRetry(user.id, assignmentId);
    const rowAtRetry = assignment;
    try {
      await generateFeedback(assignmentId);
      await fetchAssignment();
    } catch (error) {
      console.error('Feedback retry failed', error);
      // A refusal (403) writes nothing server-side, so the saved row stays the one we retried from. Keep this browser's
      // own record of the refusal, tied to that exact row version, so a reload still says why (see feedbackDisplay.ts).
      if (isFeedbackDenied(error) && user?.id && rowAtRetry?.id === assignmentId) recordDeniedRetry(user.id, rowAtRetry);
      await fetchAssignment();
    } finally {
      setRetryingFeedback(false);
    }
  };

  const getStatusBadge = (status: string) => {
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
    return (
      <div className="min-h-screen bg-gray-100">
        <Navbar />
        <div className="max-w-7xl mx-auto py-6 sm:px-6 lg:px-8">
          <div className="px-4 sm:px-0">
            <div className="text-center">
              <h2 className="text-lg font-medium text-gray-900">Assignment not found</h2>
              <p className="mt-1 text-sm text-gray-500">
                The assignment you're looking for doesn't exist or you don't have access to it.
              </p>
              <button
                onClick={() => navigate('/assignments')}
                className="mt-4 inline-flex items-center px-4 py-2 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
              >
                <ArrowLeft className="w-4 h-4 mr-2" />
                Back to Assignments
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const assignmentUpcoming = ['assigned', 'in_progress', 'bedside'].includes(assignment.status) && !isAssignmentWindowOpen(assignment);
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

  const caseContext = `${
    assignment.room.specialties && assignment.room.specialties.length > 0
      ? assignment.room.specialties.map(s => s.name).join(', ')
      : 'General Practice'
  } - ${assignment.room.difficulty_level || 'Standard'} difficulty`;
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
        caseContext={caseContext}
        patient={casePatient}
        compact={compactViewport}
        onBack={() => navigate('/assignments')}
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
              assignmentStatus={assignment.status}
              onOpenConsult={() => setConsultantOpen(true)}
              onPatientLoaded={setCasePatient}
            />
          </div>
        </div>

        {showSidebar && (
          <aside aria-label="Case feedback" data-print="keep" className="max-h-[40%] shrink-0 space-y-4 overflow-y-auto px-2 pb-2 sm:px-0 lg:max-h-none lg:min-h-0 print:max-h-none print:overflow-visible">
            {/* Show feedback sidebar when completed */}
            <FeedbackSidebar assignment={assignment} onRetryFeedback={retryFeedback} retryingFeedback={retryingFeedback} retryDenied={!retryingFeedback && isDeniedRetryCurrent(user?.id, assignment)} />
          </aside>
        )}
      </main>
      {assignment && <ConsultantPortal assignmentId={assignment.id} open={consultantOpen} onClose={() => setConsultantOpen(false)} />}
    </div>
  );
} 
