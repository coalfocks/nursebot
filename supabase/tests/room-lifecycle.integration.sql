-- Regression for 20261208223000_manage_room_lifecycle.sql followed by
-- 20261209160000_room_lifecycle_learner_history_rules.sql (rules: delete is
-- refused only for learner activity or non-room-scoped dependents; archive is
-- allowed with open assignments).
-- Run against a scratch database (never prod / never the shared project):
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/fixtures/room-lifecycle-schema.sql
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/20261208223000_manage_room_lifecycle.sql
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/20261209160000_room_lifecycle_learner_history_rules.sql
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/room-lifecycle.integration.sql
-- Each failure raises; the final line prints "room lifecycle integration: ok".
\set ON_ERROR_STOP on

-- Helper: run a statement and return its SQLSTATE ('00000' on success).
create or replace function pg_temp.sqlstate_of(stmt text) returns text
language plpgsql as $$
declare
  code text;
begin
  execute stmt;
  return '00000';
exception when others then
  get stacked diagnostics code = returned_sqlstate;
  return code;
end;
$$;

-- Helper: act as a JWT subject (null => no auth context).
create or replace function pg_temp.act_as(sub uuid) returns void
language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(sub::text, ''), false);
$$;

---------------------------------------------------------------------------
-- Function hardening.
---------------------------------------------------------------------------
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.manage_room_lifecycle(bigint,text)',
    'public.check_room_accepts_new_assignments()',
    'public.clear_patient_room_id()'
  ] loop
    if not (select prosecdef from pg_proc where oid = fn::regprocedure) then
      raise exception '% must be SECURITY DEFINER', fn;
    end if;
    if not coalesce((select proconfig @> array['search_path=""'] from pg_proc where oid = fn::regprocedure), false) then
      raise exception '% must pin search_path to empty, got %', fn,
        (select proconfig from pg_proc where oid = fn::regprocedure);
    end if;
  end loop;
  if has_function_privilege('anon', 'public.manage_room_lifecycle(bigint,text)', 'execute') then
    raise exception 'anon must not execute manage_room_lifecycle';
  end if;
  if not has_function_privilege('authenticated', 'public.manage_room_lifecycle(bigint,text)', 'execute') then
    raise exception 'authenticated must execute manage_room_lifecycle';
  end if;
  if has_function_privilege('authenticated', 'public.check_room_accepts_new_assignments()', 'execute') then
    raise exception 'check_room_accepts_new_assignments must not be directly executable';
  end if;
end $$;

-- BEFORE trigger order on student_room_assignments is alphabetical; the new
-- check runs after the existing program-consistency check.
do $$
declare
  names text[];
begin
  select array_agg(tgname::text order by tgname) into names
  from pg_trigger
  where tgrelid = 'public.student_room_assignments'::regclass and not tgisinternal;
  if names is distinct from array['assignments_program_consistency', 'check_room_accepts_new_assignments'] then
    raise exception 'unexpected trigger set/order: %', names;
  end if;
end $$;

-- Helper: digest of every public table (order-independent), for "changed nothing".
create or replace function pg_temp.db_digest() returns text
language plpgsql as $$
declare
  rel record;
  part text;
  acc text := '';
begin
  for rel in
    select c.oid::regclass as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
    order by c.relname
  loop
    execute format('select coalesce(md5(string_agg(x::text, ''|'' order by x::text)), ''empty'') from %s x', rel.name)
      into part;
    acc := acc || rel.name::text || '=' || part || ';';
  end loop;
  return md5(acc);
end;
$$;

-- A table the migration does not know about (schema drift must fail closed).
create table public.future_room_links (
  id serial primary key,
  room_id bigint references public.rooms(id) on delete cascade
);

---------------------------------------------------------------------------
-- Fixture data.
---------------------------------------------------------------------------
insert into public.profiles (id, role) values
  ('00000000-0000-0000-0000-00000000a001', 'super_admin'),
  ('00000000-0000-0000-0000-00000000a002', 'school_admin'),
  ('00000000-0000-0000-0000-00000000a003', 'student'),
  ('00000000-0000-0000-0000-00000000a004', 'test_user');

