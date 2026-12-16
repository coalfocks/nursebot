import { supabase } from './supabase';
import { savedFeedbackState } from './feedbackDisplay';
import { isFeedbackEligibleStatus } from './feedbackEligibility';

export interface FeedbackResponse {
  overallScore: number;
  clinicalReasoning: {
    score: number;
    comments: string;
    strengths: string[];
    areasForImprovement: string[];
  };
  communication: {
    score: number;
    comments: string;
    strengths: string[];
    areasForImprovement: string[];
  };
  summary: string;
  recommendations: string[];
}

// supabase-js reports any non-2xx edge response as the generic
// "Edge Function returned a non-2xx status code", which hides the real server
// error (the edge function already persists its own message to feedback_error).
// Read the JSON body the function returned so the learner/admin sees the cause.
export async function readFunctionErrorMessage(error: unknown): Promise<string> {
  const fallback = error instanceof Error ? error.message : 'Failed to generate feedback';
  const context = (error as { context?: unknown } | null)?.context;
  if (context instanceof Response) {
    try {
      const body = (await context.clone().json()) as { error?: unknown } | null;
      if (typeof body?.error === 'string' && body.error.trim()) return body.error.trim();
    } catch {
      // Body was not JSON; fall back to the client-side message.
    }
  }
  return fallback;
}

export function functionErrorStatus(error: unknown): number | null {
  const context = (error as { context?: unknown } | null)?.context;
  return context instanceof Response ? context.status : null;
}

/** A failed feedback request, with the HTTP status the function answered (null = no response reached the browser). */
export class FeedbackRequestError extends Error {
  readonly httpStatus: number | null;
  constructor(message: string, httpStatus: number | null) {
    super(message);
    this.name = 'FeedbackRequestError';
    this.httpStatus = httpStatus;
  }
}

/** The server refused the caller (403): it wrote nothing, so the saved row is unchanged. */
export const isFeedbackDenied = (error: unknown): boolean => error instanceof FeedbackRequestError && error.httpStatus === 403;

type OwnStatus = 'saved' | 'running' | 'other';

/**
 * Read-only, owner-scoped status check used after an error, a denial or a lost response. It never writes: the server owns
 * every retry write (pending when a run starts, failed when it fails, the result when it finishes), always after it has
 * checked the caller, and never over a saved result. "saved" = scores, a legacy grade (0 counts) or a completed status
 * (which includes a deliberately ungraded no-learner-activity review).
 */
async function readOwnStatus(assignmentId: string): Promise<OwnStatus> {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const userId = sessionData?.session?.user?.id;
    if (!userId) return 'other';
    const { data, error } = await supabase
      .from('student_room_assignments')
      .select('feedback_status, communication_score, mdm_score, grade')
      .eq('id', assignmentId)
      .eq('student_id', userId)
      .maybeSingle();
    if (error || !data) return 'other';
    if (data.communication_score != null || data.mdm_score != null || data.grade != null || data.feedback_status === 'completed') return 'saved';
    if (data.feedback_status === 'pending' || data.feedback_status === 'processing') return 'running';
    return 'other';
  } catch {
    return 'other';
  }
}

type LearnerRetry = { ownerId: string; updatedAt: string | null };

export async function generateFeedback(assignmentId: string, retry?: LearnerRetry): Promise<void> {
  try {
    if (retry) {
      // A second tab or a delayed completion may have saved the review while the
      // learner was looking at the error. Re-read the same failed attempt before
      // requesting generation. The service still owns authorization and commit.
      const { data: session } = await supabase.auth.getSession();
      if (!retry.ownerId || session?.session?.user?.id !== retry.ownerId) return;
      const { data, error } = await supabase.from('student_room_assignments')
        .select('*')
        .eq('id', assignmentId)
        .eq('student_id', retry.ownerId)
        .eq('status', 'completed')
        .maybeSingle();
      if (error) throw error;
      if (!data || data.id !== assignmentId || data.student_id !== retry.ownerId
        || data.status !== 'completed' || data.updated_at !== retry.updatedAt
        || !savedFeedbackState(data).retryable) return;
    } else {
      const { data: assignment, error } = await supabase
        .from('student_room_assignments')
        .select('status')
        .eq('id', assignmentId)
        .maybeSingle();
      if (error) throw error;
      if (!assignment || !isFeedbackEligibleStatus(assignment.status)) {
        throw new Error('Cannot generate feedback until the assignment is completed');
      }
    }

    // No status writes from the browser. The function authorizes the caller first, then writes pending / failed / the result.
    const { data, error } = await supabase.functions.invoke('generate-feedback', {
      body: { assignmentId }
    });

    if (!error && data?.success) return;

    const httpStatus = error ? functionErrorStatus(error) : null; // null = no HTTP response (lost response / network)
    const message = error ? await readFunctionErrorMessage(error) : 'Failed to generate feedback';
    const own = await readOwnStatus(assignmentId);
    // A saved result is the answer whatever happened to the request (refused retry, kept review, lost response).
    if (own === 'saved') return;
    // The response was lost but the run is still going: the status fallback (PR #86) picks up the result.
    if (own === 'running' && httpStatus === null) return;
    throw new FeedbackRequestError(httpStatus === null && error ? 'Lost the connection to the feedback service. Check your connection and try again.' : message, httpStatus);
  } catch (error) {
    console.error('Error generating feedback:', error);
    throw error;
  }
}

export interface CheckPendingFeedbackOptions {
  /** null/undefined = all pending completed assignments; [] = nothing; otherwise only these assignment IDs. */
  assignmentIds?: string[] | null;
}

export async function checkPendingFeedback(options: CheckPendingFeedbackOptions = {}): Promise<void> {
  const scope = options.assignmentIds ?? null;
  if (scope && scope.length === 0) return;

  let query = supabase
    .from('student_room_assignments')
    .select('id')
    .eq('feedback_status', 'pending')
    .eq('status', 'completed');
  if (scope) query = query.in('id', scope);
  const { data: pendingAssignments, error } = await query;

  if (error) {
    console.error('Error checking pending feedback:', error);
    return;
  }

  for (const assignment of pendingAssignments ?? []) {
    try {
      await generateFeedback(assignment.id);
      // Add a small delay between processing assignments to avoid overwhelming the system
      await new Promise(resolve => setTimeout(resolve, 1000));
    } catch (error) {
      console.error(`Error generating feedback for assignment ${assignment.id}:`, error);
    }
  }
}
