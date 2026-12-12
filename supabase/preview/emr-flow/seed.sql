-- ISOLATED p85mon PREVIEW SEED. Synthetic only; never run on a shared database. Authored text is PLACEHOLDER.
\set ON_ERROR_STOP on
insert into public.schools (id, name, slug) values
  ('5c000000-0000-4000-8000-000000000001', 'Synthetic School 1', 'syn-school-1'),
  ('5c000000-0000-4000-8000-000000000002', 'Synthetic School 2', 'syn-school-2');
insert into public.profiles (id, email, full_name, role, school_id, is_admin, learner_program) values
  ('a0000000-0000-4000-8000-0000000000a1', 'p85mon.testuser.a@example.test', 'Test User A (School 1)', 'test_user', '5c000000-0000-4000-8000-000000000001', false, 'medical'),
  ('a0000000-0000-4000-8000-0000000000b1', 'p85mon.learner.b@example.test', 'Learner B (School 1)', 'student', '5c000000-0000-4000-8000-000000000001', false, 'medical'),
  ('a0000000-0000-4000-8000-0000000000c1', 'p85mon.learner.c@example.test', 'Learner C (School 2)', 'student', '5c000000-0000-4000-8000-000000000002', false, 'medical'),
  ('a0000000-0000-4000-8000-0000000000d1', 'p85mon.admin.school1@example.test', 'School 1 Admin', 'school_admin', '5c000000-0000-4000-8000-000000000001', true, 'medical'),
  ('a0000000-0000-4000-8000-0000000000d2', 'p85mon.admin.school2@example.test', 'School 2 Admin', 'school_admin', '5c000000-0000-4000-8000-000000000002', true, 'medical'),
  ('a0000000-0000-4000-8000-0000000000e1', 'p85mon.superadmin@example.test', 'Preview Super Admin', 'super_admin', '5c000000-0000-4000-8000-000000000001', true, 'medical');
insert into public.patients (id, first_name, last_name, mrn, gender, date_of_birth, admission_date, weight_kg, code_status, service, attending_physician) values
  ('9a000000-0000-4000-8000-000000002005', 'PLACEHOLDER', 'Synthetic L&D Patient', 'SYN-LD05A-001', 'Female', '1996-03-03', '2026-12-12', 78, 'Full code', 'Labor & Delivery (PLACEHOLDER)', 'PLACEHOLDER Attending'),
  ('9a000000-0000-4000-8000-000000002006', 'PLACEHOLDER', 'Synthetic Control Patient', 'SYN-NOMON-001', 'Female', '1990-05-05', '2026-12-12', 70, 'Full code', 'Medicine (PLACEHOLDER)', 'PLACEHOLDER Attending');
insert into public.rooms (id, room_number, patient_id, is_active, learner_program, objective, case_goals, available_school_ids) overriding system value values
  (2005, 'SYN-LD05A', '9a000000-0000-4000-8000-000000002005', true, 'medical', 'PLACEHOLDER: synthetic L&D 05 A-equivalent room (monitoring preview)', 'PLACEHOLDER. No case content.', array['5c000000-0000-4000-8000-000000000001'::uuid, '5c000000-0000-4000-8000-000000000002'::uuid]),
  (2006, 'SYN-NOMON', '9a000000-0000-4000-8000-000000002006', true, 'medical', 'PLACEHOLDER: synthetic room without monitoring (control)', 'PLACEHOLDER. No case content.', array['5c000000-0000-4000-8000-000000000001'::uuid, '5c000000-0000-4000-8000-000000000002'::uuid]);
update public.patients set room_id = 2005 where id = '9a000000-0000-4000-8000-000000002005';
update public.patients set room_id = 2006 where id = '9a000000-0000-4000-8000-000000002006';
-- Baseline chart rows for the room (copied per assignment by the Test Rooms stand-in below).
insert into public.vital_signs (id, patient_id, room_id, timestamp, temperature, blood_pressure_systolic, blood_pressure_diastolic, heart_rate, respiratory_rate, oxygen_saturation, pain, override_scope) values
  ('7a000000-0000-4000-8000-000000000001', '9a000000-0000-4000-8000-000000002005', 2005, now() - interval '30 minutes', 36.9, 118, 74, 84, 16, 98, 3, 'baseline');
insert into public.clinical_notes (id, patient_id, room_id, note_type, title, content, author, signed, timestamp, override_scope, record_version) values
  ('7b000000-0000-4000-8000-000000000001', '9a000000-0000-4000-8000-000000002005', 2005, 'H&P', 'PLACEHOLDER admission note', 'PLACEHOLDER synthetic note text. Not authored case content.', 'PLACEHOLDER Attending', true, now() - interval '1 hour', 'baseline', 1);
insert into public.emr_monitoring_room_configs (room_id, config, config_version, updated_by) values
  (2005, '{"version":1,"enabled":true,"fetalChannelsEnabled":true,"seed":1101,"stageDurationSec":2400,"fhr":{"baselineBpm":140,"variability":"moderate"},"maternal":{"baselineBpm":84,"variabilityBpm":6},"contractions":{"firstStartSec":60,"intervalSec":180,"durationSec":80,"peakActivity":65,"restingActivity":10,"count":null},"oximetry":{"startSpo2":98,"startSupport":{"kind":"room_air"},"points":[{"id":"s1-p1","atSec":600,"spo2":97},{"id":"s1-p2","atSec":900,"spo2":93},{"id":"s1-p3","atSec":1080,"spo2":92},{"id":"s1-p4","atSec":1320,"spo2":96},{"id":"s1-p5","atSec":2000,"spo2":97}],"supportChanges":[{"id":"s1-a1","atSec":1080,"support":{"kind":"device","device":"nasal_cannula","flowLpm":2,"fio2Pct":null}}],"orders":[{"id":"s1-o1","atSec":960,"support":{"kind":"device","device":"nasal_cannula","flowLpm":2,"fio2Pct":null}},{"id":"s1-o2","atSec":1500,"support":{"kind":"device","device":"nasal_cannula","flowLpm":4,"fio2Pct":null}}]},"events":[{"id":"s1-acc","kind":"acceleration","startSec":20,"durationSec":40,"amplitudeBpm":18},{"id":"s1-late1","kind":"late_decel","startSec":0,"durationSec":100,"amplitudeBpm":30,"contractionIndex":4},{"id":"s1-late2","kind":"late_decel","startSec":0,"durationSec":100,"amplitudeBpm":40,"contractionIndex":5},{"id":"s1-late3","kind":"late_decel","startSec":0,"durationSec":110,"amplitudeBpm":50,"contractionIndex":6}],"gaps":[{"id":"s1-gap","channel":"toco","startSec":1500,"durationSec":40},{"id":"s1-spo2-gap","channel":"spo2","startSec":1700,"durationSec":35}]}'::jsonb, 1, 'a0000000-0000-4000-8000-0000000000e1');
-- Pre-existing assignments for the isolation matrix: B (same school) and C (other school) each have their own SYN-LD05A assignment.
insert into public.student_room_assignments (id, student_id, room_id, school_id, assigned_by, status, is_sandbox, learner_program) values
  ('a5000000-0000-4000-8000-0000000000b1', 'a0000000-0000-4000-8000-0000000000b1', 2005, '5c000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000e1', 'assigned', false, 'medical'),
  ('a5000000-0000-4000-8000-0000000000c1', 'a0000000-0000-4000-8000-0000000000c1', 2005, '5c000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-0000000000e1', 'assigned', false, 'medical');
