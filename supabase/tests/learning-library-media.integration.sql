-- Learning Library media suite, step 2 (scratch DB only). Runs after
-- migration 20261209210000_learning_library_student_course_media.sql.
-- Includes the Room 202 course-item data script (twice: idempotent) and its
-- down script. Each failure raises; last line prints "... integration: ok".
\set ON_ERROR_STOP on

-- plpgsql (not inlined): evaluates the actor's visibility exactly once per call.
create function llm_test.seen(who text) returns setof text language plpgsql as $$
begin
  return query select v.bucket_id || ':' || v.name
    from llm_test.visible((select a.id from llm_test.actors a where a.label = who)) v;
end $$;
create function llm_test.files(ids uuid[], kinds text[] default array['mp4', 'vtt']) returns setof text language sql as $$
  select 'walkthrough_videos:' || p from public.walkthrough_videos v,
    lateral (values ('mp4', v.video_path), ('vtt', v.captions_path)) f(kind, p)
  where v.id = any(ids) and f.kind = any(kinds)
$$;
create function llm_test.seven_ids() returns uuid[] language sql immutable as $$ select array[
  '8d70f650-bfad-40d8-b52e-bf39f549db62','ef3cf2ec-2091-4db7-86ac-5910aaced43c',
  '623d49a5-3400-4d32-9a84-3a82b536841c','a25d3424-afdf-42a4-b8e3-ea8652c78e2e',
  '1a004bd9-a257-4fd5-a285-f72ddd501e78','06216dc8-3420-49c3-a10c-dee8455a47db',
  '4580468f-2aec-4fff-9444-6a7ed50ddc9e']::uuid[] $$;

---------------------------------------------------------------------------
-- 1. Hardening and additivity.
---------------------------------------------------------------------------
do $$
declare fn constant text := 'public.walkthrough_student_course_media_readable(text,text)';
begin
  if not (select prosecdef from pg_proc where oid = fn::regprocedure) then raise exception 'helper must be SECURITY DEFINER'; end if;
  if not coalesce((select proconfig @> array['search_path=""'] from pg_proc where oid = fn::regprocedure), false) then
    raise exception 'helper must pin search_path to empty';
  end if;
  if has_function_privilege('anon', fn, 'execute') then raise exception 'anon must not execute the helper'; end if;
  if exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = fn::regprocedure and a.grantee = 0) then
    raise exception 'PUBLIC must not execute the helper';
  end if;
  if not has_function_privilege('authenticated', fn, 'execute') then raise exception 'authenticated needs execute (policy runs as the user)'; end if;
  if (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects')
     <> (select storage_policies from llm_test.before) + 1 then
    raise exception 'exactly one storage.objects policy must be added';
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                 and policyname = 'published student course walkthrough media readable'
                 and permissive = 'PERMISSIVE' and cmd = 'SELECT' and roles = '{authenticated}'
                 and qual like '((bucket_id = ''walkthrough_videos''::text) AND walkthrough_student_course_media_readable(bucket_id, name))') then
    raise exception 'new storage policy shape is wrong: %', (select qual from pg_policies where policyname = 'published student course walkthrough media readable');
  end if;
end $$;
-- Everything that existed before is byte-identical (only the 2 new objects differ).
do $$ begin
  if (select md5(string_agg(x, E'\n' order by x)) from (
        select 'pol ' || schemaname || '.' || tablename || '.' || policyname || ' ' || permissive || ' ' || cmd || ' ' || roles::text
               || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '')
          from pg_policies where schemaname in ('public', 'storage') and policyname <> 'published student course walkthrough media readable'
        union all
        select 'fn ' || p.oid::regprocedure::text || ' ' || pg_get_functiondef(p.oid) || ' acl=' || coalesce(p.proacl::text, '')
          from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname <> 'walkthrough_student_course_media_readable'
        union all
        select 'acl ' || c.oid::regclass::text || ' ' || coalesce(c.relacl::text, '') || ' rls=' || c.relrowsecurity
          from pg_class c where c.relnamespace in ('public'::regnamespace, 'storage'::regnamespace) and c.relkind = 'r') s(x))
     is distinct from (select digest from llm_test.before) then
    raise exception 'a pre-existing policy/function/grant changed';
  end if;
end $$;