insert into public.patients (id, name) values
  ('00000000-0000-0000-0000-00000000b101', 'unused room chart'),
  ('00000000-0000-0000-0000-00000000b102', 'continuation chart'),
  ('00000000-0000-0000-0000-00000000b104', 'history chart'),
  ('00000000-0000-0000-0000-00000000b105', 'active chart'),
  ('00000000-0000-0000-0000-00000000b107', 'shared authored chart'),
  ('00000000-0000-0000-0000-00000000b114', 'baseline row tagged with room'),
  ('00000000-0000-0000-0000-00000000b115', 'patient lab sourced from room order'),
  ('00000000-0000-0000-0000-00000000b116', 'drift chart'),
  ('00000000-0000-0000-0000-00000000b117', 'learner mar chart'),
  ('00000000-0000-0000-0000-00000000b118', 'assigned authored chart'),
  ('00000000-0000-0000-0000-00000000b119', 'authored chart linked to room');

insert into public.rooms (id, room_number, patient_id) values
  (101, 'unused', '00000000-0000-0000-0000-00000000b101'),
  (102, 'continued-from (patient moved on)', '00000000-0000-0000-0000-00000000b102'),
  (103, 'continuation target', null),
  (104, 'completed history', '00000000-0000-0000-0000-00000000b104'),
  (105, 'open assignment', '00000000-0000-0000-0000-00000000b105'),
  (106, 'practice room', null),
  (107, 'authored chart only', '00000000-0000-0000-0000-00000000b107'),
  (108, 'learner event from another room assignment', null),
  (109, 'chain head', null),
  (111, 'blueprint source', null),
  (112, 'fresh empty room', null),
  (114, 'baseline row with room id', '00000000-0000-0000-0000-00000000b114'),
  (115, 'order referenced by patient lab', '00000000-0000-0000-0000-00000000b115'),
  (116, 'unknown dependent table', '00000000-0000-0000-0000-00000000b116'),
  (117, 'learner mar without assignment', '00000000-0000-0000-0000-00000000b117'),
  (118, 'authored + assignment', '00000000-0000-0000-0000-00000000b118'),
  (119, 'authored, patient linked here', '00000000-0000-0000-0000-00000000b119');
insert into public.rooms (id, room_number, continues_from) values (110, 'chain tail', 109);
-- Room 113 reuses patient b107 (no continues_from link); the patient now points at 113.
insert into public.rooms (id, room_number, patient_id) values (113, 'sibling on same patient', '00000000-0000-0000-0000-00000000b107');

-- Patient b102 was moved to the continuation room 103 while room 102 still points at it.
update public.patients set room_id = 103 where id = '00000000-0000-0000-0000-00000000b102';

insert into public.student_room_assignments (id, student_id, room_id, status) values
  ('00000000-0000-0000-0000-00000000c104', '00000000-0000-0000-0000-00000000a003', 104, 'completed'),
  ('00000000-0000-0000-0000-00000000c105', '00000000-0000-0000-0000-00000000a003', 105, 'in_progress'),
  ('00000000-0000-0000-0000-00000000c110', '00000000-0000-0000-0000-00000000a003', 110, 'assigned'),
  ('00000000-0000-0000-0000-00000000c118', '00000000-0000-0000-0000-00000000a003', 118, 'bedside');

insert into public.walkthrough_sandbox_launches (slug, room_id) values ('practice-room-00', 106);
insert into public.case_blueprints (continues_from_room_id) values (111);

-- Learner activity.
insert into public.clinical_notes (patient_id, room_id, assignment_id, override_scope) values
  ('00000000-0000-0000-0000-00000000b104', 104, '00000000-0000-0000-0000-00000000c104', 'assignment');
insert into public.mar_history_revisions (scope_key, patient_id, room_id, assignment_id) values
  ('b104:104:c104', '00000000-0000-0000-0000-00000000b104', 104, '00000000-0000-0000-0000-00000000c104');
