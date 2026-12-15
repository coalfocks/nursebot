-- Minimal synthetic schema for the guarded-commit tests. Throwaway Postgres only. Nothing here touches Supabase.
-- The real migration (20261212180000_feedback_guarded_commit.sql) is applied on top, unchanged.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role authenticator noinherit login password 'authpw';
grant anon, service_role to authenticator;

create type feedback_status as enum ('pending', 'processing', 'completed', 'failed');
-- Synthetic people. Fixed ids so tests can name them; tokens are mapped to these by the stub auth endpoint.
create table profiles (id uuid primary key, role text not null, school_id uuid, full_name text, email text);
insert into profiles (id, role, school_id, full_name, email) values
  ('00000000-0000-4000-8000-0000000000b1', 'student',      '00000000-0000-4000-8000-00000000005a', 'Lena Learner', 'lena.learner@example.test'),  -- learner (school A)
  ('00000000-0000-4000-8000-0000000000c1', 'super_admin',  null, 'Sam Super', 'sam.super@example.test'),
  ('00000000-0000-4000-8000-0000000000d1', 'school_admin', '00000000-0000-4000-8000-00000000005a', 'Ada Admin', 'ada.admin@example.test'),  -- admin of school A
  ('00000000-0000-4000-8000-0000000000d2', 'school_admin', '00000000-0000-4000-8000-00000000005b', 'Bo Admin', 'bo.admin@example.test'),  -- admin of school B
  ('00000000-0000-4000-8000-0000000000b2', 'student',      '00000000-0000-4000-8000-00000000005b', 'Otto Other', 'otto.other@example.test');  -- other learner (school B)
create table rooms (id int primary key, room_number text, objective text, case_goals jsonb, expected_diagnosis text, emr_context jsonb);
create table student_room_assignments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid references profiles(id), school_id uuid, room_id int references rooms(id), status text not null default 'completed', is_sandbox boolean default true,
  student_progress_note text,
  feedback_status feedback_status default 'pending', feedback_error text,
  communication_score numeric(3,1), mdm_score numeric(3,1), grade numeric,
  communication_breakdown jsonb, mdm_breakdown jsonb, learning_objectives text,
  nurse_feedback jsonb, feedback_generated_at timestamptz, feedback_debrief jsonb,
  scoring_start_at timestamptz, rubric_version text, case_key_version text, assessment_case_key_version text, assessment_version text,
  source_event_ids jsonb not null default '[]'::jsonb, technical_incomplete boolean not null default false, safety_result jsonb
);
create table feedback_assessment_runs (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references student_room_assignments(id) on delete cascade,
  attempt_id uuid not null, rubric_version text not null, case_key_version text not null, assessment_version text not null,
  scoring_start_at timestamptz, source_event_ids jsonb not null default '[]'::jsonb, technical_incomplete boolean not null default false,
  result jsonb, created_at timestamptz not null default clock_timestamp(), input_fingerprint text
);
-- Stand-in for the manifest RPC: returns the stored synthetic manifest, optionally after a delay
-- (the delay is what lets a test land a competing write while a request is in flight).
create table fixture_manifest (assignment_id uuid primary key, manifest jsonb not null, delay_s numeric not null default 0);
create function get_assignment_event_manifest(p_assignment_id uuid) returns jsonb language plpgsql as $$
declare f fixture_manifest;
begin
  select * into f from fixture_manifest where assignment_id = p_assignment_id;
  if f.delay_s > 0 then perform pg_sleep(f.delay_s); end if;
  return f.manifest;
end $$;
grant usage on schema public to anon, service_role;
grant all on all tables in schema public to service_role;
grant execute on all functions in schema public to service_role;
insert into rooms values (80, '210', 'Recognize and treat hypoglycemia', '["Recognize hypoglycemia","Treat and recheck glucose"]', 'Hypoglycemia', null);
