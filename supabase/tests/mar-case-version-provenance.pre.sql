-- Step 1 (scratch DB only): fixtures + the production columns/triggers the
-- feedback path touches, a synthetic ED 22 (room 47) with two Test Room
-- attempts, then the OLD generate-feedback write that clobbers
-- case_key_version. Reproduces MANUAL_MAR_*_SCOPE_MISMATCH BEFORE the migration.
\set ON_ERROR_STOP on
create schema mcv_test;
grant usage on schema mcv_test to anon, authenticated;
create function mcv_test.act_as(sub uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(sub::text, ''), false);
$$;
create function mcv_test.err_of(stmt text) returns text language plpgsql as $$
begin execute stmt; return 'ok';
exception when others then return sqlerrm; end $$;
create function mcv_test.expect_err(stmt text, fragment text) returns void language plpgsql as $$
declare got text := mcv_test.err_of(stmt);
begin if position(fragment in got) = 0 then raise exception 'expected [%] from [%], got [%]', fragment, stmt, got; end if; end $$;
-- events count the learner sees for an assignment through the real reader
create function mcv_test.mar_events(p_learner uuid, p_room integer, p_patient uuid, p_assignment uuid, p_cv text) returns integer language plpgsql as $$
declare r jsonb;
begin
  perform mcv_test.act_as(p_learner);
  r := public.get_manual_mar_packet(p_patient, p_room, p_assignment, p_cv);
  return jsonb_array_length(r->'events');
end $$;
-- everything about assignment rows except case_key_version (grade, feedback, provenance, timestamps...)
create function mcv_test.row_digest(p_ids uuid[]) returns text language sql as $$
  select md5(coalesce(string_agg((to_jsonb(a) - 'case_key_version')::text, '|' order by a.id), '')) from public.student_room_assignments a where a.id = any(p_ids)
$$;
-- every existing column of every assignment row (all rows), ignoring only the column the migration adds
create function mcv_test.legacy_digest() returns text language sql as $$
  select md5(coalesce(string_agg((to_jsonb(a) - 'assessment_case_key_version')::text, '|' order by a.id), '')) from public.student_room_assignments a
$$;
create function mcv_test.snap_digest() returns text language sql as $$
  select md5(coalesce(string_agg(to_jsonb(s)::text, '|' order by s.id), '')) from public.manual_mar_assignment_snapshots s
$$;
grant execute on all functions in schema mcv_test to anon, authenticated;

-- production columns/triggers used by feedback (fixture assignments table is narrower)
alter table public.student_room_assignments
  add column feedback_status text default 'pending', add column feedback_error text, add column nurse_feedback jsonb,
  add column feedback_debrief jsonb, add column communication_score numeric, add column mdm_score numeric,
  add column rubric_version text, add column assessment_version text, add column source_event_ids text[],
  add column scoring_start_at timestamptz, add column feedback_generated_at timestamptz;
alter table public.student_room_assignments add column completion_token_matched boolean default false;
-- production trigger functions that run on every UPDATE of an assignment (verbatim)
create function public.trigger_feedback_generation() returns trigger language plpgsql as $$
BEGIN
    IF NEW.status = 'completed' AND NEW.completion_token_matched = true AND
       (OLD.status != 'completed' OR OLD.completion_token_matched = false) THEN
        NEW.feedback_status := 'pending';
    END IF;
    RETURN NEW;
END;
$$;
create trigger trigger_feedback_generation_trigger before update on public.student_room_assignments
  for each row execute function public.trigger_feedback_generation();
create function public.update_updated_at_column() returns trigger language plpgsql as $$
begin NEW.updated_at = now(); return NEW; end $$;
create trigger update_assignments_updated_at before update on public.student_room_assignments
  for each row execute function public.update_updated_at_column();

insert into public.schools(id, name) values
  ('14122901-c0f8-4b4e-adc7-6d385f3bba76', 'ATSU-SOMA'), ('22222222-2222-2222-2222-222222222222', 'Other School')
on conflict (id) do nothing;
insert into public.profiles(id, role, school_id, learner_program) values
  ('00000000-0000-0000-0000-0000000000a1', 'super_admin', '14122901-c0f8-4b4e-adc7-6d385f3bba76', null),
  ('00000000-0000-0000-0000-0000000000c1', 'test_user',   '14122901-c0f8-4b4e-adc7-6d385f3bba76', 'medical'),
  ('00000000-0000-0000-0000-0000000000c2', 'test_user',   '22222222-2222-2222-2222-222222222222', 'medical'),
  ('00000000-0000-0000-0000-0000000000b1', 'student',     '14122901-c0f8-4b4e-adc7-6d385f3bba76', 'medical');
insert into public.patients(id) values ('f7b31cae-1df7-4fa0-9afb-404024575f38'), ('f7b31cae-1df7-4fa0-9afb-404024575f48');
insert into public.rooms(id, room_number, is_active, school_id, available_school_ids, learner_program, patient_id) values
  (47, 'ED 22', true, '14122901-c0f8-4b4e-adc7-6d385f3bba76', array[]::uuid[], 'medical', 'f7b31cae-1df7-4fa0-9afb-404024575f38'),
  (48, 'ED 23', true, '14122901-c0f8-4b4e-adc7-6d385f3bba76', array[]::uuid[], 'medical', 'f7b31cae-1df7-4fa0-9afb-404024575f48');