-- A learner event keyed to room 108 but tied to an assignment in room 105.
insert into public.learner_action_events (assignment_id, room_id) values
  ('00000000-0000-0000-0000-00000000c105', 108);

-- Room 107: every kind of room-scoped authored row.
insert into public.medical_orders (id, patient_id, room_id, override_scope) values
  ('00000000-0000-0000-0000-0000000d1070', '00000000-0000-0000-0000-00000000b107', 107, 'room');
insert into public.lab_results (patient_id, room_id, override_scope, source_order_id) values
  ('00000000-0000-0000-0000-00000000b107', 107, 'room', '00000000-0000-0000-0000-0000000d1070');
insert into public.clinical_notes (patient_id, room_id, override_scope) values
  ('00000000-0000-0000-0000-00000000b107', 107, 'room');
insert into public.vital_signs (patient_id, room_id, override_scope) values
  ('00000000-0000-0000-0000-00000000b107', 107, 'room');
insert into public.imaging_studies (id, patient_id, room_id, override_scope) values
  ('00000000-0000-0000-0000-0000000e1070', '00000000-0000-0000-0000-00000000b107', 107, 'room');
insert into public.imaging_study_versions (study_id) values ('00000000-0000-0000-0000-0000000e1070');
insert into public.manual_mar_packets (id, patient_id, room_id, case_version) values
  ('00000000-0000-0000-0000-0000000f1070', '00000000-0000-0000-0000-00000000b107', 107, 'v1');
insert into public.manual_mar_packet_audit (packet_id, patient_id, room_id) values
  ('00000000-0000-0000-0000-0000000f1070', '00000000-0000-0000-0000-00000000b107', 107);
insert into public.mar_authored_case_versions (room_id, patient_id, case_version, source_packet_id) values
  (107, '00000000-0000-0000-0000-00000000b107', 'v1', '00000000-0000-0000-0000-0000000f1070');
insert into public.mar_administration_events (patient_id, room_id, order_id, source) values
  ('00000000-0000-0000-0000-00000000b107', 107, '00000000-0000-0000-0000-0000000d1070', 'authored_scenario');
insert into public.mar_history_revisions (scope_key, patient_id, room_id) values
  ('b107:107:baseline', '00000000-0000-0000-0000-00000000b107', 107);
insert into public.mar_save_operations (patient_id, room_id) values
  ('00000000-0000-0000-0000-00000000b107', 107);
-- Patient-level chart for b107 (room_id null) and the sibling room's own rows.
insert into public.medical_orders (id, patient_id, override_scope) values
  ('00000000-0000-0000-0000-0000000d1071', '00000000-0000-0000-0000-00000000b107', 'baseline');
insert into public.lab_results (patient_id, override_scope, source_order_id) values
  ('00000000-0000-0000-0000-00000000b107', 'baseline', '00000000-0000-0000-0000-0000000d1071');
insert into public.clinical_notes (patient_id, override_scope) values ('00000000-0000-0000-0000-00000000b107', 'baseline');
insert into public.vital_signs (patient_id, override_scope) values ('00000000-0000-0000-0000-00000000b107', 'baseline');
insert into public.imaging_studies (patient_id, override_scope) values ('00000000-0000-0000-0000-00000000b107', 'baseline');
insert into public.clinical_notes (patient_id, room_id, override_scope) values ('00000000-0000-0000-0000-00000000b107', 113, 'room');
insert into public.manual_mar_packets (patient_id, room_id, case_version) values ('00000000-0000-0000-0000-00000000b107', 113, 'v1');

-- Room 114: a 'baseline' row carrying a room_id is not cleanly room-scoped.
insert into public.vital_signs (patient_id, room_id, override_scope) values
  ('00000000-0000-0000-0000-00000000b114', 114, 'baseline');
-- Room 115: a patient-level lab sourced from the room's order.
insert into public.medical_orders (id, patient_id, room_id, override_scope) values
  ('00000000-0000-0000-0000-0000000d1150', '00000000-0000-0000-0000-00000000b115', 115, 'room');
