import {eligibleRows} from '../_shared/study-report.ts';
import { parseRerunRequest } from './request.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.38.4';
import { mayRerunFor, resolveCaller } from '../_shared/admin-auth.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface RerunResponse {
  success: boolean;
  message: string;
  assignments_queued: number;
  assignments_kept: number;
  kept_assignment_ids: string[];
  assignments_reused: number;
  assignments_unscored: number;
  assignment_ids: string[];
  errors?: string[];
  refusal_codes?: Record<string, string>;
  run_ids?: string[];
  prompt_versions?: string[];
}

Deno.serve(async (req) => {
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    console.log('Starting rerun-assessments function');
    
    // Parse request body
    let requestBody: unknown;
    try {
      requestBody = await req.json();
    } catch (error) {
      console.error('Error parsing request body:', error);
      return new Response(
        JSON.stringify({ error: 'Invalid JSON in request body' }),
        { 
          status: 400, 
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        }
      );
    }

    const parsed = parseRerunRequest(requestBody);
    if (!parsed) {
      return new Response(
        JSON.stringify({ error: 'Choose one nonempty assignment or room selection, or explicitly request all. Use at most one rerun mode.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    const { scope, comments_only, full_regrade } = parsed;

    // Initialize Supabase client
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    // Only a verified administrator (or the service role) may rerun assessments; verified again per assignment below.
    const caller = await resolveCaller(req, supabaseClient);
    if (caller.kind === 'none') {
      return new Response(JSON.stringify({ error: 'Authentication required' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    if (caller.kind === 'user' && caller.role !== 'super_admin' && caller.role !== 'school_admin') {
      return new Response(JSON.stringify({ error: 'Administrator access required' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    console.log('Fetching completed assignments', scope.kind, scope.kind === 'all' ? 'all' : scope.ids.length);

    // Build query to fetch assignments
    let query = supabaseClient
      .from('student_room_assignments')
      .select('id, room_id, student_id, school_id, status, feedback_status')
      .eq('status', 'completed'); // Only rerun explicitly completed assignments

    if (scope.kind === 'assignments') {
      query = query.in('id', scope.ids);
    } else if (scope.kind === 'rooms') {
      query = query.in('room_id', scope.ids);
    }

    const { data: assignments, error: fetchError } = await query;

    if (fetchError) {
      console.error('Error fetching assignments:', fetchError);
      return new Response(
        JSON.stringify({ error: 'Failed to fetch assignments for rerun' }),
        { 
          status: 500, 
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        }
      );
    }

    if (!assignments || assignments.length === 0) {
      console.log('No eligible assignments found for rerun');
      return new Response(
        JSON.stringify({ 
          success: true,
          message: 'No eligible assignments found for rerun',
          assignments_queued: 0,
          assignments_kept: 0,
          kept_assignment_ids: [],
          assignments_reused: 0,
          assignments_unscored: 0,
          assignment_ids: []
        }),
        { 
          status: 200, 
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        }
      );
    }

    if (!(await mayRerunFor(caller, supabaseClient, assignments))) {
      return new Response(JSON.stringify({ error: 'Not authorized to rerun one or more of these assignments' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const permitted = await eligibleRows(assignments,ids=>supabaseClient.rpc('study_report_ids',{p_ids:ids}));
    const assignmentIds = permitted.map(a => a.id);
    const errors: string[] = [];
    const refusals: Record<string, string> = {};
    const runIds: string[] = [];
    const promptVersions: string[] = [];
    const keptIds: string[] = [];
    let reusedCount = 0;
    let unscoredCount = 0;

    // This function directly owns these runs. Publishing them as pending also
    // lets browser pending-feedback workers launch duplicate full evaluations,
    // which can finish during a later comments-only run and overwrite scores.
    // Keep the prior saved status/result until generate-feedback saves its run.

    // Trigger feedback generation for each assignment
    for (const assignment of permitted) {
      try {
        console.log(`Triggering feedback generation for assignment ${assignment.id}`);
        
        // Call the generate-feedback function for each assignment
        const { data, error: generateError } = await supabaseClient.functions.invoke('generate-feedback', {
          body: { assignmentId: assignment.id, commentsOnly: comments_only === true, forceRegrade: full_regrade === true, adminRerun: true }
        });

        if (generateError) {
          console.error(`Error generating feedback for assignment ${assignment.id}:`, generateError);
          // Prefer the specific error generate-feedback returned in its JSON body
          // over the generic "non-2xx" wrapper text.
          let specificMessage = '';
          try {
            const body = await (generateError as { context?: Response }).context?.json() as { error?: string; code?: string } | undefined;
            specificMessage = body?.error ?? '';
            if (body?.code === 'missing_nurse_page' || body?.code === 'saved_scores_no_activity') {
              refusals[assignment.id] = body.code;
            }
          } catch { /* body unavailable; fall back to generic message */ }
          const failureMessage = specificMessage || generateError.message || 'Unknown error';
          errors.push(`Assignment ${assignment.id}: ${failureMessage}`);
          
          // Update the assignment status to failed
          if (!comments_only) {
            // Guarded: a row that already holds a saved result is never marked failed.
            await supabaseClient.rpc('commit_feedback_result', { p_assignment_id: assignment.id, p_mode: 'failed', p_run: null, p_patch: { feedback_error: failureMessage }, p_overwrite: false });
          }
        } else if (data?.success !== true || data.assignmentId !== assignment.id) {
          errors.push(`Assignment ${assignment.id}: The service did not confirm this review.`);
        } else if (data.kept === true) {
          // An idempotent retry may include an old run ID. It is not a new assessment.
          keptIds.push(assignment.id);
        } else if (data.reused === true) {
          reusedCount++;
        } else if (typeof data.runId === 'string' && data.runId) {
          runIds.push(data.runId);
          if (data.promptVersion) promptVersions.push(data.promptVersion);
          if (data.noLearnerActivity || data.technicalIncomplete) unscoredCount++;
        } else {
          errors.push(`Assignment ${assignment.id}: No new review was confirmed.`);
        }
      } catch (error) {
        console.error(`Unexpected error for assignment ${assignment.id}:`, error);
        errors.push(`Assignment ${assignment.id}: ${error instanceof Error ? error.message : 'Unexpected error'}`);
        
        // Update the assignment status to failed
        try {
          if (comments_only) continue;
          await supabaseClient.rpc('commit_feedback_result', { p_assignment_id: assignment.id, p_mode: 'failed', p_run: null, p_patch: { feedback_error: error instanceof Error ? error.message : 'Unexpected error' }, p_overwrite: false });
        } catch (updateError) {
          console.error(`Failed to update error status for assignment ${assignment.id}:`, updateError);
        }
      }
    }

    const message = [
      comments_only ? `Comments updated for ${runIds.length} of ${permitted.length}.`
        : `New reviews saved for ${runIds.length} of ${permitted.length}.`,
      unscoredCount && `Unscored reviews (${unscoredCount}).`,
      keptIds.length && `Existing reviews kept (${keptIds.length}).`,
      reusedCount && `Saved scores reused (${reusedCount}).`,
      errors.length && `Unsuccessful requests (${errors.length}).`,
    ].filter(Boolean).join(' ');
    const response: RerunResponse = {
      success: errors.length === 0 && runIds.length + keptIds.length + reusedCount === permitted.length,
      message,
      assignments_queued: runIds.length,
      assignments_kept: keptIds.length,
      kept_assignment_ids: keptIds,
      assignments_reused: reusedCount,
      assignments_unscored: unscoredCount,
      assignment_ids: assignmentIds,
      run_ids: runIds,
      prompt_versions: promptVersions,
      ...(Object.keys(refusals).length > 0 && { refusal_codes: refusals }),
      ...(errors.length > 0 && { errors })
    };

    console.log('Rerun operation completed:', response);

    return new Response(
      JSON.stringify(response),
      { 
        status: 200, 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      }
    );

  } catch (error) {
    console.error('Error in rerun-assessments function:', error);
    const errorDetails = error instanceof Error ? error : new Error(String(error));
    console.error('Error details:', { name: errorDetails.name, message: errorDetails.message, stack: errorDetails.stack });

    return new Response(
      JSON.stringify({ 
        error: error instanceof Error ? error.message : 'Unknown error occurred',
        success: false
      }),
      { 
        status: 500, 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      }
    );
  }
});
