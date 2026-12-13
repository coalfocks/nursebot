-- ISOLATED p87vit PREVIEW SEED. Synthetic only; never run on a shared database.
\set ON_ERROR_STOP on
insert into public.schools (id, name, slug) values
  ('5c000000-0000-4000-8000-000000000001', 'Synthetic School 1', 'syn-school-1'),
  ('5c000000-0000-4000-8000-000000000002', 'Synthetic School 2', 'syn-school-2');
insert into public.profiles (id, email, full_name, role, school_id, is_admin, learner_program) values
  ('b7000000-0000-4000-8000-0000000000a1', 'p87vit.testuser.a@example.test', 'Test User A (School 1)', 'test_user', '5c000000-0000-4000-8000-000000000001', false, 'medical'),
  ('b7000000-0000-4000-8000-0000000000b1', 'p87vit.learner.b@example.test', 'Learner B (School 1)', 'student', '5c000000-0000-4000-8000-000000000001', false, 'medical'),
  ('b7000000-0000-4000-8000-0000000000c1', 'p87vit.learner.c@example.test', 'Learner C (School 2)', 'student', '5c000000-0000-4000-8000-000000000002', false, 'medical'),
  ('b7000000-0000-4000-8000-0000000000d1', 'p87vit.admin.school1@example.test', 'School 1 Admin', 'school_admin', '5c000000-0000-4000-8000-000000000001', true, 'medical'),
  ('b7000000-0000-4000-8000-0000000000d2', 'p87vit.admin.school2@example.test', 'School 2 Admin', 'school_admin', '5c000000-0000-4000-8000-000000000002', true, 'medical'),
  ('b7000000-0000-4000-8000-0000000000e1', 'p87vit.superadmin@example.test', 'Preview Super Admin', 'super_admin', '5c000000-0000-4000-8000-000000000001', true, 'medical');
insert into public.patients (id, first_name, last_name, mrn, gender, date_of_birth, admission_date, weight_kg, code_status, service, attending_physician) values
  ('9b000000-0000-4000-8000-000000000001', 'PLACEHOLDER', 'Synthetic Vitals Patient', 'SYN-VIT-001', 'Female', '1990-01-01', '2026-12-13', 70, 'Full code', 'Medicine (PLACEHOLDER)', 'PLACEHOLDER Attending'),
  ('9b000000-0000-4000-8000-000000000002', 'PLACEHOLDER', 'Synthetic Other Patient', 'SYN-VIT-002', 'Male', '1985-01-01', '2026-12-13', 80, 'Full code', 'Medicine (PLACEHOLDER)', 'PLACEHOLDER Attending');
-- Room X stage A (3101) -> stage B (3102, continues_from 3101). Room Y (3201) shares the same patient as X.
insert into public.rooms (id, room_number, patient_id, is_active, learner_program, objective, case_goals, available_school_ids) overriding system value values
  (3101, 'SYN-VIT-XA', '9b000000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER stage A', 'PLACEHOLDER', array['5c000000-0000-4000-8000-000000000001'::uuid, '5c000000-0000-4000-8000-000000000002'::uuid]),
  (3102, 'SYN-VIT-XB', '9b000000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER stage B (continues A)', 'PLACEHOLDER', array['5c000000-0000-4000-8000-000000000001'::uuid, '5c000000-0000-4000-8000-000000000002'::uuid]),
  (3201, 'SYN-VIT-Y', '9b000000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER room Y (same patient)', 'PLACEHOLDER', array['5c000000-0000-4000-8000-000000000001'::uuid, '5c000000-0000-4000-8000-000000000002'::uuid]);