---------------------------------------------------------------------------
-- 2. Before the Room 202 course item: student reads the six course videos
--    and their captions; ef3cf2ec (Test Room course only) stays denied.
---------------------------------------------------------------------------
do $$
declare six uuid[] := array(select unnest(llm_test.seven_ids()) except select 'ef3cf2ec-2091-4db7-86ac-5910aaced43c'::uuid);
begin
  if exists (select llm_test.files(six) except select llm_test.seen('A student')) then
    raise exception 'student A must read video+captions of the six course videos; missing %',
      (select array_agg(f) from (select llm_test.files(six) except select llm_test.seen('A student')) m(f));
  end if;
  if exists (select llm_test.files(array['ef3cf2ec-2091-4db7-86ac-5910aaced43c'::uuid]) intersect select llm_test.seen('A student')) then
    raise exception 'student must not read ef3cf2ec files before it is in a student course';
  end if;
end $$;

---------------------------------------------------------------------------
-- 3. Room 202 data script (twice) -> all seven.
---------------------------------------------------------------------------
\ir ../scripts/20261209_add_room202_video_to_student_course.sql
\ir ../scripts/20261209_add_room202_video_to_student_course.sql
do $$ begin
  if (select count(*) from public.walkthrough_course_items where course_id = '4e6bdaf6-50b6-4f2f-9a61-5efb6e0d4c71'
        and video_id = 'ef3cf2ec-2091-4db7-86ac-5910aaced43c') <> 1 then
    raise exception 'room 202 script must be idempotent (exactly one item)';
  end if;
  if (select count(*) from public.walkthrough_course_items where course_id = 'b174b02b-b953-468c-b80a-dcf4456590df') <> 7 then
    raise exception 'Test Room course must be untouched';
  end if;
  if (select audience from public.walkthrough_videos where id = 'ef3cf2ec-2091-4db7-86ac-5910aaced43c') <> 'test_room' then
    raise exception 'video audience must be untouched';
  end if;
end $$;

---------------------------------------------------------------------------
-- 4. Standard students: all seven readable (rows + video + captions); nothing else new.
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ begin
  -- the exact client query (StudentWalkthroughVideos: ids of the course items, published)
  if (select count(*) from public.walkthrough_videos where id = any(llm_test.seven_ids()) and status = 'published') <> 7 then
    raise exception 'student must read all seven course video rows';
  end if;
  if exists (select 1 from public.walkthrough_videos where status <> 'published') then raise exception 'student read a draft video row'; end if;
  if exists (select 1 from public.walkthrough_videos where id in ('bbbbbbbb-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000005')) then
    raise exception 'student read a video outside a published student/both course';
  end if;
end $$;
reset role;
do $$
declare who text;
begin
  foreach who in array array['A student', 'D student S2', 'C nursing student'] loop
    if exists (select llm_test.files(llm_test.seven_ids()) except select llm_test.seen(who)) then
      raise exception '% must read video+captions of all seven; missing %', who,
        (select array_agg(f) from (select llm_test.files(llm_test.seven_ids()) except select llm_test.seen(who)) m(f));
    end if;
    -- Exactly what the grant rule allows, compared with the pre-migration set:
    -- new = files of published videos in published student/both courses.
    if exists (
      select llm_test.seen(who)
      except select bucket_id || ':' || name from llm_test.access_before where label = who
      except select 'walkthrough_videos:' || p
               from public.walkthrough_course_items item
               join public.walkthrough_courses course on course.id = item.course_id and course.version = item.course_version
               join public.walkthrough_videos video on video.id = item.video_id and video.version = item.video_version,
               lateral (values (video.video_path), (video.captions_path)) f(p)
              where course.status = 'published' and course.audience in ('student', 'both') and video.status = 'published') then
      raise exception '% gained access outside the published student course grant: %', who,
        (select array_agg(x) from (select llm_test.seen(who) except select bucket_id || ':' || name from llm_test.access_before where label = who) n(x));
    end if;
    -- Explicit denials.
    if exists (select 1 from llm_test.seen(who) s(f) where f in (
        select llm_test.files(array['aaaaaaaa-0000-0000-0000-0000000000d0'::uuid])                 -- draft video in the course
        union all select llm_test.files(array['bbbbbbbb-0000-0000-0000-000000000001'::uuid])        -- admin course
        union all select llm_test.files(array['bbbbbbbb-0000-0000-0000-000000000002'::uuid])        -- draft student course
        union all select llm_test.files(array['bbbbbbbb-0000-0000-0000-000000000005'::uuid])        -- archived student course
        union all select llm_test.files(array['bbbbbbbb-0000-0000-0000-000000000004'::uuid], array['vtt']))) then  -- no course: captions not granted
      raise exception '% read a draft/admin/unpublished/non-course file', who;
    end if;
    if exists (select 1 from llm_test.seen(who) s(f)
               where f like 'fixture\_private:%' or f like 'imaging\_studies:%'
                  or f like '%.bak' or f like '%/x' or f like 'walkthrough\_videos:x/%' or f like '%thumbnail.png'
                  or f = 'walkthrough_videos:' || upper((select video_path from public.walkthrough_videos where id = '8d70f650-bfad-40d8-b52e-bf39f549db62'))) then
      raise exception '% read a path/bucket probe', who;
    end if;
  end loop;
  -- The published BOTH course is part of the grant (same rule as course reads).
  if not exists (select llm_test.files(array['bbbbbbbb-0000-0000-0000-000000000003'::uuid]) intersect select llm_test.seen('A student')) then
    raise exception 'published both-audience course media should be granted';
  end if;
