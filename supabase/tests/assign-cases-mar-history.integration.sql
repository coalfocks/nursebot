-- Assign Cases frozen MAR history suite. DISPOSABLE scratch Postgres ONLY.
-- Load the assignment fixtures, the Super Admin publish guard and 20261216193500 before this suite.
-- Replays, as synthetic JWT callers, the exact statements the Assign Cases form issues:
--   OLD (f67dbbd): one unversioned insert per learner x room -> the learner's MAR reader is 'unavailable' (repro);
--   NEW (this change): per room, read-only lookup (get_mar_published_case_version, then get_manual_mar_packet under
--   the stable room key room-<id>-mar-v1) and then create_assignment_with_mar_materialization (published version) or
--   an insert pinned to the room key (manual packet / packet unreadable for this admin) or the unchanged insert.
-- Five prepared MAR histories (synthetic): 211 automatic (school A), 212 manual packet + Super Admin publish (school A),
-- 204 (room id 2) shared manual + publish, 205 (id 3) shared manual packet ONLY, 206 (id 4) shared automatic ONLY;
-- plus 207 (id 5) shared without MAR. Learners: A = b..06 (school A), B = b..07 (school B).
\set ON_ERROR_STOP on
\set QUIET on

create schema if not exists ach;
create table if not exists ach.results (n serial, phase text, name text, ok boolean, got text);
create table if not exists ach.kv (k text primary key, v text);

create or replace function ach.claims(p_actor text) returns text language sql as $$
  select json_build_object('sub', p_actor::uuid, 'role', 'authenticated')::text $$;

-- Runs p_sql as the actor and COMMITS it (an error rolls back only that statement).
-- Returns 'ok:<first column of the first row, or row count>' or 'err:<sqlstate>:<message>'.
create or replace function ach.run(p_actor text, p_sql text) returns text language plpgsql as $$
declare n bigint; v text; st text; m text;
begin
  perform set_config('request.jwt.claims', ach.claims(p_actor), true);
  begin
    set local role authenticated;
    if p_sql ~* '^\s*(select|with)' then execute p_sql into v; else execute p_sql; get diagnostics n = row_count; v := n::text; end if;
    reset role;
  exception when others then
    get stacked diagnostics st = returned_sqlstate, m = message_text;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    return 'err:' || st || ':' || left(m, 110);
  end;
  perform set_config('request.jwt.claims', '', true);
  return 'ok:' || coalesce(v, '<null>');
end; $$;

create or replace function ach.expect(p_phase text, p_name text, p_got text, p_like text) returns void language sql as $$
  insert into ach.results(phase, name, ok, got) values (p_phase, p_name, coalesce(p_got like p_like, false), coalesce(p_got, '<null>')) $$;

create or replace function ach.uid(p text) returns uuid language sql immutable as $$ select md5('ach:' || p)::uuid $$;

-- Digest of everything that existed before the suite (rows are selected by the ids captured at start).
create or replace function ach.digest() returns text language sql as $$
  select md5(concat_ws('#',
    (select string_agg(to_jsonb(t)::text, '|' order by t.id) from public.student_room_assignments t where t.id::text in (select v from ach.kv where k like 'pre-asg:%')),
    (select string_agg(to_jsonb(t)::text, '|' order by t.id) from public.manual_mar_assignment_snapshots t where t.assignment_id::text in (select v from ach.kv where k like 'pre-asg:%')),
    (select string_agg(to_jsonb(t)::text, '|' order by t.assignment_id) from public.mar_assignment_baseline_versions t where t.assignment_id::text in (select v from ach.kv where k like 'pre-asg:%')),
    (select string_agg(to_jsonb(t)::text, '|' order by t.id) from public.mar_administration_events t where t.assignment_id::text in (select v from ach.kv where k like 'pre-asg:%')),
    (select string_agg(to_jsonb(t)::text, '|' order by t.id) from public.case_feedback t),
    (select string_agg(to_jsonb(t)::text, '|' order by t.room_id, t.case_version) from public.mar_authored_case_versions t where t.room_id in (2, 211, 212)),
    (select string_agg(to_jsonb(t)::text, '|' order by t.id) from public.manual_mar_packets t where t.room_id in (2, 212))
  )) $$;

