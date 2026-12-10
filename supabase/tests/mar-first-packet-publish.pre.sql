-- Step 1 of the first-MAR-packet suite (scratch DB only). Runs on the fixtures
-- + 20261209200000 + 20261209230000, BEFORE 20261210010000. Seeds a synthetic
-- Room 101 whose MAR history is saved through the real save_mar_history_atomic
-- (exactly what the admin editor does when a room has no packet), REPRODUCES
-- the bug (nothing can publish it, the card/Test Room stay unavailable), and
-- records digests so the suite can prove nothing else changes.
\set ON_ERROR_STOP on

create schema mfp_test;
grant usage on schema mfp_test to anon, authenticated;
create function mfp_test.sqlstate_of(stmt text) returns text language plpgsql as $$
declare code text; msg text;
begin
  execute stmt;
  return '00000';
exception when others then
  get stacked diagnostics code = returned_sqlstate, msg = message_text;
  return code || ':' || msg;
end $$;
create function mfp_test.act_as(sub uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(sub::text, ''), false);
$$;
create function mfp_test.expect(stmt text, fragment text) returns void language plpgsql as $$
declare got text := mfp_test.sqlstate_of(stmt);
begin
  if position(fragment in got) = 0 then raise exception 'expected % from [%], got %', fragment, stmt, got; end if;
end $$;
-- Every function/policy/trigger/grant except the one the migration adds.
create function mfp_test.schema_digest() returns text language sql as $$
  select md5(string_agg(x, E'\n' order by x)) from (
    select 'fn ' || p.oid::regprocedure::text || ' ' || pg_get_functiondef(p.oid) || ' acl=' || coalesce(p.proacl::text, '')
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname <> 'publish_manual_mar_packet_from_history'
    union all select 'pol ' || tablename || '.' || policyname || ' ' || cmd || ' ' || roles::text || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '')
      from pg_policies where schemaname = 'public'
    union all select 'trg ' || pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
    union all select 'acl ' || c.relname || ' ' || coalesce(c.relacl::text, '') from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
    union all select 'col ' || table_name || '.' || column_name || ' ' || data_type || ' ' || coalesce(column_default, '') || ' ' || is_nullable
      from information_schema.columns where table_schema = 'public'
  ) s(x)
$$;
-- All MAR rows of rooms NOT in p_rooms (packets, audit, versions, snapshots, history, assignments).
create function mfp_test.rows_digest_except(p_rooms integer[]) returns text language sql as $$
  select md5(
       coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.manual_mar_packets x where x.room_id <> all(p_rooms)), '')
    || coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.manual_mar_packet_audit x where x.room_id <> all(p_rooms)), '')
    || coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.room_id, x.case_version) from public.mar_authored_case_versions x where x.room_id <> all(p_rooms)), '')
    || coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.assignment_id) from public.manual_mar_assignment_snapshots x where x.room_id <> all(p_rooms)), '')
    || coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.scope_key) from public.mar_history_revisions x where x.room_id <> all(p_rooms)), '')
    || coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.mar_administration_events x where x.room_id <> all(p_rooms)), '')
    || coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.request_id) from public.mar_save_operations x where x.room_id <> all(p_rooms)), '')
    || coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.student_room_assignments x where x.room_id <> all(p_rooms)), ''))
$$;
-- Saved history of one room (must never change by publishing).
create function mfp_test.history_digest(p_room integer) returns text language sql as $$
  select md5(
       coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.scope_key) from public.mar_history_revisions x where x.room_id = p_room), '')
    || coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.mar_administration_events x where x.room_id = p_room), '')
    || coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.request_id) from public.mar_save_operations x where x.room_id = p_room), ''))
$$;
create function mfp_test.counts(p_room integer) returns text language sql as $$
  select format('packets=%s audit=%s versions=%s',
    (select count(*) from public.manual_mar_packets where room_id = p_room),
    (select count(*) from public.manual_mar_packet_audit where room_id = p_room),
    (select count(*) from public.mar_authored_case_versions where room_id = p_room))
$$;
grant execute on all functions in schema mfp_test to anon, authenticated;

insert into public.schools(id, name) values
  ('14122901-c0f8-4b4e-adc7-6d385f3bba76', 'ATSU-SOMA'),
  ('22222222-2222-2222-2222-222222222222', 'Other School')
on conflict (id) do nothing;

-- a1 super_admin (like Connor), a2 ATSU-SOMA school_admin, a3 other-school school_admin,
-- s1 ATSU-SOMA medical student, s2 ATSU-SOMA nursing student, t1 ATSU-SOMA test_user.
insert into public.profiles(id, role, school_id, learner_program) values
  ('00000000-0000-0000-0000-0000000000a1', 'super_admin',  '14122901-c0f8-4b4e-adc7-6d385f3bba76', null),
  ('00000000-0000-0000-0000-0000000000a2', 'school_admin', '14122901-c0f8-4b4e-adc7-6d385f3bba76', null),
  ('00000000-0000-0000-0000-0000000000a3', 'school_admin', '22222222-2222-2222-2222-222222222222', null),
  ('00000000-0000-0000-0000-0000000000b1', 'student',      '14122901-c0f8-4b4e-adc7-6d385f3bba76', 'medical'),
  ('00000000-0000-0000-0000-0000000000b2', 'student',      '14122901-c0f8-4b4e-adc7-6d385f3bba76', 'nursing'),
  ('00000000-0000-0000-0000-0000000000c1', 'test_user',    '14122901-c0f8-4b4e-adc7-6d385f3bba76', 'medical');

