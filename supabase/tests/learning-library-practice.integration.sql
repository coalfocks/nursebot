-- Regression for 20261209200000_learning_library_student_practice.sql.
-- Run order (scratch DB only, never the shared project): see the header of
-- supabase/tests/learning-library-practice.pre.sql. Each failure raises; the
-- last line prints "learning library practice integration: ok".
\set ON_ERROR_STOP on

-- Probe approvals inserted directly (the data script refuses Room 00; this
-- proves the server function refuses it anyway).
insert into public.learning_library_practice_rooms(video_id, room_id, enabled) values
  ('aaaaaaaa-0000-0000-0000-000000000113', 113, true),
  ('aaaaaaaa-0000-0000-0000-000000000301', 301, true),
  ('aaaaaaaa-0000-0000-0000-000000000302', 302, true),
  ('aaaaaaaa-0000-0000-0000-000000000303', 303, true),
  ('aaaaaaaa-0000-0000-0000-000000000304', 304, true),
  ('aaaaaaaa-0000-0000-0000-000000000306', 306, true),
  ('aaaaaaaa-0000-0000-0000-000000000307', 307, true),
  ('aaaaaaaa-0000-0000-0000-0000000000d0', 306, true);
-- (305 deliberately has no approval row.)

-- A completed practice attempt for A in 203 (seeded as history; nothing here completes an attempt).
insert into public.student_room_assignments(id, student_id, room_id, assigned_by, status, completed_at, grade, feedback, is_sandbox, school_id, case_key_version) values
  ('c0000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-00000000000a', 45, '00000000-0000-0000-0000-00000000000a', 'completed', now() - interval '2 days', 71, 'practice feedback', true, '11111111-1111-1111-1111-111111111111', 'room-45-mar-v1');
insert into public.learning_library_practice_attempts(assignment_id, student_id, video_id, room_id)
values ('c0000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-00000000000a', '623d49a5-3400-4d32-9a84-3a82b536841c', 45);
create table llp_test.completed_before as
  select (select to_jsonb(a) from public.student_room_assignments a where id = 'c0000000-0000-0000-0000-0000000000a3') as row,
         (select to_jsonb(s) from public.manual_mar_assignment_snapshots s where assignment_id = 'c0000000-0000-0000-0000-0000000000a3') as snap,
         (select to_jsonb(a) from public.student_room_assignments a where id = 'f0000000-0000-0000-0000-0000000000a4') as formal;

---------------------------------------------------------------------------
-- 1. Pre-existing functions, policies, triggers and grants are byte-identical.
---------------------------------------------------------------------------
do $$ begin
  if llp_test.existing_digest() is distinct from (select digest from llp_test.before) then
    raise exception 'a pre-existing function/policy/trigger/grant changed';
  end if;
end $$;

---------------------------------------------------------------------------
-- 2. Hardening.
---------------------------------------------------------------------------
do $$
declare fn text;
begin
  foreach fn in array array[
    'public.learning_library_practice_room(uuid,uuid)', 'public.list_learning_library_practice()',
    'public.start_learning_library_practice(uuid,uuid)', 'public.learning_library_practice_attempt(uuid)'
  ] loop
    if not (select prosecdef from pg_proc where oid = fn::regprocedure) then raise exception '% must be SECURITY DEFINER', fn; end if;
    if not coalesce((select proconfig @> array['search_path=""'] from pg_proc where oid = fn::regprocedure), false) then
      raise exception '% must pin search_path to empty', fn;
    end if;
    if has_function_privilege('anon', fn, 'execute') then raise exception 'anon must not execute %', fn; end if;
  end loop;
  if has_function_privilege('authenticated', 'public.learning_library_practice_room(uuid,uuid)', 'execute') then
    raise exception 'internal eligibility function must not be client-executable';
  end if;
  if not has_function_privilege('authenticated', 'public.start_learning_library_practice(uuid,uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.list_learning_library_practice()', 'execute')
     or not has_function_privilege('authenticated', 'public.learning_library_practice_attempt(uuid)', 'execute') then
    raise exception 'authenticated must execute the three public practice functions';
  end if;
  if has_table_privilege('authenticated', 'public.learning_library_practice_attempts', 'insert')
     or has_table_privilege('authenticated', 'public.learning_library_practice_attempts', 'update')
     or has_table_privilege('authenticated', 'public.learning_library_practice_attempts', 'delete')
     or has_table_privilege('anon', 'public.learning_library_practice_attempts', 'select')
     or has_table_privilege('authenticated', 'public.learning_library_practice_rooms', 'select')
     or has_table_privilege('authenticated', 'public.learning_library_practice_rooms', 'insert')
     or has_table_privilege('anon', 'public.learning_library_practice_rooms', 'select') then
    raise exception 'practice tables are over-granted';
  end if;
