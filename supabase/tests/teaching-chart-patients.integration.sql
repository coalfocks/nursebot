-- Item 17 teaching-chart patient write guard suite. DISPOSABLE scratch Postgres ONLY (run-teaching-chart-patients.sh).
-- psql -v phase=pre      : before 20261215030000 (documents TODAY's behaviour, after the other PR 93 migrations)
-- psql -v phase=post     : after it
-- psql -v phase=rollback : after the rollback file (must behave like pre)
-- psql -v phase=reapply  : after re-applying the migration (must behave like post)
-- Every attempt runs as a synthetic JWT caller (SET LOCAL ROLE) and is ROLLED BACK. Synthetic data only.
\set ON_ERROR_STOP on
\set QUIET on

create schema if not exists tp;
create table if not exists tp.results (n serial, phase text, name text, ok boolean, got text);

create or replace function tp.claims(p_actor text) returns text language sql as $$
  select case p_actor when 'nojwt' then '' when 'service' then '{"role":"service_role"}' when 'anon' then '{"role":"anon"}'
    else json_build_object('sub', p_actor::uuid, 'role', 'authenticated')::text end $$;

create or replace function tp.attempt(p_actor text, p_sql text) returns text language plpgsql as $$
declare n bigint; st text; m text; d text;
begin
  begin
    perform set_config('request.jwt.claims', tp.claims(p_actor), true);
    if p_actor = 'service' then set local role service_role;
    elsif p_actor = 'anon' then set local role anon;
    elsif p_actor <> 'nojwt' then set local role authenticated; end if;
    execute p_sql;
    get diagnostics n = row_count;
    reset role;
    raise exception 'tp_rollback' using detail = n::text;
  exception when others then
    get stacked diagnostics st = returned_sqlstate, m = message_text, d = pg_exception_detail;
    if m = 'tp_rollback' then return 'ok:' || d; end if;
    return 'err:' || st || ':' || left(m, 100);
  end;
end; $$;

-- p_pre applies to phases pre/rollback, p_post to post/reapply (LIKE patterns).
create or replace function tp.expect(p_phase text, p_name text, p_got text, p_pre text, p_post text) returns void language sql as $$
  insert into tp.results(phase, name, ok, got)
  values (p_phase, p_name, p_got like (case when p_phase in ('pre', 'rollback') then p_pre else p_post end), p_got) $$;

-- Content hash of patients + rooms + assignments + chart tables (row text, stable order).
create or replace function tp.digest() returns text language sql as $$
  select md5(concat_ws('#',
    (select string_agg(t::text, '|' order by t::text) from public.patients t),
    (select string_agg(t::text, '|' order by t::text) from public.rooms t),
    (select string_agg(t::text, '|' order by t::text) from public.student_room_assignments t),
    (select string_agg(t::text, '|' order by t::text) from public.clinical_notes t),
    (select string_agg(t::text, '|' order by t::text) from public.vital_signs t))) $$;

\set SUP  '''b9100000-0000-4000-8000-000000000001'''
\set ADMA '''b9100000-0000-4000-8000-000000000003'''
\set ADMB '''b9100000-0000-4000-8000-000000000004'''
\set LRN  '''b9100000-0000-4000-8000-000000000006'''
\set LRNB '''b9100000-0000-4000-8000-000000000007'''
\set TST  '''16160000-0000-4000-8000-0000000000f1'''
select id as owned from public.patients where mrn = 'SYN-T-301' \gset
select id as local from public.patients where mrn = 'SYN-A-LOCAL' \gset
select id as ld5 from public.patients where mrn = 'SYN-T-L&D 05' \gset
select id as ld4 from public.patients where mrn = 'SYN-T-L&D 04' \gset
select id as dflt from public.patients where mrn = 'SYN-T-101' \gset
select id as arch from public.patients where mrn = 'SYN-X-ARCHIVED' \gset
select id as unl from public.patients where mrn = 'SYN-OWN-A1' \gset
select id as unlb from public.patients where mrn = 'SYN-PRIV-B' \gset
select id as rev from public.patients where mrn = 'SYN-REVERSE-B' \gset
select id as r301 from public.rooms where room_number = '301' \gset
select id as rld5b from public.rooms where room_number = 'L&D 05 B' \gset
select id as rld4c from public.rooms where room_number = 'L&D 04 C' \gset
select id as rempty from public.rooms where room_number = 'EMPTY-1' \gset
select id as rlocal from public.rooms where room_number = 'A-LOCAL-1' \gset
select id as rarch from public.rooms where room_number = 'ARCH-1' \gset

\set ph '''' :phase ''''
\set REF 'err:42501:TEACHING_CHART_READ_ONLY%'
\set ROOMREF 'err:42501:CASE_READ_ONLY%'

-- ---------- school admin A (owning school) on its own linked charts ----------
select tp.expect(:ph, 'ADMIN A update name, owned chart (room 301)',   tp.attempt(:ADMA, format($q$update public.patients set first_name = 'x' where id = %L$q$, :'owned')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN A update allergies, owned A-LOCAL chart', tp.attempt(:ADMA, format($q$update public.patients set allergies = '{x}' where id = %L$q$, :'local')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN A update DOB/MRN, owned chart',           tp.attempt(:ADMA, format($q$update public.patients set date_of_birth = '2000-01-01', mrn = 'X' where id = %L$q$, :'owned')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN A no-op update, owned chart',             tp.attempt(:ADMA, format($q$update public.patients set first_name = first_name where id = %L$q$, :'owned')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN A soft delete (deleted_at), owned chart', tp.attempt(:ADMA, format($q$update public.patients set deleted_at = now() where id = %L$q$, :'owned')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN A hard delete, owned chart',              tp.attempt(:ADMA, format($q$delete from public.patients where id = %L$q$, :'owned')), 'err:23503%', :'REF');
select tp.expect(:ph, 'ADMIN A upsert over owned chart id',            tp.attempt(:ADMA, format($q$insert into public.patients (id, first_name, last_name, mrn, date_of_birth, gender) values (%L, 'x', 'y', 'z', '2000-01-01', 'Other') on conflict (id) do update set first_name = excluded.first_name$q$, :'owned')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN A update owned shared L&D 05 chart',      tp.attempt(:ADMA, format($q$update public.patients set last_name = 'x' where id = %L$q$, :'ld5')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN A update chart linked only by ARCHIVED room', tp.attempt(:ADMA, format($q$update public.patients set last_name = 'x' where id = %L$q$, :'arch')), 'ok:1', :'REF');
-- ---------- other-school / library shared charts ----------
select tp.expect(:ph, 'ADMIN A update library L&D 04 chart (3 rooms)', tp.attempt(:ADMA, format($q$update public.patients set last_name = 'x' where id = %L$q$, :'ld4')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN A update default all-schools chart 101',  tp.attempt(:ADMA, format($q$update public.patients set last_name = 'x' where id = %L$q$, :'dflt')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN B update school-A owned chart 301',       tp.attempt(:ADMB, format($q$update public.patients set last_name = 'x' where id = %L$q$, :'owned')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN B update shared L&D 05 chart',            tp.attempt(:ADMB, format($q$update public.patients set last_name = 'x' where id = %L$q$, :'ld5')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN B soft delete library L&D 04 chart',      tp.attempt(:ADMB, format($q$update public.patients set deleted_at = now() where id = %L$q$, :'ld4')), 'ok:1', :'REF');
select tp.expect(:ph, 'ADMIN B hard delete default chart 101',         tp.attempt(:ADMB, format($q$delete from public.patients where id = %L$q$, :'dflt')), 'err:23503%', :'REF');
-- ---------- learner / test user / anon on a teaching chart ----------
select tp.expect(:ph, 'LEARNER update chart 301',                      tp.attempt(:LRN, format($q$update public.patients set weight_kg = 99 where id = %L$q$, :'owned')), 'ok:1', :'REF');
select tp.expect(:ph, 'LEARNER update shared L&D 05 chart',            tp.attempt(:LRN, format($q$update public.patients set code_status = 'DNR' where id = %L$q$, :'ld5')), 'ok:1', :'REF');
select tp.expect(:ph, 'TEST USER update library L&D 04 chart',         tp.attempt(:TST, format($q$update public.patients set last_name = 'x' where id = %L$q$, :'ld4')), 'ok:1', :'REF');
select tp.expect(:ph, 'ANON update chart 301 (no grant)',              tp.attempt('anon', format($q$update public.patients set last_name = 'x' where id = %L$q$, :'owned')), 'err:42501%', 'err:42501%');
-- ---------- replacement (room pointer + forward link) ----------
select tp.expect(:ph, 'ADMIN A insert patient claiming room 301',      tp.attempt(:ADMA, format($q$insert into public.patients (first_name, last_name, mrn, date_of_birth, gender, school_id, room_id) values ('x', 'y', 'z', '2000-01-01', 'Other', 'a0000000-0000-4000-8000-00000000000a', %s)$q$, :r301)), :'ROOMREF', :'ROOMREF');
select tp.expect(:ph, 'ADMIN A insert patient claiming L&D 05 B',      tp.attempt(:ADMA, format($q$insert into public.patients (first_name, last_name, mrn, date_of_birth, gender, school_id, room_id) values ('x', 'y', 'z', '2000-01-01', 'Other', 'a0000000-0000-4000-8000-00000000000a', %s)$q$, :rld5b)), :'ROOMREF', :'ROOMREF');
select tp.expect(:ph, 'ADMIN A point UNLINKED patient at room 301',    tp.attempt(:ADMA, format($q$update public.patients set room_id = %s where id = %L$q$, :r301, :'unl')), :'ROOMREF', :'ROOMREF');
select tp.expect(:ph, 'ADMIN A move room pointer of chart 301',        tp.attempt(:ADMA, format($q$update public.patients set room_id = %s where id = %L$q$, :rempty, :'owned')), :'ROOMREF', 'err:42501:%');
select tp.expect(:ph, 'ADMIN A replace room 301 patient',              tp.attempt(:ADMA, format($q$update public.rooms set patient_id = %L where id = %s$q$, :'unl', :r301)), :'ROOMREF', :'ROOMREF');
select tp.expect(:ph, 'ADMIN A unlink room 301 (patient_id null)',     tp.attempt(:ADMA, format($q$update public.rooms set patient_id = null where id = %s$q$, :r301)), :'ROOMREF', :'ROOMREF');
select tp.expect(:ph, 'ADMIN A replace L&D 05 B patient',              tp.attempt(:ADMA, format($q$update public.rooms set patient_id = %L where id = %s$q$, :'unl', :rld5b)), :'ROOMREF', :'ROOMREF');
select tp.expect(:ph, 'ADMIN B replace L&D 04 C patient',              tp.attempt(:ADMB, format($q$update public.rooms set patient_id = %L where id = %s$q$, :'unlb', :rld4c)), :'ROOMREF', :'ROOMREF');
select tp.expect(:ph, 'ADMIN A delete room 301',                       tp.attempt(:ADMA, format($q$delete from public.rooms where id = %s$q$, :r301)), :'ROOMREF', :'ROOMREF');
select tp.expect(:ph, 'ADMIN A link unlinked patient to EMPTY room',   tp.attempt(:ADMA, format($q$update public.rooms set patient_id = %L where id = %s$q$, :'unl', :rempty)), :'ROOMREF', :'ROOMREF');
-- ---------- unlinked patients: unchanged (existing broad policy) ----------
select tp.expect(:ph, 'ADMIN A update own UNLINKED patient',           tp.attempt(:ADMA, format($q$update public.patients set first_name = 'x', allergies = '{y}' where id = %L$q$, :'unl')), 'ok:1', 'ok:1');
select tp.expect(:ph, 'ADMIN A soft delete own UNLINKED patient',      tp.attempt(:ADMA, format($q$update public.patients set deleted_at = now() where id = %L$q$, :'unl')), 'ok:1', 'ok:1');
select tp.expect(:ph, 'ADMIN A hard delete own UNLINKED patient',      tp.attempt(:ADMA, format($q$delete from public.patients where id = %L$q$, :'unl')), 'ok:1', 'ok:1');
select tp.expect(:ph, 'ADMIN A create UNLINKED patient',               tp.attempt(:ADMA, $q$insert into public.patients (first_name, last_name, mrn, date_of_birth, gender, school_id) values ('x', 'y', 'z', '2000-01-01', 'Other', 'a0000000-0000-4000-8000-00000000000a')$q$), 'ok:1', 'ok:1');
select tp.expect(:ph, 'ADMIN B update school-A UNLINKED (gap, unchanged)', tp.attempt(:ADMB, format($q$update public.patients set first_name = 'x' where id = %L$q$, :'unl')), 'ok:1', 'ok:1');
select tp.expect(:ph, 'ADMIN A update reverse-pointer-only patient',   tp.attempt(:ADMA, format($q$update public.patients set first_name = 'x' where id = %L$q$, :'rev')), 'ok:1', 'ok:1');
select tp.expect(:ph, 'LEARNER update UNLINKED (gap, unchanged)',      tp.attempt(:LRN, format($q$update public.patients set first_name = 'x' where id = %L$q$, :'unlb')), 'ok:1', 'ok:1');
-- ---------- Super Admin / service / no-JWT paths ----------
select tp.expect(:ph, 'SUPER update name+allergies, chart 301',        tp.attempt(:SUP, format($q$update public.patients set first_name = 'x', allergies = '{y}' where id = %L$q$, :'owned')), 'ok:1', 'ok:1');
select tp.expect(:ph, 'SUPER update shared L&D 05 chart',              tp.attempt(:SUP, format($q$update public.patients set last_name = 'x' where id = %L$q$, :'ld5')), 'ok:1', 'ok:1');
select tp.expect(:ph, 'SUPER Admin>Patients delete (unlink + soft delete)', tp.attempt(:SUP, format($q$with u as (update public.rooms set patient_id = null where patient_id = %L returning 1) update public.patients set deleted_at = now(), room_id = null where id = %L$q$, :'owned', :'owned')), 'ok:1', 'ok:1');
select tp.expect(:ph, 'SUPER soft delete linked chart w/o unlink (flag)', tp.attempt(:SUP, format($q$update public.patients set deleted_at = now() where id = %L$q$, :'ld4')), 'ok:1', 'ok:1');
select tp.expect(:ph, 'ADMIN A bulk update own school (linked+unlinked)', tp.attempt(:ADMA, $q$update public.patients set service = 'x' where school_id = 'a0000000-0000-4000-8000-00000000000a'$q$), 'ok:%', :'REF');
select tp.expect(:ph, 'SUPER hard delete linked chart (FK, unchanged)', tp.attempt(:SUP, format($q$delete from public.patients where id = %L$q$, :'owned')), 'err:23503%', 'err:23503%');
select tp.expect(:ph, 'SUPER replace room 301 patient (sync trigger)', tp.attempt(:SUP, format($q$update public.rooms set patient_id = %L where id = %s$q$, :'unl', :r301)), 'ok:1', 'ok:1');
select tp.expect(:ph, 'SUPER delete ARCH-1 room (clear_patient_room_id trigger)', tp.attempt(:SUP, format($q$delete from public.rooms where id = %s$q$, :rarch)), 'ok:1', 'ok:1');
select tp.expect(:ph, 'SUPER Case Builder publish (insert patient w/ room, link)', tp.attempt(:SUP, format($q$with p as (insert into public.patients (first_name, last_name, mrn, date_of_birth, gender, school_id, room_id) values ('Pub', 'Lish', 'SYN-PUB', '2000-01-01', 'Other', 'a0000000-0000-4000-8000-00000000000c', %s) returning id) update public.rooms set patient_id = (select id from p) where id = %s$q$, :rempty, :rempty)), 'ok:1', 'ok:1');
select tp.expect(:ph, 'SERVICE Case Builder publish path',             tp.attempt('service', format($q$with p as (insert into public.patients (first_name, last_name, mrn, date_of_birth, gender, school_id, room_id) values ('Pub', 'Lish', 'SYN-PUB', '2000-01-01', 'Other', 'a0000000-0000-4000-8000-00000000000c', %s) returning id) update public.rooms set patient_id = (select id from p) where id = %s$q$, :rempty, :rempty)), 'ok:1', 'ok:1');
select tp.expect(:ph, 'ADMIN A Case Builder publish path',             tp.attempt(:ADMA, format($q$with p as (insert into public.patients (first_name, last_name, mrn, date_of_birth, gender, school_id, room_id) values ('Pub', 'Lish', 'SYN-PUB', '2000-01-01', 'Other', 'a0000000-0000-4000-8000-00000000000a', %s) returning id) update public.rooms set patient_id = (select id from p) where id = %s$q$, :rempty, :rempty)), :'ROOMREF', :'ROOMREF');
select tp.expect(:ph, 'SERVICE update chart 301 (edge fn / script)',   tp.attempt('service', format($q$update public.patients set weight_kg = 70 where id = %L$q$, :'owned')), 'ok:1', 'ok:1');
select tp.expect(:ph, 'NO-JWT session update chart 301 (migration/seed)', tp.attempt('nojwt', format($q$update public.patients set weight_kg = 70 where id = %L$q$, :'owned')), 'ok:1', 'ok:1');
-- ---------- learner simulation + assignments (unchanged) ----------
select tp.expect(:ph, 'LEARNER attempt vitals insert (own attempt)',   tp.attempt(:LRN, format($q$insert into public.vital_signs (patient_id, room_id, assignment_id, override_scope, heart_rate) values (%L, %s, '16160000-0000-4000-8000-0000000000a1', 'assignment', 88)$q$, :'local', :rlocal)), 'ok:1', 'ok:1');
select tp.expect(:ph, 'LEARNER attempt note insert (own attempt)',     tp.attempt(:LRN, format($q$insert into public.clinical_notes (patient_id, room_id, assignment_id, override_scope, title) values (%L, %s, '16160000-0000-4000-8000-0000000000a1', 'assignment', 'x')$q$, :'local', :rlocal)), 'ok:1', 'ok:1');
select tp.expect(:ph, 'LEARNER update own assignment status',          tp.attempt(:LRN, $q$update public.student_room_assignments set status = 'completed' where id = '16160000-0000-4000-8000-0000000000a1'$q$), 'ok:1', 'ok:1');
select tp.expect(:ph, 'ADMIN A assign own learner to L&D 05 B',         tp.attempt(:ADMA, format($q$insert into public.student_room_assignments (student_id, room_id, assigned_by, school_id) values (%L, %s, %L, 'a0000000-0000-4000-8000-00000000000a')$q$, :LRN, :rld5b, :ADMA)), 'ok:1', 'ok:1');
select tp.expect(:ph, 'ADMIN A assign own learner to room 301',        tp.attempt(:ADMA, format($q$insert into public.student_room_assignments (student_id, room_id, assigned_by, school_id) values (%L, %s, %L, 'a0000000-0000-4000-8000-00000000000a')$q$, :LRN, :r301, :ADMA)), 'ok:1', 'ok:1');
select tp.expect(:ph, 'ADMIN A assign school-B learner (refused)',     tp.attempt(:ADMA, format($q$insert into public.student_room_assignments (student_id, room_id, assigned_by, school_id) values (%L, %s, %L, 'a0000000-0000-4000-8000-00000000000a')$q$, :LRNB, :r301, :ADMA)), 'err:42501%', 'err:42501%');
-- ---------- UI label helper ----------
select tp.expect(:ph, 'helper: teaching chart ids (5 asked, 3 linked)', tp.attempt(:ADMA, format($q$select public.patient_teaching_chart_ids(array[%L, %L, %L, %L, %L]::uuid[])$q$, :'owned', :'unl', :'ld5', :'rev', :'arch')), 'err:42883%', 'ok:3');
select tp.expect(:ph, 'helper: anon refused',                          tp.attempt('anon', format($q$select public.patient_teaching_chart_ids(array[%L]::uuid[])$q$, :'owned')), 'err:42%', 'err:42501%');
select tp.expect(:ph, 'helper: L&D 04 chart via any of its rooms',     tp.attempt(:ADMB, format($q$select 1 where public.patient_is_teaching_chart(%L)$q$, :'ld4')), 'err:42883%', 'ok:1');