insert into public.lab_results (patient_id, override_scope, source_order_id) values
  ('00000000-0000-0000-0000-00000000b115', 'baseline', '00000000-0000-0000-0000-0000000d1150');
-- Room 116: room-scoped note plus a row in a table the migration does not know.
insert into public.clinical_notes (patient_id, room_id, override_scope) values ('00000000-0000-0000-0000-00000000b116', 116, 'room');
insert into public.future_room_links (room_id) values (116);
-- Room 117: room-scoped packet plus a learner-source MAR event with no assignment.
insert into public.manual_mar_packets (patient_id, room_id, case_version) values ('00000000-0000-0000-0000-00000000b117', 117, 'v1');
insert into public.mar_administration_events (patient_id, room_id, source) values ('00000000-0000-0000-0000-00000000b117', 117, 'learner');
-- Room 118: authored rows plus an assignment (learner activity wins).
insert into public.clinical_notes (patient_id, room_id, override_scope) values ('00000000-0000-0000-0000-00000000b118', 118, 'room');
-- Room 119: authored rows; the patient still points at this room.
insert into public.clinical_notes (patient_id, room_id, override_scope) values ('00000000-0000-0000-0000-00000000b119', 119, 'room');
insert into public.manual_mar_packets (patient_id, room_id, case_version) values ('00000000-0000-0000-0000-00000000b119', 119, 'v1');
insert into public.clinical_notes (patient_id, override_scope) values ('00000000-0000-0000-0000-00000000b119', 'baseline');

create temp table baseline as select pg_temp.db_digest() as digest;

---------------------------------------------------------------------------
-- Authorization: only super_admin may call the RPC.
---------------------------------------------------------------------------
set role authenticated;

do $$
declare
  actor uuid;
  act text;
  code text;
begin
  foreach actor in array array[
    '00000000-0000-0000-0000-00000000a002'::uuid,
    '00000000-0000-0000-0000-00000000a003'::uuid,
    '00000000-0000-0000-0000-00000000a004'::uuid,
    null
  ] loop
    perform pg_temp.act_as(actor);
    foreach act in array array['delete', 'archive', 'restore'] loop
      code := pg_temp.sqlstate_of(format('select public.manage_room_lifecycle(101, %L)', act));
      if code <> '42501' then
        raise exception 'non super_admin % % must get 42501, got %', actor, act, code;
      end if;
    end loop;
  end loop;
end $$;

reset role;
do $$
begin
  if (select count(*) from public.rooms where id = 101) <> 1 then
    raise exception 'unauthorized delete changed the room';
  end if;
end $$;
set role anon;
do $$
begin
  if pg_temp.sqlstate_of('select public.manage_room_lifecycle(101, ''delete'')') <> '42501' then
    raise exception 'anon must not be able to execute the RPC';
  end if;
end $$;
reset role;

---------------------------------------------------------------------------
-- Super admin flows.
---------------------------------------------------------------------------
set role authenticated;
do $$ begin perform pg_temp.act_as('00000000-0000-0000-0000-00000000a001'); end $$;

do $$
declare
  result text;
begin
  if pg_temp.sqlstate_of('select public.manage_room_lifecycle(101, ''purge'')') <> '22023' then
    raise exception 'invalid action must raise 22023';
  end if;
  if pg_temp.sqlstate_of('select public.manage_room_lifecycle(101, null)') <> '22023' then
    raise exception 'null action must raise 22023';
  end if;
  result := public.manage_room_lifecycle(999, 'delete');
  if result <> 'not_found' then raise exception 'missing room: expected not_found, got %', result; end if;
end $$;

-- Delete refusals.
do $$
declare
  result text;
  check_room bigint;
  expected text;