-- The client's resolveRoomMarPlan, as the actor. Returns 'automatic:<v>' | 'manual:<v>' | 'none:' | 'lookup-failed:<err>'.
create or replace function ach.plan(p_actor text, p_room integer) returns text language plpgsql as $$
declare r text; v text; patient uuid;
begin
  r := ach.run(p_actor, format('select public.get_mar_published_case_version(%s)->>''caseVersion''', p_room));
  if r like 'err:%' then return 'lookup-failed:' || r; end if;
  v := nullif(substr(r, 4), '<null>');
  if v is not null then return 'automatic:' || v; end if;
  select patient_id into patient from public.rooms where id = p_room;
  if patient is null then return 'none:'; end if;
  r := ach.run(p_actor, format('select public.get_manual_mar_packet(%L::uuid, %s, null, %L)->>''caseVersion''', patient, p_room, 'room-' || p_room || '-mar-v1'));
  if r like 'err:%MANUAL_MAR_SCHOOL_SCOPE_MISMATCH%' then return 'manual:room-' || p_room || '-mar-v1'; end if;
  if r like 'err:%' then return 'lookup-failed:' || r; end if;
  v := nullif(substr(r, 4), '<null>');
  if v = 'room-' || p_room || '-mar-v1' then return 'manual:' || v; end if;
  return 'none:';
end; $$;

-- The client's confirmAssignmentCreate for ONE planned row (new path) or the old unversioned insert (p_plan = 'old').
create or replace function ach.create(p_actor text, p_key text, p_student uuid, p_room integer, p_school uuid, p_plan text) returns text language plpgsql as $$
declare src text := split_part(p_plan, ':', 1); ver text := substr(p_plan, length(split_part(p_plan, ':', 1)) + 2);
  aid uuid := ach.uid('asg:' || p_key); req uuid := ach.uid('req:' || p_key);
  ws timestamptz := '2031-03-03 09:00+00'; we timestamptz := '2031-03-03 15:00+00'; eff timestamptz := '2031-03-03 09:20+00';
begin
  if src = 'automatic' then
    return ach.run(p_actor, format('select public.create_assignment_with_mar_materialization(%L, %L, %L, %s, %L, %L, %L, %L, %L)->>''assignmentId''',
      req, aid, p_student, p_room, p_school, ver, eff, ws, we));
  elsif src = 'manual' then
    return ach.run(p_actor, format('insert into public.student_room_assignments(id, student_id, room_id, assigned_by, status, effective_date, window_start, window_end, school_id, case_key_version) values (%L, %L, %s, %L, ''assigned'', %L, %L, %L, %L, %L)',
      aid, p_student, p_room, p_actor, eff, ws, we, p_school, ver));
  elsif src in ('none', 'old') then
    return ach.run(p_actor, format('insert into public.student_room_assignments(id, student_id, room_id, assigned_by, status, effective_date, window_start, window_end, school_id) values (%L, %L, %s, %L, ''assigned'', %L, %L, %L, %L)',
      aid, p_student, p_room, p_actor, eff, ws, we, p_school));
  end if;
  return 'err:plan:' || p_plan;
end; $$;

create or replace function ach.reader(p_learner uuid, p_key text) returns text language sql as $$
  select ach.run(p_learner::text, format('select (r->>''reader'') || '':'' || coalesce(r->>''eventCount'', ''-'') from public.get_mar_assignment_reader(%L) r', ach.uid('asg:' || p_key))) $$;

-- ---------------------------------------------------------------- setup (Super Admin, real RPCs, committed)
\set sa '''b9100000-0000-4000-8000-000000000001'''
insert into ach.kv select 'pre-asg:' || id, id::text from public.student_room_assignments on conflict do nothing;
select ach.expect('setup', 'manual packet ONLY on shared 205 (room 3)', ach.run(:sa, format(
  'select public.save_manual_mar_packet(%L, %L::uuid, 3, ''room-3-mar-v1'', 0, %L::jsonb)::text', ach.uid('pkt3'), (select patient_id from public.rooms where id = 3),
  '[{"medicationName":"Synthetic heparin","occurrenceKey":"manual:ach-205-1","category":"scheduled","status":"Given","relativeOffsetHours":1},{"medicationName":"Synthetic heparin","occurrenceKey":"manual:ach-205-2","category":"scheduled","status":"Given","relativeOffsetHours":9}]')), 'ok:%');
