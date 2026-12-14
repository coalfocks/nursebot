-- ISOLATED p89fm PREVIEW SEED (fetal monitor UI layout). Synthetic only; never run on a shared database.
-- One school, Super Admin + School Admin + learner A (student) + test user B + learner C. Room 8901 (fetal strip connected from
-- the start, SpO2 on), room 8902 (postpartum: fetal channels off, SpO2 on). The monitoring config is captured into the attempt at
-- Case Start by the production trigger; reset.sh then back-dates the started attempts so a full 10-minute strip is visible.
\set ON_ERROR_STOP on
insert into public.schools (id, name, slug) values ('5c890000-0000-4000-8000-000000000001', 'Synthetic School 1', 'syn-fm-school-1');
insert into public.profiles (id, email, full_name, role, school_id, is_admin, learner_program) values
  ('b8900000-0000-4000-8000-0000000000e1', 'p89fm.superadmin@example.test', 'Preview Super Admin', 'super_admin', '5c890000-0000-4000-8000-000000000001', true, 'medical'),
  ('b8900000-0000-4000-8000-0000000000d1', 'p89fm.admin.school1@example.test', 'School 1 Admin', 'school_admin', '5c890000-0000-4000-8000-000000000001', true, 'medical'),
  ('b8900000-0000-4000-8000-0000000000a1', 'p89fm.learner.a@example.test', 'Learner A (School 1)', 'student', '5c890000-0000-4000-8000-000000000001', false, 'medical'),
  ('b8900000-0000-4000-8000-0000000000b1', 'p89fm.testuser.b@example.test', 'Test User B (School 1)', 'test_user', '5c890000-0000-4000-8000-000000000001', false, 'medical'),
  ('b8900000-0000-4000-8000-0000000000c1', 'p89fm.learner.c@example.test', 'Learner C (School 1)', 'student', '5c890000-0000-4000-8000-000000000001', false, 'medical');
insert into public.patients (id, first_name, last_name, mrn, gender, date_of_birth, admission_date, weight_kg, code_status, service, attending_physician) values
  ('9b890000-0000-4000-8000-000000000001', 'PLACEHOLDER', 'Synthetic Fetal Monitor Patient', 'SYN-FM-001', 'Female', '1994-01-01', '2026-12-14', 72, 'Full code', 'PLACEHOLDER L&D', 'PLACEHOLDER Attending'),
  ('9b890000-0000-4000-8000-000000000002', 'PLACEHOLDER', 'Synthetic Postpartum Patient', 'SYN-FM-002', 'Female', '1992-01-01', '2026-12-14', 70, 'Full code', 'PLACEHOLDER postpartum', 'PLACEHOLDER Attending');
insert into public.rooms (id, room_number, patient_id, school_id, is_active, learner_program, objective, case_goals, available_school_ids) overriding system value values
  (8901, 'SYN-FM-STRIP', '9b890000-0000-4000-8000-000000000001', '5c890000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER fetal strip layout QA', 'PLACEHOLDER', array['5c890000-0000-4000-8000-000000000001'::uuid]),
  (8902, 'SYN-FM-POSTPARTUM', '9b890000-0000-4000-8000-000000000002', '5c890000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER postpartum (fetal off)', 'PLACEHOLDER', array['5c890000-0000-4000-8000-000000000001'::uuid]);
-- Synthetic monitoring configs (fetalStart 'connected' = strip from the start of the stage, as in production rooms).
insert into public.emr_monitoring_room_configs (room_id, config, config_version, updated_by) values
  (8901, '{"version":1,"enabled":true,"fetalChannelsEnabled":true,"fetalStart":"connected","seed":7,"stageDurationSec":3600,
    "fhr":{"baselineBpm":140,"variability":"moderate"},"maternal":{"baselineBpm":86,"variabilityBpm":6},
    "contractions":{"firstStartSec":90,"intervalSec":180,"durationSec":75,"peakActivity":65,"restingActivity":10,"count":null},
    "oximetry":{"enabled":true,"startSpo2":97,"startSupport":{"kind":"room_air"},
      "points":[{"id":"p1","atSec":240,"spo2":93},{"id":"p2","atSec":420,"spo2":91},{"id":"p3","atSec":660,"spo2":96},{"id":"p4","atSec":1500,"spo2":98}],
      "supportChanges":[{"id":"s1","atSec":450,"support":{"kind":"device","device":"nasal_cannula","flowLpm":2,"fio2Pct":null}}],
      "orders":[{"id":"o1","atSec":400,"support":{"kind":"device","device":"nasal_cannula","flowLpm":2,"fio2Pct":null}}]},
    "events":[{"id":"e1","kind":"acceleration","startSec":200,"durationSec":30,"amplitudeBpm":20},{"id":"e2","kind":"late_decel","startSec":560,"durationSec":90,"amplitudeBpm":25}],
    "gaps":[]}'::jsonb, 1, 'b8900000-0000-4000-8000-0000000000e1'),
  (8902, '{"version":1,"enabled":true,"fetalChannelsEnabled":false,"seed":3,"stageDurationSec":3600,
    "fhr":{"baselineBpm":140,"variability":"moderate"},"maternal":{"baselineBpm":92,"variabilityBpm":5},"contractions":null,
    "oximetry":{"enabled":true,"startSpo2":96,"startSupport":{"kind":"room_air"},"points":[{"id":"p1","atSec":300,"spo2":94}],"supportChanges":[],"orders":[]},
    "events":[],"gaps":[]}'::jsonb, 1, 'b8900000-0000-4000-8000-0000000000e1');
insert into public.student_room_assignments (id, student_id, room_id, school_id, assigned_by, status, is_sandbox, learner_program) values
  ('a8900000-0000-4000-8000-0000000000a1', 'b8900000-0000-4000-8000-0000000000a1', 8901, '5c890000-0000-4000-8000-000000000001', 'b8900000-0000-4000-8000-0000000000e1', 'assigned', true, 'medical'),
  ('a8900000-0000-4000-8000-0000000000a2', 'b8900000-0000-4000-8000-0000000000a1', 8902, '5c890000-0000-4000-8000-000000000001', 'b8900000-0000-4000-8000-0000000000e1', 'assigned', true, 'medical'),
  ('a8900000-0000-4000-8000-0000000000b1', 'b8900000-0000-4000-8000-0000000000b1', 8901, '5c890000-0000-4000-8000-000000000001', 'b8900000-0000-4000-8000-0000000000e1', 'assigned', true, 'medical'),
  ('a8900000-0000-4000-8000-0000000000c1', 'b8900000-0000-4000-8000-0000000000c1', 8901, '5c890000-0000-4000-8000-000000000001', 'b8900000-0000-4000-8000-0000000000e1', 'assigned', true, 'medical');
-- Case Start (the production trigger sets case_started_at and captures the room config into emr_monitoring_attempts).
-- learner.c stays 'assigned' (not started) so Connor can start a fresh attempt from the app.
update public.student_room_assignments set status = 'in_progress' where id in ('a8900000-0000-4000-8000-0000000000a1', 'a8900000-0000-4000-8000-0000000000a2', 'a8900000-0000-4000-8000-0000000000b1');
-- Preview convenience only: move the captured clock origin 12 minutes back so the strip already has a full 10-minute view.
update public.emr_monitoring_attempts set started_at = started_at - interval '12 minutes';
