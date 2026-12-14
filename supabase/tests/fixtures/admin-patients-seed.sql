-- SYNTHETIC seed for admin_list_school_patients tests and the isolated p91adm preview.
-- Scratch/preview Postgres ONLY. No production data. Mirrors the live SHAPE only:
-- 61 active all-schools teaching rooms -> 57 distinct charts (L&D 04 A/B/C and L&D 05 A/B/C
-- each share one chart), plus every excluded/restricted case.
\set ON_ERROR_STOP on

insert into public.schools (id, name, display_name) values
  ('a0000000-0000-4000-8000-00000000000a', 'Synthetic Academy A', 'Synthetic Academy A'),
  ('a0000000-0000-4000-8000-00000000000b', 'Synthetic Academy B', 'Synthetic Academy B'),
  ('a0000000-0000-4000-8000-00000000000c', 'Synthetic Content Library', 'Synthetic Content Library'),
  ('a0000000-0000-4000-8000-00000000000d', 'Synthetic New School', 'Synthetic New School'),
  ('a0000000-0000-4000-8000-00000000000e', 'Synthetic QA Campus (Synthetic)', 'Synthetic QA Campus'),
  ('a0000000-0000-4000-8000-00000000000f', 'Synthetic Restricted Partner', 'Synthetic Restricted Partner');

-- Synthetic accounts (ids are fixed; the preview gateway holds their synthetic passwords).
insert into public.profiles (id, email, full_name, role, school_id, study_year) values
  ('b9100000-0000-4000-8000-000000000001', 'p91adm.superadmin@example.test', 'Preview Super Admin', 'super_admin', null, 1),
  ('b9100000-0000-4000-8000-000000000002', 'p91adm.scoped-superadmin@example.test', 'Preview Scoped Super Admin', 'super_admin', 'a0000000-0000-4000-8000-00000000000a', 1),
  ('b9100000-0000-4000-8000-000000000003', 'p91adm.admin.a@example.test', 'School Admin A (synthetic)', 'school_admin', 'a0000000-0000-4000-8000-00000000000a', 1),
  ('b9100000-0000-4000-8000-000000000004', 'p91adm.admin.b@example.test', 'School Admin B (synthetic)', 'school_admin', 'a0000000-0000-4000-8000-00000000000b', 1),
  ('b9100000-0000-4000-8000-000000000005', 'p91adm.admin.new@example.test', 'New School Admin (synthetic)', 'school_admin', 'a0000000-0000-4000-8000-00000000000d', 1),
  ('b9100000-0000-4000-8000-000000000006', 'p91adm.learner@example.test', 'Learner (synthetic)', 'student', 'a0000000-0000-4000-8000-00000000000a', 2);

-- Teaching room numbers: 101, 201-210 ... 501-510, ED 20-29, L&D 01-03, L&D 04 A/B/C, L&D 05 A/B/C, L&D 06 (61 rooms).
create temporary table seed_rooms (room_number text, chart_key text, owner uuid);
insert into seed_rooms
select n, 'T-' || n, 'a0000000-0000-4000-8000-00000000000c'::uuid from (
  select '101' as n
  union all select (f * 100 + i)::text from generate_series(2, 5) f, generate_series(1, 10) i
  union all select 'ED ' || i from generate_series(20, 29) i
  union all select 'L&D 0' || i from generate_series(1, 3) i
  union all select 'L&D 06'
) x;
insert into seed_rooms values
  ('L&D 04 A', 'T-L&D 04', 'a0000000-0000-4000-8000-00000000000c'), ('L&D 04 B', 'T-L&D 04', 'a0000000-0000-4000-8000-00000000000c'), ('L&D 04 C', 'T-L&D 04', 'a0000000-0000-4000-8000-00000000000c'),
  ('L&D 05 A', 'T-L&D 05', 'a0000000-0000-4000-8000-00000000000c'), ('L&D 05 B', 'T-L&D 05', 'a0000000-0000-4000-8000-00000000000c'), ('L&D 05 C', 'T-L&D 05', 'a0000000-0000-4000-8000-00000000000c');
-- Ownership mix of the 57 teaching charts: 5 ownerless, 2 owned by school A, the rest by the content library.
update seed_rooms set owner = null where chart_key in ('T-201', 'T-202', 'T-203', 'T-ED 20', 'T-L&D 06');
update seed_rooms set owner = 'a0000000-0000-4000-8000-00000000000a' where chart_key in ('T-301', 'T-L&D 05');

insert into public.patients (first_name, last_name, mrn, date_of_birth, gender, allergies, school_id)
select 'Teaching', 'Chart ' || chart_key, 'SYN-' || chart_key, date '1980-01-01', 'Other', '{}', min(owner::text)::uuid
from seed_rooms group by chart_key;

