-- NOT APPLIED. Requires Cole's approval before it is run against any shared DB.
-- Rollback: supabase/rollbacks/20261209190000_learning_library_student_practice_launches.rollback.sql
--
-- Standard students may self-create a sandbox attempt only in a room registered
-- in walkthrough_sandbox_launches. Today the function is pinned to the
-- 'practice-room-00' slug. This lets any ENABLED launch row (for example
-- 'library-video-<n>') authorize the same insert, with the same school,
-- learner_program, role and active-room checks. No rows are inserted here: a
-- super admin still has to register and enable each launch row explicitly.
create or replace function public.can_launch_configured_student_sandbox(
  requested_student_id uuid,
  requested_room_id bigint,
  requested_school_id uuid
) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.profiles learner
    join public.walkthrough_sandbox_launches launch
      on launch.room_id = requested_room_id
     and launch.enabled = true
    join public.rooms room on room.id = launch.room_id
    where learner.id = (select auth.uid())
      and requested_student_id = learner.id
      and learner.role = 'student'
      and requested_school_id = learner.school_id
      and coalesce(room.is_active, true) = true
      and room.learner_program = learner.learner_program
  );
$$;
