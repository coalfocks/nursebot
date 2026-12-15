-- Synthetic seed for the PR 95 attempt-orders write-scope suite (scratch/preview Postgres ONLY; no real people).
-- Loaded after fixtures/mar-publish-seed.sql + 20261215040000 and BEFORE 20261215050000. Written as a session
-- without an end-user JWT (maintenance), exactly like the earlier seeds.
-- Attempts (key -> assignment):
--   la_act  16160000-...-a1  learner A (school A), in_progress (teaching-content seed)
--   la_done 19190000-...-c1  learner A, completed
--   lb_act  19190000-...-b1  learner B (school B), in_progress, shared case 204
--   tu_act  16160000-...-f2  test user sandbox, in_progress (teaching-content seed)
--   tu_done 19190000-...-f3  test user sandbox, completed
--   la_del  16160000-...-a3  learner A, assigned (school admin A deletes it: FK set-null cascade)
-- la_del lab/imaging rows use override_scope 'baseline' (legacy shape): 'assignment'-scope labs/imaging have a CHECK
-- (assignment_id not null) that makes the FK set-null fail, i.e. such assignments cannot be deleted today (pre-existing).
-- Every attempt gets one medical order, one lab result, one imaging study and one imaging study version.
\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '', false);

insert into public.student_room_assignments (id, student_id, room_id, assigned_by, school_id, status, is_sandbox)
select v.id::uuid, v.student::uuid, r.id, v.by_::uuid, v.school::uuid, v.status, v.sandbox
from (values
  ('19190000-0000-4000-8000-0000000000c1', 'b9100000-0000-4000-8000-000000000006', 'A-LOCAL-1', 'b9100000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-00000000000a', 'completed', false),
  ('19190000-0000-4000-8000-0000000000b1', 'b9100000-0000-4000-8000-000000000007', '204', 'b9100000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-00000000000b', 'in_progress', false),
  ('19190000-0000-4000-8000-0000000000f3', '16160000-0000-4000-8000-0000000000f1', 'A-LOCAL-1', '16160000-0000-4000-8000-0000000000f1', 'a0000000-0000-4000-8000-00000000000a', 'completed', true)
) v(id, student, room, by_, school, status, sandbox)
join public.rooms r on r.room_number = v.room
on conflict (id) do nothing;

create schema if not exists ao;
create table if not exists ao.attempts (key text primary key, assignment_id uuid not null, n int not null);
insert into ao.attempts values
  ('la_act', '16160000-0000-4000-8000-0000000000a1', 1), ('la_done', '19190000-0000-4000-8000-0000000000c1', 2),
  ('lb_act', '19190000-0000-4000-8000-0000000000b1', 3), ('tu_act', '16160000-0000-4000-8000-0000000000f2', 4),
  ('tu_done', '19190000-0000-4000-8000-0000000000f3', 5), ('la_del', '16160000-0000-4000-8000-0000000000a3', 6)
on conflict (key) do nothing;
grant usage on schema ao to authenticated, service_role;
grant select on ao.attempts to authenticated, service_role;

-- Row ids: 19190000-0000-4000-8000-0000000{t}{n}0 with t = 1 orders, 2 labs, 3 imaging, 4 imaging versions.
insert into public.medical_orders (id, patient_id, school_id, room_id, assignment_id, override_scope, order_name)
select ('19190000-0000-4000-8000-00000001' || lpad(t.n::text, 2, '0') || '00')::uuid, r.patient_id, a.school_id, r.id, a.id, 'assignment', 'Synthetic attempt order ' || t.key
from ao.attempts t join public.student_room_assignments a on a.id = t.assignment_id join public.rooms r on r.id = a.room_id
on conflict (id) do nothing;
insert into public.lab_results (id, patient_id, school_id, room_id, assignment_id, override_scope, test_name, value, unit)
select ('19190000-0000-4000-8000-00000002' || lpad(t.n::text, 2, '0') || '00')::uuid, r.patient_id, a.school_id, r.id, a.id, case when t.key = 'la_del' then 'baseline' else 'assignment' end, 'Synthetic Na ' || t.key, '140', 'mmol/L'
from ao.attempts t join public.student_room_assignments a on a.id = t.assignment_id join public.rooms r on r.id = a.room_id
on conflict (id) do nothing;
insert into public.imaging_studies (id, patient_id, school_id, room_id, assignment_id, override_scope, order_name, study_type, report)
select ('19190000-0000-4000-8000-00000003' || lpad(t.n::text, 2, '0') || '00')::uuid, r.patient_id, a.school_id, r.id, a.id, case when t.key = 'la_del' then 'baseline' else 'assignment' end, 'Synthetic CXR ' || t.key, 'X-Ray', 'Synthetic report'
from ao.attempts t join public.student_room_assignments a on a.id = t.assignment_id join public.rooms r on r.id = a.room_id
on conflict (id) do nothing;
insert into public.imaging_study_versions (id, study_id, version, report)
select ('19190000-0000-4000-8000-00000004' || lpad(t.n::text, 2, '0') || '00')::uuid, ('19190000-0000-4000-8000-00000003' || lpad(t.n::text, 2, '0') || '00')::uuid, 1, 'Synthetic v1'
from ao.attempts t
on conflict (id) do nothing;
