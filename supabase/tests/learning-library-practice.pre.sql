-- Step 1 of the Learning Library practice suite: runs on the fixture BEFORE the
-- migration. Seeds data, records a digest of every pre-existing function,
-- policy and trigger so the main suite can prove they are unchanged, and
-- exercises the Test Room path once as a baseline.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/fixtures/learning-library-practice-schema.sql
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/learning-library-practice.pre.sql
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/20261209200000_learning_library_student_practice.sql
--   psql -v ON_ERROR_STOP=1 -f supabase/scripts/20261209_enable_learning_library_practice_rooms.sql   (twice: idempotent)
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/learning-library-practice.integration.sql
\set ON_ERROR_STOP on

create schema llp_test;
grant usage on schema llp_test to anon, authenticated;

create function llp_test.sqlstate_of(stmt text) returns text language plpgsql as $$
declare code text; msg text;
begin
  execute stmt;
  return '00000';
exception when others then
  get stacked diagnostics code = returned_sqlstate, msg = message_text;
  return code || ':' || msg;
end $$;
create function llp_test.act_as(sub uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(sub::text, ''), false);
$$;
grant execute on all functions in schema llp_test to anon, authenticated;

-- Digest of pre-existing objects (functions, policies, triggers).
create function llp_test.existing_digest() returns text language sql as $$
  select md5(string_agg(x, E'\n' order by x)) from (
    select 'fn ' || p.oid::regprocedure::text || ' ' || pg_get_functiondef(p.oid)
         || ' acl=' || coalesce(p.proacl::text, '') from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname not like 'learning_library_practice%'
       and p.proname not in ('list_learning_library_practice', 'start_learning_library_practice')
    union all
    select 'pol ' || tablename || '.' || policyname || ' ' || cmd || ' ' || roles::text || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '')
      from pg_policies where schemaname = 'public'
       and policyname <> 'published course videos readable by students'
       and tablename not like 'learning_library_practice%'
    union all
    select 'trg ' || pg_get_triggerdef(t.oid) from pg_trigger t
     join pg_class c on c.oid = t.tgrelid
     where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
       and c.relname not like 'learning_library_practice%'
    union all
    select 'acl ' || c.relname || ' ' || coalesce(c.relacl::text, '') from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
       and c.relname not like 'learning_library_practice%'
  ) s(x)
$$;
create table llp_test.before as select llp_test.existing_digest() as digest;

-- Schools.
--   S1  11111111-...  learner school
--   S2  22222222-...  other school
--   CR  05e89b88-...  Creighton (owner of rooms 201-207, shared to every school via '{}')
insert into public.profiles(id, role, school_id, learner_program) values
  ('00000000-0000-0000-0000-00000000000a', 'student',      '11111111-1111-1111-1111-111111111111', 'medical'),  -- A
  ('00000000-0000-0000-0000-00000000000b', 'student',      '11111111-1111-1111-1111-111111111111', 'medical'),  -- B
  ('00000000-0000-0000-0000-00000000000d', 'student',      '22222222-2222-2222-2222-222222222222', 'medical'),  -- D (school S2)
  ('00000000-0000-0000-0000-00000000000e', 'student',      '11111111-1111-1111-1111-111111111111', 'medical'),  -- E (onboarding incomplete)
  ('00000000-0000-0000-0000-00000000000f', 'test_user',    '11111111-1111-1111-1111-111111111111', 'medical'),  -- T
  ('00000000-0000-0000-0000-0000000000ad', 'school_admin', '11111111-1111-1111-1111-111111111111', 'medical');  -- admin

