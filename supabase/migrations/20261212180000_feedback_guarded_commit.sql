-- Guarded, atomic commit for generate-feedback.
--
-- Before: generate-feedback inserted a feedback_assessment_runs row and then updated
-- student_room_assignments as two separate statements, each decided from a read taken
-- before a ~90 s model call. Two overlapping requests, or a retry racing an earlier one,
-- could therefore (a) overwrite a saved 3/5 + 2/5 with a fresh 4/5 + 3/5, (b) null both
-- scores from an "opener only" read that was already stale, (c) mark a saved review
-- failed, or (d) leave a history row without the matching assignment result.
--
-- After: every ordinary write goes through this function. It locks the assignment row,
-- re-checks the CURRENT row, and writes the run (history) and the assignment result in one
-- transaction, so either both land or neither does.
--
-- Protection rules (current row, read under the lock):
--   saved scores  = communication_score, mdm_score or the legacy grade is not null (grade 0 counts)
--   saved result  = saved scores, a technical incomplete flag, feedback_status = 'completed', or a saved feedback_debrief or nurse_feedback
--   An ORDINARY write (p_overwrite = false) never replaces or downgrades a saved result, so the first saved
--   result is kept even when learner activity shows up later:
--     scored        refused when a saved result exists.
--     incomplete    (no-learner-activity / no first page) refused when a saved result exists; an identical
--                   no-learner-activity record is reported as already recorded instead of written twice.
--     failed        refused when a saved result exists.
--     pending       (the server marking a run as started, after caller authorization) refused when a saved result exists.
--   An EXPLICIT write (p_overwrite = true) is only ever requested by generate-feedback after it has verified an
--   admin caller (or the service role) server-side. Only a scored rerun may replace a saved result.
--   Incomplete writes must preserve saved results even if an older caller requests an overwrite.
--   comments_only merges the new comment fields into the CURRENT debrief (never a stale copy); generate-feedback
--   only reaches it for a verified admin.
-- Callers get {committed, reason, run_id}; "committed = false" never means an error.
--
-- Service role only. Learners and the browser never call this.

