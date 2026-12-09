-- Learning Library media suite, step 1 (scratch DB only, never the shared project).
-- Runs AFTER the PR #77 practice suite (fixture + media fixture, pre, migration
-- 20261209200000, data script, integration) and BEFORE migration
-- 20261209210000_learning_library_student_course_media.sql. Order:
-- supabase/tests/run-learning-library-media.sh.
-- Seeds media paths, storage objects and probes, then records (a) a digest of
-- every storage/public policy and public function and (b) exactly which
-- storage objects each actor can SELECT (the check storage runs before it
-- signs a URL), so the suite can prove additivity and an exact rollback.
\set ON_ERROR_STOP on

create schema llm_test;
grant usage on schema llm_test to anon, authenticated;

-- Probe videos/courses (the PR #77 pre-suite already seeded the seven
-- production video ids as published test_room videos, the Test Room course
-- with all seven and the student course with six + probes + a draft video).
insert into public.profiles(id, role, school_id, learner_program) values
  ('00000000-0000-0000-0000-0000000000c1', 'student', '11111111-1111-1111-1111-111111111111', 'nursing');  -- C: nursing student
insert into public.walkthrough_videos(id, status, audience, onboarding_eligible) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'published', 'admin',     true),   -- only in a published ADMIN course
  ('bbbbbbbb-0000-0000-0000-000000000002', 'published', 'test_room', false),  -- only in a DRAFT student course
  ('bbbbbbbb-0000-0000-0000-000000000003', 'published', 'test_room', false),  -- in a published BOTH course
  ('bbbbbbbb-0000-0000-0000-000000000004', 'published', 'student',   true),   -- audience student, in NO course
  ('bbbbbbbb-0000-0000-0000-000000000005', 'published', 'test_room', false);  -- in an ARCHIVED student course
insert into public.walkthrough_courses(id, status, audience) values
  ('cccccccc-0000-0000-0000-000000000001', 'published', 'admin'),
  ('cccccccc-0000-0000-0000-000000000002', 'draft',     'student'),
  ('cccccccc-0000-0000-0000-000000000003', 'published', 'both'),
  ('cccccccc-0000-0000-0000-000000000005', 'archived',  'student');
insert into public.walkthrough_course_items(course_id, course_version, video_id, video_version, position) values
  ('cccccccc-0000-0000-0000-000000000001', 1, 'bbbbbbbb-0000-0000-0000-000000000001', 1, 0),
  ('cccccccc-0000-0000-0000-000000000002', 1, 'bbbbbbbb-0000-0000-0000-000000000002', 1, 0),
  ('cccccccc-0000-0000-0000-000000000003', 1, 'bbbbbbbb-0000-0000-0000-000000000003', 1, 0),
  ('cccccccc-0000-0000-0000-000000000005', 1, 'bbbbbbbb-0000-0000-0000-000000000005', 1, 0);

-- Media paths: every video gets <folder>/<id>.mp4 and a caption file <folder>/<id>.vtt.
update public.walkthrough_videos
   set video_path = 'f-' || left(id::text, 8) || '/' || id || '.mp4',
       captions_path = 'f-' || left(id::text, 8) || '/' || id || '.vtt';
insert into storage.objects(bucket_id, name)
select 'walkthrough_videos', p from public.walkthrough_videos v, unnest(array[v.video_path, v.captions_path]) p;
-- Path/bucket probes around a granted file (video 8d70f650): never granted by the new policy.
insert into storage.objects(bucket_id, name)
select b, n from (select video_path from public.walkthrough_videos where id = '8d70f650-bfad-40d8-b52e-bf39f549db62') v,
  lateral (values
    ('walkthrough_videos', v.video_path || '.bak'),
    ('walkthrough_videos', v.video_path || '/x'),
    ('walkthrough_videos', 'x/' || v.video_path),
    ('walkthrough_videos', upper(v.video_path)),
    ('walkthrough_videos', 'f-8d70f650/thumbnail.png'),
    ('fixture_private',    v.video_path),
    ('imaging_studies',    v.video_path),
    ('room_pdfs',          'room-201.pdf')) t(b, n);

-- Visibility of storage objects as each actor (what createSignedUrl checks).
create function llm_test.visible(actor uuid) returns table(bucket_id text, name text)
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(actor::text, ''), true);
  if actor is null then execute 'set local role anon'; else execute 'set local role authenticated'; end if;
  return query select o.bucket_id, o.name from storage.objects o;
  execute 'reset role';
end $$;
create table llm_test.actors(label text primary key, id uuid);
insert into llm_test.actors values
  ('A student',        '00000000-0000-0000-0000-00000000000a'),
  ('D student S2',     '00000000-0000-0000-0000-00000000000d'),
  ('C nursing student','00000000-0000-0000-0000-0000000000c1'),
  ('T test_user',      '00000000-0000-0000-0000-00000000000f'),
  ('school_admin',     '00000000-0000-0000-0000-0000000000ad'),
  ('no profile',       '00000000-0000-0000-0000-00000000dead'),
  ('anon',             null);
create function llm_test.snapshot() returns table(label text, bucket_id text, name text)
language sql as $$
  select a.label, v.bucket_id, v.name from llm_test.actors a, lateral llm_test.visible(a.id) v
$$;
create table llm_test.access_before as select * from llm_test.snapshot();

create function llm_test.digest() returns text language sql as $$
  select md5(string_agg(x, E'\n' order by x)) from (
    select 'pol ' || schemaname || '.' || tablename || '.' || policyname || ' ' || permissive || ' ' || cmd || ' ' || roles::text
           || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '')
      from pg_policies where schemaname in ('public', 'storage')
    union all
    select 'fn ' || p.oid::regprocedure::text || ' ' || pg_get_functiondef(p.oid) || ' acl=' || coalesce(p.proacl::text, '')
      from pg_proc p where p.pronamespace = 'public'::regnamespace
    union all
    select 'acl ' || c.oid::regclass::text || ' ' || coalesce(c.relacl::text, '') || ' rls=' || c.relrowsecurity
      from pg_class c where c.relnamespace in ('public'::regnamespace, 'storage'::regnamespace) and c.relkind = 'r'
  ) s(x)
$$;
create table llm_test.before as select llm_test.digest() as digest,
  (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects') as storage_policies;

-- Baseline facts the integration relies on.
do $$
declare n int;
begin
  select count(*) into n from llm_test.access_before where label = 'A student' and bucket_id = 'walkthrough_videos';
  if n <> 1 then raise exception 'pre: student should see only the audience=student video file, saw %', n; end if;  -- bbbb..04 mp4 (no captions)
  select count(*) into n from llm_test.access_before where label = 'T test_user' and bucket_id = 'walkthrough_videos';
  if n <> (select count(*) from public.walkthrough_videos where status = 'published' and audience = 'test_room') then
    raise exception 'pre: test user should see every published test_room video file (not captions), saw %', n;
  end if;
  if exists (select 1 from llm_test.access_before where label = 'anon' and bucket_id <> 'room_pdfs') then
    raise exception 'pre: anon sees non-public objects';
  end if;
end $$;
select 'learning library media pre: ok';
