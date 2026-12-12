import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.38.4';
import { mayRerunFor, resolveCaller } from '../_shared/admin-auth.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface RerunRequest {
  assignment_ids?: string[]; // If provided, only rerun these specific assignments
  room_ids?: string[];       // If provided, only rerun assignments for these rooms
  rerun_all?: boolean;       // If true, rerun all completed assignments
  comments_only?: boolean;   // If true, regenerate only the saved debrief comments
  full_regrade?: boolean;    // If true, bypass saved-score reuse and create a new scored result
}

interface RerunResponse {
  success: boolean;
  message: string;
  assignments_queued: number;
  assignment_ids: string[];
  errors?: string[];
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
    let requestBody: RerunRequest;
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

    const { assignment_ids, room_ids, rerun_all, comments_only, full_regrade } = requestBody;

    // Validate input - at least one option must be provided
    if (!assignment_ids && !room_ids && !rerun_all) {
      console.error('No valid rerun option provided');
      return new Response(
        JSON.stringify({ 
          error: 'Must provide assignment_ids, room_ids, or set rerun_all to true' 
        }),
        { 
          status: 400, 
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        }
      );
    }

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

    console.log('Fetching assignments to rerun based on criteria:', {
      assignment_ids: assignment_ids?.length || 0,
      room_ids: room_ids?.length || 0,
      rerun_all: !!rerun_all
    });

    // Build query to fetch assignments
    let query = supabaseClient
      .from('student_room_assignments')
      .select('id, room_id, student_id, status, feedback_status')
      .eq('status', 'completed'); // Only rerun explicitly completed assignments

    // Apply filters based on request
    if (assignment_ids && assignment_ids.length > 0) {
      query = query.in('id', assignment_ids);
    } else if (room_ids && room_ids.length > 0) {
      query = query.in('room_id', room_ids);
    }
    // If rerun_all is true, no additional filters needed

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
          assignment_ids: []
        }),
        { 
          status: 200, 
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        }
      );
    }

    if (!(await mayRerunFor(caller, supabaseClient, assignments.map((a) => a.student_id)))) {
      return new Response(JSON.stringify({ error: 'Not authorized to rerun one or more of these assignments' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    console.log(`Found ${assignments.length} assignments to rerun`);

    const assignmentIds = assignments.map(a => a.id);
    const errors: string[] = [];
    const runIds: string[] = [];
    const promptVersions: string[] = [];
    let successCount = 0;

    // This function directly owns these runs. Publishing them as pending also
    // lets browser pending-feedback workers launch duplicate full evaluations,
    // which can finish during a later comments-only run and overwrite scores.
    // Keep the prior saved status/result until generate-feedback saves its run.

    // Trigger feedback generation for each assignment
    for (const assignment of assignments) {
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
            const body = await (generateError as { context?: Response }).context?.json() as { error?: string } | undefined;
            specificMessage = body?.error ?? '';
          } catch (_) { /* body unavailable; fall back to generic message */ }
          const failureMessage = specificMessage || generateError.message || 'Unknown error';
          errors.push(`Assignment ${assignment.id}: ${failureMessage}`);
          
          // Update the assignment status to failed
          if (!comments_only) {
            // Guarded: a row that already holds a saved result is never marked failed.
            await supabaseClient.rpc('commit_feedback_result', { p_assignment_id: assignment.id, p_mode: 'failed', p_run: null, p_patch: { feedback_error: failureMessage }, p_overwrite: false });
          }
        } else {
          if (data?.runId) runIds.push(data.runId);
          if (data?.promptVersion) promptVersions.push(data.promptVersion);
          console.log(`Successfully queued feedback generation for assignment ${assignment.id}`);
          successCount++;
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

    const response: RerunResponse = {
      success: errors.length === 0 && successCount === assignments.length,
      message: `${comments_only ? 'Successfully regenerated comments for' : 'Successfully reran'} ${successCount} of ${assignments.length} assignments`,
      assignments_queued: successCount,
      assignment_ids: assignmentIds,
      run_ids: runIds,
      prompt_versions: promptVersions,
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
