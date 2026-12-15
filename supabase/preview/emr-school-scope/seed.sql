-- ISOLATED p95emr PREVIEW ONLY. Synthetic grading/learner assignments on top of the admin-patients preview seed
-- (which already gives 76 charts, Admin > Patients 65 for Academy A and 60 for Academy B). Adds no patients.
insert into public.student_room_assignments (id, student_id, room_id, assigned_by, status, school_id, completed_at, grade)
values
  -- Learner A: completed (graded) assignment on a SHARED teaching chart (room 201, Content Library, all schools).
  ('95e00000-0000-4000-8000-0000000000a1', 'b9100000-0000-4000-8000-000000000006', 53, 'b9100000-0000-4000-8000-000000000003',
   'completed', 'a0000000-0000-4000-8000-00000000000a', now() - interval '1 hour', 87),
  -- Learner B: assigned on a shared teaching chart (room 202) and on school B's private room (B-PRIV).
  ('95e00000-0000-4000-8000-0000000000b1', 'b9100000-0000-4000-8000-000000000007', 54, 'b9100000-0000-4000-8000-000000000004',
   'assigned', 'a0000000-0000-4000-8000-00000000000b', null, null),
  ('95e00000-0000-4000-8000-0000000000b2', 'b9100000-0000-4000-8000-000000000007', 208, 'b9100000-0000-4000-8000-000000000004',
   'assigned', 'a0000000-0000-4000-8000-00000000000b', null, null)
on conflict (id) do nothing;
-- The base fixture leaves Student B's learner_program NULL, which hides every assigned room from them under the
-- "Students view assigned rooms" policy. Give the synthetic learner a program so learner B QA is meaningful.
update public.profiles set learner_program = 'medical'
where id = 'b9100000-0000-4000-8000-000000000007' and learner_program is null;