insert into public.rooms (room_number, school_id, available_school_ids, is_active, patient_id)
select s.room_number, 'a0000000-0000-4000-8000-00000000000c', '{}'::uuid[], true, p.id
from seed_rooms s join public.patients p on p.mrn = 'SYN-' || s.chart_key;

-- Other charts.
insert into public.patients (first_name, last_name, mrn, date_of_birth, gender, allergies, school_id, deleted_at) values
  ('Own', 'Patient A1', 'SYN-OWN-A1', '1990-02-02', 'Female', '{}', 'a0000000-0000-4000-8000-00000000000a', null),
  ('Own', 'Patient A2', 'SYN-OWN-A2', '1991-03-03', 'Male', '{}', 'a0000000-0000-4000-8000-00000000000a', null),
  ('Deleted', 'Patient A', 'SYN-DEL-A', '1992-04-04', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000a', now()),
  ('Private', 'Patient B', 'SYN-PRIV-B', '1993-05-05', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000b', null),
  ('Private', 'Ownerless Unlinked', 'SYN-PRIV-NULL', '1994-06-06', 'Other', '{}', null, null),
  ('Reverse', 'Link Trap B', 'SYN-REVERSE-B', '1995-07-07', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000b', null),
  ('Excluded', 'Room 00', 'SYN-X-00', '1980-01-01', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000c', null),
  ('Excluded', 'Room 0101', 'SYN-X-0101', '1980-01-01', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000c', null),
  ('Excluded', 'QA Room', 'SYN-X-QA-ROOM', '1980-01-01', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000c', null),
  ('Excluded', 'QA School Chart', 'SYN-X-QA-SCHOOL', '1980-01-01', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000e', null),
  ('Excluded', 'QA Owned Chart', 'SYN-X-QA-OWNED', '1980-01-01', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000e', null),
  ('Excluded', 'Archived Room', 'SYN-X-ARCHIVED', '1980-01-01', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000c', null),
  ('Excluded', 'Deleted Chart', 'SYN-X-DELETED', '1980-01-01', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000c', now()),
  ('Restricted', 'Primary Only', 'SYN-R-PRIMARY', '1980-01-01', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000c', null),
  ('Restricted', 'Listed R+A', 'SYN-R-LISTED', '1980-01-01', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000c', null),
  ('Restricted', 'B Private Room', 'SYN-R-B', '1980-01-01', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000b', null);

insert into public.rooms (id, room_number, school_id, available_school_ids, is_active, patient_id)
overriding system value
select 113, '00', 'a0000000-0000-4000-8000-00000000000c', '{}'::uuid[], true, id from public.patients where mrn = 'SYN-X-00';
select setval(pg_get_serial_sequence('public.rooms', 'id'), greatest(200, (select max(id) from public.rooms)));

insert into public.rooms (room_number, school_id, available_school_ids, is_active, patient_id)
select v.room_number, v.school_id::uuid, v.available::uuid[], v.active, p.id
from (values
  ('0101', 'a0000000-0000-4000-8000-00000000000c', '{}', true, 'SYN-X-0101'),
  ('QA-LIB-1', 'a0000000-0000-4000-8000-00000000000c', '{}', true, 'SYN-X-QA-ROOM'),
  ('Q-101', 'a0000000-0000-4000-8000-00000000000e', '{}', true, 'SYN-X-QA-SCHOOL'),
  ('ARCH-1', 'a0000000-0000-4000-8000-00000000000c', '{}', false, 'SYN-X-ARCHIVED'),
  ('DEL-1', 'a0000000-0000-4000-8000-00000000000c', '{}', true, 'SYN-X-DELETED'),
  ('EMPTY-1', 'a0000000-0000-4000-8000-00000000000c', '{}', true, null),
  ('R-PRIM', 'a0000000-0000-4000-8000-00000000000f', null, true, 'SYN-R-PRIMARY'),
  ('R-LIST', 'a0000000-0000-4000-8000-00000000000f', '{a0000000-0000-4000-8000-00000000000f,a0000000-0000-4000-8000-00000000000a}', true, 'SYN-R-LISTED'),
  ('B-PRIV', 'a0000000-0000-4000-8000-00000000000b', '{a0000000-0000-4000-8000-00000000000b}', true, 'SYN-R-B')
) v(room_number, school_id, available, active, chart)
left join public.patients p on p.mrn = v.chart;

-- QA-owned chart linked by a normal all-schools room: excluded because the chart's owner is a QA school.
insert into public.rooms (room_number, school_id, available_school_ids, is_active, patient_id)
select 'LIB-77', 'a0000000-0000-4000-8000-00000000000c', '{}'::uuid[], true, id from public.patients where mrn = 'SYN-X-QA-OWNED';

-- Reverse link only (patients.room_id -> a teaching room, NOT rooms.patient_id): must never be inferred.
update public.patients set room_id = (select id from public.rooms where room_number = '101')
where mrn = 'SYN-REVERSE-B';
drop table seed_rooms;
