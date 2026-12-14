-- ISOLATED p90hdr PREVIEW SEED. Synthetic charts only (placeholder names/text); never run on a shared database.
-- Shapes mirror what was measured read-only on production (no production rows are copied):
--   SYN-402   ~ room 402 : record weight 16.2, baseline vitals without weight, Super Admin flowsheet correction adding 12 kg
--               (effective 2026-12-13 23:25Z); an OLD attempt started before it (2026-12-11) and a NEW attempt after it.
--   SYN-101   ~ room 101 : no record weight, 78 kg only as a post-start flowsheet correction.
--   SYN-LD-01 ~ L&D 01   : no record weight, 76 kg correction; baseline note text says "Full code" (agreement).
--   SYN-206   ~ room 206 : baseline note "Code status: not documented - address on admission" (explicit conflict).
--   SYN-DNR   : synthetic explicit DNR/DNI text with no stored status (explicit conflict).
--   SYN-00    ~ room 00  : stored 'Full code' (lowercase, the only real status on production).
--   SYN-COMFORT : "comfort measures" wording that is NOT a code status (false-positive guard) -> default.
--   SYN-DNR-SET : stored 'DNR' (present, must stay DNR).
--   SYN-CONFLICT-SET : stored 'Full Code' but case text says DNR (present + disagreeing text: flagged, never changed).
--   SYN-FRESH / SYN-FRESH-DNR : rooms with NO patient; the patient is created in the browser via Room Management
--               ("Create patient") = the new default path.
\set ON_ERROR_STOP on
set session_replication_role = replica; -- seed historical timestamps (case start, effective_from) verbatim
insert into public.schools (id, name, slug) values ('5c900000-0000-4000-8000-000000000001', 'Synthetic Header School', 'syn-hdr-school');
insert into public.profiles (id, email, full_name, role, school_id, is_admin, learner_program) values
  ('b9000000-0000-4000-8000-0000000000a1', 'p90hdr.learner.a@example.test', 'Learner A (synthetic)', 'student', '5c900000-0000-4000-8000-000000000001', false, 'medical'),
  ('b9000000-0000-4000-8000-0000000000b1', 'p90hdr.learner.b@example.test', 'Learner B (synthetic)', 'student', '5c900000-0000-4000-8000-000000000001', false, 'medical'),
  ('b9000000-0000-4000-8000-0000000000e1', 'p90hdr.superadmin@example.test', 'Preview Super Admin', 'super_admin', '5c900000-0000-4000-8000-000000000001', true, 'medical');

