-- Synthetic seed for the rooms read-only suite (no real people, schools or cases).
\set ON_ERROR_STOP on
insert into public.schools(id, name) values
  ('cccccccc-0000-4000-8000-00000000000a', 'QA Synthetic School A'),
  ('cccccccc-0000-4000-8000-00000000000b', 'QA Synthetic School B'),
  ('cccccccc-0000-4000-8000-00000000000c', 'QA Synthetic Owner School C');
insert into public.profiles(id, email, full_name, role, school_id) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'super@qa.invalid', 'QA Super', 'super_admin', null),
  ('aaaaaaaa-0000-4000-8000-0000000000a1', 'admin-a@qa.invalid', 'QA Admin A', 'school_admin', 'cccccccc-0000-4000-8000-00000000000a'),
  ('aaaaaaaa-0000-4000-8000-0000000000b1', 'admin-b@qa.invalid', 'QA Admin B', 'school_admin', 'cccccccc-0000-4000-8000-00000000000b'),
  ('aaaaaaaa-0000-4000-8000-0000000000a2', 'student-a@qa.invalid', 'QA Student A', 'student', 'cccccccc-0000-4000-8000-00000000000a'),
  ('aaaaaaaa-0000-4000-8000-0000000000b2', 'student-b@qa.invalid', 'QA Student B', 'student', 'cccccccc-0000-4000-8000-00000000000b'),
  ('aaaaaaaa-0000-4000-8000-0000000000a3', 'tester-a@qa.invalid', 'QA Tester A', 'test_user', 'cccccccc-0000-4000-8000-00000000000a');
insert into public.patients(id, first_name, last_name, mrn, date_of_birth, gender, school_id) values
  ('dddddddd-0000-4000-8000-0000000000a1', 'Syn', 'Linked', 'SYN-LINK', '1990-01-01', 'Other', 'cccccccc-0000-4000-8000-00000000000a'),
  ('dddddddd-0000-4000-8000-0000000000f1', 'Syn', 'Free', 'SYN-FREE', '1990-01-01', 'Other', 'cccccccc-0000-4000-8000-00000000000a');
insert into public.rooms(id, room_number, school_id, available_school_ids) values
  (9001, 'QA-OWN-A', 'cccccccc-0000-4000-8000-00000000000a', null),
  (9002, 'QA-SHARED-ALL', 'cccccccc-0000-4000-8000-00000000000c', '{}'),
  (9003, 'QA-LISTED-AB', 'cccccccc-0000-4000-8000-00000000000c', '{cccccccc-0000-4000-8000-00000000000a,cccccccc-0000-4000-8000-00000000000b}'),
  (9004, 'QA-RESTRICTED-B', 'cccccccc-0000-4000-8000-00000000000b', null),
  (9005, 'QA-LISTED-B', 'cccccccc-0000-4000-8000-00000000000c', '{cccccccc-0000-4000-8000-00000000000b}'),
  (9006, '101', 'cccccccc-0000-4000-8000-00000000000c', '{}');
update public.rooms set patient_id = 'dddddddd-0000-4000-8000-0000000000a1' where id = 9001;
insert into public.student_room_assignments(id, student_id, room_id, assigned_by, school_id) values
  ('eeeeeeee-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-0000000000a2', 9003, 'aaaaaaaa-0000-4000-8000-0000000000a1', 'cccccccc-0000-4000-8000-00000000000a'),
  ('eeeeeeee-0000-4000-8000-0000000000b1', 'aaaaaaaa-0000-4000-8000-0000000000b2', 9004, 'aaaaaaaa-0000-4000-8000-0000000000b1', 'cccccccc-0000-4000-8000-00000000000b');
