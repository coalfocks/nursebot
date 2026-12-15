-- PR 93 item 17 preview seed (isolated p91adm preview DB ONLY; synthetic data). Run WITHOUT an end-user JWT.
-- Adds explicit, clearly named rows for the teaching-chart QA on top of the existing synthetic seed, which already has:
-- school-A owned chart SYN-T-301 (room 301), school-A owned shared L&D chart SYN-T-L&D 05 (L&D 05 A/B/C),
-- library L&D chart SYN-T-L&D 04 (L&D 04 A/B/C), default all-schools chart SYN-T-101 (room 101).
\set ON_ERROR_STOP on
insert into public.patients (first_name, last_name, mrn, date_of_birth, gender, allergies, school_id)
select v.f, v.l, v.mrn, date '1984-04-04', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000a'
from (values ('Item17', 'Owned Linked Chart', 'SYN-I17-LINKED'),
             ('Item17', 'Owned Unlinked Patient', 'SYN-I17-UNLINKED'),
             ('Item17', 'Archived Link Chart', 'SYN-I17-ARCHIVED')) v(f, l, mrn)
where not exists (select 1 from public.patients p where p.mrn = v.mrn);
-- School-A owned case room (primary only) and an ARCHIVED school-A room, each linking one chart.
insert into public.rooms (room_number, school_id, available_school_ids, is_active, patient_id)
select v.n, 'a0000000-0000-4000-8000-00000000000a', null, v.active, p.id
from (values ('A-I17-1', true, 'SYN-I17-LINKED'), ('A-I17-ARCH', false, 'SYN-I17-ARCHIVED')) v(n, active, mrn)
join public.patients p on p.mrn = v.mrn
where not exists (select 1 from public.rooms r where r.room_number = v.n);