end $$;

---------------------------------------------------------------------------
-- 3. Video visibility: students now read their published course's videos;
--    the Test Room course is unchanged.
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ begin
  if (select count(*) from public.walkthrough_videos where id in (
      '8d70f650-bfad-40d8-b52e-bf39f549db62','623d49a5-3400-4d32-9a84-3a82b536841c','a25d3424-afdf-42a4-b8e3-ea8652c78e2e',
      '1a004bd9-a257-4fd5-a285-f72ddd501e78','06216dc8-3420-49c3-a10c-dee8455a47db','4580468f-2aec-4fff-9444-6a7ed50ddc9e')) <> 6 then
    raise exception 'student should read the six student-course videos';
  end if;
  if exists (select 1 from public.walkthrough_videos where id = 'ef3cf2ec-2091-4db7-86ac-5910aaced43c') then
    raise exception 'student must not read a test_room video that no student course lists';
  end if;
  if exists (select 1 from public.walkthrough_videos where status <> 'published') then
    raise exception 'student must not read unpublished videos';
  end if;
end $$;
select llp_test.act_as('00000000-0000-0000-0000-00000000000f');
do $$ begin
  if (select count(*) from public.walkthrough_videos where audience = 'test_room' and status = 'published') <> 15 then
    raise exception 'test user video visibility changed: %', (select count(*) from public.walkthrough_videos);
  end if;
end $$;
reset role;

---------------------------------------------------------------------------
-- 4. Standard learner: start creates assignment + MAR snapshot + marker together.
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$
declare r jsonb;
begin
  r := public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', 'a1000000-0000-0000-0000-000000000201');
  if not (r->>'created')::boolean or r->>'assignmentId' <> 'a1000000-0000-0000-0000-000000000201' or (r->>'roomId')::int <> 43 then
    raise exception 'start 201: unexpected %', r;
  end if;
  if r->>'caseVersion' <> 'room-43-mar-v1' or (r->>'packetRevision')::int <> 2 then raise exception 'start 201: pin %', r; end if;
end $$;
reset role;
do $$
declare a public.student_room_assignments%rowtype; s public.manual_mar_assignment_snapshots%rowtype; p public.manual_mar_packets%rowtype;
begin
  select * into a from public.student_room_assignments where id = 'a1000000-0000-0000-0000-000000000201';
  if a.student_id <> '00000000-0000-0000-0000-00000000000a' or a.assigned_by <> a.student_id or a.room_id <> 43
     or not a.is_sandbox or a.status <> 'assigned' or a.school_id <> '11111111-1111-1111-1111-111111111111'
     or a.learner_program <> 'medical' or a.case_key_version <> 'room-43-mar-v1'
     or a.effective_date is not null or a.window_start is not null or a.window_end is not null
     or a.completed_at is not null or a.case_started_at is not null or a.scenario_baseline is null then
    raise exception 'start 201: assignment row wrong: %', to_jsonb(a);
  end if;
  select * into s from public.manual_mar_assignment_snapshots where assignment_id = a.id;
  select * into p from public.manual_mar_packets where room_id = 43;
  if s.id is null or s.source_packet_id <> p.id or s.packet_revision <> p.revision or s.events <> p.events
     or s.case_version <> p.case_version or s.room_id <> 43 then
    raise exception 'start 201: snapshot not pinned';
  end if;
  if (select count(*) from public.learning_library_practice_attempts where assignment_id = a.id
      and student_id = a.student_id and room_id = 43 and video_id = '8d70f650-bfad-40d8-b52e-bf39f549db62') <> 1 then
    raise exception 'start 201: marker missing';
  end if;