end $$;

---------------------------------------------------------------------------
-- 5. Test Room learners, admins, no-profile users and anon: exactly as before.
---------------------------------------------------------------------------
do $$
declare who text;
begin
  foreach who in array array['T test_user', 'school_admin', 'no profile', 'anon'] loop
    if exists (select llm_test.seen(who) except select bucket_id || ':' || name from llm_test.access_before where label = who)
       or exists (select bucket_id || ':' || name from llm_test.access_before where label = who except select llm_test.seen(who)) then
      raise exception '% storage access changed', who;
    end if;
  end loop;
  if exists (select llm_test.files(llm_test.seven_ids(), array['mp4']) except select llm_test.seen('T test_user')) then
    raise exception 'test user must still read the seven Test Room video files';
  end if;
  if exists (select 1 from llm_test.seen('anon') s(f) where f not like 'room\_pdfs:%') then raise exception 'anon reads non-public objects'; end if;
end $$;
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000f');
do $$ begin
  if (select count(*) from public.walkthrough_videos where id = any(llm_test.seven_ids()) and audience = 'test_room' and status = 'published') <> 7 then
    raise exception 'test user must still read the seven Test Room video rows';
  end if;
end $$;
reset role;
set role anon;
select llp_test.act_as(null);
do $$ begin
  if llp_test.sqlstate_of('select public.walkthrough_student_course_media_readable(''walkthrough_videos'', ''x'')') not like '42501%' then
    raise exception 'anon must not execute the helper';
  end if;
end $$;
reset role;

---------------------------------------------------------------------------
-- 6. The helper, called directly, answers only for the caller.
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000f');  -- test_user
do $$ begin
  if public.walkthrough_student_course_media_readable('walkthrough_videos',
       (select video_path from public.walkthrough_videos where id = '8d70f650-bfad-40d8-b52e-bf39f549db62')) then
    raise exception 'helper must be false for non-students';
  end if;
end $$;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ begin
  if public.walkthrough_student_course_media_readable('room_pdfs',
       'f-8d70f650/8d70f650-bfad-40d8-b52e-bf39f549db62.mp4') then
    raise exception 'helper must be false for other buckets';
  end if;
end $$;
reset role;

---------------------------------------------------------------------------
-- 7. Documents the PRODUCTION-ONLY drift policy "Enable read access for all
--    users" (storage.objects, SELECT, PUBLIC, USING true; not in any
--    migration): with it, anon can see every walkthrough_videos object, so
--    the bucket's privacy is not enforced on prod regardless of this PR.
--    Rolled back; nothing persists.
---------------------------------------------------------------------------
begin;
create policy "Enable read access for all users" on storage.objects for select to public using (true);
do $$ begin
  if not exists (select 1 from llm_test.seen('anon') s(f) where f like 'walkthrough\_videos:%') then
    raise exception 'drift demo: expected anon to see walkthrough objects with the prod drift policy';
  end if;
  raise notice 'prod drift policy demo: anon sees % walkthrough_videos objects', (select count(*) from llm_test.seen('anon') s(f) where f like 'walkthrough\_videos:%');
end $$;
rollback;

---------------------------------------------------------------------------
-- 8. Room 202 down script: ef3cf2ec files denied to students again, six stay.
---------------------------------------------------------------------------
\ir ../scripts/20261209_add_room202_video_to_student_course.down.sql
\ir ../scripts/20261209_add_room202_video_to_student_course.down.sql
do $$ begin
  if exists (select llm_test.files(array['ef3cf2ec-2091-4db7-86ac-5910aaced43c'::uuid]) intersect select llm_test.seen('A student')) then
    raise exception 'after the down script ef3cf2ec must be denied to students';
  end if;
  if (select count(*) from (select llm_test.files(llm_test.seven_ids()) intersect select llm_test.seen('A student')) k) <> 12 then
    raise exception 'after the down script the six other videos (12 files) must stay readable';
  end if;
end $$;
\ir ../scripts/20261209_add_room202_video_to_student_course.sql

select 'learning library media integration: ok';
