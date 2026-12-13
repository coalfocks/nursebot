-- ISOLATED p88notes PREVIEW SEED. Synthetic only (no clinical content); never run on a shared database.
\set ON_ERROR_STOP on
insert into public.schools (id, name, slug) values
  ('5c880000-0000-4000-8000-000000000001', 'Synthetic School 1', 'syn-notes-school-1'),
  ('5c880000-0000-4000-8000-000000000002', 'Synthetic School 2', 'syn-notes-school-2');
insert into public.profiles (id, email, full_name, role, school_id, is_admin, learner_program) values
  ('b8800000-0000-4000-8000-0000000000a1', 'p88notes.testuser.a@example.test', 'Test User A (School 1)', 'test_user', '5c880000-0000-4000-8000-000000000001', false, 'medical'),
  ('b8800000-0000-4000-8000-0000000000b1', 'p88notes.learner.b@example.test', 'Learner B (School 1)', 'student', '5c880000-0000-4000-8000-000000000001', false, 'medical'),
  ('b8800000-0000-4000-8000-0000000000c1', 'p88notes.learner.c@example.test', 'Learner C (School 2)', 'student', '5c880000-0000-4000-8000-000000000002', false, 'medical'),
  ('b8800000-0000-4000-8000-0000000000d1', 'p88notes.admin.school1@example.test', 'School 1 Admin', 'school_admin', '5c880000-0000-4000-8000-000000000001', true, 'medical'),
  ('b8800000-0000-4000-8000-0000000000d2', 'p88notes.admin.school2@example.test', 'School 2 Admin', 'school_admin', '5c880000-0000-4000-8000-000000000002', true, 'medical'),
  ('b8800000-0000-4000-8000-0000000000e1', 'p88notes.superadmin@example.test', 'Preview Super Admin', 'super_admin', '5c880000-0000-4000-8000-000000000001', true, 'medical');
insert into public.patients (id, first_name, last_name, mrn, gender, date_of_birth, admission_date, weight_kg, code_status, service, attending_physician) values
  ('9b880000-0000-4000-8000-000000000001', 'PLACEHOLDER', 'Synthetic Notes Patient', 'SYN-NOTES-001', 'Female', '1990-01-01', '2026-12-13', 70, 'Full code', 'PLACEHOLDER service', 'PLACEHOLDER Attending'),
  ('9b880000-0000-4000-8000-000000000002', 'PLACEHOLDER', 'Synthetic Other Patient', 'SYN-NOTES-002', 'Male', '1985-01-01', '2026-12-13', 80, 'Full code', 'PLACEHOLDER service', 'PLACEHOLDER Attending');
-- Stage A (4101) -> stage B (4102, continues_from 4101): two stages sharing patient 1. Room Y (4201): patient 2.
insert into public.rooms (id, room_number, patient_id, school_id, is_active, learner_program, objective, case_goals, available_school_ids) overriding system value values
  (4101, 'SYN-NOTES-A', '9b880000-0000-4000-8000-000000000001', '5c880000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER stage A', 'PLACEHOLDER', array['5c880000-0000-4000-8000-000000000001'::uuid, '5c880000-0000-4000-8000-000000000002'::uuid]),
  (4102, 'SYN-NOTES-B', '9b880000-0000-4000-8000-000000000001', '5c880000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER stage B (continues A)', 'PLACEHOLDER', array['5c880000-0000-4000-8000-000000000001'::uuid, '5c880000-0000-4000-8000-000000000002'::uuid]),
  (4201, 'SYN-NOTES-Y', '9b880000-0000-4000-8000-000000000002', '5c880000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER room Y', 'PLACEHOLDER', array['5c880000-0000-4000-8000-000000000001'::uuid]);
update public.rooms set continues_from = 4101 where id = 4102;
-- Existing EMR notes (must never change): one room note, one learner-written attempt note.
insert into public.clinical_notes (id, patient_id, room_id, assignment_id, override_scope, note_type, title, content, author, signed, record_version, timestamp) values
  ('c8800000-0000-4000-8000-000000000001', '9b880000-0000-4000-8000-000000000001', 4102, null, 'room', 'Progress', 'Synthetic existing room note', 'Synthetic placeholder note (existing).', 'PLACEHOLDER author', false, 1, '2026-12-12T08:00:00Z');
-- Attempts (all not started). OLD is started and completed below, before any opening-note set exists.
insert into public.student_room_assignments (id, student_id, room_id, school_id, assigned_by, status, is_sandbox, learner_program) values
  ('a8800000-0000-4000-8000-0000000000f0', 'b8800000-0000-4000-8000-0000000000a1', 4102, '5c880000-0000-4000-8000-000000000001', 'b8800000-0000-4000-8000-0000000000e1', 'assigned', false, 'medical'),
  ('a8800000-0000-4000-8000-0000000000a1', 'b8800000-0000-4000-8000-0000000000a1', 4102, '5c880000-0000-4000-8000-000000000001', 'b8800000-0000-4000-8000-0000000000e1', 'assigned', false, 'medical'),
  ('a8800000-0000-4000-8000-0000000000a2', 'b8800000-0000-4000-8000-0000000000a1', 4101, '5c880000-0000-4000-8000-000000000001', 'b8800000-0000-4000-8000-0000000000e1', 'assigned', false, 'medical'),
  ('a8800000-0000-4000-8000-0000000000b1', 'b8800000-0000-4000-8000-0000000000b1', 4102, '5c880000-0000-4000-8000-000000000001', 'b8800000-0000-4000-8000-0000000000e1', 'assigned', false, 'medical'),
  ('a8800000-0000-4000-8000-0000000000b2', 'b8800000-0000-4000-8000-0000000000b1', 4101, '5c880000-0000-4000-8000-000000000001', 'b8800000-0000-4000-8000-0000000000e1', 'assigned', false, 'medical'),
  ('a8800000-0000-4000-8000-0000000000b3', 'b8800000-0000-4000-8000-0000000000b1', 4201, '5c880000-0000-4000-8000-000000000001', 'b8800000-0000-4000-8000-0000000000e1', 'assigned', false, 'medical'),
  ('a8800000-0000-4000-8000-0000000000c1', 'b8800000-0000-4000-8000-0000000000c1', 4102, '5c880000-0000-4000-8000-000000000002', 'b8800000-0000-4000-8000-0000000000e1', 'assigned', false, 'medical');
update public.student_room_assignments set status = 'in_progress' where id = 'a8800000-0000-4000-8000-0000000000f0';
update public.student_room_assignments set status = 'completed' where id = 'a8800000-0000-4000-8000-0000000000f0';
insert into public.clinical_notes (id, patient_id, room_id, assignment_id, override_scope, note_type, title, content, author, signed, record_version, timestamp) values
  ('c8800000-0000-4000-8000-000000000002', '9b880000-0000-4000-8000-000000000001', 4102, 'a8800000-0000-4000-8000-0000000000f0', 'assignment', 'Nurse', 'Synthetic learner note', 'Synthetic placeholder learner work.', 'Test User A', true, 2, '2026-12-12T09:00:00Z');