select ach.expect('setup', 'saved automatic history on shared 206 (room 4)', ach.run(:sa, format(
  'select public.save_mar_history_atomic(%L, %L::uuid, 4, null, ''room-4-mar-v1'', 0, %L::jsonb)::text', ach.uid('hist4'), (select patient_id from public.rooms where id = 4),
  '[{"occurrenceKey":"manual:ach-206-1","relativeOffsetHours":2,"medicationName":"Synthetic ceftriaxone","category":"scheduled","status":"Given","source":"authored_scenario"}]')), 'ok:%');
select ach.expect('setup', 'publish automatic version on 206 (Super Admin)', ach.run(:sa, 'select public.publish_mar_case_version(4, null)->>''caseVersion'''), 'ok:room-4-mar-v%');
select ach.expect('setup', '205 has no published version', (select count(*)::text from public.mar_authored_case_versions where room_id = 3), '0');
select ach.expect('setup', '207 (room 5) has no MAR', (select (count(*) filter (where room_id = 5))::text from public.manual_mar_packets) || '/' || (select count(*) from public.mar_authored_case_versions where room_id = 5), '0/0');
insert into ach.kv values ('d0', ach.digest()) on conflict (k) do update set v = excluded.v;

\set adminA '''b9100000-0000-4000-8000-000000000003'''
\set adminB '''b9100000-0000-4000-8000-000000000004'''
\set learnerA '''b9100000-0000-4000-8000-000000000006'''
\set learnerB '''b9100000-0000-4000-8000-000000000007'''
\set schoolA '''a0000000-0000-4000-8000-00000000000a'''
\set schoolB '''a0000000-0000-4000-8000-00000000000b'''

-- ---------------------------------------------------------------- OLD form path (repro): unversioned inserts
select ach.expect('old-form', 'admin A unversioned insert, room ' || r, ach.create(:adminA, 'old-A-' || r, :learnerA::uuid, r, :schoolA::uuid, 'old'), 'ok:1')
  from unnest(array[211, 212, 2, 3, 4, 5]) r;
select ach.expect('old-form', 'REPRO learner MAR history unavailable, room ' || r, ach.reader(:learnerA::uuid, 'old-A-' || r), 'ok:unavailable:%')
  from unnest(array[211, 212, 2, 3, 4]) r;
select ach.expect('old-form', 'REPRO no frozen snapshot of any kind (5 MAR rooms)',
  (select count(*)::text from public.student_room_assignments a where a.id in (select ach.uid('asg:old-A-' || r) from unnest(array[211, 212, 2, 3, 4]) r)
     and (exists (select 1 from public.manual_mar_assignment_snapshots s where s.assignment_id = a.id) or exists (select 1 from public.mar_assignment_baseline_versions b where b.assignment_id = a.id))), '0');

-- ---------------------------------------------------------------- NEW path: plans per actor
select ach.expect('plan', 'admin A plan room ' || r || ' = ' || e, ach.plan(:adminA, r), e)
  from (values (211, 'automatic:room-211-mar-v1'), (212, 'automatic:room-212-manual-r1'), (2, 'automatic:room-2-manual-r1'),
               (3, 'manual:room-3-mar-v1'), (4, 'automatic:room-4-mar-v%'), (5, 'manual:room-5-mar-v1')) x(r, e);
select ach.expect('plan', 'admin B plan room ' || r || ' = ' || e, ach.plan(:adminB, r), e)
  from (values (2, 'automatic:room-2-manual-r1'), (3, 'manual:room-3-mar-v1'), (4, 'automatic:room-4-mar-v%'), (5, 'manual:room-5-mar-v1')) x(r, e);
select ach.expect('plan', 'Super Admin plan room ' || r || ' = ' || e, ach.plan(:sa, r), e)
  from (values (211, 'automatic:room-211-mar-v1'), (212, 'automatic:room-212-manual-r1'), (2, 'automatic:room-2-manual-r1'),
               (3, 'manual:room-3-mar-v1'), (4, 'automatic:room-4-mar-v%'), (5, 'none:')) x(r, e);

-- ---------------------------------------------------------------- NEW path: create + learner read
select ach.expect('new-adminA', 'create room ' || r, ach.create(:adminA, 'new-A-' || r, :learnerA::uuid, r, :schoolA::uuid, ach.plan(:adminA, r)), 'ok:%')
  from unnest(array[211, 212, 2, 3, 4, 5]) r;
select ach.expect('new-adminB', 'create room ' || r, ach.create(:adminB, 'new-B-' || r, :learnerB::uuid, r, :schoolB::uuid, ach.plan(:adminB, r)), 'ok:%')
  from unnest(array[2, 3, 4, 5]) r;