begin
  for check_room, expected in values
    (104, 'has_history'),            -- completed assignment + learner note + learner MAR
    (105, 'has_history'),            -- in_progress assignment
    (110, 'has_history'),            -- assigned assignment
    (118, 'has_history'),            -- bedside assignment, otherwise authored-only
    (108, 'has_history'),            -- learner event tied to another room's assignment
    (106, 'protected_practice_room'),
    (109, 'has_dependents'),         -- another room continues from it
    (111, 'has_dependents'),         -- a case blueprint continues from it
    (114, 'has_dependents'),         -- 'baseline' chart row carrying this room_id
    (115, 'has_dependents'),         -- patient-level lab sourced from this room's order
    (116, 'has_dependents'),         -- unknown table still references the room (rolled back)
    (117, 'has_dependents')          -- learner-source MAR event without assignment (rolled back)
  loop
    result := public.manage_room_lifecycle(check_room, 'delete');
    if result <> expected then
      raise exception 'delete %: expected %, got %', check_room, expected, result;
    end if;
  end loop;
end $$;

reset role;
do $$
begin
  if pg_temp.db_digest() <> (select digest from baseline) then
    raise exception 'a refused delete changed data';
  end if;
end $$;

---------------------------------------------------------------------------
-- Archive is allowed with open assignments and does not touch them.
---------------------------------------------------------------------------
create temp table assignments_before as
select id, to_jsonb(a) as row from public.student_room_assignments a;
grant select on assignments_before to authenticated;

set role authenticated;
do $$ begin perform pg_temp.act_as('00000000-0000-0000-0000-00000000a001'); end $$;
do $$
declare
  result text;
  check_room bigint;
  version_before integer;
begin
  foreach check_room in array array[105, 110, 118, 104] loop
    select record_version into version_before from public.rooms where id = check_room;
    result := public.manage_room_lifecycle(check_room, 'archive');
    if result <> 'archived' then raise exception 'archive %: expected archived, got %', check_room, result; end if;
    if (select is_active from public.rooms where id = check_room) is distinct from false then
      raise exception 'room % must be inactive', check_room;
    end if;
    if (select record_version from public.rooms where id = check_room) <> version_before + 1 then
      raise exception 'archive must go through the normal rooms update triggers';
    end if;
  end loop;

  if exists (
    select 1 from assignments_before b
    full join public.student_room_assignments a on a.id = b.id
    where b.row is distinct from to_jsonb(a)
  ) then
    raise exception 'archive must not change any assignment';
  end if;

  result := public.manage_room_lifecycle(106, 'archive');
  if result <> 'protected_practice_room' then raise exception 'archive 106: expected protected_practice_room, got %', result; end if;

  -- Delete stays refused after archive.
  result := public.manage_room_lifecycle(105, 'delete');
  if result <> 'has_history' then raise exception 'delete archived 105: expected has_history, got %', result; end if;
end $$;

-- Archived rooms reject new assignments (as the authenticated role, despite the
-- REVOKE on the trigger function).
do $$
declare
  code text;
begin
  code := pg_temp.sqlstate_of($q$
    insert into public.student_room_assignments (student_id, room_id, status)
    values ('00000000-0000-0000-0000-00000000a003', 105, 'assigned')$q$);
  if code <> '23514' then raise exception 'insert into archived room: expected 23514, got %', code; end if;

  code := pg_temp.sqlstate_of($q$
    insert into public.student_room_assignments (student_id, room_id, status)
    values ('00000000-0000-0000-0000-00000000a003', 104, 'assigned')$q$);
  if code <> '23514' then raise exception 'insert into archived room 104: expected 23514, got %', code; end if;

  code := pg_temp.sqlstate_of($q$
    update public.student_room_assignments set room_id = 105
    where id = '00000000-0000-0000-0000-00000000c118'$q$);
  if code <> '23514' then raise exception 'move assignment into archived room: expected 23514, got %', code; end if;
end $$;

-- The learner keeps working: the open attempt progresses, and the completed
-- attempt (room 104) still opens with its chart.
do $$ begin perform pg_temp.act_as('00000000-0000-0000-0000-00000000a003'); end $$;
do $$
declare
  code text;