-- Rooms: 201-207 with the production ids, plus negative-case rooms.
insert into public.patients(id)
select ('00000000-0000-0000-0000-0000000' || lpad(n::text, 5, '0'))::uuid from generate_series(1, 20) n;
insert into public.rooms(id, room_number, is_active, school_id, available_school_ids, learner_program, patient_id) values
  (43,  '201', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000001'),
  (44,  '202', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000002'),
  (45,  '203', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000003'),
  (24,  '204', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000004'),
  (25,  '205', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000005'),
  (26,  '206', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000006'),
  (27,  '207', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000007'),
  (113, '00',  true,  '14122901-c0f8-4b4e-adc7-6d385f3bba76', null, 'medical', '00000000-0000-0000-0000-000000000008'),
  (301, '301', true,  '22222222-2222-2222-2222-222222222222', null, 'medical', '00000000-0000-0000-0000-000000000009'),  -- S2 only
  (302, '302', false, '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000010'),  -- archived
  (303, '303', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'nursing', '00000000-0000-0000-0000-000000000011'),  -- other program
  (304, '304', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000012'),  -- no MAR packet
  (305, '305', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000013'),  -- not approved
  (306, '306', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000014'),  -- atomicity probe
  (307, '307', true,  '05e89b88-af93-4ad5-8a3b-d632007ffa74', '{}', 'medical', '00000000-0000-0000-0000-000000000015');  -- archive-after-approval
insert into public.manual_mar_packets(patient_id, room_id, case_version, revision, events, created_by, updated_at)
select r.patient_id, r.id, 'room-' || r.id || '-mar-v1', 2, jsonb_build_array(jsonb_build_object('room', r.id)),
       '00000000-0000-0000-0000-0000000000ad', now() - interval '1 day'
from public.rooms r where r.id <> 304;

-- Videos: the seven production Learning Library ids (audience test_room) plus probes.
insert into public.walkthrough_videos(id, status, audience, onboarding_eligible) values
  ('8d70f650-bfad-40d8-b52e-bf39f549db62', 'published', 'test_room', false),
  ('ef3cf2ec-2091-4db7-86ac-5910aaced43c', 'published', 'test_room', false),
  ('623d49a5-3400-4d32-9a84-3a82b536841c', 'published', 'test_room', false),
  ('a25d3424-afdf-42a4-b8e3-ea8652c78e2e', 'published', 'test_room', false),
  ('1a004bd9-a257-4fd5-a285-f72ddd501e78', 'published', 'test_room', false),
  ('06216dc8-3420-49c3-a10c-dee8455a47db', 'published', 'test_room', false),
  ('4580468f-2aec-4fff-9444-6a7ed50ddc9e', 'published', 'test_room', false),
  ('aaaaaaaa-0000-0000-0000-000000000113', 'published', 'test_room', false),  -- -> Room 00
  ('aaaaaaaa-0000-0000-0000-000000000301', 'published', 'test_room', false),
  ('aaaaaaaa-0000-0000-0000-000000000302', 'published', 'test_room', false),
  ('aaaaaaaa-0000-0000-0000-000000000303', 'published', 'test_room', false),
  ('aaaaaaaa-0000-0000-0000-000000000304', 'published', 'test_room', false),
  ('aaaaaaaa-0000-0000-0000-000000000305', 'published', 'test_room', false),
  ('aaaaaaaa-0000-0000-0000-000000000306', 'published', 'test_room', false),
  ('aaaaaaaa-0000-0000-0000-000000000307', 'published', 'test_room', false),
  ('aaaaaaaa-0000-0000-0000-0000000000d0', 'draft',     'test_room', false);  -- unpublished
-- Test Room course (all seven) and the Student Learning Library Preview course
-- (production: six, without ef3cf2ec / Room 202), plus the probes.
insert into public.walkthrough_courses(id, status, audience) values
  ('b174b02b-b953-468c-b80a-dcf4456590df', 'published', 'test_room'),
  ('4e6bdaf6-50b6-4f2f-9a61-5efb6e0d4c71', 'published', 'student');
insert into public.walkthrough_course_items(course_id, course_version, video_id, video_version, position)
select 'b174b02b-b953-468c-b80a-dcf4456590df', 1, v, 1, n from unnest(array[
  '8d70f650-bfad-40d8-b52e-bf39f549db62','ef3cf2ec-2091-4db7-86ac-5910aaced43c','623d49a5-3400-4d32-9a84-3a82b536841c',
  'a25d3424-afdf-42a4-b8e3-ea8652c78e2e','1a004bd9-a257-4fd5-a285-f72ddd501e78','06216dc8-3420-49c3-a10c-dee8455a47db',
  '4580468f-2aec-4fff-9444-6a7ed50ddc9e']::uuid[]) with ordinality t(v, n);
insert into public.walkthrough_course_items(course_id, course_version, video_id, video_version, position)
select '4e6bdaf6-50b6-4f2f-9a61-5efb6e0d4c71', 1, v, 1, n from unnest(array[
  '8d70f650-bfad-40d8-b52e-bf39f549db62','623d49a5-3400-4d32-9a84-3a82b536841c',
  'a25d3424-afdf-42a4-b8e3-ea8652c78e2e','1a004bd9-a257-4fd5-a285-f72ddd501e78','06216dc8-3420-49c3-a10c-dee8455a47db',
  '4580468f-2aec-4fff-9444-6a7ed50ddc9e',
  'aaaaaaaa-0000-0000-0000-000000000113','aaaaaaaa-0000-0000-0000-000000000301','aaaaaaaa-0000-0000-0000-000000000302',
  'aaaaaaaa-0000-0000-0000-000000000303','aaaaaaaa-0000-0000-0000-000000000304','aaaaaaaa-0000-0000-0000-000000000305',
  'aaaaaaaa-0000-0000-0000-000000000306','aaaaaaaa-0000-0000-0000-000000000307','aaaaaaaa-0000-0000-0000-0000000000d0']::uuid[]) with ordinality t(v, n);

-- Existing learner history.
--   A: COMPLETED formal assignment in 204 (graded, with feedback).
--   B: OPEN formal assignment in 201 (B must not rehearse it).
--   A: OPEN formal assignment in 205 (used for the route-guard checks; makes 205 ineligible for A).
insert into public.student_room_assignments(id, student_id, room_id, assigned_by, status, completed_at, grade, feedback, is_sandbox, school_id) values
  ('f0000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-00000000000a', 24, '00000000-0000-0000-0000-0000000000ad', 'completed', now() - interval '30 days', 88, 'formal feedback', false, '11111111-1111-1111-1111-111111111111'),
  ('f0000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 43, '00000000-0000-0000-0000-0000000000ad', 'assigned', null, null, null, false, '11111111-1111-1111-1111-111111111111'),
  ('f0000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-00000000000a', 25, '00000000-0000-0000-0000-0000000000ad', 'assigned', null, null, null, false, '11111111-1111-1111-1111-111111111111');

-- Baseline: Test Room path BEFORE the migration (same chain TestRooms.tsx and PR #77 use).
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000f');
do $$
declare v jsonb; r jsonb;
begin
  v := public.get_mar_eligible_case_version(43);
  r := public.create_test_user_assignment_with_manual_snapshot('7e570000-0000-0000-0000-000000000001', 43, v->>'caseVersion', now(), now(), null);
  if (r->>'replayed')::boolean then raise exception 'pre: test user create should not replay'; end if;
end $$;
reset role;
do $$ begin
  if not exists (select 1 from public.manual_mar_assignment_snapshots where assignment_id = '7e570000-0000-0000-0000-000000000001') then
    raise exception 'pre: test user snapshot missing';
  end if;
end $$;
select 'learning library practice pre-migration: ok';
