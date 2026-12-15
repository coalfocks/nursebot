-- Synthetic seed for the item 16 teaching-content suite (scratch/preview Postgres ONLY; no real people, schools or cases).
-- Loaded after fixtures/teaching-content-schema.sql + mar-first-packet-schema.sql + the real migrations, and BEFORE
-- 20261215020000. Uses the admin-patients-seed accounts (Super Admin ...01, school admin A ...03 (school A),
-- school admin B ...04 (school B), learner A ...06 (school A)). Case content is written through the same writers
-- the app uses (direct table writes as postgres, MAR RPCs as Super Admin).
\set ON_ERROR_STOP on

-- Synthetic test user (school A) for the test-room simulation path.
insert into public.profiles (id, email, full_name, role, school_id, study_year)
values ('16160000-0000-4000-8000-0000000000f1', 'tc.testuser@example.test', 'Test User (synthetic, item 16)', 'test_user', 'a0000000-0000-4000-8000-00000000000a', 1)
on conflict (id) do nothing;
-- Worst case for imaging_study_versions ("imaging versions admin write" needs profiles.is_admin): school admin A has it.
update public.profiles set is_admin = true where id in ('b9100000-0000-4000-8000-000000000003', 'b9100000-0000-4000-8000-000000000001');

-- A second school-A owned case for the manual MAR packet (A-LOCAL-1 keeps saved history without a packet).
insert into public.patients (id, first_name, last_name, mrn, date_of_birth, gender, school_id)
values ('16160000-0000-4000-8000-00000000a002', 'Synthetic', 'Packet', 'SYN-TC-PACKET', '1990-01-01', 'Other', 'a0000000-0000-4000-8000-00000000000a')
on conflict (id) do nothing;
insert into public.rooms (room_number, school_id, available_school_ids, is_active, patient_id)
select 'A-AUTH-2', 'a0000000-0000-4000-8000-00000000000a', null, true, '16160000-0000-4000-8000-00000000a002'
where not exists (select 1 from public.rooms where room_number = 'A-AUTH-2');
update public.patients set room_id = (select id from public.rooms where room_number = 'A-AUTH-2')
where id = '16160000-0000-4000-8000-00000000a002';

-- Learner A attempt on A-LOCAL-1 (in progress) and a test-user sandbox attempt on A-LOCAL-1.
insert into public.student_room_assignments (id, student_id, room_id, assigned_by, school_id, status, is_sandbox)
select '16160000-0000-4000-8000-0000000000a1', 'b9100000-0000-4000-8000-000000000006', r.id, 'b9100000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-00000000000a', 'in_progress', false
from public.rooms r where r.room_number = 'A-LOCAL-1' on conflict (id) do nothing;
insert into public.student_room_assignments (id, student_id, room_id, assigned_by, school_id, status, is_sandbox)
select '16160000-0000-4000-8000-0000000000f2', '16160000-0000-4000-8000-0000000000f1', r.id, '16160000-0000-4000-8000-0000000000f1', 'a0000000-0000-4000-8000-00000000000a', 'in_progress', true
from public.rooms r where r.room_number = 'A-LOCAL-1' on conflict (id) do nothing;

