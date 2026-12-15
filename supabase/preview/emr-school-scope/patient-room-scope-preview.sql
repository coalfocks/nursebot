-- ISOLATED p95emr PREVIEW ONLY. Synthetic data. NOT a migration; never run against a shared or production database.
-- QA fixture for the attempt-orders PATIENT/ROOM scope REST matrix (draft migration 20261215060000).
-- Shared L&D chart: preview rooms 'L&D 04 A' / 'L&D 04 B' / 'L&D 04 C' share one rooms.patient_id.
-- Learner A (b9100000-..06) attempts, QA-owned ids 95e0af00-0000-4000-8000-0000000000aN:
--   a1 L&D 04 A in_progress, a2 L&D 04 B in_progress, a3 L&D 04 C completed.
-- QA rows on the stage B attempt (right patient + stage): 95e0af00-0000-4000-8000-0000000000{t}1, t = 1 orders,
-- 2 labs, 3 imaging, 4 imaging versions. Re-running restores canonical values and removes probe inserts
-- (marker 'aps-rest insert'). Runs as a no-JWT maintenance session. No policy/trigger changes.
\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '', false);
delete from public.imaging_study_versions where report = 'aps-rest insert';
delete from public.medical_orders where order_name = 'aps-rest insert';
delete from public.lab_results where test_name = 'aps-rest insert';
delete from public.imaging_studies where order_name = 'aps-rest insert';
begin;
insert into public.student_room_assignments (id, student_id, room_id, assigned_by, school_id, status)
select v.id::uuid, 'b9100000-0000-4000-8000-000000000006', r.id, 'b9100000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-00000000000a', v.status
from (values ('95e0af00-0000-4000-8000-0000000000a1', 'L&D 04 A', 'in_progress'), ('95e0af00-0000-4000-8000-0000000000a2', 'L&D 04 B', 'in_progress'),
             ('95e0af00-0000-4000-8000-0000000000a3', 'L&D 04 C', 'completed')) v(id, room, status)
join public.rooms r on r.room_number = v.room
on conflict (id) do update set status = excluded.status, room_id = excluded.room_id;
insert into public.medical_orders (id, patient_id, school_id, room_id, assignment_id, override_scope, category, order_name, status, priority, ordered_by)
select '95e0af00-0000-4000-8000-000000000011', r.patient_id, a.school_id, r.id, a.id, 'assignment', 'Nursing', 'QA L&D B order', 'Active', 'Routine', 'Student'
from public.student_room_assignments a join public.rooms r on r.id = a.room_id where a.id = '95e0af00-0000-4000-8000-0000000000a2'
on conflict (id) do update set patient_id = excluded.patient_id, room_id = excluded.room_id, assignment_id = excluded.assignment_id, order_name = excluded.order_name, status = excluded.status;
insert into public.lab_results (id, patient_id, school_id, room_id, assignment_id, override_scope, test_name, value, unit)
select '95e0af00-0000-4000-8000-000000000021', r.patient_id, a.school_id, r.id, a.id, 'assignment', 'QA L&D B potassium', '4.1', 'mmol/L'
from public.student_room_assignments a join public.rooms r on r.id = a.room_id where a.id = '95e0af00-0000-4000-8000-0000000000a2'
on conflict (id) do update set patient_id = excluded.patient_id, room_id = excluded.room_id, assignment_id = excluded.assignment_id, test_name = excluded.test_name, value = excluded.value;
insert into public.imaging_studies (id, patient_id, school_id, room_id, assignment_id, override_scope, order_name, study_type, report)
select '95e0af00-0000-4000-8000-000000000031', r.patient_id, a.school_id, r.id, a.id, 'assignment', 'QA L&D B CXR', 'X-Ray', 'QA report'
from public.student_room_assignments a join public.rooms r on r.id = a.room_id where a.id = '95e0af00-0000-4000-8000-0000000000a2'
on conflict (id) do update set patient_id = excluded.patient_id, room_id = excluded.room_id, assignment_id = excluded.assignment_id, order_name = excluded.order_name, report = excluded.report, deleted_at = null;
insert into public.imaging_study_versions (id, study_id, version, report)
values ('95e0af00-0000-4000-8000-000000000041', '95e0af00-0000-4000-8000-000000000031', 1, 'QA v1')
on conflict (id) do update set study_id = excluded.study_id, version = excluded.version, report = excluded.report;
commit;