begin
  code := pg_temp.sqlstate_of($q$
    update public.student_room_assignments set status = 'bedside'
    where id = '00000000-0000-0000-0000-00000000c105'$q$);
  if code <> '00000' then raise exception 'open assignment in archived room must stay updatable, got %', code; end if;
  if (select status from public.student_room_assignments where id = '00000000-0000-0000-0000-00000000c105') <> 'bedside' then
    raise exception 'learner status update did not apply';
  end if;

  if (select count(*) from public.rooms where id = 104) <> 1 then
    raise exception 'learner must still see archived room 104 (completed attempt)';
  end if;
  if (select status from public.student_room_assignments where id = '00000000-0000-0000-0000-00000000c104') is distinct from 'completed' then
    raise exception 'learner must still see the completed assignment';
  end if;
  if (select count(*) from public.clinical_notes where assignment_id = '00000000-0000-0000-0000-00000000c104') <> 1
     or (select count(*) from public.mar_history_revisions where assignment_id = '00000000-0000-0000-0000-00000000c104') <> 1 then
    raise exception 'completed attempt history must be kept';
  end if;
  if (select count(*) from public.rooms where id = 112) <> 0 then
    raise exception 'learner must not see unassigned rooms';
  end if;
end $$;

---------------------------------------------------------------------------
-- Deletes that succeed.
---------------------------------------------------------------------------
reset role;
create temp table b107_before as
select
  (select to_jsonb(p) from public.patients p where id = '00000000-0000-0000-0000-00000000b107') as patient,
  (select to_jsonb(p) from public.patients p where id = '00000000-0000-0000-0000-00000000b119') as patient_119,
  (select jsonb_agg(to_jsonb(x) order by x.id) from public.clinical_notes x where room_id is null or room_id = 113) as notes,
  (select jsonb_agg(to_jsonb(x) order by x.id) from public.lab_results x where room_id is null) as labs,
  (select jsonb_agg(to_jsonb(x) order by x.id) from public.medical_orders x where room_id is null) as orders,
  (select jsonb_agg(to_jsonb(x) order by x.id) from public.vital_signs x where room_id is null) as vitals,
  (select jsonb_agg(to_jsonb(x) order by x.id) from public.imaging_studies x where room_id is null) as imaging,
  (select jsonb_agg(to_jsonb(x) order by x.id) from public.manual_mar_packets x where room_id = 113) as packets_113;
grant select on b107_before to authenticated;

set role authenticated;
do $$ begin perform pg_temp.act_as('00000000-0000-0000-0000-00000000a001'); end $$;
do $$
declare
  result text;