end $$;

-- Resume (new id, nothing written) and replay (same id).
create table llp_test.counts as select (select count(*) from public.student_room_assignments) a,
  (select count(*) from public.manual_mar_assignment_snapshots) s, (select count(*) from public.learning_library_practice_attempts) m;
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$
declare r jsonb;
begin
  r := public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', 'a1000000-0000-0000-0000-0000000002ff');
  if not (r->>'resumed')::boolean or r->>'assignmentId' <> 'a1000000-0000-0000-0000-000000000201' then raise exception 'resume: %', r; end if;
  r := public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', 'a1000000-0000-0000-0000-000000000201');
  if not (r->>'replayed')::boolean or r->>'assignmentId' <> 'a1000000-0000-0000-0000-000000000201' then raise exception 'replay: %', r; end if;
end $$;
reset role;
do $$ begin
  if (select (count(*), 0, 0)::text from public.student_room_assignments) is null then null; end if;
  if (select a from llp_test.counts) <> (select count(*) from public.student_room_assignments)
     or (select s from llp_test.counts) <> (select count(*) from public.manual_mar_assignment_snapshots)
     or (select m from llp_test.counts) <> (select count(*) from public.learning_library_practice_attempts) then
    raise exception 'resume/replay must not write';
  end if;
end $$;

-- Completed practice attempt untouched; a new attempt is started beside it.
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$
declare r jsonb; l jsonb;
begin
  r := public.start_learning_library_practice('623d49a5-3400-4d32-9a84-3a82b536841c', 'a1000000-0000-0000-0000-000000000203');
  if not (r->>'created')::boolean or (r->>'roomId')::int <> 45 then raise exception 'new after completed: %', r; end if;
  -- Completed FORMAL case in 204 does not block practice.
  r := public.start_learning_library_practice('a25d3424-afdf-42a4-b8e3-ea8652c78e2e', 'a1000000-0000-0000-0000-000000000204');
  if not (r->>'created')::boolean then raise exception 'practice after completed formal: %', r; end if;
  l := public.list_learning_library_practice();
  if not exists (select 1 from jsonb_array_elements(l) e where e->>'videoId' = '623d49a5-3400-4d32-9a84-3a82b536841c'
                 and e->>'openAttemptId' = 'a1000000-0000-0000-0000-000000000203' and (e->>'completedAttempts')::int = 1) then
    raise exception 'list: 203 state wrong %', l;
  end if;
  -- 205: A has an OPEN formal case there -> not listed. 202: not in the student course -> not listed.
  if exists (select 1 from jsonb_array_elements(l) e where (e->>'roomId')::int in (25, 44, 113, 301, 302, 303, 304, 305)) then
    raise exception 'list exposes an ineligible room: %', l;
  end if;
  if (select count(*) from jsonb_array_elements(l)) <> 7 then raise exception 'list: expected 7 (201,203,204,206,207 + probes 306,307), got %', l; end if;
end $$;
reset role;
do $$ begin
  if (select row from llp_test.completed_before) is distinct from (select to_jsonb(a) from public.student_room_assignments a where id = 'c0000000-0000-0000-0000-0000000000a3')
     or (select snap from llp_test.completed_before) is distinct from (select to_jsonb(s) from public.manual_mar_assignment_snapshots s where assignment_id = 'c0000000-0000-0000-0000-0000000000a3')
     or (select formal from llp_test.completed_before) is distinct from (select to_jsonb(a) from public.student_room_assignments a where id = 'f0000000-0000-0000-0000-0000000000a4') then
    raise exception 'completed attempt / grade / feedback / snapshot changed';
  end if;
end $$;