select ach.expect('new-super', 'create room ' || r || ' learner ' || l, ach.create(:sa, 'new-S-' || l || '-' || r, case l when 'A' then :learnerA::uuid else :learnerB::uuid end, r,
    case l when 'A' then :schoolA::uuid else :schoolB::uuid end, ach.plan(:sa, r)), 'ok:%')
  from (values ('A', 211), ('A', 212), ('A', 2), ('A', 3), ('A', 4), ('A', 5), ('B', 2), ('B', 3), ('B', 4), ('B', 5)) x(l, r);

select ach.expect('learner-read', 'learner ' || l || ' frozen MAR shown for ' || k || ' (' || e || ')', ach.reader(case l when 'A' then :learnerA::uuid else :learnerB::uuid end, k), e)
  from (values ('A', 'new-A-211', 'ok:automatic:%'), ('A', 'new-A-212', 'ok:automatic:%'), ('A', 'new-A-2', 'ok:automatic:%'), ('A', 'new-A-3', 'ok:manual:2'), ('A', 'new-A-4', 'ok:automatic:1'),
               ('B', 'new-B-2', 'ok:automatic:%'), ('B', 'new-B-3', 'ok:manual:2'), ('B', 'new-B-4', 'ok:automatic:1'),
               ('A', 'new-S-A-211', 'ok:automatic:%'), ('A', 'new-S-A-212', 'ok:automatic:%'), ('A', 'new-S-A-2', 'ok:automatic:%'), ('A', 'new-S-A-3', 'ok:manual:2'), ('A', 'new-S-A-4', 'ok:automatic:1'),
               ('B', 'new-S-B-2', 'ok:automatic:%'), ('B', 'new-S-B-3', 'ok:manual:2'), ('B', 'new-S-B-4', 'ok:automatic:1')) x(l, k, e);
select ach.expect('learner-read', 'automatic rows have a non-empty frozen event count (no "-:0")', string_agg(k || '=' || ach.reader(case when k like '%-B-%' then :learnerB::uuid else :learnerA::uuid end, k), ','), '%')
  from unnest(array['new-A-211', 'new-A-212', 'new-A-2', 'new-B-2']) k;
select ach.expect('learner-read', 'no automatic reader with 0 events', (select count(*)::text from public.mar_assignment_baseline_versions b
  where b.assignment_id in (select ach.uid('asg:' || k) from unnest(array['new-A-211', 'new-A-212', 'new-A-2', 'new-A-4', 'new-B-2', 'new-B-4']) k) and jsonb_array_length(b.event_snapshot) = 0), '0');
select ach.expect('learner-read', 'learner reads the frozen manual packet for its own 205 attempt', ach.run(:learnerA, format(
  'select jsonb_array_length(public.get_manual_mar_packet(%L::uuid, 3, %L::uuid, ''room-3-mar-v1'')->''events'')::text', (select patient_id from public.rooms where id = 3), ach.uid('asg:new-A-3'))), 'ok:2');
select ach.expect('learner-read', 'materialized assignment-scoped events for automatic rows', (select count(*)::text from public.mar_administration_events e where e.assignment_id = ach.uid('asg:new-A-4')), '1');
select ach.expect('no-mar', 'no-MAR 207 (Super Admin, confirmed none): case_key_version NULL, reader unavailable',
  (select coalesce(case_key_version, 'NULL') from public.student_room_assignments where id = ach.uid('asg:new-S-A-5')) || '|' || ach.reader(:learnerA::uuid, 'new-S-A-5'), 'NULL|ok:unavailable:%');
select ach.expect('no-mar', 'no-MAR 207 via school admin (packet unreadable): pinned key, no snapshot, reader unavailable (same learner state)',
  (select case_key_version from public.student_room_assignments where id = ach.uid('asg:new-A-5')) || '|' || (select count(*) from public.manual_mar_assignment_snapshots where assignment_id = ach.uid('asg:new-A-5')) || '|' || ach.reader(:learnerA::uuid, 'new-A-5'), 'room-5-mar-v1|0|ok:unavailable:%');
select ach.expect('windows', 'every new row keeps the form window and effective date, status assigned, assigned_by = actor',
  (select count(*)::text from public.student_room_assignments a where a.id in (select ach.uid('asg:' || k) from unnest(array['new-A-211','new-A-212','new-A-2','new-A-3','new-A-4','new-A-5','new-B-2','new-B-3','new-B-4','new-B-5']) k)
     and a.window_start = '2031-03-03 09:00+00' and a.window_end = '2031-03-03 15:00+00' and a.effective_date = '2031-03-03 09:20+00' and a.status = 'assigned'
     and a.assigned_by = case when a.student_id = 'b9100000-0000-4000-8000-000000000006' then 'b9100000-0000-4000-8000-000000000003'::uuid else 'b9100000-0000-4000-8000-000000000004'::uuid end), '10');

