-- Step 1 of the Learning Library PLAYBACK GATE suite. Runs after the practice
-- CARD suite (fixture -> PR #77 -> 20261209230000 -> card integration) and
-- BEFORE 20261210200000. Seeds the current Library courses (7 videos: 6
-- required + 1 optional, for students and for test users), learners and
-- legacy acknowledgment progress, and records digests so the suite can prove
-- the migration changes no existing row/object. Scratch DB only.
\set ON_ERROR_STOP on

-- Production columns missing from the fixture.
alter table public.walkthrough_videos add column if not exists duration_seconds integer;
alter table public.walkthrough_courses add column if not exists updated_at timestamptz not null default now();
create table if not exists public.walkthrough_progress (
  id uuid primary key default gen_random_uuid(), enrollment_id uuid, user_id uuid not null,
  video_id uuid not null, video_version integer not null, position_seconds numeric,
  watched_intervals jsonb, completion_method text, completed_at timestamptz, last_activity_at timestamptz);

create schema llpg_test;
grant usage on schema llpg_test to anon, authenticated;
create table llpg_test.videos(video_id uuid primary key, required boolean not null);
insert into llpg_test.videos values
  ('8d70f650-bfad-40d8-b52e-bf39f549db62', true), ('623d49a5-3400-4d32-9a84-3a82b536841c', true),
  ('a25d3424-afdf-42a4-b8e3-ea8652c78e2e', true), ('1a004bd9-a257-4fd5-a285-f72ddd501e78', true),
  ('06216dc8-3420-49c3-a10c-dee8455a47db', true), ('4580468f-2aec-4fff-9444-6a7ed50ddc9e', true),
  ('ef3cf2ec-2091-4db7-86ac-5910aaced43c', false);  -- the optional lesson
update public.walkthrough_videos set duration_seconds = 40 where id in (select video_id from llpg_test.videos);

-- Newest published courses (supersede the PR #77 probes): student + test_room.
insert into public.walkthrough_courses(id, status, audience, updated_at) values
  ('c0c0c0c0-0000-0000-0000-00000000005a', 'published', 'student', now() + interval '1 day'),
  ('c0c0c0c0-0000-0000-0000-00000000007a', 'published', 'test_room', now() + interval '1 day'),
  ('c0c0c0c0-0000-0000-0000-0000000000d1', 'draft', 'student', now() + interval '2 days');  -- draft: ignored
insert into public.walkthrough_course_items(course_id, course_version, video_id, video_version, position, required)
select c, 1, v.video_id, 1, row_number() over (partition by c order by v.required desc, v.video_id), v.required
from llpg_test.videos v
cross join unnest(array['c0c0c0c0-0000-0000-0000-00000000005a', 'c0c0c0c0-0000-0000-0000-00000000007a']::uuid[]) c;
-- the draft course lists a video that must never count
insert into public.walkthrough_course_items(course_id, course_version, video_id, video_version, position)
values ('c0c0c0c0-0000-0000-0000-0000000000d1', 1, 'aaaaaaaa-0000-0000-0000-000000000301', 1, 1);

-- Learners (school 1111, medical: eligible for Room 101 shared to every school).
insert into public.profiles(id, role, school_id, learner_program) values
  ('00000000-0000-0000-0000-0000000000e1', 'student',   '11111111-1111-1111-1111-111111111111', 'medical'),  -- S1 main path
  ('00000000-0000-0000-0000-0000000000e2', 'student',   '11111111-1111-1111-1111-111111111111', 'medical'),  -- S2 race
  ('00000000-0000-0000-0000-0000000000e3', 'student',   '11111111-1111-1111-1111-111111111111', 'medical'),  -- S3 ack-only
  ('00000000-0000-0000-0000-0000000000e4', 'test_user', '11111111-1111-1111-1111-111111111111', 'medical'),  -- T2
  ('00000000-0000-0000-0000-0000000000e5', 'student',   '11111111-1111-1111-1111-111111111111', 'medical'),  -- S5 reached-end rules
  ('00000000-0000-0000-0000-0000000000e6', 'test_user', '11111111-1111-1111-1111-111111111111', 'medical'),  -- T3 locked start
  ('00000000-0000-0000-0000-0000000000e7', 'test_user', '11111111-1111-1111-1111-111111111111', 'medical'),  -- T4 regular Test Room attempt
  ('00000000-0000-0000-0000-0000000000e8', 'test_user', '11111111-1111-1111-1111-111111111111', 'medical');  -- T5 race
-- Legacy acknowledgment "completions" (synthetic 0..duration) for S3 and T2: must NOT satisfy the gate.
insert into public.walkthrough_progress(user_id, video_id, video_version, position_seconds, watched_intervals, completion_method, completed_at, last_activity_at)
select u, v.video_id, 1, 40, '[{"start":0,"end":40}]', 'acknowledgment', now() - interval '30 days', now() - interval '30 days'
from llpg_test.videos v cross join unnest(array['00000000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000000e4']::uuid[]) u;

-- Digests: every row of every existing public table, and every object.
create function llpg_test.rows_digest() returns text language plpgsql as $$
declare t text; acc text := ''; part text;
begin
  for t in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
             and c.relname not in ('walkthrough_playback_coverage', 'learning_library_test_room_attempts') order by c.relname loop
    execute format('select coalesce(md5(string_agg(x::text, ''|'' order by x::text)), '''') from public.%I x', t) into part;
    acc := acc || t || ':' || part || ';';
  end loop;
  return md5(acc);
end $$;
create function llpg_test.objects_digest() returns text language sql as $$
  select md5(string_agg(x, E'\n' order by x)) from (
    select 'fn ' || p.oid::regprocedure::text || ' ' || pg_get_functiondef(p.oid) || ' acl=' || coalesce(p.proacl::text, '')
      from pg_proc p where p.pronamespace = 'public'::regnamespace
       and p.proname not in ('get_learning_library_practice_card', 'start_learning_library_practice_card',
         'record_walkthrough_playback', 'get_walkthrough_playback_progress', 'learning_library_playback_videos', 'learning_library_playback_gate',
         'start_learning_library_test_room_practice', 'learning_library_test_room_card_room', 'learning_library_test_room_open_attempt')
    union all select 'pol ' || tablename || '.' || policyname || ' ' || cmd || ' ' || roles::text || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '')
      from pg_policies where schemaname = 'public'
    union all select 'trg ' || pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
    union all select 'acl ' || c.relname || ' ' || coalesce(c.relacl::text, '') from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname not in ('walkthrough_playback_coverage', 'learning_library_test_room_attempts')
    union all select 'col ' || table_name || '.' || column_name || ' ' || data_type || ' ' || coalesce(column_default, '') || ' ' || is_nullable
      from information_schema.columns where table_schema = 'public' and table_name not in ('walkthrough_playback_coverage', 'learning_library_test_room_attempts')
  ) s(x)
$$;
-- Card function definitions + grants as shipped by 20261209230000 (rollback must restore them).
create function llpg_test.card_fn_digest() returns text language sql as $$
  select md5(string_agg(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, ''), '|' order by p.proname))
  from pg_proc p where p.pronamespace = 'public'::regnamespace
   and p.proname in ('get_learning_library_practice_card', 'start_learning_library_practice_card')
$$;
-- Simulated wall clock: age the caller's last accepted report (superuser-owned).
create function llpg_test.backdate(sub uuid, secs numeric) returns void language plpgsql security definer as $$
begin
  update public.walkthrough_playback_coverage set last_reported_at = last_reported_at - make_interval(secs => secs::double precision)
  where user_id = sub;
end $$;
-- Real playback of a whole 40 s video in honest chunks, as the current caller.
create function llpg_test.watch(v uuid) returns jsonb language plpgsql as $$
declare r jsonb; sub uuid := auth.uid();
begin
  r := public.record_walkthrough_playback(v, 1, 0, 10);
  perform llpg_test.backdate(sub, 15);
  r := public.record_walkthrough_playback(v, 1, 10, 40);
  perform llpg_test.backdate(sub, 15);
  return r;
end $$;
grant execute on all functions in schema llpg_test to anon, authenticated;
grant select on all tables in schema llpg_test to authenticated;

-- The card suite ends with its data rollback (card disabled); re-enable Room 101 as in production.
update public.learning_library_practice_card set enabled = true where room_id = 9101;

create table llpg_test.assign_before as select * from public.student_room_assignments;
create table llpg_test.before as select llpg_test.rows_digest() as rows_digest, llpg_test.objects_digest() as objects_digest,
  llpg_test.card_fn_digest() as card_fn_digest, (select count(*) from public.student_room_assignments) as assignments;
do $$ begin
  if not exists (select 1 from public.learning_library_practice_card where enabled and room_id = 9101) then raise exception 'pre: card must be enabled for 9101'; end if;
end $$;
select 'learning library playback gate pre-migration: ok';
