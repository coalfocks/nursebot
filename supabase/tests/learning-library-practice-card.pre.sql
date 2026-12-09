-- Step 1 of the Learning Library practice CARD suite. Runs after the PR #77
-- suite has applied 20261209200000 + the 201-207 enable script on the scratch
-- DB, and BEFORE 20261209230000. Seeds Room 101 + learners and records a
-- digest of every pre-existing object (including the PR #77 functions) so the
-- card suite can prove they are unchanged. Scratch DB only.
\set ON_ERROR_STOP on

create schema llpc_test;
grant usage on schema llpc_test to anon, authenticated;
create function llpc_test.digest() returns text language sql as $$
  select md5(string_agg(x, E'\n' order by x)) from (
    select 'fn ' || p.oid::regprocedure::text || ' ' || pg_get_functiondef(p.oid)
         || ' acl=' || coalesce(p.proacl::text, '') from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname not in ('learning_library_practice_card_room', 'get_learning_library_practice_card', 'start_learning_library_practice_card')
    union all
    select 'pol ' || tablename || '.' || policyname || ' ' || cmd || ' ' || roles::text || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '')
      from pg_policies where schemaname = 'public'
    union all
    select 'trg ' || pg_get_triggerdef(t.oid) from pg_trigger t
     join pg_class c on c.oid = t.tgrelid
     where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
    union all
    select 'acl ' || c.relname || ' ' || coalesce(c.relacl::text, '') from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
       and c.relname <> 'learning_library_practice_card'
    union all
    select 'col ' || table_name || '.' || column_name || ' ' || data_type || ' ' || coalesce(column_default, '')
         || case when table_name = 'learning_library_practice_attempts' and column_name = 'video_id' then '' else ' ' || is_nullable end
      from information_schema.columns where table_schema = 'public' and table_name <> 'learning_library_practice_card'
  ) s(x)
$$;
-- Every row that must survive (assignments, snapshots, markers, registry).
create function llpc_test.rows_digest() returns text language sql as $$
  select md5(coalesce((select string_agg(to_jsonb(a)::text, '|' order by a.id) from public.student_room_assignments a), '')
          || coalesce((select string_agg(to_jsonb(s)::text, '|' order by s.assignment_id) from public.manual_mar_assignment_snapshots s), '')
          || coalesce((select string_agg((m.assignment_id, m.student_id, m.video_id, m.room_id)::text, '|' order by m.assignment_id) from public.learning_library_practice_attempts m), '')
          || coalesce((select string_agg((r.video_id, r.room_id, r.approved_by)::text, '|' order by r.video_id) from public.learning_library_practice_rooms r), '')
          || coalesce((select string_agg(to_jsonb(r)::text, '|' order by r.id) from public.rooms r), ''))
$$;
grant execute on all functions in schema llpc_test to anon, authenticated;

-- The fixture has no schools table; production does (id, name).
create table if not exists public.schools (id uuid primary key, name text not null);
insert into public.schools(id, name) values
  ('14122901-c0f8-4b4e-adc7-6d385f3bba76', 'ATSU-SOMA'),
  ('05e89b88-af93-4ad5-8a3b-d632007ffa74', 'Creighton'),
  ('11111111-1111-1111-1111-111111111111', 'Learner School'),
  ('22222222-2222-2222-2222-222222222222', 'Other School')
on conflict (id) do nothing;

-- Extra learners.
insert into public.profiles(id, role, school_id, learner_program) values
  ('00000000-0000-0000-0000-0000000000c1', 'student', '11111111-1111-1111-1111-111111111111', 'nursing'),  -- other program
  ('00000000-0000-0000-0000-0000000000c2', 'student', null,                                    'medical'),  -- no school
  ('00000000-0000-0000-0000-0000000000c3', 'student', '14122901-c0f8-4b4e-adc7-6d385f3bba76', 'medical');  -- ATSU-SOMA

-- Room 101 (ATSU-SOMA, shared to every school) WITHOUT a published packet yet,
-- an unrelated room '0101' (production id 30 exists), and an archived 101.
insert into public.patients(id) values
  ('00000000-0000-0000-0000-000000009101'), ('00000000-0000-0000-0000-000000000030'), ('00000000-0000-0000-0000-000000009102');
insert into public.rooms(id, room_number, is_active, school_id, available_school_ids, learner_program, patient_id) values
  (9101, '101',  true,  '14122901-c0f8-4b4e-adc7-6d385f3bba76', '{}', 'medical', '00000000-0000-0000-0000-000000009101'),
  (30,   '0101', true,  '14122901-c0f8-4b4e-adc7-6d385f3bba76', '{}', 'medical', '00000000-0000-0000-0000-000000000030'),
  (9102, '101',  false, '14122901-c0f8-4b4e-adc7-6d385f3bba76', '{}', 'medical', '00000000-0000-0000-0000-000000009102');

-- B gets an OPEN formal assignment in Room 101 (must not rehearse it).
insert into public.student_room_assignments(id, student_id, room_id, assigned_by, status, is_sandbox, school_id) values
  ('f0000000-0000-0000-0000-000000009101', '00000000-0000-0000-0000-00000000000b', 9101, '00000000-0000-0000-0000-0000000000ad', 'assigned', false, '11111111-1111-1111-1111-111111111111');

-- The PR #77 suite ends with its enable script rolled back; restore the
-- production state (the 7 201-207 mappings enabled) so the retire script has work.
-- (Its probe rows, incl. a Room 00 probe, stay as they are.)
update public.learning_library_practice_rooms set enabled = true where room_id in (24,25,26,27,43,44,45);

create table llpc_test.before as select llpc_test.digest() as digest;
create table llpc_test.rows_before as select llpc_test.rows_digest() as digest;
create table llpc_test.open_practice as
  select m.assignment_id, m.student_id from public.learning_library_practice_attempts m
  join public.student_room_assignments a on a.id = m.assignment_id
  where a.status is distinct from 'completed' and a.completed_at is null;
do $$ begin
  if (select count(*) from llpc_test.open_practice) = 0 then raise exception 'pre: expected open PR #77 practice attempts to carry over'; end if;
end $$;
select 'learning library practice card pre-migration: ok';
grant select on all tables in schema llpc_test to authenticated;
