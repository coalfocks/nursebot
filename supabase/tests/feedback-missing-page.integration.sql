-- Run with psql -X -f in an empty, disposable test database with the standard Supabase roles.
\set ON_ERROR_STOP on
begin;

create type public.feedback_status as enum ('pending', 'processing', 'completed', 'failed');
create table public.student_room_assignments (
  id uuid primary key, status text, feedback_status public.feedback_status, feedback_error text,
  communication_score numeric, mdm_score numeric, grade numeric, communication_breakdown jsonb, mdm_breakdown jsonb,
  learning_objectives text, nurse_feedback jsonb, feedback_generated_at timestamptz, scoring_start_at timestamptz,
  rubric_version text, assessment_case_key_version text, assessment_version text, source_event_ids jsonb,
  technical_incomplete boolean, safety_result jsonb, feedback_debrief jsonb, case_key_version text
);
create table public.feedback_assessment_runs (
  id uuid primary key default gen_random_uuid(), assignment_id uuid references public.student_room_assignments(id),
  attempt_id uuid, rubric_version text, case_key_version text, assessment_version text, scoring_start_at timestamptz,
  source_event_ids jsonb, technical_incomplete boolean, input_fingerprint text, result jsonb, created_at timestamptz default now()
);

\ir ../migrations/20261212180000_feedback_guarded_commit.sql

do $$
declare
  target uuid := gen_random_uuid();
  action text;
  initial jsonb;
  response jsonb;
  result_patch jsonb := '{"technical_incomplete":true,"communication_score":null,"mdm_score":null,
    "grade":null,"feedback_status":"completed","feedback_debrief":{"summary":"Missing page"}}';
  signature text := 'public.commit_feedback_result(uuid,text,jsonb,jsonb,boolean)';
begin
  if has_function_privilege('authenticated', signature, 'execute')
    or has_function_privilege('anon', signature, 'execute')
    or not has_function_privilege('service_role', signature, 'execute') then
    raise exception 'Unexpected feedback commit access';
  end if;

  insert into public.student_room_assignments (id, status, feedback_status, case_key_version)
    values (target, 'completed', 'failed', 'frozen-mar');

  -- Simulate a grade that arrived after the caller read the row.
  update public.student_room_assignments set grade = 0 where id = target;
  select to_jsonb(a) into initial from public.student_room_assignments a where id = target;
  response := public.commit_feedback_result(target, 'incomplete', '{}', result_patch, true);
  if response->>'reason' is distinct from 'saved_result_kept'
    or initial is distinct from (select to_jsonb(a) from public.student_room_assignments a where id = target)
    or exists (select 1 from public.feedback_assessment_runs where assignment_id = target) then
    raise exception 'Incomplete rerun replaced an existing grade or wrote history';
  end if;

  -- SQL NULL is not affirmative consent to replace an existing score.
  response := public.commit_feedback_result(target, 'scored', '{}', '{"grade":null,"communication_score":3}', null);
  if response->>'reason' is distinct from 'saved_result_kept'
    or initial is distinct from (select to_jsonb(a) from public.student_room_assignments a where id = target)
    or exists (select 1 from public.feedback_assessment_runs where assignment_id = target) then
    raise exception 'An ordinary scored write replaced a grade without affirmative overwrite';
  end if;

  begin
    perform public.commit_feedback_result(target, null, '{}', result_patch, false);
    raise exception 'A missing mode was accepted';
  exception when raise_exception then
    if sqlerrm not like 'commit_feedback_result: unknown mode%' then raise; end if;
  end;

  -- An older no-score outcome may have no debrief JSON and a stale status.
  target := gen_random_uuid();
  insert into public.student_room_assignments (id, status, feedback_status, technical_incomplete, case_key_version)
    values (target, 'completed', 'failed', true, 'frozen-mar');
  select to_jsonb(a) into initial from public.student_room_assignments a where id = target;
  foreach action in array array['pending','failed','incomplete','scored'] loop
    response := public.commit_feedback_result(target, action, '{}', result_patch, false);
    if response->>'reason' is distinct from 'saved_result_kept'
      or initial is distinct from (select to_jsonb(a) from public.student_room_assignments a where id = target)
      or exists (select 1 from public.feedback_assessment_runs where assignment_id = target) then
      raise exception 'An ordinary % write changed an existing incomplete result', action;
    end if;
  end loop;

  -- A verified first review must remain possible.
  target := gen_random_uuid();
  insert into public.student_room_assignments (id, status, feedback_status, case_key_version)
    values (target, 'completed', 'pending', 'frozen-mar');
  response := public.commit_feedback_result(target, 'incomplete', '{"technical_incomplete":true}', result_patch, false);
  if response->>'committed' is distinct from 'true'
    or not exists (select 1 from public.student_room_assignments where id = target and technical_incomplete
      and feedback_status = 'completed' and grade is null and case_key_version = 'frozen-mar')
    or (select count(*) from public.feedback_assessment_runs where assignment_id = target) <> 1 then
    raise exception 'First unscored result was not preserved';
  end if;
end $$;

rollback;