-- ---------------------------------------------------------------- lost response / retry: no duplicates
select ach.expect('retry', 'RPC retry, same request id + envelope: returns the prior result', ach.create(:adminA, 'new-A-211', :learnerA::uuid, 211, :schoolA::uuid, ach.plan(:adminA, 211)), 'ok:' || ach.uid('asg:new-A-211'));
select ach.expect('retry', 'RPC retry x3 more: still one row, one baseline, events not duplicated',
  (select string_agg(ach.create(:adminA, 'new-A-4', :learnerA::uuid, 4, :schoolA::uuid, ach.plan(:adminA, 4)), ',') from generate_series(1, 3)) || '|' ||
  (select count(*) from public.student_room_assignments where id = ach.uid('asg:new-A-4')) || '/' || (select count(*) from public.mar_assignment_baseline_versions where assignment_id = ach.uid('asg:new-A-4')) || '/' ||
  (select count(*) from public.mar_administration_events where assignment_id = ach.uid('asg:new-A-4')), '%|1/1/1');
select ach.expect('retry', 'same request id with a changed window is refused', ach.run(:adminA, format('select public.create_assignment_with_mar_materialization(%L, %L, %L, 4, %L, %L, %L, %L, %L)',
  ach.uid('req:new-A-4'), ach.uid('asg:new-A-4'), 'b9100000-0000-4000-8000-000000000006', 'a0000000-0000-4000-8000-00000000000a', substr(ach.plan(:adminA, 4), 11), '2031-03-03 09:20+00', '2031-03-03 10:00+00', '2031-03-03 15:00+00')), 'err:%MAR_MATERIALIZATION_RETRY_MISMATCH%');
select ach.expect('retry', 'new request id for an existing assignment id is refused (no second row)', ach.run(:adminA, format('select public.create_assignment_with_mar_materialization(%L, %L, %L, 4, %L, %L, %L, %L, %L)',
  ach.uid('req:other'), ach.uid('asg:new-A-4'), 'b9100000-0000-4000-8000-000000000006', 'a0000000-0000-4000-8000-00000000000a', substr(ach.plan(:adminA, 4), 11), '2031-03-03 09:20+00', '2031-03-03 09:00+00', '2031-03-03 15:00+00')), 'err:%MAR_ASSIGNMENT_ALREADY_EXISTS%');
select ach.expect('retry', 'pinned insert retry (lost response) is refused by the primary key; one snapshot', ach.create(:adminA, 'new-A-3', :learnerA::uuid, 3, :schoolA::uuid, ach.plan(:adminA, 3)) || '|' ||
  (select count(*) from public.manual_mar_assignment_snapshots where assignment_id = ach.uid('asg:new-A-3')), 'err:23505:%|1');

-- ---------------------------------------------------------------- PR 93 guards still hold on the new path
select ach.expect('guards', 'admin A RPC for a school-B learner refused', ach.create(:adminA, 'x-cross-rpc', :learnerB::uuid, 2, :schoolB::uuid, ach.plan(:adminA, 2)), 'err:%');
select ach.expect('guards', 'admin A pinned insert for a school-B learner refused (ASSIGNMENT_CROSS_SCHOOL)', ach.create(:adminA, 'x-cross-pin', :learnerB::uuid, 3, :schoolB::uuid, 'manual:room-3-mar-v1'), 'err:42501:ASSIGNMENT_CROSS_SCHOOL%');
-- The classroom lookup follows the directory's visibility rule. A private
-- room cannot contribute version metadata to another school's assignment plan.
select ach.expect('guards', 'private room denies another school the published version',
  ach.plan(:adminB, 211), 'lookup-failed:err:%:MAR_SCHOOL_SCOPE_MISMATCH');
select ach.expect('guards', 'learner has no published assignment lookup',
  ach.plan(:learnerA, 211), 'lookup-failed:err:%:MAR_ADMIN_REQUIRED');
select ach.expect('guards', 'a new school can plan a room shared with all schools',
  ach.plan('b9100000-0000-4000-8000-000000000005', 2), 'automatic:room-2-manual-r1');