create or replace function public.commit_feedback_result(
  p_assignment_id uuid,
  p_mode text,
  p_run jsonb,
  p_patch jsonb,
  p_overwrite boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  cur public.student_room_assignments%rowtype;
  v_run_id uuid;
  v_has_scores boolean;
  v_has_saved boolean;
  v_reason text;
  v_debrief jsonb;
begin
  if p_mode is null or p_mode not in ('scored', 'incomplete', 'comments_only', 'failed', 'pending') then
    raise exception 'commit_feedback_result: unknown mode %', p_mode;
  end if;

  select * into cur from public.student_room_assignments where id = p_assignment_id for update;
  if not found then
    raise exception 'commit_feedback_result: assignment % not found', p_assignment_id;
  end if;

  -- A request may have started before an assignment was reopened. Check the
  -- locked version before any progress, failure, history, or result write.
  if cur.status is distinct from 'completed' then
    return jsonb_build_object('committed', false, 'reason', 'not_completed', 'run_id', null);
  end if;

  v_has_scores := cur.communication_score is not null or cur.mdm_score is not null or cur.grade is not null;
  v_has_saved := v_has_scores
    or cur.technical_incomplete is true
    or cur.feedback_status = 'completed'
    or coalesce(jsonb_typeof(cur.feedback_debrief), 'null') <> 'null'
    or coalesce(jsonb_typeof(cur.nurse_feedback), 'null') <> 'null';

  -- The server, not the browser, marks a run as started. Never over a saved result.
  if p_mode = 'pending' then
    if v_has_saved then
      return jsonb_build_object('committed', false, 'reason', 'saved_result_kept', 'run_id', null);
    end if;
    update public.student_room_assignments set feedback_status = 'pending', feedback_error = null where id = p_assignment_id;
    return jsonb_build_object('committed', true, 'reason', null, 'run_id', null);
  end if;

  if p_mode = 'failed' then
    if v_has_saved then
      return jsonb_build_object('committed', false, 'reason', 'saved_result_kept', 'run_id', null);
    end if;
    update public.student_room_assignments
       set feedback_status = 'failed', feedback_error = p_patch->>'feedback_error'
     where id = p_assignment_id;
    return jsonb_build_object('committed', true, 'reason', null, 'run_id', null);
  end if;

  if p_mode = 'scored' and v_has_saved and p_overwrite is not true then
    return jsonb_build_object('committed', false, 'reason', 'saved_result_kept', 'run_id', null);
  end if;

  if p_mode = 'incomplete' then
    v_reason := p_patch->'feedback_debrief'->>'reason';
    if not v_has_scores and v_reason is not null and cur.feedback_status = 'completed'
       and cur.technical_incomplete and cur.feedback_debrief->>'reason' = v_reason then
      select id into v_run_id from public.feedback_assessment_runs
       where assignment_id = p_assignment_id order by created_at desc limit 1;
      return jsonb_build_object('committed', false, 'reason', 'already_recorded', 'run_id', v_run_id);
    end if;
    if v_has_saved then
      return jsonb_build_object('committed', false, 'reason', 'saved_result_kept', 'run_id', null);
    end if;
  end if;

  -- History row (optional: saved-score reuse points at an existing run instead).
  if p_run is not null then
    insert into public.feedback_assessment_runs
      (assignment_id, attempt_id, rubric_version, case_key_version, assessment_version,
       scoring_start_at, source_event_ids, technical_incomplete, input_fingerprint, result)
    values
      (p_assignment_id,
       coalesce((p_run->>'attempt_id')::uuid, p_assignment_id),
       p_run->>'rubric_version', p_run->>'case_key_version', p_run->>'assessment_version',
       (p_run->>'scoring_start_at')::timestamptz,
       coalesce(p_run->'source_event_ids', '[]'::jsonb),
       coalesce((p_run->>'technical_incomplete')::boolean, false),
       p_run->>'input_fingerprint',
       nullif(p_run->'result', 'null'::jsonb))
    returning id into v_run_id;
  end if;

  if p_mode = 'comments_only' then
    v_debrief := coalesce(case when jsonb_typeof(cur.feedback_debrief) = 'object' then cur.feedback_debrief end, '{}'::jsonb)
                 || coalesce(p_patch->'debrief_fields', '{}'::jsonb);
    update public.student_room_assignments
       set feedback_status = 'completed', feedback_error = null,
           feedback_generated_at = (p_patch->>'feedback_generated_at')::timestamptz,
           feedback_debrief = v_debrief
     where id = p_assignment_id;
    -- Keep the history row identical to what was saved.
    if v_run_id is not null then
      update public.feedback_assessment_runs
         set result = jsonb_set(coalesce(result, '{}'::jsonb), '{debrief}', v_debrief)
       where id = v_run_id;
    end if;
    return jsonb_build_object('committed', true, 'reason', null, 'run_id', v_run_id);
  end if;

  update public.student_room_assignments set
    feedback_status        = coalesce((p_patch->>'feedback_status')::feedback_status, feedback_status),
    feedback_error         = case when p_patch ? 'feedback_error' then p_patch->>'feedback_error' else feedback_error end,
    communication_score    = case when p_patch ? 'communication_score' then (p_patch->>'communication_score')::numeric else communication_score end,
    mdm_score              = case when p_patch ? 'mdm_score' then (p_patch->>'mdm_score')::numeric else mdm_score end,
    communication_breakdown = case when p_patch ? 'communication_breakdown' then nullif(p_patch->'communication_breakdown', 'null'::jsonb) else communication_breakdown end,
    mdm_breakdown          = case when p_patch ? 'mdm_breakdown' then nullif(p_patch->'mdm_breakdown', 'null'::jsonb) else mdm_breakdown end,
    learning_objectives    = case when p_patch ? 'learning_objectives' then p_patch->>'learning_objectives' else learning_objectives end,
    grade                  = case when p_patch ? 'grade' then null else grade end,
    nurse_feedback         = case when p_patch ? 'nurse_feedback' then nullif(p_patch->'nurse_feedback', 'null'::jsonb) else nurse_feedback end,
    feedback_generated_at  = case when p_patch ? 'feedback_generated_at' then (p_patch->>'feedback_generated_at')::timestamptz else feedback_generated_at end,
    scoring_start_at       = case when p_patch ? 'scoring_start_at' then (p_patch->>'scoring_start_at')::timestamptz else scoring_start_at end,
    rubric_version         = case when p_patch ? 'rubric_version' then p_patch->>'rubric_version' else rubric_version end,
    assessment_case_key_version = case when p_patch ? 'assessment_case_key_version' then p_patch->>'assessment_case_key_version' else assessment_case_key_version end,
    assessment_version     = case when p_patch ? 'assessment_version' then p_patch->>'assessment_version' else assessment_version end,
    source_event_ids       = case when p_patch ? 'source_event_ids' then coalesce(p_patch->'source_event_ids', '[]'::jsonb) else source_event_ids end,
    technical_incomplete   = case when p_patch ? 'technical_incomplete' then (p_patch->>'technical_incomplete')::boolean else technical_incomplete end,
    safety_result          = case when p_patch ? 'safety_result' then nullif(p_patch->'safety_result', 'null'::jsonb) else safety_result end,
    feedback_debrief       = case when p_patch ? 'feedback_debrief' then nullif(p_patch->'feedback_debrief', 'null'::jsonb) else feedback_debrief end
  where id = p_assignment_id;

  return jsonb_build_object('committed', true, 'reason', null, 'run_id', v_run_id);
end;
$$;

revoke all on function public.commit_feedback_result(uuid, text, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.commit_feedback_result(uuid, text, jsonb, jsonb, boolean) to service_role;
