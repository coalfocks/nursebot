-- Regression for 20261208223000_manage_room_lifecycle.sql.
-- Run against a scratch database (never prod / never the shared project):
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/fixtures/room-lifecycle-schema.sql
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/20261208223000_manage_room_lifecycle.sql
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
  ('00000000-0000-0000-0000-00000000b107', 'authored-only chart');

insert into public.rooms (id, room_number, patient_id) values
  (101, 'unused', '00000000-0000-0000-0000-00000000b101'),
  (102, 'continued-from (patient moved on)', '00000000-0000-0000-0000-00000000b102'),
  (103, 'continuation target', null),
  (104, 'completed history', '00000000-0000-0000-0000-00000000b104'),
  (105, 'active assignment', '00000000-0000-0000-0000-00000000b105'),
  (106, 'practice room', null),
  (107, 'authored chart only', '00000000-0000-0000-0000-00000000b107'),
  (108, 'cascade-only history', null),
  (109, 'chain head', null),
  (111, 'blueprint source', null),
  (112, 'fresh empty room', null);
insert into public.rooms (id, room_number, continues_from) values (110, 'chain tail', 109);

-- Patient b102 was moved to the continuation room 103 while room 102 still points at it.
update public.patients set room_id = 103 where id = '00000000-0000-0000-0000-00000000b102';

insert into public.student_room_assignments (id, student_id, room_id, status) values
  ('00000000-0000-0000-0000-00000000c104', '00000000-0000-0000-0000-00000000a003', 104, 'completed'),
  ('00000000-0000-0000-0000-00000000c105', '00000000-0000-0000-0000-00000000a003', 105, 'in_progress'),
  ('00000000-0000-0000-0000-00000000c110', '00000000-0000-0000-0000-00000000a003', 110, 'assigned');
insert into public.clinical_notes (patient_id, room_id, assignment_id) values
  ('00000000-0000-0000-0000-00000000b104', 104, '00000000-0000-0000-0000-00000000c104'),
  ('00000000-0000-0000-0000-00000000b107', 107, null);
insert into public.walkthrough_sandbox_launches (slug, room_id) values ('practice-room-00', 106);
insert into public.learner_action_events (room_id) values (108);
insert into public.mar_history_revisions (room_id) values (104);
insert into public.case_blueprints (continues_from_room_id) values (111);

-- Snapshot of everything delete/archive must never touch on a refusal.
create temp table baseline as
select
  (select count(*) from public.student_room_assignments) as assignments,
  (select count(*) from public.clinical_notes) as notes,
  (select count(*) from public.learner_action_events) as events,
  (select count(*) from public.mar_history_revisions) as mar_rows,
  (select count(*) from public.case_blueprints where continues_from_room_id is not null) as blueprint_links,
  (select jsonb_object_agg(id, room_id) from public.patients) as patient_links,
  (select jsonb_object_agg(id, jsonb_build_array(patient_id, continues_from, is_active)) from public.rooms) as room_state;
grant select on baseline to authenticated;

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
  if (select count(*) from public.rooms where id = 101) <> 1 then
    raise exception 'unauthorized delete changed the room';
  end if;
end $$;

reset role;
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

-- Refusals change nothing.
do $$
declare
  result text;
  check_room bigint;
  expected text;
