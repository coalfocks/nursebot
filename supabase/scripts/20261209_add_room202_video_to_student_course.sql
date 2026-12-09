-- DATA SCRIPT (not a migration). NOT RUN. Requires Cole's approval.
-- Rollback: supabase/scripts/20261209_add_room202_video_to_student_course.down.sql
-- Run AFTER 20261209200000_learning_library_student_practice.sql and
-- 20261209210000_learning_library_student_course_media.sql (see the PR #77 apply plan).
--
-- Adds the 7th approved video, ef3cf2ec "03 | Starting a trial case" (Room 202),
-- to the published "Student Learning Library Preview" course (4e6bdaf6, version 1),
-- so a standard learner's published-course grant covers all seven practice videos.
--   * writes ONE walkthrough_course_items row (appended after the current last
--     position, required = true like the other six); nothing else.
--   * does NOT change the video's audience ('test_room'), the Test Room course,
--     the course's status/version/is_mandatory (false: the course never gates cases),
--     enrollments or progress.
-- Idempotent: re-running leaves exactly one such item. Raises (nothing committed)
-- if the course/video are not in the expected state or the course does not end
-- with exactly the seven approved videos.
begin;

do $$
begin
  if not exists (select 1 from public.walkthrough_courses
                 where id = '4e6bdaf6-50b6-4f2f-9a61-5efb6e0d4c71' and version = 1
                   and status = 'published' and audience = 'student' and is_mandatory = false) then
    raise exception 'student course 4e6bdaf6 v1 is not the published, non-mandatory student course; nothing changed';
  end if;
  if not exists (select 1 from public.walkthrough_videos
                 where id = 'ef3cf2ec-2091-4db7-86ac-5910aaced43c' and version = 1 and status = 'published') then
    raise exception 'video ef3cf2ec v1 is not published; nothing changed';
  end if;
end $$;

insert into public.walkthrough_course_items(course_id, course_version, video_id, video_version, position, required)
select '4e6bdaf6-50b6-4f2f-9a61-5efb6e0d4c71', 1, 'ef3cf2ec-2091-4db7-86ac-5910aaced43c', 1,
       coalesce((select max(position) from public.walkthrough_course_items
                 where course_id = '4e6bdaf6-50b6-4f2f-9a61-5efb6e0d4c71' and course_version = 1), -1) + 1,
       true
where not exists (select 1 from public.walkthrough_course_items
                  where course_id = '4e6bdaf6-50b6-4f2f-9a61-5efb6e0d4c71' and course_version = 1
                    and video_id = 'ef3cf2ec-2091-4db7-86ac-5910aaced43c');

do $$
declare n integer;
begin
  select count(distinct item.video_id) into n
  from public.walkthrough_course_items item
  join public.walkthrough_videos video on video.id = item.video_id and video.version = item.video_version
  where item.course_id = '4e6bdaf6-50b6-4f2f-9a61-5efb6e0d4c71' and item.course_version = 1
    and video.status = 'published'
    and item.video_id in (
      '8d70f650-bfad-40d8-b52e-bf39f549db62','ef3cf2ec-2091-4db7-86ac-5910aaced43c',
      '623d49a5-3400-4d32-9a84-3a82b536841c','a25d3424-afdf-42a4-b8e3-ea8652c78e2e',
      '1a004bd9-a257-4fd5-a285-f72ddd501e78','06216dc8-3420-49c3-a10c-dee8455a47db',
      '4580468f-2aec-4fff-9444-6a7ed50ddc9e');
  if n <> 7 then
    raise exception 'student course should list all 7 approved published videos, found %; nothing committed', n;
  end if;
end $$;

commit;
