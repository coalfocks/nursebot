-- Rollback for 20261209210000_learning_library_student_course_media.sql.
-- Removes only what that migration added; every pre-existing storage.objects
-- policy is untouched, so the result is exactly the pre-migration policy set.
-- Effect: standard students can no longer sign video/caption files of
-- test_room-audience videos listed by their published course (playback of
-- those videos shows "This video is not ready for playback yet").
begin;
drop policy if exists "published student course walkthrough media readable" on storage.objects;
drop function if exists public.walkthrough_student_course_media_readable(text, text);
commit;