select ach.expect('guards', 'admin B RPC on school-A room 211 refused by the item 13 trigger', ach.create(:adminB, 'x-b-211', :learnerB::uuid, 211, :schoolB::uuid, 'automatic:room-211-mar-v1'), 'err:42501:ASSIGNMENT_ROOM_NOT_VISIBLE%');
select ach.expect('guards', 'Library 101 (room 1) pinned insert refused by item 15', ach.create(:adminA, 'x-lib', :learnerA::uuid, 1, :schoolA::uuid, 'manual:room-1-mar-v1'), 'err:%');
select ach.expect('guards', 'learner cannot call the materialization RPC', ach.create(:learnerA, 'x-learner', :learnerA::uuid, 2, :schoolA::uuid, 'automatic:room-2-manual-r1'), 'err:%MAR_ADMIN_REQUIRED%');
select ach.expect('guards', 'refused attempts created nothing', (select count(*)::text from public.student_room_assignments where id in (select ach.uid('asg:' || k) from unnest(array['x-cross-rpc','x-cross-pin','x-b-211','x-lib','x-learner']) k)), '0');

-- --------------------------------------------------------------- Change only the synthetic room's availability, then restore the fixture.
-- An existing learner's frozen snapshot remains available after sharing ends.
do $scope$
declare
  owner_admin constant text := 'b9100000-0000-4000-8000-000000000003';
  recipient_admin constant text := 'b9100000-0000-4000-8000-000000000004';
  unlisted_admin constant text := 'b9100000-0000-4000-8000-000000000005';
  learner constant uuid := 'b9100000-0000-4000-8000-000000000007';
  recipient constant uuid := 'a0000000-0000-4000-8000-00000000000b';
  version constant text := 'automatic:room-211-mar-v1';
  before_reader text;
  before_history text;
  read_history constant text := format(
    'select public.get_mar_assignment_reader(%L)::text', ach.uid('asg:listed-B-211')
  );
begin
  if not exists (select 1 from public.rooms where id = 211 and available_school_ids is null) then
    raise exception 'Missing private room fixture';
  end if;
  update public.rooms set available_school_ids = array[recipient] where id = 211;
  perform ach.expect('sharing', 'primary school retains access', ach.plan(owner_admin, 211), version);
  perform ach.expect('sharing', 'listed school can see the version', ach.plan(recipient_admin, 211), version);
  perform ach.expect('sharing', 'unlisted school is denied', ach.plan(unlisted_admin, 211), 'lookup-failed:err:%:MAR_SCHOOL_SCOPE_MISMATCH');
  perform ach.expect('sharing', 'listed school can assign the case',
    ach.create(recipient_admin, 'listed-B-211', learner, 211, recipient, ach.plan(recipient_admin, 211)), 'ok:%');
  before_reader := ach.reader(learner, 'listed-B-211');
  perform ach.expect('sharing', 'frozen MAR was captured', before_reader, 'ok:automatic:%');
  before_history := ach.run(learner::text, read_history);
  if before_history not like 'ok:{%' or before_history is null then
    raise exception 'Cannot read saved MAR before ending the share';
  end if;
  update public.rooms set available_school_ids = null where id = 211;
  perform ach.expect('sharing', 'removed school no longer gets new versions',
    ach.plan(recipient_admin, 211), 'lookup-failed:err:%:MAR_SCHOOL_SCOPE_MISMATCH');
  perform ach.expect('sharing', 'saved learner history survives the change',
    (ach.run(learner::text, read_history) = before_history)::text, 'true');
end;
$scope$;

-- ---------------------------------------------------------------- pre-existing rows untouched
insert into ach.kv values ('d1', ach.digest()) on conflict (k) do update set v = excluded.v;
select ach.expect('integrity', 'pre-existing attempts/snapshots/baselines/events/feedback/versions/packets byte-identical', ((select v from ach.kv where k = 'd0') = (select v from ach.kv where k = 'd1'))::text, 'true');
select ach.expect('integrity', 'no duplicate assignment per (learner, room) created by this suite', (select count(*)::text from (select student_id, room_id, count(*) from public.student_room_assignments
  where id in (select ach.uid('asg:' || k) from unnest(array['new-A-211','new-A-212','new-A-2','new-A-3','new-A-4','new-A-5','new-B-2','new-B-3','new-B-4','new-B-5']) k) group by 1, 2 having count(*) > 1) d), '0');