---------------------------------------------------------------------------
-- 5. Refusals.
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$
declare v text; c text;
begin
  foreach v in array array[
    'aaaaaaaa-0000-0000-0000-000000000113',  -- Room 00
    'aaaaaaaa-0000-0000-0000-000000000301',  -- other school
    'aaaaaaaa-0000-0000-0000-000000000302',  -- archived
    'aaaaaaaa-0000-0000-0000-000000000303',  -- other learner program
    'aaaaaaaa-0000-0000-0000-000000000304',  -- no MAR packet
    'aaaaaaaa-0000-0000-0000-000000000305',  -- not approved
    'aaaaaaaa-0000-0000-0000-0000000000d0',  -- unpublished video
    'ef3cf2ec-2091-4db7-86ac-5910aaced43c',  -- 202: approved, but no student course lists it
    '1a004bd9-a257-4fd5-a285-f72ddd501e78',  -- 205: A has an OPEN formal assignment there
    'bbbbbbbb-0000-0000-0000-000000000000'   -- unknown video
  ] loop
    c := llp_test.sqlstate_of(format('select public.start_learning_library_practice(%L, gen_random_uuid())', v));
    if c <> '42501:PRACTICE_NOT_AVAILABLE' then raise exception 'video % should be refused, got %', v, c; end if;
  end loop;
  if exists (select 1 from public.student_room_assignments where room_id in (25, 44, 113, 301, 302, 303, 304, 305, 306) and is_sandbox and student_id = '00000000-0000-0000-0000-00000000000a') then
    raise exception 'a refused start wrote a row';
  end if;
end $$;
-- B has an OPEN formal case in 201: refused there.
select llp_test.act_as('00000000-0000-0000-0000-00000000000b');
do $$ begin
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', gen_random_uuid())$q$) <> '42501:PRACTICE_NOT_AVAILABLE' then
    raise exception 'open formal case must block practice in the same room';
  end if;
end $$;
-- D (school S2) CAN practice the S2-only room 301; A could not.
select llp_test.act_as('00000000-0000-0000-0000-00000000000d');
do $$ begin
  if not ((public.start_learning_library_practice('aaaaaaaa-0000-0000-0000-000000000301', 'd1000000-0000-0000-0000-000000000301'))->>'created')::boolean then
    raise exception 'school-scoped room should be open to its own school';
  end if;
end $$;
-- No auth context / test user / admin.
select llp_test.act_as(null);
do $$ begin
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', gen_random_uuid())$q$) <> '42501:PRACTICE_AUTH_REQUIRED' then raise exception 'no-auth start'; end if;
  if llp_test.sqlstate_of($q$select public.list_learning_library_practice()$q$) <> '42501:PRACTICE_AUTH_REQUIRED' then raise exception 'no-auth list'; end if;
end $$;
select llp_test.act_as('00000000-0000-0000-0000-00000000000f');
do $$ begin
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', gen_random_uuid())$q$) <> '42501:PRACTICE_STUDENT_REQUIRED' then raise exception 'test user must use its own path'; end if;
  if public.list_learning_library_practice() <> '[]'::jsonb then raise exception 'test user list must be empty'; end if;
end $$;
select llp_test.act_as('00000000-0000-0000-0000-0000000000ad');
do $$ begin
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', gen_random_uuid())$q$) <> '42501:PRACTICE_STUDENT_REQUIRED' then raise exception 'admin refused'; end if;
end $$;
reset role;
set role anon;
do $$ begin
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', gen_random_uuid())$q$) not like '42501:permission denied%' then raise exception 'anon must not execute start'; end if;
end $$;
reset role;

-- Archived AFTER approval: refused, and the PR #75 trigger would refuse anyway.
update public.rooms set is_active = false where id = 307;
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ begin
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('aaaaaaaa-0000-0000-0000-000000000307', gen_random_uuid())$q$) <> '42501:PRACTICE_NOT_AVAILABLE' then raise exception 'archived after approval'; end if;
end $$;
reset role;
update public.rooms set is_active = true where id = 307;

