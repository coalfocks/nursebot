-- Disable the feature without erasing releases, saved assignment text or grades.
begin;
drop trigger if exists pin_post_case_review on public.student_room_assignments;
drop function if exists public.get_completed_assignment_teaching(uuid);
drop function if exists case_review.pin_on_assignment();
commit;
