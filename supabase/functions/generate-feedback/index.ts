import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.38.4';
import { OpenAI } from 'https://deno.land/x/openai@v4.68.1/mod.ts';
import { ALTHEA_SCORING_PROMPT_VERSION, EVALUATION_SYSTEM_PROMPT } from '../_shared/evaluation-prompts.ts';
import { NURSE_ALTHEA_SIMULATION_PROMPT_ID, NURSE_ALTHEA_SIMULATION_PROMPT_SHA256 } from '../_shared/simulation-prompt.ts';
import { EVIDENCE_PACKET_VERSION, buildEvidencePacket, reconcileEvidence, resolveClosedLoopEvidence, resolveOrderAuthorship, selectAttemptEntries } from '../_shared/althea-evidence-packet.ts';
import { applyLeniencyToEvaluation, readRoomLeniencyMultiplier } from '../_shared/feedback-leniency.ts';
import { canonicalizeEvaluation, hasMeaningfulEvidence, isLearnerAuthoredEvidence, safetyConsistencyErrors, sanitizeSimulationText } from '../_shared/evaluation-scoring.ts';
import { FEEDBACK_RUBRIC_VERSION, CASE_KEY_VERSION, ASSESSMENT_VERSION, formativeNotice, normalizeEvidenceEventIds, resolveCaseEvaluationKey } from '../_shared/feedback-contract.ts';
import { filterTimelineToScoringWindow, renderTimelineEntriesForEvaluation, type EvaluationTimelineEntry } from '../_shared/assignment-timeline.ts';
import { verifiedFeedbackTimeline } from '../_shared/verified-feedback-timeline.ts';
import { manifestEventToEvaluationEntry } from '../_shared/feedback-manifest.ts';
import { type SourceCoverage } from '../_shared/feedback-coverage.ts';
import { computeFeedbackFingerprint } from '../_shared/feedback-fingerprint.ts';
import { isFeedbackEligibleStatus } from '../_shared/feedback-eligibility.ts';
import { NO_LEARNER_ACTIVITY_REASON, NO_LEARNER_ACTIVITY_SUMMARY, cutAtCompletion, hasLearnerActivity, trustedLearnerNoteEventIds } from '../_shared/learner-activity.ts';
import { hasSavedResult, hasSavedScores } from '../_shared/saved-result.ts';
import { mayGenerateFor, mayRerunFor, resolveCaller } from '../_shared/admin-auth.ts';
import { PINNED_FEEDBACK_MODEL } from '../_shared/feedback-model.ts';
import { appendUncitedDeterministicActions } from '../_shared/action-review.ts';
import { FEEDBACK_COMMENT_PROMPT, FEEDBACK_COMMENT_PROMPT_VERSION, validateFeedbackComments, type AttemptFeedbackComment, type CommentaryResult } from '../_shared/feedback-comments.ts';
import {
  COMMUNICATION_EVALUATION_MAX_COMPLETION_TOKENS,
  MDM_EVALUATION_MAX_COMPLETION_TOKENS,
  COMMENTARY_MAX_COMPLETION_TOKENS,
  mergeEvaluationSections,
  parseSectionCompletion,
  runIndependentFeedbackOperations,
} from '../_shared/feedback-operations.ts';

const corsHeaders = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const timeout = (ms: number) => new Promise((_, reject) => setTimeout(() => reject(new Error('Evaluation scoring timed out')), ms));
const sanitizeFeedbackTree = (value: unknown): unknown => {
  if (typeof value === 'string') return sanitizeSimulationText(value);
  if (Array.isArray(value)) return value.map(sanitizeFeedbackTree);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeFeedbackTree(item)]));
  return value;
};

// Single writer for a scored result, shared by fresh grading and saved-score reuse.
// Comments-only reruns never call this, so their scores and safety are untouched.
const scoredAssignmentUpdate = (
  evaluation: ReturnType<typeof canonicalizeEvaluation>,
  debrief: Record<string, unknown>,
  key: { version: string },
  scoringStartAt: string,
  sourceEventIds: string[],
) => {
  const legacy = { summary: evaluation.learning_objectives, clinical_reasoning: { score: evaluation.mdm_score, comments: evaluation.mdm_breakdown.clinical_reasoning_documentation.feedback, strengths: [evaluation.mdm_breakdown.clinical_reasoning_documentation.feedback], areas_for_improvement: evaluation.improvements }, communication_skills: { score: evaluation.communication_score, comments: evaluation.communication_breakdown.closed_loop_team_communication.feedback, strengths: [evaluation.communication_breakdown.focused_information_gathering.feedback], areas_for_improvement: evaluation.improvements }, recommendations: evaluation.recommendations };
  return {
    feedback_status: 'completed',
    feedback_error: null,
    communication_score: evaluation.communication_score,
    mdm_score: evaluation.clinical_reasoning_score,
    communication_breakdown: evaluation.communication_breakdown,
    mdm_breakdown: evaluation.clinical_reasoning_breakdown,
    learning_objectives: evaluation.learning_objectives,
    grade: null,
    nurse_feedback: legacy,
    feedback_generated_at: new Date().toISOString(),
    scoring_start_at: scoringStartAt,
    rubric_version: FEEDBACK_RUBRIC_VERSION,
    assessment_case_key_version: key.version || CASE_KEY_VERSION,
    assessment_version: ASSESSMENT_VERSION,
    source_event_ids: sourceEventIds,
    technical_incomplete: false,
    safety_result: evaluation.safety_result,
    feedback_debrief: debrief,
  };
};

