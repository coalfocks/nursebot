import { ReactNode, useEffect, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';

/**
 * Route guard for /practice/:assignmentId.
 *
 * Renders its children (AssignmentView) WITHOUT StudentLearningGate only when
 * the server confirms (learning_library_practice_attempt) that this id is the
 * caller's own Learning Library practice attempt: a server-written marker row,
 * the caller's student_id, is_sandbox = true, same room. Anything else
 * (formal assignment, another learner's id, unknown id, RPC error, function not
 * deployed yet) is sent to /assignment/:assignmentId, which keeps the existing
 * onboarding gate. This guard never grants data access: AssignmentView still
 * reads through the existing RLS.
 */
export default function PracticeAttemptRoute({ children }: { children: ReactNode }) {
  const { assignmentId = '' } = useParams<{ assignmentId: string }>();
  const [state, setState] = useState<'checking' | 'practice' | 'formal'>('checking');

  useEffect(() => {
    let cancelled = false;
    setState('checking');
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('learning_library_practice_attempt' as never, { p_assignment_id: assignmentId } as never);
        if (!cancelled) setState(!error && data === true ? 'practice' : 'formal');
      } catch {
        if (!cancelled) setState('formal');
      }
    })();
    return () => { cancelled = true; };
  }, [assignmentId]);

  if (state === 'practice') return <>{children}</>;
  if (state === 'formal') return <Navigate to={`/assignment/${assignmentId}`} replace />;
  return (
    <div className="min-h-screen bg-slate-50 p-6" role="status">
      <div className="mx-auto mt-24 max-w-lg text-center text-sm text-slate-600">
        <Loader2 className="mx-auto h-8 w-8 animate-spin text-blue-600" aria-hidden="true" />
        <p className="mt-3">Opening practice case…</p>
      </div>
    </div>
  );
}