---------------------------------------------------------------------------
-- 6. Other learners' attempts.
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000b');
do $$ begin
  if exists (select 1 from public.student_room_assignments where student_id <> '00000000-0000-0000-0000-00000000000b') then raise exception 'B reads others assignments'; end if;
  if exists (select 1 from public.learning_library_practice_attempts) then raise exception 'B reads others markers'; end if;
  -- B replays A's attempt id: refused, nothing leaked, nothing written.
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', 'a1000000-0000-0000-0000-000000000201')$q$) <> '42501:PRACTICE_ATTEMPT_MISMATCH' then raise exception 'B used A attempt id'; end if;
  -- ... or a formal assignment id of A.
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', 'f0000000-0000-0000-0000-0000000000a4')$q$) <> '42501:PRACTICE_ATTEMPT_MISMATCH' then raise exception 'B used formal id'; end if;
  if public.learning_library_practice_attempt('a1000000-0000-0000-0000-000000000201') then raise exception 'B route-guard on A attempt'; end if;
  -- Direct writes stay closed.
  if llp_test.sqlstate_of($q$insert into public.learning_library_practice_attempts(assignment_id, student_id, video_id, room_id) values ('f0000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', '8d70f650-bfad-40d8-b52e-bf39f549db62', 43)$q$) not like '42501:%' then raise exception 'marker insert must be denied'; end if;
  if llp_test.sqlstate_of($q$insert into public.student_room_assignments(student_id, assigned_by, room_id, school_id, is_sandbox) values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-00000000000b', 45, '11111111-1111-1111-1111-111111111111', true)$q$) not like '42501:%' then raise exception 'direct student sandbox insert in a practice room must stay denied'; end if;
  if llp_test.sqlstate_of($q$update public.student_room_assignments set grade = 1 where id = 'a1000000-0000-0000-0000-000000000201'$q$) <> '00000' then raise exception 'update probe errored'; end if;
end $$;
reset role;
do $$ begin
  if (select grade from public.student_room_assignments where id = 'a1000000-0000-0000-0000-000000000201') is not null then raise exception 'B updated A attempt'; end if;
end $$;

---------------------------------------------------------------------------
-- 7. Route guard: practice yes, formal no (onboarding-incomplete learner E too).
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ begin
  if not public.learning_library_practice_attempt('a1000000-0000-0000-0000-000000000201') then raise exception 'own practice attempt must pass'; end if;
  if public.learning_library_practice_attempt('f0000000-0000-0000-0000-0000000000a5') then raise exception 'formal case must not pass'; end if;
  -- A can flip is_sandbox on their OWN formal row (pre-existing policy) ...
  update public.student_room_assignments set is_sandbox = true where id = 'f0000000-0000-0000-0000-0000000000a5';
  -- ... and it still is NOT a practice attempt: no server-written marker.
  if public.learning_library_practice_attempt('f0000000-0000-0000-0000-0000000000a5') then raise exception 'is_sandbox flip must not open the practice route'; end if;
  update public.student_room_assignments set is_sandbox = false where id = 'f0000000-0000-0000-0000-0000000000a5';
end $$;
select llp_test.act_as('00000000-0000-0000-0000-00000000000e');
do $$
declare r jsonb;
begin
  r := public.start_learning_library_practice('4580468f-2aec-4fff-9444-6a7ed50ddc9e', 'e1000000-0000-0000-0000-000000000207');
  if not (r->>'created')::boolean then raise exception 'E start: %', r; end if;
  if not public.learning_library_practice_attempt('e1000000-0000-0000-0000-000000000207') then raise exception 'E practice route'; end if;
end $$;
reset role;

---------------------------------------------------------------------------
-- 8. Atomicity: a missing snapshot, or a failure after the snapshot, rolls
--    back the assignment, the snapshot and the marker.
---------------------------------------------------------------------------
alter table public.student_room_assignments disable trigger manual_mar_snapshot_assignment_insert;
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ begin
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('aaaaaaaa-0000-0000-0000-000000000306', 'a1000000-0000-0000-0000-000000000306')$q$) <> 'P0001:PRACTICE_SNAPSHOT_NOT_MATERIALIZED' then
    raise exception 'missing snapshot must raise';
  end if;