begin
  -- Authored-only room on a patient shared with room 113.
  result := public.manage_room_lifecycle(107, 'delete');
  if result <> 'deleted' then raise exception 'delete 107: expected deleted, got %', result; end if;
  if exists (select 1 from public.rooms where id = 107) then raise exception 'room 107 still exists'; end if;
  if (select count(*) from public.clinical_notes where room_id = 107)
     + (select count(*) from public.lab_results where room_id = 107)
     + (select count(*) from public.medical_orders where room_id = 107)
     + (select count(*) from public.vital_signs where room_id = 107)
     + (select count(*) from public.imaging_studies where room_id = 107)
     + (select count(*) from public.imaging_study_versions where study_id = '00000000-0000-0000-0000-0000000e1070')
     + (select count(*) from public.manual_mar_packets where room_id = 107)
     + (select count(*) from public.manual_mar_packet_audit where room_id = 107)
     + (select count(*) from public.mar_authored_case_versions where room_id = 107)
     + (select count(*) from public.mar_administration_events where room_id = 107)
     + (select count(*) from public.mar_history_revisions where room_id = 107)
     + (select count(*) from public.mar_save_operations where room_id = 107) <> 0 then
    raise exception 'room-scoped authored rows for 107 must be removed';
  end if;
  if (select row(patient, notes, labs, orders, vitals, imaging, packets_113) from b107_before) is distinct from (
    select row(
      (select to_jsonb(p) from public.patients p where id = '00000000-0000-0000-0000-00000000b107'),
      (select jsonb_agg(to_jsonb(x) order by x.id) from public.clinical_notes x where room_id is null or room_id = 113),
      (select jsonb_agg(to_jsonb(x) order by x.id) from public.lab_results x where room_id is null),
      (select jsonb_agg(to_jsonb(x) order by x.id) from public.medical_orders x where room_id is null),
      (select jsonb_agg(to_jsonb(x) order by x.id) from public.vital_signs x where room_id is null),
      (select jsonb_agg(to_jsonb(x) order by x.id) from public.imaging_studies x where room_id is null),
      (select jsonb_agg(to_jsonb(x) order by x.id) from public.manual_mar_packets x where room_id = 113)))
  then
    raise exception 'patient b107, patient-level chart rows and sibling room 113 rows must be unchanged';
  end if;

  -- Authored-only room the patient still points at: only the link is cleared.
  result := public.manage_room_lifecycle(119, 'delete');
  if result <> 'deleted' then raise exception 'delete 119: expected deleted, got %', result; end if;
  if (select count(*) from public.clinical_notes where room_id = 119) + (select count(*) from public.manual_mar_packets where room_id = 119) <> 0 then
    raise exception 'room-scoped rows for 119 must be removed';
  end if;
  if (select count(*) from public.clinical_notes where patient_id = '00000000-0000-0000-0000-00000000b119' and room_id is null) <> 1 then
    raise exception 'patient-level note for b119 must be kept';
  end if;
  if (select (to_jsonb(p) - 'room_id' - 'updated_at') from public.patients p where id = '00000000-0000-0000-0000-00000000b119')
     is distinct from (select patient_119 - 'room_id' - 'updated_at' from b107_before)
     or (select room_id from public.patients where id = '00000000-0000-0000-0000-00000000b119') is not null then
    raise exception 'patient b119 must be kept with only room_id cleared';
  end if;

  -- Unused room keeps the patient chart.
  result := public.manage_room_lifecycle(101, 'delete');
  if result <> 'deleted' then raise exception 'delete 101: expected deleted, got %', result; end if;
  if not exists (select 1 from public.patients where id = '00000000-0000-0000-0000-00000000b101' and room_id is null) then
    raise exception 'patient chart b101 must be kept with room_id cleared';
  end if;

  -- The patient had moved on to room 103; deleting the old room must not unlink it.
  result := public.manage_room_lifecycle(102, 'delete');
  if result <> 'deleted' then raise exception 'delete 102: expected deleted, got %', result; end if;
  if (select room_id from public.patients where id = '00000000-0000-0000-0000-00000000b102') is distinct from 103 then
    raise exception 'patient b102 must stay linked to room 103';
  end if;

  result := public.manage_room_lifecycle(112, 'delete');
  if result <> 'deleted' then raise exception 'fresh empty room: expected deleted, got %', result; end if;

  if (select count(*) from public.patients) <> 11 then
    raise exception 'no patient row may be deleted';
  end if;
end $$;

---------------------------------------------------------------------------
-- Restore.
---------------------------------------------------------------------------
reset role;
update public.rooms set is_active = null where id = 109;
set role authenticated;
do $$ begin perform pg_temp.act_as('00000000-0000-0000-0000-00000000a001'); end $$;

do $$
declare
  result text;
begin
  if pg_temp.sqlstate_of($q$
    insert into public.student_room_assignments (student_id, room_id, status)
    values ('00000000-0000-0000-0000-00000000a003', 109, 'assigned')$q$) <> '00000' then
    raise exception 'is_active null must be treated as active';
  end if;

  result := public.manage_room_lifecycle(104, 'restore');
  if result <> 'restored' then raise exception 'restore 104: expected restored, got %', result; end if;
  if (select is_active from public.rooms where id = 104) is distinct from true then
    raise exception 'room 104 must be active again';
  end if;
  if pg_temp.sqlstate_of($q$
    insert into public.student_room_assignments (student_id, room_id, status)
    values ('00000000-0000-0000-0000-00000000a003', 104, 'assigned')$q$) <> '00000' then
    raise exception 'restored room must accept new assignments';
  end if;
end $$;

reset role;
select 'room lifecycle integration: ok' as result;
