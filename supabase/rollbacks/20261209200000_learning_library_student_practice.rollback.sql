-- Rollback for 20261209200000_learning_library_student_practice.sql.
-- Removes only what that migration added. Practice ASSIGNMENTS already created
-- (student_room_assignments rows with is_sandbox = true and their
-- manual_mar_assignment_snapshots rows) are deliberately KEPT: they are learner
-- history. Dropping the marker table only means they can no longer open via
-- /practice/:id; they remain readable to their owner through the existing
-- "Students view own assignments" policy and /assignment/:id (gated).
-- Run the data rollback (supabase/scripts/*learning_library_practice_rooms*.down.sql)
-- first only if you want to disable without dropping; dropping the table covers it.
begin;
drop function if exists public.learning_library_practice_attempt(uuid);
drop function if exists public.start_learning_library_practice(uuid, uuid);
drop function if exists public.list_learning_library_practice();
drop function if exists public.learning_library_practice_room(uuid, uuid);
drop policy if exists "published course videos readable by students" on public.walkthrough_videos;
drop table if exists public.learning_library_practice_attempts;
drop table if exists public.learning_library_practice_rooms;
commit;
