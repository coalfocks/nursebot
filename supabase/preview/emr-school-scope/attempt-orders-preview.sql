-- ISOLATED p95emr PREVIEW ONLY. Synthetic data. NOT a migration; never run against a shared or production database.
-- QA rows for the attempt-orders REST role matrix (ids 95e0ae00-0000-4000-8000-0000000{t}{n}00, t = 1 orders,
-- 2 labs, 3 imaging, 4 imaging versions; n = 1 learner A active 16160000..a1, 2 learner A completed 95e0..a1,
-- 3 learner B active 95e0..b1, 4 test user sandbox 16160000..f2). Re-running restores the canonical values and removes
-- rows inserted by the probe (marker 'ao-rest insert'). Runs as a no-JWT maintenance session. No policy/trigger changes.
\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '', false);
delete from public.imaging_study_versions where report = 'ao-rest insert';
delete from public.medical_orders where order_name = 'ao-rest insert';
delete from public.lab_results where test_name = 'ao-rest insert';
delete from public.imaging_studies where order_name = 'ao-rest insert';
begin;
create temporary table ao_att (n int, assignment_id uuid) on commit drop;
insert into ao_att values (1, '16160000-0000-4000-8000-0000000000a1'), (2, '95e00000-0000-4000-8000-0000000000a1'),
  (3, '95e00000-0000-4000-8000-0000000000b1'), (4, '16160000-0000-4000-8000-0000000000f2');
insert into public.medical_orders (id, patient_id, school_id, room_id, assignment_id, override_scope, category, order_name, status, priority, ordered_by)
select ('95e0ae00-0000-4000-8000-00000001' || lpad(t.n::text, 2, '0') || '00')::uuid, r.patient_id, a.school_id, r.id, a.id, 'assignment', 'Nursing', 'QA attempt order ' || t.n, 'Active', 'Routine', 'Student'
from ao_att t join public.student_room_assignments a on a.id = t.assignment_id join public.rooms r on r.id = a.room_id
on conflict (id) do update set assignment_id = excluded.assignment_id, order_name = excluded.order_name, status = excluded.status;
insert into public.lab_results (id, patient_id, school_id, room_id, assignment_id, override_scope, test_name, value, unit)
select ('95e0ae00-0000-4000-8000-00000002' || lpad(t.n::text, 2, '0') || '00')::uuid, r.patient_id, a.school_id, r.id, a.id, 'assignment', 'QA Sodium ' || t.n, '140', 'mmol/L'
from ao_att t join public.student_room_assignments a on a.id = t.assignment_id join public.rooms r on r.id = a.room_id
on conflict (id) do update set assignment_id = excluded.assignment_id, test_name = excluded.test_name, value = excluded.value;
insert into public.imaging_studies (id, patient_id, school_id, room_id, assignment_id, override_scope, order_name, study_type, report)
select ('95e0ae00-0000-4000-8000-00000003' || lpad(t.n::text, 2, '0') || '00')::uuid, r.patient_id, a.school_id, r.id, a.id, 'assignment', 'QA CXR ' || t.n, 'X-Ray', 'QA report'
from ao_att t join public.student_room_assignments a on a.id = t.assignment_id join public.rooms r on r.id = a.room_id
on conflict (id) do update set assignment_id = excluded.assignment_id, order_name = excluded.order_name, report = excluded.report, deleted_at = null;
insert into public.imaging_study_versions (id, study_id, version, report)
select ('95e0ae00-0000-4000-8000-00000004' || lpad(t.n::text, 2, '0') || '00')::uuid, ('95e0ae00-0000-4000-8000-00000003' || lpad(t.n::text, 2, '0') || '00')::uuid, 1, 'QA v1'
from ao_att t
on conflict (id) do update set report = excluded.report;
commit;