insert into public.patients (id, school_id, first_name, last_name, mrn, gender, date_of_birth, weight_kg, code_status, created_at, updated_at) values
  ('9c900000-0000-4000-8000-000000000402', '5c900000-0000-4000-8000-000000000001', 'Synthetic', 'Header402', 'SYN-HDR-402', 'Female', '2022-03-01', 16.2, null, '2026-01-21T04:43:44Z', '2026-01-21T04:43:44Z'),
  ('9c900000-0000-4000-8000-000000000101', '5c900000-0000-4000-8000-000000000001', 'Synthetic', 'Header101', 'SYN-HDR-101', 'Male', '1960-05-05', null, null, '2026-12-09T20:00:00Z', '2026-12-09T20:00:00Z'),
  ('9c900000-0000-4000-8000-000000000111', '5c900000-0000-4000-8000-000000000001', 'Synthetic', 'HeaderLD01', 'SYN-HDR-LD01', 'Female', '1998-05-14', null, null, '2026-10-12T22:00:00Z', '2026-10-12T22:00:00Z'),
  ('9c900000-0000-4000-8000-000000000206', '5c900000-0000-4000-8000-000000000001', 'Synthetic', 'Header206', 'SYN-HDR-206', 'Male', '1950-01-01', 72.1, null, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z'),
  ('9c900000-0000-4000-8000-000000000201', '5c900000-0000-4000-8000-000000000001', 'Synthetic', 'HeaderDNR', 'SYN-HDR-DNR', 'Female', '1940-01-01', 58, null, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z'),
  ('9c900000-0000-4000-8000-000000000000', '5c900000-0000-4000-8000-000000000001', 'Synthetic', 'Header00', 'SYN-HDR-00', 'Male', '1970-01-01', null, 'Full code', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
  ('9c900000-0000-4000-8000-000000000302', '5c900000-0000-4000-8000-000000000001', 'Synthetic', 'HeaderComfort', 'SYN-HDR-302', 'Male', '1945-01-01', 100.5, null, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z'),
  ('9c900000-0000-4000-8000-000000000205', '5c900000-0000-4000-8000-000000000001', 'Synthetic', 'HeaderDNRSet', 'SYN-HDR-205', 'Female', '1938-01-01', 61, 'DNR', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z'),
  ('9c900000-0000-4000-8000-000000000207', '5c900000-0000-4000-8000-000000000001', 'Synthetic', 'HeaderConflictSet', 'SYN-HDR-207', 'Male', '1942-01-01', 70, 'Full Code', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z');

insert into public.rooms (id, room_number, patient_id, school_id, is_active, learner_program, objective, context, nurse_context, case_goals, available_school_ids) overriding system value values
  (9402, 'SYN-402', '9c900000-0000-4000-8000-000000000402', '5c900000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER objective', 'PLACEHOLDER context', 'PLACEHOLDER nurse context', 'PLACEHOLDER goals', array['5c900000-0000-4000-8000-000000000001'::uuid]),
  (9101, 'SYN-101', '9c900000-0000-4000-8000-000000000101', '5c900000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER objective', 'PLACEHOLDER context', 'PLACEHOLDER nurse context', 'PLACEHOLDER goals', array['5c900000-0000-4000-8000-000000000001'::uuid]),
  (9111, 'SYN-LD-01', '9c900000-0000-4000-8000-000000000111', '5c900000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER objective', 'PLACEHOLDER context', 'PLACEHOLDER nurse context', 'PLACEHOLDER goals', array['5c900000-0000-4000-8000-000000000001'::uuid]),
  (9206, 'SYN-206', '9c900000-0000-4000-8000-000000000206', '5c900000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER objective', 'PLACEHOLDER context', 'PLACEHOLDER nurse context', 'PLACEHOLDER goals', array['5c900000-0000-4000-8000-000000000001'::uuid]),
  (9201, 'SYN-DNR', '9c900000-0000-4000-8000-000000000201', '5c900000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER objective', 'PLACEHOLDER context', 'PLACEHOLDER synthetic text: DNR/DNI documented per POLST on file.', 'PLACEHOLDER goals', array['5c900000-0000-4000-8000-000000000001'::uuid]),
  (9000, 'SYN-00', '9c900000-0000-4000-8000-000000000000', '5c900000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER objective', 'PLACEHOLDER context', 'PLACEHOLDER nurse context', 'PLACEHOLDER goals', array['5c900000-0000-4000-8000-000000000001'::uuid]),
  (9302, 'SYN-COMFORT', '9c900000-0000-4000-8000-000000000302', '5c900000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER objective', 'PLACEHOLDER context', 'PLACEHOLDER nurse context', 'PLACEHOLDER: use explanation, comfort measures and close observation.', array['5c900000-0000-4000-8000-000000000001'::uuid]),
  (9205, 'SYN-DNR-SET', '9c900000-0000-4000-8000-000000000205', '5c900000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER objective', 'PLACEHOLDER context', 'PLACEHOLDER nurse context', 'PLACEHOLDER goals', array['5c900000-0000-4000-8000-000000000001'::uuid]),
  (9207, 'SYN-CONFLICT-SET', '9c900000-0000-4000-8000-000000000207', '5c900000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER objective', 'PLACEHOLDER context', 'PLACEHOLDER synthetic text: DNR per advance directive.', 'PLACEHOLDER goals', array['5c900000-0000-4000-8000-000000000001'::uuid]),
  (9501, 'SYN-FRESH', null, '5c900000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER objective', 'PLACEHOLDER context', 'PLACEHOLDER nurse context', 'PLACEHOLDER goals', array['5c900000-0000-4000-8000-000000000001'::uuid]),
  (9502, 'SYN-FRESH-DNR', null, '5c900000-0000-4000-8000-000000000001', true, 'medical', 'PLACEHOLDER objective', 'PLACEHOLDER context', 'PLACEHOLDER synthetic text: patient is DNR per family meeting.', 'PLACEHOLDER goals', array['5c900000-0000-4000-8000-000000000001'::uuid]);
update public.patients p set room_id = r.id from public.rooms r where r.patient_id = p.id;

-- Authored (baseline) notes: agreement and explicit "not documented".
insert into public.clinical_notes (id, patient_id, room_id, assignment_id, override_scope, note_type, title, content, author, signed, record_version, timestamp) values
  ('c9000000-0000-4000-8000-000000000111', '9c900000-0000-4000-8000-000000000111', null, null, 'baseline', 'Progress', 'PLACEHOLDER H&P', 'PLACEHOLDER | MRN SYN-HDR-LD01 | Full code | NKDA', 'PLACEHOLDER author', true, 1, '2026-10-12T22:00:00Z'),
  ('c9000000-0000-4000-8000-000000000206', '9c900000-0000-4000-8000-000000000206', null, null, 'baseline', 'Progress', 'PLACEHOLDER admit note', 'PLACEHOLDER plan.\nCode status: not documented - address on admission', 'PLACEHOLDER author', true, 1, '2026-09-01T00:00:00Z');

-- Vitals. Baseline rows (legacy, no weight) + Super Admin flowsheet corrections that add a weight after older attempts started.
insert into public.vital_signs (id, patient_id, school_id, timestamp, heart_rate, weight, override_scope, room_id, created_at, updated_at, effective_from, corrects_vital_id, flowsheet_exact_room, version) values
  ('d9000000-0000-4000-8000-000000040201', '9c900000-0000-4000-8000-000000000402', null, '2026-10-02T05:45:00Z', 108, null, 'baseline', null, '2026-10-02T03:50:04Z', '2026-10-02T03:50:04Z', null, null, false, 1),
  ('d9000000-0000-4000-8000-000000040202', '9c900000-0000-4000-8000-000000000402', null, '2026-10-02T06:15:00Z', 108, null, 'baseline', null, '2026-10-02T03:50:04Z', '2026-10-02T03:50:04Z', null, null, false, 1),
  ('d9000000-0000-4000-8000-000000040203', '9c900000-0000-4000-8000-000000000402', null, '2026-10-02T06:15:00Z', 108, 12, 'room', 9402, '2026-12-13T23:25:08Z', '2026-12-13T23:25:08Z', '2026-12-13T23:25:08Z', 'd9000000-0000-4000-8000-000000040202', true, 2),
  ('d9000000-0000-4000-8000-000000010101', '9c900000-0000-4000-8000-000000000101', null, '2026-12-09T20:34:34Z', 96, null, 'baseline', null, '2026-12-09T20:35:00Z', '2026-12-09T20:35:00Z', null, null, false, 1),
  ('d9000000-0000-4000-8000-000000010102', '9c900000-0000-4000-8000-000000000101', null, '2026-12-09T20:34:34Z', 96, 78, 'room', 9101, '2026-12-13T23:21:22Z', '2026-12-13T23:21:22Z', '2026-12-13T23:21:22Z', 'd9000000-0000-4000-8000-000000010101', true, 2),
  ('d9000000-0000-4000-8000-000000011101', '9c900000-0000-4000-8000-000000000111', null, '2026-10-12T22:58:06Z', 88, null, 'baseline', null, '2026-10-12T23:00:00Z', '2026-10-12T23:00:00Z', null, null, false, 1),
  ('d9000000-0000-4000-8000-000000011102', '9c900000-0000-4000-8000-000000000111', null, '2026-10-12T22:58:06Z', 88, 76, 'room', 9111, '2026-12-13T23:20:23Z', '2026-12-13T23:20:23Z', '2026-12-13T23:20:23Z', 'd9000000-0000-4000-8000-000000011101', true, 2),
  ('d9000000-0000-4000-8000-000000020601', '9c900000-0000-4000-8000-000000000206', null, '2026-09-01T06:00:00Z', 90, 72.1, 'baseline', null, '2026-09-01T06:00:00Z', '2026-09-01T06:00:00Z', null, null, false, 1);

-- Attempts. OLD = started before the weight corrections (historical; must stay byte-identical). NEW attempts are started
-- live by seed-new-attempts.sql (status -> in_progress through the production Case Start trigger, i.e. now()).
insert into public.student_room_assignments (id, student_id, room_id, school_id, assigned_by, status, is_sandbox, learner_program, case_started_at, created_at, updated_at, completed_at) values
  ('a9000000-0000-4000-8000-000000040201', 'b9000000-0000-4000-8000-0000000000a1', 9402, '5c900000-0000-4000-8000-000000000001', 'b9000000-0000-4000-8000-0000000000e1', 'completed', false, 'medical', '2026-12-11T17:47:24Z', '2026-12-11T17:00:00Z', '2026-12-11T18:30:00Z', '2026-12-11T18:30:00Z'),
  ('a9000000-0000-4000-8000-000000010101', 'b9000000-0000-4000-8000-0000000000a1', 9101, '5c900000-0000-4000-8000-000000000001', 'b9000000-0000-4000-8000-0000000000e1', 'completed', false, 'medical', '2026-12-10T22:48:49Z', '2026-12-10T22:00:00Z', '2026-12-10T23:30:00Z', '2026-12-10T23:30:00Z'),
  ('a9000000-0000-4000-8000-000000011101', 'b9000000-0000-4000-8000-0000000000a1', 9111, '5c900000-0000-4000-8000-000000000001', 'b9000000-0000-4000-8000-0000000000e1', 'completed', false, 'medical', '2026-12-12T22:36:44Z', '2026-12-12T22:00:00Z', '2026-12-12T23:30:00Z', '2026-12-12T23:30:00Z'),
  ('a9000000-0000-4000-8000-000000020101', 'b9000000-0000-4000-8000-0000000000a1', 9201, '5c900000-0000-4000-8000-000000000001', 'b9000000-0000-4000-8000-0000000000e1', 'completed', false, 'medical', '2026-12-01T10:00:00Z', '2026-12-01T09:00:00Z', '2026-12-01T11:00:00Z', '2026-12-01T11:00:00Z');
-- One historical learner-charted attempt vital (must never change).
insert into public.vital_signs (id, patient_id, timestamp, heart_rate, weight, override_scope, room_id, assignment_id, created_at, updated_at, version) values
  ('d9000000-0000-4000-8000-0000000402a1', '9c900000-0000-4000-8000-000000000402', '2026-12-11T18:00:00Z', 112, null, 'assignment', 9402, 'a9000000-0000-4000-8000-000000040201', '2026-12-11T18:00:00Z', '2026-12-11T18:00:00Z', 1);
set session_replication_role = origin;