begin
  for check_room, expected in values
    (104, 'has_history'),          -- completed assignment + notes + MAR history
    (105, 'has_history'),          -- active assignment
    (106, 'protected_practice_room'),
    (107, 'has_history'),          -- authored chart content only (current, conservative semantics)
    (108, 'has_history'),          -- CASCADE-only learner events are still history
    (109, 'has_history'),          -- another room continues from it
    (111, 'has_history')           -- a case blueprint continues from it
  loop
    result := public.manage_room_lifecycle(check_room, 'delete');
    if result <> expected then
      raise exception 'delete %: expected %, got %', check_room, expected, result;
    end if;
  end loop;

  result := public.manage_room_lifecycle(105, 'archive');
  if result <> 'active_assignments' then raise exception 'archive 105: expected active_assignments, got %', result; end if;
  result := public.manage_room_lifecycle(106, 'archive');
  if result <> 'protected_practice_room' then raise exception 'archive 106: expected protected_practice_room, got %', result; end if;
  result := public.manage_room_lifecycle(110, 'archive');
  if result <> 'active_assignments' then raise exception 'archive 110: expected active_assignments, got %', result; end if;

  if (select row(assignments, notes, events, mar_rows, blueprint_links, patient_links, room_state) from baseline)
     is distinct from (
       select row(
         (select count(*) from public.student_room_assignments),
         (select count(*) from public.clinical_notes),
         (select count(*) from public.learner_action_events),
         (select count(*) from public.mar_history_revisions),
         (select count(*) from public.case_blueprints where continues_from_room_id is not null),
         (select jsonb_object_agg(id, room_id) from public.patients),
         (select jsonb_object_agg(id, jsonb_build_array(patient_id, continues_from, is_active)) from public.rooms)))
  then
    raise exception 'a refused delete/archive changed data';
  end if;
end $$;

-- Atomic delete of unused rooms keeps the patient chart.
do $$
declare
  result text;
begin
  result := public.manage_room_lifecycle(101, 'delete');
  if result <> 'deleted' then raise exception 'delete 101: expected deleted, got %', result; end if;
  if exists (select 1 from public.rooms where id = 101) then raise exception 'room 101 still exists'; end if;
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
end $$;

-- Archive with only completed assignments; existing rows remain and stay updatable.
do $$
declare
  result text;
  version_before integer;
begin
  select record_version into version_before from public.rooms where id = 104;
  result := public.manage_room_lifecycle(104, 'archive');
  if result <> 'archived' then raise exception 'archive 104: expected archived, got %', result; end if;
  if (select is_active from public.rooms where id = 104) is distinct from false then
    raise exception 'room 104 must be inactive';
  end if;
  if (select record_version from public.rooms where id = 104) <> version_before + 1 then
    raise exception 'archive must go through the normal rooms update triggers';
  end if;
  if (select count(*) from public.student_room_assignments where room_id = 104) <> 1
     or (select count(*) from public.clinical_notes where room_id = 104) <> 1
     or (select count(*) from public.mar_history_revisions where room_id = 104) <> 1
     or (select room_id from public.patients where id = '00000000-0000-0000-0000-00000000b104') is distinct from 104 then
    raise exception 'archive must keep assignments, chart content, MAR history and the patient link';
  end if;
end $$;

-- Archived rooms reject new assignments (as the authenticated role, despite the
-- REVOKE on the trigger function) but existing rows keep working.
do $$
declare
  code text;
begin
  code := pg_temp.sqlstate_of($q$
    insert into public.student_room_assignments (student_id, room_id, status)
    values ('00000000-0000-0000-0000-00000000a003', 104, 'assigned')$q$);
  if code <> '23514' then raise exception 'insert into archived room: expected 23514, got %', code; end if;

  code := pg_temp.sqlstate_of($q$
    update public.student_room_assignments set room_id = 104
    where id = '00000000-0000-0000-0000-00000000c110'$q$);
  if code <> '23514' then raise exception 'move assignment into archived room: expected 23514, got %', code; end if;

  code := pg_temp.sqlstate_of($q$
    update public.student_room_assignments set status = 'completed'
    where id = '00000000-0000-0000-0000-00000000c104'$q$);
  if code <> '00000' then raise exception 'existing archived-room assignment must stay updatable, got %', code; end if;

  -- Active rooms (including is_active null) accept new assignments.
  code := pg_temp.sqlstate_of($q$
    insert into public.student_room_assignments (student_id, room_id, status)
    values ('00000000-0000-0000-0000-00000000a003', 105, 'assigned')$q$);
  if code <> '00000' then raise exception 'insert into active room must succeed, got %', code; end if;
end $$;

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
