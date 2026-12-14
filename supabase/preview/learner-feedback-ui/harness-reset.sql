-- ISOLATED PREVIEW ONLY (synthetic). Harness reset + receipt for the learner feedback UI preview (p83ui-db). Never run this
-- against a shared database. Apply after schema-ext.sql + seed.sql, then `notify pgrst, 'reload schema'`.
\set ON_ERROR_STOP on

-- Read-only state of one scenario straight from the database: the real history-run count and whether the assignment row
-- still equals the scenario's `initial` state (each key compared after casting through the row type, so formats agree).
create or replace function public.preview_ui_scenario_receipt(p_assignment_id uuid) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'assignment_id', s.assignment_id,
    'runs', (select count(*) from public.feedback_assessment_runs f where f.assignment_id = s.assignment_id),
    'row_matches_initial', (
      select coalesce(bool_and((to_jsonb(a) -> k) is not distinct from (to_jsonb(r) -> k)), false)
      from jsonb_object_keys(s.initial) k,
           lateral jsonb_populate_record(null::public.student_room_assignments, s.initial) r),
    'updated_at', a.updated_at,
    'feedback_status', a.feedback_status,
    'chaos', s.chaos)
  from public.preview_ui_scenarios s join public.student_room_assignments a on a.id = s.assignment_id
  where s.assignment_id = p_assignment_id
$$;

-- Every scenario with its live state and real run count, in one snapshot (the harness page lists this).
create or replace function public.preview_ui_scenario_list() returns jsonb
language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'assignment_id', s.assignment_id, 'position', s.position, 'label', s.label, 'description', s.description, 'default_fault', s.chaos,
    'feedback_status', a.feedback_status, 'feedback_error', a.feedback_error, 'communication_score', a.communication_score,
    'mdm_score', a.mdm_score, 'technical_incomplete', a.technical_incomplete, 'updated_at', a.updated_at,
    'runs', (select count(*) from public.feedback_assessment_runs f where f.assignment_id = s.assignment_id)) order by s.position), '[]'::jsonb)
  from public.preview_ui_scenarios s join public.student_room_assignments a on a.id = s.assignment_id
$$;

-- Reset ONE scenario, all or nothing. A PostgREST RPC call is a single transaction, so if either write fails (or the
-- in-transaction check below fails) everything rolls back and the fixture is left exactly as it was.
create or replace function public.preview_ui_reset_scenario(p_assignment_id uuid) returns jsonb
language plpgsql volatile set search_path = public as $$
declare
  sc public.preview_ui_scenarios;
  deleted int;
  updated int;
  receipt jsonb;
begin
  select * into sc from public.preview_ui_scenarios where assignment_id = p_assignment_id;
  if not found then raise exception 'unknown scenario %', p_assignment_id using errcode = 'P0002'; end if;
  perform 1 from public.student_room_assignments where id = p_assignment_id for update;

  delete from public.feedback_assessment_runs where assignment_id = p_assignment_id;
  get diagnostics deleted = row_count;

  update public.student_room_assignments a set
    feedback_status = r.feedback_status, feedback_error = r.feedback_error, communication_score = r.communication_score,
    mdm_score = r.mdm_score, communication_breakdown = r.communication_breakdown, mdm_breakdown = r.mdm_breakdown,
    learning_objectives = r.learning_objectives, nurse_feedback = r.nurse_feedback, feedback_generated_at = r.feedback_generated_at,
    scoring_start_at = r.scoring_start_at, rubric_version = r.rubric_version, assessment_case_key_version = r.assessment_case_key_version,
    assessment_version = r.assessment_version, source_event_ids = r.source_event_ids, technical_incomplete = r.technical_incomplete,
    safety_result = r.safety_result, feedback_debrief = r.feedback_debrief, updated_at = clock_timestamp()
  from jsonb_populate_record(null::public.student_room_assignments, sc.initial) r
  where a.id = p_assignment_id;
  get diagnostics updated = row_count;
  if updated <> 1 then raise exception 'reset updated % assignment rows, expected 1', updated using errcode = 'P0001'; end if;

  receipt := public.preview_ui_scenario_receipt(p_assignment_id);
  if (receipt ->> 'runs')::int <> 0 or not (receipt ->> 'row_matches_initial')::boolean then
    raise exception 'reset did not reach the initial state: %', receipt using errcode = 'P0001';
  end if;
  return receipt || jsonb_build_object('runs_deleted', deleted);
end $$;

revoke all on function public.preview_ui_scenario_receipt(uuid) from public, anon, authenticated;
revoke all on function public.preview_ui_scenario_list() from public, anon, authenticated;
revoke all on function public.preview_ui_reset_scenario(uuid) from public, anon, authenticated;
grant execute on function public.preview_ui_scenario_receipt(uuid) to service_role;
grant execute on function public.preview_ui_scenario_list() to service_role;
grant execute on function public.preview_ui_reset_scenario(uuid) to service_role;
