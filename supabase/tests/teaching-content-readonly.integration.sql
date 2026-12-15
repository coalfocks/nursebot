-- Item 16 teaching-content read-only suite. DISPOSABLE scratch Postgres ONLY (see run-teaching-content-readonly.sh).
-- psql -v phase=pre  : before 20261215020000 (documents TODAY's behaviour)
-- psql -v phase=post : after it (guarded behaviour)
-- Every attempt runs as a synthetic JWT caller (SET LOCAL ROLE) and is ROLLED BACK. Synthetic data only.
\set ON_ERROR_STOP on
\set QUIET on

create schema if not exists tc;
create table if not exists tc.results (n serial, phase text, name text, ok boolean, got text);
create table if not exists tc.digests (label text, d text);

create or replace function tc.claims(p_actor text) returns text language sql as $$
  select case p_actor when 'nojwt' then '' when 'service' then '{"role":"service_role"}'
    else json_build_object('sub', p_actor::uuid, 'role', 'authenticated')::text end $$;

create or replace function tc.attempt(p_actor text, p_sql text) returns text language plpgsql as $$
declare n bigint; st text; m text; d text;
begin
  begin
    perform set_config('request.jwt.claims', tc.claims(p_actor), true);
    if p_actor = 'service' then set local role service_role;
    elsif p_actor <> 'nojwt' then set local role authenticated; end if;
    execute p_sql;
    get diagnostics n = row_count;
    reset role;
    raise exception 'tc_rollback' using detail = n::text;
  exception when others then
    get stacked diagnostics st = returned_sqlstate, m = message_text, d = pg_exception_detail;
    if m = 'tc_rollback' then return 'ok:' || d; end if;
    return 'err:' || st || ':' || left(m, 100);
  end;
end; $$;

-- Expect p_pre in phase pre and p_post in phase post (LIKE patterns).
create or replace function tc.expect(p_phase text, p_name text, p_got text, p_pre text, p_post text) returns void language sql as $$
  insert into tc.results(phase, name, ok, got)
  values (p_phase, p_name, p_got like (case when p_phase = 'pre' then p_pre else p_post end), p_got) $$;

-- Content hash of every teaching-content table + assignments (row text, stable order).
create or replace function tc.digest() returns text language sql as $$
  select md5(concat_ws('#',
    (select string_agg(t::text, '|' order by t::text) from public.clinical_notes t),
    (select string_agg(t::text, '|' order by t::text) from public.lab_results t),
    (select string_agg(t::text, '|' order by t::text) from public.vital_signs t),
    (select string_agg(t::text, '|' order by t::text) from public.medical_orders t),
    (select string_agg(t::text, '|' order by t::text) from public.imaging_studies t),
    (select string_agg(t::text, '|' order by t::text) from public.imaging_study_versions t),
    (select string_agg(t::text, '|' order by t::text) from public.case_blueprints t),
    (select string_agg(t::text, '|' order by t::text) from public.manual_mar_packets t),
    (select string_agg(t::text, '|' order by t::text) from public.mar_history_revisions t),
    (select string_agg(t::text, '|' order by t::text) from public.mar_administration_events t),
    (select string_agg(t::text, '|' order by t::text) from public.rooms t),
    (select string_agg(t::text, '|' order by t::text) from public.student_room_assignments t))) $$;

\set SUP  '''b9100000-0000-4000-8000-000000000001'''
\set ADMA '''b9100000-0000-4000-8000-000000000003'''
\set ADMB '''b9100000-0000-4000-8000-000000000004'''
\set LRN  '''b9100000-0000-4000-8000-000000000006'''
\set TST  '''16160000-0000-4000-8000-0000000000f1'''
select id as r1, patient_id as p1 from public.rooms where room_number = 'A-LOCAL-1' \gset
select id as r2, patient_id as p2 from public.rooms where room_number = 'A-AUTH-2' \gset
select coalesce((select revision from public.mar_history_revisions where room_id = :r1 and assignment_id is null), 0) as hrev \gset
select coalesce((select revision from public.manual_mar_packets where room_id = :r2), 0) as prev \gset

\set ph '''' :phase ''''
\set REF 'err:42501:CASE_READ_ONLY%'

-- ---------- case-level chart rows, direct API ----------
select tc.expect(:ph, 'ADMIN A (owning) update case note',   tc.attempt(:ADMA, $q$update public.clinical_notes set content = 'x' where id = '16160000-0000-4000-8000-00000000c001'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN B (other) update case note',    tc.attempt(:ADMB, $q$update public.clinical_notes set content = 'x' where id = '16160000-0000-4000-8000-00000000c001'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'SUPER update case note',              tc.attempt(:SUP,  $q$update public.clinical_notes set content = 'x' where id = '16160000-0000-4000-8000-00000000c001'$q$), 'ok:1', 'ok:1');
select tc.expect(:ph, 'SERVICE update case note',            tc.attempt('service', $q$update public.clinical_notes set content = 'x' where id = '16160000-0000-4000-8000-00000000c001'$q$), 'ok:1', 'ok:1');
select tc.expect(:ph, 'NO-JWT session update case note',     tc.attempt('nojwt', $q$update public.clinical_notes set content = 'x' where id = '16160000-0000-4000-8000-00000000c001'$q$), 'ok:1', 'ok:1');
select tc.expect(:ph, 'ADMIN A insert room-scope note',      tc.attempt(:ADMA, format($q$insert into public.clinical_notes (patient_id, room_id, override_scope, title) values (%L, %s, 'room', 'x')$q$, :'p1', :r1)), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN B insert room-scope note',      tc.attempt(:ADMB, format($q$insert into public.clinical_notes (patient_id, room_id, override_scope, title) values (%L, %s, 'room', 'x')$q$, :'p1', :r1)), 'ok:1', :'REF');
select tc.expect(:ph, 'SUPER insert room-scope note',        tc.attempt(:SUP,  format($q$insert into public.clinical_notes (patient_id, room_id, override_scope, title) values (%L, %s, 'room', 'x')$q$, :'p1', :r1)), 'ok:1', 'ok:1');
select tc.expect(:ph, 'ADMIN A insert baseline note',        tc.attempt(:ADMA, format($q$insert into public.clinical_notes (patient_id, override_scope, title) values (%L, 'baseline', 'x')$q$, :'p1')), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN A delete case lab',             tc.attempt(:ADMA, $q$delete from public.lab_results where id = '16160000-0000-4000-8000-00000000c002'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'SUPER delete case lab',               tc.attempt(:SUP,  $q$delete from public.lab_results where id = '16160000-0000-4000-8000-00000000c002'$q$), 'ok:1', 'ok:1');
select tc.expect(:ph, 'ADMIN A update case vitals',          tc.attempt(:ADMA, $q$update public.vital_signs set heart_rate = 120 where id = '16160000-0000-4000-8000-00000000c003'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN B update case order',           tc.attempt(:ADMB, $q$update public.medical_orders set order_name = 'x' where id = '16160000-0000-4000-8000-00000000c004'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN A update case imaging',         tc.attempt(:ADMA, $q$update public.imaging_studies set report = 'x' where id = '16160000-0000-4000-8000-00000000c005'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN B update case imaging',         tc.attempt(:ADMB, $q$update public.imaging_studies set report = 'x' where id = '16160000-0000-4000-8000-00000000c005'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN A update shared-case imaging',  tc.attempt(:ADMA, $q$update public.imaging_studies set report = 'x' where id = '16160000-0000-4000-8000-00000000c205'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'SUPER update case imaging',           tc.attempt(:SUP,  $q$update public.imaging_studies set report = 'x' where id = '16160000-0000-4000-8000-00000000c005'$q$), 'ok:1', 'ok:1');
select tc.expect(:ph, 'ADMIN A delete case imaging',         tc.attempt(:ADMA, $q$delete from public.imaging_studies where id = '16160000-0000-4000-8000-00000000c005'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN A add imaging version (case)',  tc.attempt(:ADMA, $q$insert into public.imaging_study_versions (study_id, version, report) values ('16160000-0000-4000-8000-00000000c005', 2, 'x')$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'SUPER add imaging version (case)',    tc.attempt(:SUP,  $q$insert into public.imaging_study_versions (study_id, version, report) values ('16160000-0000-4000-8000-00000000c005', 2, 'x')$q$), 'ok:1', 'ok:1');
select tc.expect(:ph, 'LEARNER insert room-scope note',      tc.attempt(:LRN,  format($q$insert into public.clinical_notes (patient_id, room_id, override_scope, title) values (%L, %s, 'room', 'x')$q$, :'p1', :r1)), 'ok:1', :'REF');
-- Converting rows between attempt and case content.
select tc.expect(:ph, 'ADMIN A detach attempt order -> case', tc.attempt(:ADMA, $q$update public.medical_orders set assignment_id = null, override_scope = 'room' where id = '16160000-0000-4000-8000-00000000d004'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN A attach case note -> attempt',  tc.attempt(:ADMA, $q$update public.clinical_notes set assignment_id = '16160000-0000-4000-8000-0000000000a1', override_scope = 'assignment' where id = '16160000-0000-4000-8000-00000000c001'$q$), 'ok:1', :'REF');

-- ---------- case blueprints ----------
select tc.expect(:ph, 'ADMIN A update own-school blueprint', tc.attempt(:ADMA, $q$update public.case_blueprints set title = 'x' where id = '16160000-0000-4000-8000-00000000b00a'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN A insert blueprint',            tc.attempt(:ADMA, $q$insert into public.case_blueprints (title, specialty, difficulty, objectives, admitting_hpi, created_by, school_id) values ('x', 'Medicine', 'easy', 'o', 'h', 'b9100000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-00000000000a')$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN A delete own-school blueprint', tc.attempt(:ADMA, $q$delete from public.case_blueprints where id = '16160000-0000-4000-8000-00000000b00a'$q$), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN B update school-A blueprint',   tc.attempt(:ADMB, $q$update public.case_blueprints set title = 'x' where id = '16160000-0000-4000-8000-00000000b00a'$q$), 'ok:0', 'ok:0');
select tc.expect(:ph, 'SUPER update blueprint',              tc.attempt(:SUP,  $q$update public.case_blueprints set title = 'x' where id = '16160000-0000-4000-8000-00000000b00a'$q$), 'ok:1', 'ok:1');
select tc.expect(:ph, 'SUPER insert blueprint',              tc.attempt(:SUP,  $q$insert into public.case_blueprints (title, specialty, difficulty, objectives, admitting_hpi, created_by, school_id) values ('x', 'Medicine', 'easy', 'o', 'h', 'b9100000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000000a')$q$), 'ok:1', 'ok:1');

-- ---------- MAR RPCs (SECURITY DEFINER) ----------
select tc.expect(:ph, 'ADMIN A save_manual_mar_packet',      tc.attempt(:ADMA, format($q$select public.save_manual_mar_packet(gen_random_uuid(), %L, %s, %L, %s, '[{"medicationName":"Synthetic x","occurrenceKey":"manual:t1","category":"scheduled","status":"Given","relativeOffsetHours":2}]'::jsonb)$q$, :'p2', :r2, 'room-' || :r2 || '-mar-v1', :prev)), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN B save_manual_mar_packet',      tc.attempt(:ADMB, format($q$select public.save_manual_mar_packet(gen_random_uuid(), %L, %s, %L, %s, '[{"medicationName":"Synthetic x","occurrenceKey":"manual:t1","category":"scheduled","status":"Given","relativeOffsetHours":2}]'::jsonb)$q$, :'p2', :r2, 'room-' || :r2 || '-mar-v1', :prev)), 'err:%', 'err:%');
select tc.expect(:ph, 'SUPER save_manual_mar_packet',        tc.attempt(:SUP,  format($q$select public.save_manual_mar_packet(gen_random_uuid(), %L, %s, %L, %s, '[{"medicationName":"Synthetic x","occurrenceKey":"manual:t1","category":"scheduled","status":"Given","relativeOffsetHours":2}]'::jsonb)$q$, :'p2', :r2, 'room-' || :r2 || '-mar-v1', :prev)), 'ok:1', 'ok:1');
select tc.expect(:ph, 'ADMIN A publish packet from history', tc.attempt(:ADMA, format($q$select public.publish_manual_mar_packet_from_history(gen_random_uuid(), %s, %s)$q$, :r1, :hrev)), 'ok:1', :'REF');
select tc.expect(:ph, 'ADMIN B publish packet from history', tc.attempt(:ADMB, format($q$select public.publish_manual_mar_packet_from_history(gen_random_uuid(), %s, %s)$q$, :r1, :hrev)), 'err:%', 'err:%');
select tc.expect(:ph, 'SUPER publish packet from history',   tc.attempt(:SUP,  format($q$select public.publish_manual_mar_packet_from_history(gen_random_uuid(), %s, %s)$q$, :r1, :hrev)), 'ok:1', 'ok:1');
select tc.expect(:ph, 'ADMIN A save_mar_history_atomic (case)', tc.attempt(:ADMA, format($q$select public.save_mar_history_atomic(gen_random_uuid(), %L, %s, null, %L, %s, '[{"medicationName":"Synthetic y","occurrenceKey":"t:2","category":"one_time","status":"Given","relativeOffsetHours":3,"source":"authored_scenario"}]'::jsonb)$q$, :'p1', :r1, 'room-' || :r1 || '-mar-v1', :hrev)), 'ok:1', :'REF');
select tc.expect(:ph, 'SUPER save_mar_history_atomic (case)',   tc.attempt(:SUP,  format($q$select public.save_mar_history_atomic(gen_random_uuid(), %L, %s, null, %L, %s, '[{"medicationName":"Synthetic y","occurrenceKey":"t:2","category":"one_time","status":"Given","relativeOffsetHours":3,"source":"authored_scenario"}]'::jsonb)$q$, :'p1', :r1, 'room-' || :r1 || '-mar-v1', :hrev)), 'ok:1', 'ok:1');
-- Attempt-level MAR (assignment set) is not authoring: same result before and after.
select tc.attempt(:ADMA, format($q$select public.save_mar_history_atomic(gen_random_uuid(), %L, %s, '16160000-0000-4000-8000-0000000000a1', %L, 0, '[{"medicationName":"Synthetic z","occurrenceKey":"t:3","category":"one_time","status":"Given","relativeOffsetHours":1,"source":"authored_scenario"}]'::jsonb)$q$, :'p1', :r1, 'room-' || :r1 || '-mar-v1')) as mar_attempt_admin \gset
select tc.expect(:ph, 'ADMIN A save_mar_history_atomic (attempt, learner A) still allowed', :'mar_attempt_admin', 'ok:1', 'ok:1');
insert into tc.digests values (:ph || ':mar_attempt_admin', :'mar_attempt_admin');
select tc.expect(:ph, 'ADMIN A direct insert case MAR event', tc.attempt(:ADMA, format($q$insert into public.mar_administration_events (patient_id, room_id, case_version, occurrence_key, medication_name) values (%L, %s, 'v', 'k', 'x')$q$, :'p1', :r1)), '%', 'err:%');

-- ---------- learner simulation, test user, own-student assignment (must keep working) ----------
select tc.expect(:ph, 'LEARNER insert attempt note',         tc.attempt(:LRN, format($q$insert into public.clinical_notes (patient_id, room_id, assignment_id, override_scope, title) values (%L, %s, '16160000-0000-4000-8000-0000000000a1', 'assignment', 'x')$q$, :'p1', :r1)), 'ok:1', 'ok:1');
select tc.expect(:ph, 'LEARNER update attempt note',         tc.attempt(:LRN, $q$update public.clinical_notes set content = 'y' where id = '16160000-0000-4000-8000-00000000d001'$q$), 'ok:1', 'ok:1');
select tc.expect(:ph, 'LEARNER place attempt order',         tc.attempt(:LRN, format($q$insert into public.medical_orders (patient_id, room_id, assignment_id, override_scope, order_name) values (%L, %s, '16160000-0000-4000-8000-0000000000a1', 'assignment', 'x')$q$, :'p1', :r1)), 'ok:1', 'ok:1');
select tc.expect(:ph, 'LEARNER attempt imaging + version',   tc.attempt(:LRN, format($q$with s as (insert into public.imaging_studies (patient_id, room_id, assignment_id, override_scope, order_name, study_type) values (%L, %s, '16160000-0000-4000-8000-0000000000a1', 'assignment', 'x', 'X-Ray') returning id) select 1 from s$q$, :'p1', :r1)), 'ok:1', 'ok:1');
select tc.expect(:ph, 'TEST USER sandbox order',             tc.attempt(:TST, format($q$insert into public.medical_orders (patient_id, room_id, assignment_id, override_scope, order_name) values (%L, %s, '16160000-0000-4000-8000-0000000000f2', 'assignment', 'x')$q$, :'p1', :r1)), 'ok:1', 'ok:1');
select tc.expect(:ph, 'TEST USER reset sandbox orders',      tc.attempt(:TST, $q$delete from public.medical_orders where assignment_id = '16160000-0000-4000-8000-0000000000f2'$q$), 'ok:%', 'ok:%');
select tc.expect(:ph, 'ADMIN A update attempt order',        tc.attempt(:ADMA, $q$update public.medical_orders set order_name = 'y' where id = '16160000-0000-4000-8000-00000000d004'$q$), 'ok:1', 'ok:1');
select tc.expect(:ph, 'ADMIN A delete own-student assignment (order SET NULL)', tc.attempt(:ADMA, $q$delete from public.student_room_assignments where id = '16160000-0000-4000-8000-0000000000a3'$q$), 'ok:1', 'ok:1');
select tc.expect(:ph, 'ADMIN A create own-student assignment', tc.attempt(:ADMA, format($q$insert into public.student_room_assignments (student_id, room_id, assigned_by, school_id, status) values ('b9100000-0000-4000-8000-000000000006', %s, 'b9100000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-00000000000a', 'assigned')$q$, :r2)), 'ok:1', 'ok:1');
select tc.expect(:ph, 'ADMIN A reads case chart',            tc.attempt(:ADMA, $q$select * from public.clinical_notes where assignment_id is null$q$), 'ok:%', 'ok:%');
select tc.expect(:ph, 'ADMIN A reads manual packet',         tc.attempt(:ADMA, format($q$select public.get_manual_mar_packet(%L, %s, null, %L)$q$, :'p2', :r2, 'room-' || :r2 || '-mar-v1')), 'ok:1', 'ok:1');