type CommitMode = 'scored' | 'incomplete' | 'comments_only' | 'failed' | 'pending';
type CommitOutcome = { committed: boolean; reason: string | null; run_id: string | null };

// Every write to a feedback result goes through the commit_feedback_result RPC. It locks the
// assignment row, re-checks the CURRENT row (not the read taken before the model call), and
// writes the history run and the assignment result in one transaction.
const commitFeedback = async (
  client: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> },
  assignmentId: string,
  mode: CommitMode,
  run: Record<string, unknown> | null,
  patch: Record<string, unknown>,
  overwrite = false,
): Promise<CommitOutcome> => {
  const { data, error } = await client.rpc('commit_feedback_result', { p_assignment_id: assignmentId, p_mode: mode, p_run: run, p_patch: patch, p_overwrite: overwrite });
  if (error) throw new Error(error.message);
  return data as CommitOutcome;
};
const unfinished = () => ({ refusal: 'Feedback is available only after the assignment is complete.' });
const declinedCommit = (outcome: CommitOutcome) => outcome.reason === 'not_completed'
  ? unfinished()
  : { runId: outcome.run_id, promptVersion: null, kept: true, reason: outcome.reason };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  let assignmentId: string | undefined;
  let commentsOnly = false;
  let callerAuthorized = false; // the failed-status write below is only for callers the handler authorized
  try {
    const request = await req.json() as { assignmentId?: string; commentsOnly?: boolean; forceRegrade?: boolean; adminRerun?: boolean };
    assignmentId = request.assignmentId;
    commentsOnly = request.commentsOnly === true;
    const forceRegrade = request.forceRegrade === true;
    // Explicit admin work (forceRegrade, adminRerun from rerun-assessments, commentsOnly) may replace a saved result.
    // The flags are only a request: they are honored after the caller is verified server-side (see below).
    // Anything else is an ordinary request (automatic first grade, learner Retry) and never replaces one.
    const wantsExplicit = forceRegrade || request.adminRerun === true || commentsOnly;
    let explicitRerun = false;
    if (!assignmentId) throw new Error('Assignment ID is required');
    const client = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
    const work = (async () => {
      // Caller scope comes first: only the owner, an already authorized admin or a verified backend job may trigger a run.
      // The check reads just the ownership fields, before the full read, the manifest, any model call or any write, and an
      // unknown assignment gets the same refusal as an unauthorized caller (no existence or status disclosure).
      const caller = await resolveCaller(req, client);
      const scope = await client.from('student_room_assignments').select('id, student_id, school_id').eq('id', assignmentId).maybeSingle();
      if (scope.error) throw new Error('Could not verify access to this assignment');
      if (!scope.data || !(await mayGenerateFor(caller, client, scope.data))) return { forbidden: 'You are not authorized to generate feedback for this assignment.' };
      // All entry points, including staff reruns and automated jobs, require permission.
      const permission = await client.rpc('case_use_allowed', {p_assignment: assignmentId, p_research: false});
      if (permission.error) throw new Error('Unable to verify feedback availability.');
      if (permission.data !== true) return { refusal: 'Feedback is unavailable for this case.', refusalCode: 'NO_FEEDBACK' };
      const requireStillEligible=async()=>{
        const permission = await client.rpc('case_use_allowed',{p_assignment:assignmentId,p_research:false});
        if(permission.error||permission.data!==true){
          callerAuthorized=false;
          throw Error('Feedback unavailable');
        }
      };
      callerAuthorized = true;
      const { data: assignment, error: assignmentError } = await client.from('student_room_assignments').select('*, room:room_id (*)').eq('id', assignmentId).single();
      if (assignmentError) throw assignmentError;
      if (!isFeedbackEligibleStatus(assignment.status)) return unfinished();
      if (wantsExplicit) {
        if (!(await mayRerunFor(caller, client, [{ student_id: assignment.student_id, school_id: assignment.school_id }]))) return { forbidden: 'Regrading or regenerating comments requires an authorized administrator.' };
        explicitRerun = true;
      }
      // An ordinary request on a row that already holds a saved result (scores, legacy grade, debrief, nurse
      // feedback or a completed status) has nothing to do, even if learner activity appeared later: skip the model
      // call. (The RPC re-checks under a row lock, so this early exit is only an optimisation.)
      if (!explicitRerun && hasSavedResult(assignment)) {
        return { runId: null, promptVersion: null, kept: true, reason: 'saved_result_kept' };
      }
      // The server owns the "run started" write, after caller authorization and never over a saved result
      // (the commit function re-checks under the row lock). The browser no longer writes pending or failed.
      if (!commentsOnly && !hasSavedResult(assignment)) {
        const started = await commitFeedback(client, assignment.id, 'pending', null, {});
        if (!started.committed) return declinedCommit(started);
      }
      const room = (assignment.room ?? {}) as Record<string, unknown>;
      const { data: canonicalManifest, error: manifestError } = await client.rpc('get_assignment_event_manifest', { p_assignment_id: assignmentId });
      if (manifestError) throw manifestError;
      const { events, scoringBoundary } = verifiedFeedbackTimeline(canonicalManifest, assignment.id);
      const entries = events.map(manifestEventToEvaluationEntry).filter((entry): entry is EvaluationTimelineEntry => Boolean(entry));
      const firstPageEventId = typeof scoringBoundary.first_page_event_id === 'string' ? scoringBoundary.first_page_event_id : null;
      const firstPageEvent = firstPageEventId ? events.find((event) => event.event_id === firstPageEventId) : events.find((event) => event.event_type === 'nurse_message' || event.event_type === 'nurse_chat');
      // Older completed attempts may have a blank assignment anchor even though
      // the manifest contains the verified first nurse page. Use that persisted
      // event as the boundary and save the repaired anchor with the result.
      const scoringStartAt = typeof scoringBoundary.scoring_start_at === 'string'
        ? scoringBoundary.scoring_start_at
        : typeof firstPageEvent?.occurred_at === 'string' ? firstPageEvent.occurred_at : null;
      const start = scoringStartAt ? { scoring_start_at: scoringStartAt } : null;
      const boundarySequence = typeof scoringBoundary.sequence === 'number' ? scoringBoundary.sequence : typeof firstPageEvent?.sequence === 'number' ? firstPageEvent.sequence : null;
      const boundaryId = typeof firstPageEvent?.event_id === 'string' ? firstPageEvent.event_id : firstPageEventId;
      const windowAll = start ? filterTimelineToScoringWindow(entries, start.scoring_start_at, boundaryId, boundarySequence) : { scored: [], uncertain: [] };
      // Nothing dated after the recorded completion time is scoring evidence (mixed attempts keep only their in-window work).
      // An event at exactly the completion time, such as the completion note, is kept. No recorded completion time: no cap.
      const recordedCompletionAt = events.find((event) => event.event_type === 'assignment_completed')?.occurred_at;
      const windowEntries = { scored: cutAtCompletion(windowAll.scored, recordedCompletionAt), uncertain: cutAtCompletion(windowAll.uncertain, recordedCompletionAt) };
      const scoredEntries = resolveOrderAuthorship(windowEntries.scored);
      const missingTimestampEvents = entries.filter((entry) => entry.timestamp == null);
      const uncertainTimestampEvents = [...missingTimestampEvents, ...windowEntries.uncertain];
      const sourceEventIds = scoredEntries.map((entry) => entry.id);
      const key = resolveCaseEvaluationKey(room);
      const leniencyMultiplier = readRoomLeniencyMultiplier(room);
      const provenance = { assignment_id: assignment.id, attempt_id: assignment.id, rubric_version: FEEDBACK_RUBRIC_VERSION, case_key_version: key.version || CASE_KEY_VERSION, assessment_version: ASSESSMENT_VERSION, scoring_start_at: start?.scoring_start_at ?? null, source_event_ids: sourceEventIds };
      if (!start) {
        // Missing baseline evidence cannot support comments or replace a prior review.
        if (commentsOnly || hasSavedResult(assignment)) {
          return { refusalCode: 'missing_nurse_page', refusal: 'No first nurse page was recorded. Existing feedback and grades are unchanged.' };
        }
        const result = { technical_incomplete: true, summary: 'This attempt is technically incomplete because no first nurse page was recorded. No learner score was assigned.', formative_notice: formativeNotice };
        const incompleteOutcome = await commitFeedback(client, assignmentId, 'incomplete',
          { ...provenance, technical_incomplete: true, result },
          { feedback_status: 'completed', feedback_error: null, scoring_start_at: null, rubric_version: FEEDBACK_RUBRIC_VERSION, assessment_case_key_version: key.version || CASE_KEY_VERSION, assessment_version: ASSESSMENT_VERSION, source_event_ids: [], technical_incomplete: true, safety_result: null, feedback_debrief: result, nurse_feedback: result, communication_score: null, mdm_score: null, grade: null, feedback_generated_at: new Date().toISOString() });
        if (!incompleteOutcome.committed) return declinedCommit(incompleteOutcome);
        return { runId: incompleteOutcome.run_id, promptVersion: null, technicalIncomplete: true };
      }
      if (!hasMeaningfulEvidence(sourceEventIds)) throw new Error('Evidence-bearing attempt produced an empty post-page source event manifest');
      // The manifest RPC succeeded, so every source was read. Zero rows here is an
      // available-empty source, which lets a genuine omission be scored.
      const packet = buildEvidencePacket(scoredEntries, {
        manifestAvailable: true,
        progressNotePresent: Boolean(assignment.student_progress_note?.trim()),
        caseKeyGoalCount: key.goals.length,
      });
      const coverage: SourceCoverage = packet.captureStatus.coverage;
      // The first nurse page is written by the simulation. Without a learner message, order,
      // consult, action or note after it there is nothing to score: record that outcome
      // deterministically instead of sending an opener-only packet to the model.
      // Learner credit for a note comes only from assignment provenance (the student_progress_note on the assignment row),
      // never from author text. Every clinical_notes note:* event (staff, Super Admin, seeded, any author) stays context only.
      const trustedLearnerNoteIds = trustedLearnerNoteEventIds(events, assignment.id).filter((id) => scoredEntries.some((entry) => entry.id === id));
      if (!hasLearnerActivity(packet, assignment.student_progress_note, trustedLearnerNoteIds)) {
        // Refusals return without any write so a saved row (scores, status, error) is never touched.
        if (commentsOnly) return { refusal: `${NO_LEARNER_ACTIVITY_SUMMARY} Comments were not generated; the prior saved result was kept.` };
        if (hasSavedScores(assignment)) return { refusalCode: 'saved_scores_no_activity', refusal: 'No learner activity was found in the timeline but saved scores exist; the prior saved result was kept.' };
        const noActivity = { technical_incomplete: true, reason: NO_LEARNER_ACTIVITY_REASON, summary: NO_LEARNER_ACTIVITY_SUMMARY, formative_notice: formativeNotice };
        const noActivityOutcome = await commitFeedback(client, assignmentId, 'incomplete',
          { ...provenance, source_event_ids: [], technical_incomplete: true, result: noActivity },
          { feedback_status: 'completed', feedback_error: null, scoring_start_at: start.scoring_start_at, rubric_version: FEEDBACK_RUBRIC_VERSION, assessment_case_key_version: key.version || CASE_KEY_VERSION, assessment_version: ASSESSMENT_VERSION, source_event_ids: [], technical_incomplete: true, safety_result: null, feedback_debrief: noActivity, nurse_feedback: noActivity, communication_score: null, mdm_score: null, grade: null, feedback_generated_at: new Date().toISOString() });
        if (noActivityOutcome.reason === 'already_recorded') return { ...declinedCommit(noActivityOutcome), noLearnerActivity: true };
        if (!noActivityOutcome.committed) return declinedCommit(noActivityOutcome);
        return { runId: noActivityOutcome.run_id, promptVersion: null, noLearnerActivity: true };
      }
      // Bedside and hint capture covers the whole attempt (activation through completion), so bedside-first
      // events before the first nurse page are still known to the reconciliation check. Scoring stays on the post-page packet.
      const activatedAt = events.find((event) => event.event_type === 'assignment_activated')?.occurred_at;
      const completedAt = events.find((event) => event.event_type === 'assignment_completed')?.occurred_at;
      const attemptEntries = resolveOrderAuthorship(selectAttemptEntries(entries, typeof activatedAt === 'string' ? activatedAt : null, typeof completedAt === 'string' ? completedAt : null));
      const attemptBedsideEventIds = attemptEntries.filter((entry) => entry.kind === 'learner-action' && entry.channel === 'bedside').map((entry) => entry.id);
      const model = PINNED_FEEDBACK_MODEL;
      const inputFingerprint = await computeFeedbackFingerprint({
        attempt_id: assignment.id,
        scoring_start_at: start.scoring_start_at,
        evidence: scoredEntries.map((entry) => ({ id: entry.id, kind: entry.kind, timestamp: entry.timestamp, sequence: entry.sequence ?? null, actor_role: entry.actor_role ?? null, channel: entry.channel ?? null, title: entry.title, body: entry.body ?? null, ordering_ambiguous: entry.ordering_ambiguous ?? false })),
        unordered_event_ids: uncertainTimestampEvents.map((entry) => entry.id),
        coverage: coverage as unknown as Record<string, string>,
        progress_note: assignment.student_progress_note ?? null,
        case_key: key,
        rubric_version: FEEDBACK_RUBRIC_VERSION,
        assessment_version: ASSESSMENT_VERSION,
        model,
        prompt_versions: { evaluation: ALTHEA_SCORING_PROMPT_VERSION, rubric: FEEDBACK_RUBRIC_VERSION, commentary: FEEDBACK_COMMENT_PROMPT_VERSION },
        config: { evidence_packet_version: EVIDENCE_PACKET_VERSION, simulation_prompt_sha256: NURSE_ALTHEA_SIMULATION_PROMPT_SHA256, leniency_multiplier: leniencyMultiplier, communication_max_tokens: COMMUNICATION_EVALUATION_MAX_COMPLETION_TOKENS, mdm_max_tokens: MDM_EVALUATION_MAX_COMPLETION_TOKENS, commentary_max_tokens: COMMENTARY_MAX_COMPLETION_TOKENS },
      });
      if (!request.commentsOnly && !forceRegrade) {
        // Identical frozen inputs reuse the saved score. Commentary is part of the
        // saved result, so a comments-only rerun can still refresh it later.
        const { data: priorRuns, error: priorError } = await client.from('feedback_assessment_runs')
          .select('id, result')
          .eq('input_fingerprint', inputFingerprint)
          .eq('technical_incomplete', false)
          .order('created_at', { ascending: false })
          .limit(5);
        if (priorError) throw priorError;
        const reusable = (priorRuns ?? []).find((run) => {
          const saved = run.result as Record<string, unknown> | null;
          return Boolean(saved?.evaluation && saved?.debrief && saved?.mode !== 'comments_only');
        });
        if (reusable) {
          const saved = reusable.result as { evaluation: ReturnType<typeof canonicalizeEvaluation>; debrief: Record<string, unknown>; comment_prompt_version?: string | null };
          const reuseOutcome = await commitFeedback(client, assignmentId, 'scored', null,
            scoredAssignmentUpdate(saved.evaluation, { ...saved.debrief, reused_from_run_id: reusable.id, input_fingerprint: inputFingerprint }, key, start.scoring_start_at, sourceEventIds),
            explicitRerun);
          if (!reuseOutcome.committed) return declinedCommit(reuseOutcome);
          return { runId: reusable.id, promptVersion: saved.comment_prompt_version ?? null, reused: true };
        }
      }
      const evidenceManifest = scoredEntries.map((entry) => `${entry.id} | ${entry.kind} | ${entry.title}`).join('\n');
      const allowedEventIds = new Set(sourceEventIds);
      const openai = new OpenAI({ apiKey: Deno.env.get('OPENAI_API_KEY') });
      let commentaryDiagnostic = 'unknown';
      const requestCommentary = async (validationNote = ''): Promise<CommentaryResult | null> => {
        try {
          await requireStillEligible();
          const completion = await openai.chat.completions.create({
            model: PINNED_FEEDBACK_MODEL,
            messages: [{ role: 'system', content: 'Return only the requested JSON object. Do not score or revise the evaluation.' }, { role: 'user', content: `${FEEDBACK_COMMENT_PROMPT}\n\nCASE GOALS:\n${key.goals.join('\n') || 'Not recorded.'}\n\nVERIFIED ATTEMPT TIMELINE:\n${renderTimelineEntriesForEvaluation(scoredEntries)}\n\nLEARNER NOTE:\n${assignment.student_progress_note || 'Not observed.'}\n\nVALID EVIDENCE IDS:\n${evidenceManifest}${validationNote}` }],
            response_format: { type: 'json_object' },
            max_completion_tokens: COMMENTARY_MAX_COMPLETION_TOKENS,
          });
          const rawContent = completion.choices[0].message.content ?? '{}';
          const parsed = JSON.parse(rawContent);
          const validated = validateFeedbackComments(parsed, allowedEventIds);
          if (validated) return validated;
          commentaryDiagnostic = 'model response failed contract validation';
          console.error('Commentary response failed validation', { response_preview: rawContent.slice(0, 1200), valid_event_count: allowedEventIds.size });
          await requireStillEligible();
          const repair = await openai.chat.completions.create({
            model: PINNED_FEEDBACK_MODEL,
            messages: [
              { role: 'system', content: 'Repair the candidate into the exact requested JSON contract. Return JSON only. Do not invent evidence IDs or actions.' },
              { role: 'user', content: `${FEEDBACK_COMMENT_PROMPT}\n\nVALID EVIDENCE IDS:\n${evidenceManifest}\n\nCANDIDATE JSON TO REPAIR:\n${rawContent}\n\nREPAIR REQUIREMENTS: strengths and improvements must each contain exactly two objects; every object must contain text and evidence_event_ids; use only the valid IDs above; each text must be one sentence of no more than 25 words.` },
            ],
            response_format: { type: 'json_object' },
            max_completion_tokens: COMMENTARY_MAX_COMPLETION_TOKENS,
          });
          const repairedContent = repair.choices[0].message.content ?? '{}';
          return validateFeedbackComments(JSON.parse(repairedContent), allowedEventIds);
        } catch (error) {
          commentaryDiagnostic = error instanceof Error ? error.message : String(error);
          console.error('Commentary request failed', error instanceof Error ? error.message : String(error));
          return null;
        }
      };
      if (request.commentsOnly) {
        const initialCommentary = await requestCommentary();
        const commentary = initialCommentary?.status === 'generated'
          ? initialCommentary
          : await requestCommentary('\n\nVALIDATION RETRY: Return exactly two strengths and two improvements. Each must be an object with a concise text sentence of no more than 25 words and at least one exact evidence_event_ids value copied from the valid IDs above. Return JSON only.');
        if (!commentary) throw new Error(`Commentary generation failed validation (${commentaryDiagnostic}); prior feedback was preserved`);
        if (commentary.status !== 'generated') throw new Error(`Commentary generation incomplete: ${commentary.explanation}`);
        // Comments-only reruns are checked against the same packet as a full run.
        const commentErrors = reconcileEvidence({ packet, bedsideEventIds: attemptBedsideEventIds, texts: [...commentary.comments.strengths, ...commentary.comments.improvements].map((comment) => comment.text), componentEvidenceIds: [], commentEvidenceIds: [...commentary.comments.strengths, ...commentary.comments.improvements].flatMap((comment) => comment.evidence_event_ids) });
        if (commentErrors.length) throw new Error(`Evidence reconciliation failed; prior feedback was preserved (${commentErrors.join('; ')})`);
        // The comment fields are merged into the CURRENT saved debrief inside the commit (under the row lock),
        // so a result saved while this request was running is never replaced by a stale copy.
        const debriefFields = { strengths: commentary.comments.strengths, improvements: commentary.comments.improvements, comment_generation_status: commentary.status, comment_prompt_version: commentary.prompt_version, comment_evidence_event_ids: [...new Set([...commentary.comments.strengths, ...commentary.comments.improvements].flatMap((comment) => comment.evidence_event_ids))] };
        const commentsOutcome = await commitFeedback(client, assignmentId, 'comments_only',
          { assignment_id: assignment.id, attempt_id: assignment.id, rubric_version: assignment.rubric_version, case_key_version: assignment.assessment_case_key_version ?? key.version ?? CASE_KEY_VERSION, assessment_version: assignment.assessment_version, scoring_start_at: assignment.scoring_start_at, source_event_ids: assignment.source_event_ids ?? sourceEventIds, technical_incomplete: Boolean(assignment.technical_incomplete), result: { mode: 'comments_only', debrief: debriefFields, comment_prompt_version: commentary.prompt_version } },
          { debrief_fields: debriefFields, feedback_generated_at: new Date().toISOString() });
        if (!commentsOutcome.committed) return declinedCommit(commentsOutcome);
        return { runId: commentsOutcome.run_id, promptVersion: commentary.prompt_version };
      }
      const prompt = `SCORING VERSION: ${FEEDBACK_RUBRIC_VERSION} (${ALTHEA_SCORING_PROMPT_VERSION})\n\nFORMATIVE NOTICE: ${formativeNotice}\n\nCASE-SPECIFIC EVALUATION KEY (${key.version}; guide only, not evidence):\n${JSON.stringify(key, null, 2)}\n\nSCORING BOUNDARY: score only learner actions at or after ${start.scoring_start_at}. Baseline chart context and prior/setup events are excluded.\n\nSCORABLE POST-PAGE EVIDENCE IDS:\n${evidenceManifest}\n\nCURRENT ATTEMPT EVIDENCE (${sourceEventIds.length} timestamped events; actor_role/channel are structured fields):\n${renderTimelineEntriesForEvaluation(scoredEntries)}\n\nEVENTS WITH MISSING OR AMBIGUOUS ORDERING (preserve as uncertainty; do not use to infer in-window action, delay, or omission):\n${uncertainTimestampEvents.map((entry) => JSON.stringify({ id: entry.id, occurred_at: entry.timestamp, sequence: entry.sequence ?? null, ordering_ambiguous: true, kind: entry.kind, title: entry.title, actor_role: entry.actor_role, channel: entry.channel, excerpt: entry.body ?? null })).join('\\n') || 'None.'}\n\nSOURCE COVERAGE (explicit; available_empty = the source was read successfully and returned zero rows, which is a complete empty source; unavailable = could not be read, so dependent components must be not scored):\n${JSON.stringify(coverage, null, 2)}\n\nProgress note: ${assignment.student_progress_note || 'Not observed'}`;
      const requestEvaluationSection = async (sectionInstructions: string, maxCompletionTokens: number) => {
        await requireStillEligible();
        const completion = await openai.chat.completions.create({
          model: PINNED_FEEDBACK_MODEL,
          messages: [
            { role: 'system', content: EVALUATION_SYSTEM_PROMPT },
            { role: 'user', content: `${prompt}\n\nOUTPUT FORMAT ONLY: Return one JSON object. Every requested rubric component must be {score: integer|null, feedback: string, evidence_event_ids: string[], not_scored_reason: string|null}. Null requires a concrete reason. Include an explanation and evidence for an actual efficiency/safety deduction; use score 0 only when the respective absence/interference finding is assessable. Do not include rubric components assigned to the other section.\n\n${sectionInstructions}` },
          ],
          response_format: { type: 'json_object' },
          max_completion_tokens: maxCompletionTokens,
        });
        return parseSectionCompletion(completion);
      };
      const requestCommunicationEvaluation = () => requestEvaluationSection(
        'COMMUNICATION SECTION: Return communication_breakdown containing focused_information_gathering (0-2), closed_loop_team_communication (0-3), and efficiency_deduction (-2..0). Apply the Communication anchors from the rubric. Return no scores or fields for Medical Decision-Making.',
        COMMUNICATION_EVALUATION_MAX_COMPLETION_TOKENS,
      );
      const requestMdmEvaluation = () => requestEvaluationSection(
        'MEDICAL DECISION-MAKING SECTION: Return clinical_reasoning_breakdown containing orders_monitoring_quality (0-3), clinical_reasoning_documentation (0-2), and safety_deduction (0/-1/-2), plus safety_result {level: none|concern|critical|not_assessed, action: string|null, rationale: string|null, evidence_event_ids: string[]}. Also return learning_objectives, strengths, improvements, recommendations, and action_review. Apply the Medical Decision-Making anchors from the rubric. Do not return communication scores or components.',
        MDM_EVALUATION_MAX_COMPLETION_TOKENS,
      );
      // A failed section becomes missing evidence for its own components only; the
      // other section's valid scores are kept. If both sections fail, nothing valid
      // exists and the attempt keeps its prior saved result.
      const sectionErrors: Record<string, string> = {};
      const guardSection = (label: string, request: () => Promise<Record<string, unknown>>) => request().catch((error) => {
        sectionErrors[label] = error instanceof Error ? error.message : String(error);
        return {} as Record<string, unknown>;
      });
      const [communicationRaw, mdmRaw, commentary] = await runIndependentFeedbackOperations(
        () => guardSection('communication', requestCommunicationEvaluation),
        () => guardSection('medical_decision_making', requestMdmEvaluation),
        requestCommentary,
      );
      if (sectionErrors.communication && sectionErrors.medical_decision_making) {
        throw new Error(`Evaluation failed for both sections: ${JSON.stringify(sectionErrors)}`);
      }
      const mergedEvaluation = mergeEvaluationSections(communicationRaw, mdmRaw);
      // Room modifier (RoomEditor leniency multiplier) is applied to component scores
      // before totals are recomputed; safety stays unscaled and is reported separately.
      const evaluation = applyLeniencyToEvaluation(canonicalizeEvaluation(mergedEvaluation), leniencyMultiplier);
      const actionReview = sanitizeFeedbackTree(mergedEvaluation.action_review ?? []);
      // Commentary is separate from scoring. A commentary failure keeps the valid
      // grades and records a visible commentary error instead of discarding them.
      // Validation failures collected for this run; any entry keeps the prior saved result.
      const validationErrors: string[] = [];
      const commentaryGenerated = commentary?.status === 'generated';
      const generatedComments: { strengths: AttemptFeedbackComment[]; improvements: AttemptFeedbackComment[] } = commentary?.status === 'generated'
        ? commentary.comments
        : { strengths: [], improvements: [] };
      const commentStatus = commentary?.status ?? 'failed';
      const commentPromptVersion = FEEDBACK_COMMENT_PROMPT_VERSION;
      if (!commentaryGenerated) validationErrors.push(`commentary did not produce exactly two strengths and two improvements (${commentary?.status === 'insufficient_evidence' ? commentary.explanation : commentaryDiagnostic})`);
      const commentError = commentaryGenerated
        ? null
        : commentary?.status === 'insufficient_evidence'
          ? `Commentary insufficient evidence: ${commentary.explanation}`
          : `Commentary generation failed validation (${commentaryDiagnostic}).`;
      const idsForKinds = (kinds: string[], learnerOnly = false) => scoredEntries
        .filter((entry) => kinds.includes(entry.kind))
        .filter((entry) => !learnerOnly || isLearnerAuthoredEvidence(entry))
        .map((entry) => entry.id);
      const learnerCommunicationIds = idsForKinds(['message', 'consultant-message', 'learner-action'], true);
      // Closed-loop candidates come from the same packet the scorer read. Learner nurse-chat
      // requests are closed-loop evidence; the earlier list omitted them, so every request
      // was dropped and the score went out with no linked evidence.
      const learnerClosedLoopIds = packet.closedLoopEventIds.filter((id) => sourceEventIds.includes(id));
      const learnerReasoningIds = idsForKinds(['progress-note', 'message', 'consultant-message', 'order', 'labs', 'vital', 'imaging'], true);
      // Order credit: observed or inferred learner orders only; unknown-author orders are never credited.
      const orderCreditIds = scoredEntries.filter((entry) => entry.kind === 'order' ? (entry.authorship === 'observed' || entry.authorship === 'inferred') : ['labs', 'vital', 'imaging'].includes(entry.kind)).map((entry) => entry.id);
      const evidence = {
        communication: {
          focused: normalizeEvidenceEventIds(evaluation.communication_breakdown.focused_information_gathering.evidence_event_ids, learnerCommunicationIds),
          closedLoop: normalizeEvidenceEventIds(evaluation.communication_breakdown.closed_loop_team_communication.evidence_event_ids, learnerClosedLoopIds),
        },
        mdm: {
          orders: normalizeEvidenceEventIds(evaluation.mdm_breakdown.orders_monitoring_quality.evidence_event_ids, orderCreditIds),
          reasoning: normalizeEvidenceEventIds(evaluation.mdm_breakdown.clinical_reasoning_documentation.evidence_event_ids, learnerReasoningIds),
        },
      };
      if (!evaluation.communication_breakdown.focused_information_gathering.evidence_event_ids.length && evaluation.communication_breakdown.focused_information_gathering.score != null) evidence.communication.focused = learnerCommunicationIds;
      const closedLoopResolution = resolveClosedLoopEvidence({
        requestedIds: evaluation.communication_breakdown.closed_loop_team_communication.evidence_event_ids,
        score: evaluation.communication_breakdown.closed_loop_team_communication.score,
        candidateIds: learnerClosedLoopIds,
        pairs: packet.requestAcknowledgmentPairs,
        sourceEventIds,
      });
      if (closedLoopResolution.error) validationErrors.push(closedLoopResolution.error);
      else evidence.communication.closedLoop = closedLoopResolution.evidenceIds;
      if (!evaluation.mdm_breakdown.orders_monitoring_quality.evidence_event_ids.length && evaluation.mdm_breakdown.orders_monitoring_quality.score != null) evidence.mdm.orders = orderCreditIds;
      if (!evaluation.mdm_breakdown.clinical_reasoning_documentation.evidence_event_ids.length && evaluation.mdm_breakdown.clinical_reasoning_documentation.score != null) evidence.mdm.reasoning = learnerReasoningIds;
      evaluation.communication_breakdown.focused_information_gathering.evidence_event_ids = evidence.communication.focused;
      evaluation.communication_breakdown.closed_loop_team_communication.evidence_event_ids = evidence.communication.closedLoop;
      evaluation.communication_breakdown.efficiency_deduction.evidence_event_ids = normalizeEvidenceEventIds(evaluation.communication_breakdown.efficiency_deduction.evidence_event_ids, sourceEventIds);
      evaluation.mdm_breakdown.orders_monitoring_quality.evidence_event_ids = evidence.mdm.orders;
      evaluation.mdm_breakdown.clinical_reasoning_documentation.evidence_event_ids = evidence.mdm.reasoning;
      evaluation.mdm_breakdown.safety_deduction.evidence_event_ids = normalizeEvidenceEventIds(evaluation.mdm_breakdown.safety_deduction.evidence_event_ids, sourceEventIds);
      evaluation.safety_result.evidence_event_ids = normalizeEvidenceEventIds(evaluation.safety_result.evidence_event_ids, sourceEventIds);
      // Reconciliation gate: scores, explanations, and comments must agree with the packet before anything is saved.
      const reconciliationErrors = reconcileEvidence({
        packet,
        bedsideEventIds: attemptBedsideEventIds,
        texts: [
          evaluation.learning_objectives,
          ...Object.values(evaluation.communication_breakdown).map((component) => component.feedback),
          ...Object.values(evaluation.clinical_reasoning_breakdown).map((component) => component.feedback),
          evaluation.safety_result.rationale ?? '',
          evaluation.safety_result.action ?? '',
          ...generatedComments.strengths.map((comment) => comment.text),
          ...generatedComments.improvements.map((comment) => comment.text),
        ].filter((text): text is string => typeof text === 'string' && text.length > 0),
        componentEvidenceIds: [...Object.values(evaluation.communication_breakdown), ...Object.values(evaluation.clinical_reasoning_breakdown)].flatMap((component) => component.evidence_event_ids),
        commentEvidenceIds: [...generatedComments.strengths, ...generatedComments.improvements].flatMap((comment) => comment.evidence_event_ids),
      });
      const allValidationErrors = [...validationErrors, ...safetyConsistencyErrors(evaluation), ...reconciliationErrors];
      if (allValidationErrors.length) throw new Error(`Evidence reconciliation failed; the prior saved result was kept (${allValidationErrors.join('; ')})`);
      const deterministicEntries = scoredEntries.filter((entry) => (entry.kind === 'order' ? entry.authorship === 'observed' || entry.authorship === 'inferred' : ['labs', 'imaging'].includes(entry.kind)));
      const actionReviewWithKey = {
        expected_pathway: { goals: key.goals, expected_endpoint: key.expected_endpoint, time_sensitive_actions: key.time_sensitive_actions, must: key.must, should: key.should, could: key.could, should_not: key.should_not, must_not: key.must_not, acceptable_alternative_paths: key.acceptable_alternative_paths },
        observed_event_ids: sourceEventIds,
        // Preserve a deterministic, human-readable record of every actual
        // post-page order/result even when the model's narrative omits it.
        items: appendUncitedDeterministicActions(Array.isArray(actionReview) ? actionReview : [], deterministicEntries).slice(0, 20),
      };
      const growthEvidence = scoredEntries
        .filter((entry) => ['learner-action', 'order', 'progress-note'].includes(entry.kind))
        .filter((entry) => /monitor|reassess|vital|perfusion|senior|escalat|document/i.test(`${entry.title} ${entry.body ?? ''}`))
        .slice(0, 4)
        .map((entry) => ({ event_id: entry.id, occurred_at: entry.timestamp, label: `${entry.title}: ${entry.body ?? 'Observed post-page action.'}` }));
      const growthAreas = [{
        title: 'Close the loop after urgent monitoring',
        case_goal: key.goals.find((goal) => /monitor|reassess|escalat/i.test(goal)) ?? key.goals[0] ?? 'Link actions to the case goals and observable reassessment.',
        practice_example: 'After urgent monitoring, state when you will repeat vital signs and reassess perfusion, then document the observed result and communicate whether the plan changed.',
        evidence: growthEvidence,
        scoring_start_at: start.scoring_start_at,
      }];
      const debrief = { leniency_multiplier: leniencyMultiplier, prompt_id: NURSE_ALTHEA_SIMULATION_PROMPT_ID, prompt_sha256: NURSE_ALTHEA_SIMULATION_PROMPT_SHA256, evidence_packet: { version: packet.version, learner_communication_event_ids: packet.learnerCommunicationEventIds, closed_loop_event_ids: packet.closedLoopEventIds, request_acknowledgment_pairs: packet.requestAcknowledgmentPairs, learner_order_event_ids: packet.learnerOrderEventIds, observed_order_event_ids: packet.observedOrderEventIds, inferred_order_event_ids: packet.inferredOrderEventIds, unknown_order_event_ids: packet.unknownOrderEventIds, learner_action_event_ids: packet.learnerActionEventIds, consult_event_ids: packet.consultEventIds, bedside_event_ids: attemptBedsideEventIds, hint_event_ids: packet.hintEventIds, baseline_medications_and_orders: packet.baselineMedicationsAndOrders }, case_goals: key.goals, approach_summary: evaluation.learning_objectives, strengths: generatedComments.strengths, improvements: generatedComments.improvements, recommendations: evaluation.recommendations, growth_areas: growthAreas, action_review: actionReviewWithKey, safety_result: evaluation.safety_result, scoring_start_at: start.scoring_start_at, comment_generation_status: commentStatus, comment_prompt_version: commentPromptVersion, comment_error: commentError, section_errors: sectionErrors, source_coverage: coverage, input_fingerprint: inputFingerprint, evaluation_version: FEEDBACK_RUBRIC_VERSION, assessment_version: ASSESSMENT_VERSION, case_key_version: key.version || CASE_KEY_VERSION };
      // History run + assignment result land in one transaction, and an ordinary request never replaces
      // scores that were saved while the model was running (the row is re-checked under a lock).
      const scoredOutcome = await commitFeedback(client, assignmentId, 'scored',
        { ...provenance, technical_incomplete: false, input_fingerprint: inputFingerprint, result: { evaluation, debrief, comment_prompt_version: commentPromptVersion, comment_generation_status: commentStatus, comment_error: commentError } },
        scoredAssignmentUpdate(evaluation, debrief, key, start.scoring_start_at, sourceEventIds),
        explicitRerun);
      if (!scoredOutcome.committed) return declinedCommit(scoredOutcome);
      return { runId: scoredOutcome.run_id, promptVersion: commentPromptVersion, commentError };
    })();
    const result = await Promise.race([work, timeout(90000)]) as { runId?: string | null; promptVersion?: string | null; refusal?: string; refusalCode?: string; forbidden?: string; kept?: boolean; reason?: string | null };
    if (result.forbidden) return new Response(JSON.stringify({ error: result.forbidden }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    if (result.refusal) return new Response(JSON.stringify({ error: result.refusal, code: result.refusalCode }), { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    return new Response(JSON.stringify({ success: true, assignmentId, ...result }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : (error && typeof error === 'object' && 'message' in error ? String(error.message) : JSON.stringify(error));
    if (assignmentId && !commentsOnly && callerAuthorized) {
      // Guarded: a row that already holds a saved result is never marked failed by a later request.
      try { await commitFeedback(createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''), assignmentId, 'failed', null, { feedback_error: message }); } catch (failureWriteError) { console.error('Could not record failed status', failureWriteError instanceof Error ? failureWriteError.message : String(failureWriteError)); }
    }
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