-- 9119 = synthetic Room 101 (shape of production rooms.id 119).
-- 9124 = a room with an existing packet (revision 2), assignment snapshot and authored version.
-- 9125 = another room with saved history and no packet (must stay untouched).
-- 9126 = saved history containing an order-linked event (manual packets refuse orderId).
-- 9127 = no saved history.  9128 = data-script room.  9129 = concurrency room.
insert into public.patients(id) select ('00000000-0000-0000-0000-00000000' || r)::uuid from unnest(array['9119','9124','9125','9126','9127','9128','9129']) r;
insert into public.rooms(id, room_number, is_active, school_id, available_school_ids, learner_program, patient_id)
select r, case r when 9119 then '101' when 9128 then '101' else r::text end, true, '14122901-c0f8-4b4e-adc7-6d385f3bba76',
       array['14122901-c0f8-4b4e-adc7-6d385f3bba76']::uuid[], 'medical', ('00000000-0000-0000-0000-0000000' || lpad(r::text, 5, '0'))::uuid
from unnest(array[9119, 9124, 9125, 9126, 9127, 9128, 9129]) r;
insert into public.medical_orders(id, patient_id, room_id) values ('0d000000-0000-0000-0000-000000009126', '00000000-0000-0000-0000-000000009126', 9126);

-- Existing packet for 9124 (written through the real editor RPC, twice) and
-- its published version + a Test Room assignment snapshot.
select mfp_test.act_as('00000000-0000-0000-0000-0000000000a1');
select public.save_manual_mar_packet('10000000-0000-0000-0000-000000009124', '00000000-0000-0000-0000-000000009124', 9124, 'room-9124-mar-v1', 0,
  '[{"id":"e1","occurrenceKey":"manual:e1","relativeOffsetHours":6,"medicationName":"Acetaminophen","category":"scheduled","status":"Given","source":"authored_scenario","orderId":null}]');
select public.save_manual_mar_packet('10000000-0000-0000-0000-000000019124', '00000000-0000-0000-0000-000000009124', 9124, 'room-9124-mar-v1', 1,
  '[{"id":"e1","occurrenceKey":"manual:e1","relativeOffsetHours":8,"medicationName":"Acetaminophen","category":"scheduled","status":"Held","source":"authored_scenario","orderId":null}]');
select public.publish_mar_case_version_from_manual_packet(9124, null);
select mfp_test.act_as('00000000-0000-0000-0000-0000000000c1');
select public.create_test_user_assignment_with_manual_snapshot('a0000000-0000-0000-0000-000000009124', 9124, 'room-9124-mar-v1', now(), now(), null);

-- Saved MAR history exactly as the admin editor saves it (automatic path).
select mfp_test.act_as('00000000-0000-0000-0000-0000000000a1');
select public.save_mar_history_atomic('20000000-0000-0000-0000-000000009119', '00000000-0000-0000-0000-000000009119', 9119, null, 'room-9119-mar-v1', 0,
  '[{"id":"b18bca6c-f07f-460b-a6aa-c858f3fb5b31","orderId":null,"caseVersion":"room-9119-mar-v1","occurrenceKey":"manual:b18bca6c-f07f-460b-a6aa-c858f3fb5b31","relativeOffsetHours":4,"administeredAt":null,"medicationName":"Ondansetron","orderedDose":"4","administeredDose":"4","unit":"mg","route":"PO","frequency":"Once","category":"one_time","status":"Given","simulatedClinician":"Synthetic author","reason":"Nausea earlier in this fictional encounter","prnIndication":null,"response":null,"infusionDetails":null,"source":"authored_scenario","actorLabel":"Synthetic author"},
    {"id":"c28bca6c-f07f-460b-a6aa-c858f3fb5b32","orderId":null,"caseVersion":"room-9119-mar-v1","occurrenceKey":"manual:c28bca6c-f07f-460b-a6aa-c858f3fb5b32","relativeOffsetHours":12.5,"administeredAt":null,"medicationName":"Normal saline","orderedDose":"1000","administeredDose":null,"unit":"mL","route":"IV","frequency":"Continuous","category":"infusion","status":"Started","simulatedClinician":"Synthetic author","reason":null,"prnIndication":null,"response":null,"infusionDetails":{"note":"125 mL/h"},"source":"authored_scenario","actorLabel":"Synthetic author"}]');
select public.save_mar_history_atomic('20000000-0000-0000-0000-000000009125', '00000000-0000-0000-0000-000000009125', 9125, null, 'room-9125-mar-v1', 0,
  '[{"occurrenceKey":"manual:x","relativeOffsetHours":2,"medicationName":"Heparin","category":"scheduled","status":"Given","source":"authored_scenario"}]');
select public.save_mar_history_atomic('20000000-0000-0000-0000-000000009126', '00000000-0000-0000-0000-000000009126', 9126, null, 'room-9126-mar-v1', 0,
  '[{"occurrenceKey":"order:1","orderId":"0d000000-0000-0000-0000-000000009126","relativeOffsetHours":2,"medicationName":"Insulin","category":"scheduled","status":"Given","source":"authored_scenario"}]');
select public.save_mar_history_atomic('20000000-0000-0000-0000-000000009128', '00000000-0000-0000-0000-000000009128', 9128, null, 'room-9128-mar-v1', 0,
  '[{"occurrenceKey":"manual:s","relativeOffsetHours":3,"medicationName":"Ondansetron","category":"one_time","status":"Given","source":"authored_scenario"}]');
select public.save_mar_history_atomic('20000000-0000-0000-0000-000000009129', '00000000-0000-0000-0000-000000009129', 9129, null, 'room-9129-mar-v1', 0,
  '[{"occurrenceKey":"manual:c","relativeOffsetHours":5,"medicationName":"Ketorolac","category":"prn","status":"Given","source":"authored_scenario"}]');
select mfp_test.act_as(null);

