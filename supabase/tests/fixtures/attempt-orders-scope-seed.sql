-- Synthetic seed for the PR 95 attempt-orders PATIENT/ROOM scope suite (scratch Postgres ONLY; no real people).
-- Loaded after fixtures/attempt-orders-seed.sql + 20261215050000 and BEFORE 20261215060000, as a session without an
-- end-user JWT (maintenance), like the earlier seeds.
-- Shared L&D chart: rooms 'L&D 04 A' / 'L&D 04 B' / 'L&D 04 C' all have rooms.patient_id = the same chart.
-- Learner A attempts (ids 20200000-0000-4000-8000-0000000000aN):
--   lda  a1  L&D 04 A  in_progress      ldb  a2  L&D 04 B  in_progress      ldc  a3  L&D 04 C  completed
--   lleg a4  AO-LEGACY in_progress (room has NO rooms.patient_id; legacy patients.room_id back-link only)
--   larc a5  AO-ARCH   in_progress (room archived after the assignment was made)
-- Rows (20200000-0000-4000-8000-000000000{t}{k}): t 1 orders, 2 labs, 3 imaging, 4 versions;
--   k 1 = ldb right patient/stage, 2 = lda right, 3 = ldb PRE-EXISTING mismatch (other patient; written before the
--   migration by maintenance, must stay untouched and not be judged retroactively).
-- lab_results.source_order_id is added when missing (live column: uuid references medical_orders on delete set null).
\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '', false);

alter table public.lab_results add column if not exists source_order_id uuid references public.medical_orders (id) on delete set null;

insert into public.patients (id, first_name, last_name, mrn, date_of_birth, gender, school_id) values
  ('20200000-0000-4000-8000-0000000000c1', 'Synthetic', 'Legacy', 'SYN-AO-LEGACY', '1990-01-01', 'Other', 'a0000000-0000-4000-8000-00000000000a'),
  ('20200000-0000-4000-8000-0000000000c2', 'Synthetic', 'Archived', 'SYN-AO-ARCH', '1990-01-01', 'Other', 'a0000000-0000-4000-8000-00000000000a')
on conflict (id) do nothing;
insert into public.rooms (room_number, school_id, is_active, patient_id)
select 'AO-LEGACY', 'a0000000-0000-4000-8000-00000000000a', true, null
where not exists (select 1 from public.rooms where room_number = 'AO-LEGACY');
insert into public.rooms (room_number, school_id, is_active, patient_id)
select 'AO-ARCH', 'a0000000-0000-4000-8000-00000000000a', true, '20200000-0000-4000-8000-0000000000c2'
where not exists (select 1 from public.rooms where room_number = 'AO-ARCH');
update public.patients set room_id = (select id from public.rooms where room_number = 'AO-LEGACY')
where id = '20200000-0000-4000-8000-0000000000c1';

insert into public.student_room_assignments (id, student_id, room_id, assigned_by, school_id, status, is_sandbox)
select v.id::uuid, 'b9100000-0000-4000-8000-000000000006', r.id, 'b9100000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-00000000000a', v.status, false
from (values ('20200000-0000-4000-8000-0000000000a1', 'L&D 04 A', 'in_progress'), ('20200000-0000-4000-8000-0000000000a2', 'L&D 04 B', 'in_progress'),
             ('20200000-0000-4000-8000-0000000000a3', 'L&D 04 C', 'completed'), ('20200000-0000-4000-8000-0000000000a4', 'AO-LEGACY', 'in_progress'),
             ('20200000-0000-4000-8000-0000000000a5', 'AO-ARCH', 'in_progress')) v(id, room, status)
join public.rooms r on r.room_number = v.room
on conflict (id) do nothing;
update public.rooms set is_active = false where room_number = 'AO-ARCH' and is_active;

