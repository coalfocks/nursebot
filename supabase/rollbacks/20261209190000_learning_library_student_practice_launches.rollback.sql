-- Rollback for 20261209190000_learning_library_student_practice_launches.sql.
-- Restores the production definition captured read-only on 2026-12-09 (Room 00 slug only).
CREATE OR REPLACE FUNCTION public.can_launch_configured_student_sandbox(requested_student_id uuid, requested_room_id bigint, requested_school_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select exists (
    select 1
    from public.profiles learner
    join public.walkthrough_sandbox_launches launch
      on launch.room_id = requested_room_id
     and launch.slug = 'practice-room-00'
     and launch.enabled = true
    join public.rooms room on room.id = launch.room_id
    where learner.id = (select auth.uid())
      and requested_student_id = learner.id
      and learner.role = 'student'
      and requested_school_id = learner.school_id
      and coalesce(room.is_active, true) = true
      and room.learner_program = learner.learner_program
  );
$function$

;