end $$;
reset role;
alter table public.student_room_assignments enable trigger manual_mar_snapshot_assignment_insert;
create function llp_test.fail_marker() returns trigger language plpgsql as $$ begin raise exception 'probe marker failure'; end $$;
create trigger llp_fail_marker before insert on public.learning_library_practice_attempts for each row execute function llp_test.fail_marker();
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ begin
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('aaaaaaaa-0000-0000-0000-000000000306', 'a1000000-0000-0000-0000-000000000307')$q$) not like 'P0001:probe marker failure' then
    raise exception 'marker failure must raise';
  end if;
end $$;
reset role;
drop trigger llp_fail_marker on public.learning_library_practice_attempts;
do $$ begin
  if exists (select 1 from public.student_room_assignments where id in ('a1000000-0000-0000-0000-000000000306', 'a1000000-0000-0000-0000-000000000307'))
     or exists (select 1 from public.manual_mar_assignment_snapshots where assignment_id in ('a1000000-0000-0000-0000-000000000306', 'a1000000-0000-0000-0000-000000000307'))
     or exists (select 1 from public.learning_library_practice_attempts where assignment_id in ('a1000000-0000-0000-0000-000000000306', 'a1000000-0000-0000-0000-000000000307')) then
    raise exception 'failed start left rows behind';
  end if;
end $$;
-- With the trigger back, the same room works.
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ begin
  if not ((public.start_learning_library_practice('aaaaaaaa-0000-0000-0000-000000000306', 'a1000000-0000-0000-0000-000000000308'))->>'created')::boolean then raise exception 'recovery start'; end if;
end $$;
reset role;

---------------------------------------------------------------------------
-- 9. Test Room path after the migration: unchanged behaviour.
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000f');
do $$
declare v jsonb; r jsonb;
begin
  v := public.get_mar_eligible_case_version(44);
  r := public.create_test_user_assignment_with_manual_snapshot('7e570000-0000-0000-0000-000000000002', 44, v->>'caseVersion', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z', null);
  if (r->>'replayed')::boolean or r->>'caseVersion' <> 'room-44-mar-v1' then raise exception 'test user create: %', r; end if;
  r := public.create_test_user_assignment_with_manual_snapshot('7e570000-0000-0000-0000-000000000002', 44, v->>'caseVersion', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z', null);
  if not (r->>'replayed')::boolean then raise exception 'test user replay: %', r; end if;
  if public.learning_library_practice_attempt('7e570000-0000-0000-0000-000000000002') then raise exception 'test room attempt must not be a library practice attempt'; end if;
end $$;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ begin
  if llp_test.sqlstate_of($q$select public.get_mar_eligible_case_version(43)$q$) not like '%MAR_TEST_USER_REQUIRED%' then raise exception 'student must still be refused by the test-user RPC'; end if;
end $$;
reset role;
do $$ begin
  if not exists (select 1 from public.manual_mar_assignment_snapshots where assignment_id = '7e570000-0000-0000-0000-000000000002') then raise exception 'test user snapshot'; end if;
  if exists (select 1 from public.learning_library_practice_attempts m join public.profiles p on p.id = m.student_id where p.role <> 'student') then
    raise exception 'non-student marker';
  end if;
end $$;

---------------------------------------------------------------------------
-- 10. Data-script rollback disables; existing practice history stays.
---------------------------------------------------------------------------
\ir ../scripts/20261209_enable_learning_library_practice_rooms.down.sql
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ begin
  if exists (select 1 from jsonb_array_elements(public.list_learning_library_practice()) e where (e->>'roomId')::int in (43,44,45,24,25,26,27)) then
    raise exception 'disabled approvals still listed';
  end if;
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', gen_random_uuid())$q$) <> '42501:PRACTICE_NOT_AVAILABLE' then raise exception 'disabled start'; end if;
  if not exists (select 1 from public.student_room_assignments where id = 'a1000000-0000-0000-0000-000000000201') then raise exception 'history lost'; end if;
end $$;
reset role;
do $$ begin
  if llp_test.existing_digest() is distinct from (select digest from llp_test.before) then
    raise exception 'a pre-existing object changed during the suite';
  end if;
end $$;

select 'learning library practice integration: ok';