create schema if not exists aps;
grant usage on schema aps to authenticated, service_role, anon;
-- Named ids used by the suite.
create table if not exists aps.k (key text primary key, val text not null);
insert into aps.k
select 'room_' || x.k, r.id::text from (values ('4a', 'L&D 04 A'), ('4b', 'L&D 04 B'), ('4c', 'L&D 04 C'), ('leg', 'AO-LEGACY'), ('arc', 'AO-ARCH'), ('loc', 'A-LOCAL-1'), ('204', '204')) x(k, n)
join public.rooms r on r.room_number = x.n
on conflict (key) do nothing;
insert into aps.k values
  ('p04', (select patient_id::text from public.rooms where room_number = 'L&D 04 B')),
  ('p_loc', (select patient_id::text from public.rooms where room_number = 'A-LOCAL-1')),
  ('p_204', (select patient_id::text from public.rooms where room_number = '204')),
  ('p_leg', '20200000-0000-4000-8000-0000000000c1'), ('p_arc', '20200000-0000-4000-8000-0000000000c2'),
  ('lda', '20200000-0000-4000-8000-0000000000a1'), ('ldb', '20200000-0000-4000-8000-0000000000a2'),
  ('ldc', '20200000-0000-4000-8000-0000000000a3'), ('lleg', '20200000-0000-4000-8000-0000000000a4'),
  ('larc', '20200000-0000-4000-8000-0000000000a5'), ('tu_act', '16160000-0000-4000-8000-0000000000f2'),
  ('la_act', '16160000-0000-4000-8000-0000000000a1'), ('lb_act', '19190000-0000-4000-8000-0000000000b1')
on conflict (key) do nothing;
grant select on aps.k to authenticated, service_role, anon;

-- k 1 (ldb right), 2 (lda right), 3 (ldb pre-existing mismatch: A-LOCAL-1 chart on the L&D 04 B attempt).
insert into public.medical_orders (id, patient_id, school_id, room_id, assignment_id, override_scope, order_name)
select ('20200000-0000-4000-8000-00000000001' || v.k)::uuid, v.p::uuid, 'a0000000-0000-4000-8000-00000000000a', v.room::bigint, v.a::uuid, 'assignment', 'Synthetic scope order ' || v.k
from (select '1' k, (select val from aps.k where key = 'p04') p, (select val from aps.k where key = 'room_4b') room, (select val from aps.k where key = 'ldb') a
      union all select '2', (select val from aps.k where key = 'p04'), (select val from aps.k where key = 'room_4a'), (select val from aps.k where key = 'lda')
      union all select '3', (select val from aps.k where key = 'p_loc'), (select val from aps.k where key = 'room_4b'), (select val from aps.k where key = 'ldb')) v
on conflict (id) do nothing;
insert into public.lab_results (id, patient_id, school_id, room_id, assignment_id, override_scope, test_name, value, unit, source_order_id)
select ('20200000-0000-4000-8000-00000000002' || substr(o.id::text, 36, 1))::uuid, o.patient_id, o.school_id, o.room_id, o.assignment_id, 'assignment', 'Synthetic K', '4.1', 'mmol/L', o.id
from public.medical_orders o where o.id::text like '20200000-0000-4000-8000-00000000001_'
on conflict (id) do nothing;
insert into public.imaging_studies (id, patient_id, school_id, room_id, assignment_id, override_scope, order_name, study_type, report)
select ('20200000-0000-4000-8000-00000000003' || substr(o.id::text, 36, 1))::uuid, o.patient_id, o.school_id, o.room_id, o.assignment_id, 'assignment', 'Synthetic CXR', 'X-Ray', 'Synthetic report'
from public.medical_orders o where o.id::text like '20200000-0000-4000-8000-00000000001_'
on conflict (id) do nothing;
insert into public.imaging_study_versions (id, study_id, version, report)
select ('20200000-0000-4000-8000-00000000004' || substr(s.id::text, 36, 1))::uuid, s.id, 1, 'Synthetic v1'
from public.imaging_studies s where s.id::text like '20200000-0000-4000-8000-00000000003_'
on conflict (id) do nothing;