update public.rooms set continues_from = 3101 where id = 3102;
update public.patients set room_id = 3102 where id = '9b000000-0000-4000-8000-000000000001';
-- Legacy room-scoped vitals (no flowsheet columns). t1 < t2 < t3 in stage B; one stage-A reading; one room-Y reading.
insert into public.vital_signs (id, patient_id, room_id, override_scope, timestamp, temperature, blood_pressure_systolic, blood_pressure_diastolic, heart_rate, respiratory_rate, oxygen_saturation, pain, oxygen_device, oxygen_flow_lpm, created_at, updated_at) values
  ('7c000000-0000-4000-8000-0000000000a1', '9b000000-0000-4000-8000-000000000001', 3101, 'room', '2026-12-12T06:00:00.123456Z', 36.7, 128, 82, 88, 16, 97, 2, 'Room air', 0, '2026-12-12T06:00:01Z', '2026-12-12T06:00:01Z'),
  ('7c000000-0000-4000-8000-0000000000b1', '9b000000-0000-4000-8000-000000000001', 3102, 'room', '2026-12-12T08:00:00Z', 98.6, 120, 80, 112, 22, 93, 6, 'Nasal cannula', 2, '2026-12-12T08:00:01Z', '2026-12-12T08:00:01Z'),
  ('7c000000-0000-4000-8000-0000000000b2', '9b000000-0000-4000-8000-000000000001', 3102, 'room', '2026-12-12T09:00:00Z', 99.1, 118, 76, 104, 20, 94, 3, 'Nasal cannula', 4, '2026-12-12T09:00:01Z', '2026-12-12T09:00:01Z'),
  ('7c000000-0000-4000-8000-0000000000b3', '9b000000-0000-4000-8000-000000000001', 3102, 'room', '2026-12-12T10:00:00Z', 98.2, 116, 74, 92, 18, 96, 0, 'Room air', 0, '2026-12-12T10:00:01Z', '2026-12-12T10:00:01Z'),
  ('7c000000-0000-4000-8000-0000000000f1', '9b000000-0000-4000-8000-000000000001', 3201, 'room', '2026-12-12T07:30:00Z', 37.2, 130, 85, 99, 19, 95, 4, 'Simple mask', 6, '2026-12-12T07:30:01Z', '2026-12-12T07:30:01Z');
-- Attempts on room X stage B: completed earlier attempt, in-progress attempt (started before any edit),
-- a not-yet-started attempt (will pick up edits), learner C (other school) attempt.
insert into public.student_room_assignments (id, student_id, room_id, school_id, assigned_by, status, is_sandbox, learner_program, case_started_at, completed_at) values
  ('a7000000-0000-4000-8000-0000000000a0', 'b7000000-0000-4000-8000-0000000000a1', 3102, '5c000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-0000000000e1', 'completed', false, 'medical', '2026-12-12T20:00:00Z', '2026-12-12T21:00:00Z'),
  ('a7000000-0000-4000-8000-0000000000a1', 'b7000000-0000-4000-8000-0000000000a1', 3102, '5c000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-0000000000e1', 'in_progress', false, 'medical', '2026-12-12T01:00:00Z', null),
  ('a7000000-0000-4000-8000-0000000000b1', 'b7000000-0000-4000-8000-0000000000b1', 3102, '5c000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-0000000000e1', 'assigned', false, 'medical', null, null),
  ('a7000000-0000-4000-8000-0000000000c1', 'b7000000-0000-4000-8000-0000000000c1', 3102, '5c000000-0000-4000-8000-000000000002', 'b7000000-0000-4000-8000-0000000000e1', 'in_progress', false, 'medical', '2026-12-12T01:30:00Z', null),
  ('a7000000-0000-4000-8000-0000000000a2', 'b7000000-0000-4000-8000-0000000000a1', 3101, '5c000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-0000000000e1', 'in_progress', false, 'medical', '2026-12-12T01:00:00Z', null),
  ('a7000000-0000-4000-8000-0000000000f1', 'b7000000-0000-4000-8000-0000000000a1', 3201, '5c000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-0000000000e1', 'in_progress', false, 'medical', '2026-12-12T01:00:00Z', null);