insert into public.manual_mar_packets(patient_id, room_id, case_version, revision, events, created_by) values
  ('f7b31cae-1df7-4fa0-9afb-404024575f38', 47, 'room-47-mar-v1', 2,
   '[{"id":"e1"},{"id":"e2"},{"id":"e3"},{"id":"e4"}]', '00000000-0000-0000-0000-0000000000a1'),
  ('f7b31cae-1df7-4fa0-9afb-404024575f48', 48, 'room-48-mar-v1', 1,
   '[{"id":"f1"},{"id":"f2"}]', '00000000-0000-0000-0000-0000000000a1');

-- A = ED 22 old attempt (target), B = ED 22 newer ungraded attempt, C = other room graded,
-- D = other room never graded (control), E = other school's test user, graded (not in default scope),
-- F = non-MAR legacy student attempt with a grading key and no snapshot.
insert into public.student_room_assignments(id, student_id, room_id, assigned_by, status, school_id, is_sandbox, case_key_version, completed_at, created_at) values
  ('17ed4e47-5a8e-40f3-870a-aa9e84ee7003','00000000-0000-0000-0000-0000000000c1',47,'00000000-0000-0000-0000-0000000000c1','completed','14122901-c0f8-4b4e-adc7-6d385f3bba76',true,'room-47-mar-v1','2026-11-28 03:57:55+00','2026-11-28 03:54:36+00'),
  ('cef4b745-02cd-468a-90f7-600de3dd072e','00000000-0000-0000-0000-0000000000c1',47,'00000000-0000-0000-0000-0000000000c1','completed','14122901-c0f8-4b4e-adc7-6d385f3bba76',true,'room-47-mar-v1','2026-12-08 18:21:03+00','2026-12-08 17:20:37+00'),
  ('c0000000-0000-0000-0000-00000000000c','00000000-0000-0000-0000-0000000000c1',48,'00000000-0000-0000-0000-0000000000c1','completed','14122901-c0f8-4b4e-adc7-6d385f3bba76',true,'room-48-mar-v1','2026-11-20 10:00:00+00','2026-11-20 09:00:00+00'),
  ('d0000000-0000-0000-0000-00000000000d','00000000-0000-0000-0000-0000000000c1',48,'00000000-0000-0000-0000-0000000000c1','in_progress','14122901-c0f8-4b4e-adc7-6d385f3bba76',true,'room-48-mar-v1',null,'2026-12-01 09:00:00+00'),
  ('e0000000-0000-0000-0000-00000000000e','00000000-0000-0000-0000-0000000000c2',47,'00000000-0000-0000-0000-0000000000c2','completed','22222222-2222-2222-2222-222222222222',true,'room-47-mar-v1','2026-11-21 10:00:00+00','2026-11-21 09:00:00+00'),
  ('f0000000-0000-0000-0000-00000000000f','00000000-0000-0000-0000-0000000000b1',48,'00000000-0000-0000-0000-0000000000a1','completed','14122901-c0f8-4b4e-adc7-6d385f3bba76',false,'case-key-v2','2026-02-01 10:00:00+00','2026-02-01 09:00:00+00');
select count(*) = 5 as snapshots_made from public.manual_mar_assignment_snapshots \gset
\if :snapshots_made
\else
  \echo 'FAIL: expected 5 snapshots'
  \quit 1
\endif

-- The OLD generate-feedback write (current production behavior).
create function mcv_test.old_generate_feedback(p_id uuid) returns void language sql as $$
  update public.student_room_assignments set feedback_status = 'completed', feedback_error = null,
    communication_score = 3, mdm_score = 4, grade = 82, nurse_feedback = '{"summary":"kept"}', feedback_debrief = '{"strengths":["x"]}',
    rubric_version = 'feedback-v6-althea-2026-11-13', case_key_version = 'case-key-v2', assessment_version = 'assessment-v5-althea-2026-11-13',
    source_event_ids = array['ev1','ev2'], scoring_start_at = '2026-11-28 03:54:40+00', feedback_generated_at = '2026-11-28 03:58:23+00'
  where id = p_id
$$;
select mcv_test.old_generate_feedback(id) from unnest(array['17ed4e47-5a8e-40f3-870a-aa9e84ee7003','c0000000-0000-0000-0000-00000000000c','e0000000-0000-0000-0000-00000000000e']::uuid[]) id;
-- legacy non-MAR row already carries its grading key and assessment_version
update public.student_room_assignments set assessment_version = 'assessment-v2-2026-10-15' where id = 'f0000000-0000-0000-0000-00000000000f';

-- Reproduce: the learner cannot read the ED 22 old attempt with either version string.
select mcv_test.expect_err($$select mcv_test.mar_events('00000000-0000-0000-0000-0000000000c1',47,'f7b31cae-1df7-4fa0-9afb-404024575f38','17ed4e47-5a8e-40f3-870a-aa9e84ee7003','case-key-v2')$$, 'MANUAL_MAR_SNAPSHOT_SCOPE_MISMATCH');
select mcv_test.expect_err($$select mcv_test.mar_events('00000000-0000-0000-0000-0000000000c1',47,'f7b31cae-1df7-4fa0-9afb-404024575f38','17ed4e47-5a8e-40f3-870a-aa9e84ee7003','room-47-mar-v1')$$, 'MANUAL_MAR_ASSIGNMENT_SCOPE_MISMATCH');
do $$ begin
  if mcv_test.mar_events('00000000-0000-0000-0000-0000000000c1',47,'f7b31cae-1df7-4fa0-9afb-404024575f38','cef4b745-02cd-468a-90f7-600de3dd072e','room-47-mar-v1') <> 4 then raise exception 'newer attempt should read 4 events'; end if;
end $$;
select mcv_test.act_as(null);