-- Case-level chart rows (room scope, no attempt) on the school-A owned case and the shared case 204.
insert into public.clinical_notes (id, patient_id, school_id, room_id, override_scope, title, content)
select '16160000-0000-4000-8000-00000000c001', r.patient_id, r.school_id, r.id, 'room', 'Synthetic H&P', 'Synthetic authored note'
from public.rooms r where r.room_number = 'A-LOCAL-1' on conflict (id) do nothing;
insert into public.lab_results (id, patient_id, school_id, room_id, override_scope, test_name, value, unit)
select '16160000-0000-4000-8000-00000000c002', r.patient_id, r.school_id, r.id, 'room', 'Synthetic Na', '140', 'mmol/L'
from public.rooms r where r.room_number = 'A-LOCAL-1' on conflict (id) do nothing;
insert into public.vital_signs (id, patient_id, school_id, room_id, override_scope, heart_rate)
select '16160000-0000-4000-8000-00000000c003', r.patient_id, r.school_id, r.id, 'room', 88
from public.rooms r where r.room_number = 'A-LOCAL-1' on conflict (id) do nothing;
insert into public.medical_orders (id, patient_id, school_id, room_id, override_scope, order_name)
select '16160000-0000-4000-8000-00000000c004', r.patient_id, r.school_id, r.id, 'room', 'Synthetic CBC'
from public.rooms r where r.room_number = 'A-LOCAL-1' on conflict (id) do nothing;
insert into public.imaging_studies (id, patient_id, school_id, room_id, override_scope, order_name, study_type, report)
select '16160000-0000-4000-8000-00000000c005', r.patient_id, r.school_id, r.id, 'room', 'Synthetic CXR', 'X-Ray', 'Synthetic report'
from public.rooms r where r.room_number = 'A-LOCAL-1' on conflict (id) do nothing;
insert into public.imaging_studies (id, patient_id, school_id, room_id, override_scope, order_name, study_type, report)
select '16160000-0000-4000-8000-00000000c205', r.patient_id, r.school_id, r.id, 'room', 'Synthetic shared CT', 'CT', 'Synthetic report'
from public.rooms r where r.room_number = '204' on conflict (id) do nothing;
insert into public.imaging_study_versions (id, study_id, version, report)
values ('16160000-0000-4000-8000-00000000c006', '16160000-0000-4000-8000-00000000c005', 1, 'Synthetic report v1')
on conflict (id) do nothing;

-- Learner attempt rows (simulation) on the same chart.
insert into public.clinical_notes (id, patient_id, school_id, room_id, assignment_id, override_scope, title, content)
select '16160000-0000-4000-8000-00000000d001', r.patient_id, r.school_id, r.id, '16160000-0000-4000-8000-0000000000a1', 'assignment', 'Learner note', 'Synthetic learner note'
from public.rooms r where r.room_number = 'A-LOCAL-1' on conflict (id) do nothing;
insert into public.medical_orders (id, patient_id, school_id, room_id, assignment_id, override_scope, order_name)
select '16160000-0000-4000-8000-00000000d004', r.patient_id, r.school_id, r.id, '16160000-0000-4000-8000-0000000000a1', 'assignment', 'Learner order'
from public.rooms r where r.room_number = 'A-LOCAL-1' on conflict (id) do nothing;

-- Case blueprints: one authored for school A, one for the content library school.
insert into public.case_blueprints (id, title, specialty, difficulty, objectives, admitting_hpi, created_by, school_id) values
  ('16160000-0000-4000-8000-00000000b00a', 'Synthetic blueprint A', 'Medicine', 'easy', 'Synthetic objectives', 'Synthetic HPI', 'b9100000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-00000000000a'),
  ('16160000-0000-4000-8000-00000000b00c', 'Synthetic blueprint C', 'Medicine', 'easy', 'Synthetic objectives', 'Synthetic HPI', 'b9100000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000000c')
on conflict (id) do nothing;

-- MAR through the real writers, as Super Admin: saved baseline history on A-LOCAL-1 (no packet -> publishable),
-- and a manual packet on A-AUTH-2.
select set_config('request.jwt.claims', '{"sub":"b9100000-0000-4000-8000-000000000001","role":"authenticated"}', false);
select public.save_mar_history_atomic('16160000-0000-4000-8000-00000000e001', r.patient_id, r.id::integer, null, 'room-' || r.id || '-mar-v1', 0,
  '[{"medicationName":"Synthetic ondansetron","occurrenceKey":"seed:1","category":"one_time","status":"Given","relativeOffsetHours":4,"source":"authored_scenario"}]'::jsonb)
from public.rooms r where r.room_number = 'A-LOCAL-1'
  and not exists (select 1 from public.mar_history_revisions h where h.room_id = r.id and h.assignment_id is null);
select public.save_manual_mar_packet('16160000-0000-4000-8000-00000000e002', r.patient_id, r.id::integer, 'room-' || r.id || '-mar-v1', 0,
  '[{"medicationName":"Synthetic heparin","occurrenceKey":"manual:seed-1","category":"scheduled","status":"Given","relativeOffsetHours":6}]'::jsonb)
from public.rooms r where r.room_number = 'A-AUTH-2'
  and not exists (select 1 from public.manual_mar_packets p where p.room_id = r.id);
select set_config('request.jwt.claims', '', false);
