import { useEffect, useState } from 'react';
import { FEEDBACK_WAIT_MS } from '../lib/feedbackStatusFallback';
import { Award, Loader2 } from 'lucide-react';
import type { Database } from '../lib/database.types';
import { DENIED_RETRY_MESSAGE, DENIED_RETRY_TITLE, UNGRADED_TITLE, savedFeedbackState } from '../lib/feedbackDisplay';

type Assignment = Database['public']['Tables']['student_room_assignments']['Row'] & {
  room?: Database['public']['Tables']['rooms']['Row'];
};

interface FeedbackSidebarProps {
  assignment: Assignment;
  onRetryFeedback?: () => void;
  onCheckFeedback?: () => void;
  checking?: boolean;
  retryingFeedback?: boolean;
  readError?: boolean;
  /** The server refused this learner's last retry (403) and the saved row is still the one it refused. */
  retryDenied?: boolean;
}

function FeedbackWait({ assignment }: { assignment: Assignment }) {
  const [started] = useState(() => {
    const now = Date.now();
    const completed = Date.parse(assignment.completed_at ?? '');
    const updated = Date.parse(assignment.updated_at ?? '');
    // An old case can have a recent retry. For legacy rows without a reliable
    // completion date, bound the wait from the moment the panel first appears.
    if (!Number.isFinite(completed)) return now;
    return Math.min(now, Math.max(completed, Number.isFinite(updated) ? updated : completed));
  });
  const [delayed, setDelayed] = useState(() => Date.now() - started >= FEEDBACK_WAIT_MS);
  useEffect(() => {
    if (delayed) return;
    const timer = window.setTimeout(() => setDelayed(true), Math.max(0, started + FEEDBACK_WAIT_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [started, delayed]);

  if (delayed) return (
    <div role="status" className="space-y-2">
      <h2 className="font-semibold text-slate-900">Feedback is delayed</h2>
      <p className="text-sm text-slate-700">Your case is complete. You can leave this page and check again later. Checking for saved feedback won’t rescore your case.</p>
    </div>
  );
  return (
    <div role="status" className="flex items-center justify-center space-x-2">
      <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin text-blue-600" />
      <p className="text-sm text-gray-600">
        {assignment.feedback_status === 'pending' ? 'Generating feedback...' : 'Processing feedback...'}
      </p>
    </div>
  );
}

export function FeedbackSidebar({ assignment, onRetryFeedback, onCheckFeedback, checking, retryingFeedback, readError, retryDenied }: FeedbackSidebarProps) {
  const [checkedFailure, setCheckedFailure] = useState<string | null>(null);
  // Only show after explicit completion
  if (assignment.status !== 'completed') {
    return null;
  }

  const saved = savedFeedbackState(assignment);
  if (!saved.review && !saved.gradeOnly && (assignment.feedback_status === 'pending' || assignment.feedback_status === 'processing')) {
    return (
      <div className="bg-white shadow rounded-lg p-6">
        <FeedbackWait key={assignment.id} assignment={assignment} />
        {!readError && onCheckFeedback && <button type="button" onClick={onCheckFeedback} disabled={checking}
          className="mt-4 w-full rounded-md border border-blue-300 px-3 py-2 text-sm text-blue-700 print:hidden">
          {checking ? 'Checking…' : 'Check saved feedback'}
        </button>}
      </div>
    );
  }

  const unscoredExplanation = saved.ungraded;
  if (unscoredExplanation) {
    return (
      <div className="bg-white shadow rounded-lg p-6 space-y-3" data-feedback-state="ungraded">
        <h2 className="text-lg font-semibold text-gray-900">{UNGRADED_TITLE}</h2>
        <p className="text-sm text-gray-600">{unscoredExplanation}</p>
        <button
          type="button"
          onClick={() => { window.location.href = `/assignment/${assignment.id}/feedback`; }}
          className="w-full rounded-md border border-blue-300 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 print:hidden"
        >
          View full review
        </button>
      </div>
    );
  }

  // If we have feedback data, show it (even if status says failed)
  if (!saved.review && !saved.gradeOnly) {
    // No feedback data yet - show error if failed
    if (assignment.feedback_status === 'failed' && !saved.retryable) {
      return <section className="space-y-3 rounded-lg bg-white p-6 shadow">
        <h2 className="font-semibold">Saved feedback</h2>
        <p className="text-sm text-gray-700">This attempt has an earlier record. The full review is unavailable.</p>
        {!readError && onCheckFeedback && <button type="button" onClick={onCheckFeedback} disabled={checking}
          className="rounded border border-blue-300 px-3 py-2 text-sm text-blue-700 print:hidden">
          {checking ? 'Checking…' : 'Check saved feedback'}
        </button>}
      </section>;
    }
    if (assignment.feedback_status === 'failed') {
      const version = JSON.stringify([assignment.student_id, assignment.id, assignment.updated_at]);
      return (
        <div className="bg-white shadow rounded-lg p-6" data-feedback-state={retryDenied ? 'retry-denied' : 'failed'}>
          <div className="text-center">
            {retryDenied ? (
              <div role="alert" className="space-y-1 text-left">
                <p className="text-sm font-semibold text-red-700">{DENIED_RETRY_TITLE}</p>
                <p className="text-sm text-gray-700">{DENIED_RETRY_MESSAGE}</p>
              </div>
            ) : (
              <p className="text-sm text-red-600">Something went wrong generating feedback</p>
            )}
            {!readError && onCheckFeedback && (
              <div className="mt-3 space-y-3 print:hidden">
                <p role="status" className="text-sm text-slate-600">
                  {checkedFailure === version && !checking && !retryingFeedback
                    ? 'No new feedback was found. Your case is still complete.'
                    : 'Your case is complete. Checking for saved feedback won’t run the assessment again.'}
                </p>
                <button type="button" disabled={checking || retryingFeedback}
                  onClick={() => { setCheckedFailure(version); onCheckFeedback(); }}
                  className="w-full rounded-md bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 print:hidden">
                  {checking ? 'Checking…' : 'Check saved feedback'}
                </button>
              </div>
            )}
            {!readError && onRetryFeedback && (
              <button type="button" disabled={retryingFeedback || checking}
                onClick={() => { setCheckedFailure(null); onRetryFeedback(); }}
                className="mt-3 w-full rounded-md border border-blue-300 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50 print:hidden">
                {retryingFeedback && !checking ? 'Retrying feedback…' : 'Retry feedback generation'}
              </button>
            )}
          </div>
        </div>
      );
    }
    return <p role="status" className="rounded-lg bg-white p-6">
      No detailed feedback is saved for this attempt.
    </p>;
  }

  // The detailed v2 debrief is a dedicated page. Do not render the retired
  // overall-grade/efficiency-deduction contract in the completed-case sidebar.
  return (
    <div className="bg-white shadow rounded-lg p-6 space-y-3" data-feedback-state="graded">
      <div className="flex items-center gap-2">
        <Award className="h-5 w-5 text-blue-600" />
        <h2 className="text-lg font-semibold text-gray-900">{saved.gradeOnly ? 'Saved grade' : 'Feedback ready'}</h2>
      </div>
      <p className="text-sm text-gray-600">{saved.gradeOnly ? 'Only the grade is available for this attempt.' : 'Review your evidence-linked formative debrief and separate safety result.'}</p>
      <button
        type="button"
        onClick={() => { window.location.href = `/assignment/${assignment.id}/feedback`; }}
        className="w-full rounded-md bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-800 print:hidden"
      >
        Review your feedback
      </button>
    </div>
  );
}
