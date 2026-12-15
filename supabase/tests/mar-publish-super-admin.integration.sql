-- Item 18 MAR publish Super Admin only suite. DISPOSABLE scratch Postgres ONLY (run-mar-publish-super-admin.sh).
-- psql -v phase=pre      : before 20261215040000 (documents TODAY's behaviour, after the other PR 93 migrations)
-- psql -v phase=post     : after it
-- psql -v phase=rollback : after the rollback file (must behave like pre)
-- psql -v phase=reapply  : after re-applying the migration (must behave like post)
-- Every attempt runs as a synthetic JWT caller (SET LOCAL ROLE) and is ROLLED BACK. Synthetic data only.
\set ON_ERROR_STOP on
\set QUIET on

create schema if not exists mp;
create table if not exists mp.results (n serial, phase text, name text, ok boolean, got text);
create table if not exists mp.sem (phase text, name text, val text, primary key (phase, name));

create or replace function mp.claims(p_actor text) returns text language sql as $$
  select case p_actor when 'nojwt' then '' when 'service' then '{"role":"service_role"}' when 'anon' then '{"role":"anon"}'
    else json_build_object('sub', p_actor::uuid, 'role', 'authenticated')::text end $$;

-- Runs p_sql as the actor; returns 'ok:<first column of the first row, or row count>' or 'err:<sqlstate>:<message>'.
-- Always rolled back.
create or replace function mp.attempt(p_actor text, p_sql text) returns text language plpgsql as $$
declare n bigint; v text; st text; m text; d text;
begin
  begin
    perform set_config('request.jwt.claims', mp.claims(p_actor), true);
    if p_actor = 'service' then set local role service_role;
    elsif p_actor = 'anon' then set local role anon;
    elsif p_actor <> 'nojwt' then set local role authenticated; end if;
    if p_sql ~* '^\s*(select|with)' then execute p_sql into v; else execute p_sql; get diagnostics n = row_count; v := n::text; end if;
    reset role;
    raise exception 'mp_rollback' using detail = coalesce(v, '<null>');
  exception when others then
    get stacked diagnostics st = returned_sqlstate, m = message_text, d = pg_exception_detail;
    if m = 'mp_rollback' then return 'ok:' || d; end if;
    return 'err:' || st || ':' || left(m, 110);
  end;
end; $$;

create or replace function mp.expect(p_phase text, p_name text, p_got text, p_pre text, p_post text) returns void language sql as $$
  insert into mp.results(phase, name, ok, got)
  values (p_phase, p_name, p_got like (case when p_phase in ('pre', 'rollback') then p_pre else p_post end), p_got) $$;

-- Hash of versions, packets, frozen MAR snapshots, MAR history/events, assignments, feedback, materialization ops.
create or replace function mp.digest() returns text language sql as $$
  select md5(concat_ws('#',
    (select string_agg(t::text, '|' order by t::text) from public.mar_authored_case_versions t),
    (select string_agg(t::text, '|' order by t::text) from public.manual_mar_packets t),
    (select string_agg(t::text, '|' order by t::text) from public.manual_mar_assignment_snapshots t),
    (select string_agg(t::text, '|' order by t::text) from public.mar_administration_events t),
    (select string_agg(t::text, '|' order by t::text) from public.mar_history_revisions t),
    (select string_agg(t::text, '|' order by t::text) from public.mar_assignment_baseline_versions t),
    (select string_agg(t::text, '|' order by t::text) from public.mar_assignment_materialization_operations t),
    (select string_agg(t::text, '|' order by t::text) from public.student_room_assignments t),
    (select string_agg(t::text, '|' order by t::text) from public.case_feedback t))) $$;

\set SUP  '''b9100000-0000-4000-8000-000000000001'''
\set ADMA '''b9100000-0000-4000-8000-000000000003'''
\set ADMB '''b9100000-0000-4000-8000-000000000004'''
\set LRN  '''b9100000-0000-4000-8000-000000000006'''
\set LRNB '''b9100000-0000-4000-8000-000000000007'''
\set TST  '''16160000-0000-4000-8000-0000000000f1'''
\set EDU  '''18180000-0000-4000-8000-0000000000e1'''
select id as rl from public.rooms where room_number = 'A-LOCAL-1' \gset
select id as rp from public.rooms where room_number = 'A-AUTH-2' \gset
select id as rs from public.rooms where room_number = '204' \gset
select patient_id as pp from public.rooms where room_number = 'A-AUTH-2' \gset

-- A stand-in for any present or future SECURITY DEFINER publisher: writes the version table directly.
create or replace function mp.definer_write(p_room integer, p_op text) returns integer language plpgsql security definer
set search_path = public as $$
declare n integer;
begin
  if p_op = 'insert' then
    insert into public.mar_authored_case_versions(room_id, patient_id, school_id, case_version, order_snapshot, event_snapshot, content_hash, created_by)
    select r.id, r.patient_id, r.school_id, 'mp-direct-' || r.id, '[]', '[]', 'mp', coalesce(auth.uid(), 'b9100000-0000-4000-8000-000000000001')
    from public.rooms r where r.id = p_room;
  elsif p_op = 'update' then
    update public.mar_authored_case_versions set content_hash = content_hash where room_id = p_room;
  else
    delete from public.mar_authored_case_versions where room_id = p_room;
  end if;
  get diagnostics n = row_count;
  return n;
end; $$;
grant usage on schema mp to anon, authenticated, service_role;
grant execute on function mp.definer_write(integer, text) to anon, authenticated, service_role;

-- Counts/rows read past RLS (the caller may not see every version), in a later statement than the publish call.
create or replace function mp.vcount(p_room integer) returns bigint language sql security definer set search_path = public as $$
  select count(*) from public.mar_authored_case_versions where room_id = p_room $$;
create or replace function mp.vrow(p_room integer, p_version text) returns text language sql security definer set search_path = public as $$
  select (to_jsonb(v) - 'created_at')::text from public.mar_authored_case_versions v where room_id = p_room and case_version = p_version $$;
create or replace function mp.snapcount(p_room integer) returns bigint language sql security definer set search_path = public as $$
  select count(*) from public.manual_mar_assignment_snapshots where room_id = p_room $$;
-- RPC result + version count + the new row (minus created_at), as the CALLER (invoker), for the semantic comparison.
create or replace function mp.pub(p_kind integer, p_room integer, p_version text) returns text language plpgsql as $$
declare r jsonb;
begin
  if p_kind = 1 then r := public.publish_mar_case_version(p_room, p_version);
  else r := public.publish_mar_case_version_from_manual_packet(p_room, p_version); end if;
  return r::text || ' rows=' || mp.vcount(p_room) || ' row=' || coalesce(mp.vrow(p_room, r->>'caseVersion'), '<none>');
end; $$;
grant execute on all functions in schema mp to anon, authenticated, service_role;
create or replace function mp.assign_plain(p_student uuid, p_room integer, p_by uuid, p_version text) returns text language plpgsql as $$
declare n bigint;
begin
  insert into public.student_room_assignments (id, student_id, room_id, assigned_by, school_id, status, case_key_version)
  values ('18180000-0000-4000-8000-0000000000a8', p_student, p_room, p_by, 'a0000000-0000-4000-8000-00000000000a', 'assigned', p_version);
  get diagnostics n = row_count;
  return n || '/' || mp.snapcount(p_room);
end; $$;
grant execute on function mp.assign_plain(uuid, integer, uuid, text) to authenticated;
\set PUB1 'select mp.pub(1, %s, null)'
\set PUB2 'select mp.pub(2, %s, %L)'

-- ---------------------------------------------------------------------------------------------------------------
-- RPC 1: publish_mar_case_version (snapshot of case-level orders + MAR events)
select mp.expect(:'phase', 'rpc1: school admin A (owning school) publishes own case',
  mp.attempt(:ADMA, format(:'PUB1', :rl)), 'ok:{"reused": false%rows=2%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc1: school admin B on the shared all-schools case',
  mp.attempt(:ADMB, format(:'PUB1', :rs)), 'ok:{"reused": false%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc1: school admin B (other school) on school A restricted case (TODAY allowed: MAR scope treats NULL available list as all schools)',
  mp.attempt(:ADMB, format(:'PUB1', :rl)), 'ok:{"reused": false%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc1: school admin A re-publishing the existing version name (reuse path)',
  mp.attempt(:ADMA, format('select public.publish_mar_case_version(%s, %L)::text', :rl, 'room-' || :rl || '-mar-v1')), 'ok:{"reused": true%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc1: learner', mp.attempt(:LRN, format(:'PUB1', :rl)), 'err:P0001:MAR_ADMIN_REQUIRED%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc1: test user', mp.attempt(:TST, format(:'PUB1', :rl)), 'err:P0001:MAR_ADMIN_REQUIRED%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc1: unknown educator role', mp.attempt(:EDU, format(:'PUB1', :rl)), 'err:P0001:MAR_ADMIN_REQUIRED%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc1: anon (no EXECUTE)', mp.attempt('anon', format(:'PUB1', :rl)), 'err:42501:permission denied%', 'err:42501:permission denied%');
select mp.expect(:'phase', 'rpc1: service role (no end user, unchanged)', mp.attempt('service', format(:'PUB1', :rl)), 'err:P0001:MAR_AUTH_REQUIRED%', 'err:P0001:MAR_AUTH_REQUIRED%');
select mp.expect(:'phase', 'rpc1: Super Admin publishes exactly one new version',
  mp.attempt(:SUP, format(:'PUB1', :rl)), 'ok:{"reused": false%rows=2%', 'ok:{"reused": false%rows=2%');
insert into mp.sem select :'phase', 'rpc1-super', mp.attempt(:SUP, format(:'PUB1', :rl)) on conflict (phase, name) do update set val = excluded.val;
select mp.expect(:'phase', 'rpc1: Super Admin on shared case 204',
  mp.attempt(:SUP, format(:'PUB1', :rs)), 'ok:{"reused": false%', 'ok:{"reused": false%');

-- RPC 2: publish_mar_case_version_from_manual_packet (snapshot of the room's latest manual packet)
select mp.expect(:'phase', 'rpc2: school admin A (owning school) publishes own case',
  mp.attempt(:ADMA, format(:'PUB2', :rp, 'mp-r2')), 'ok:{"reused": false%rows=2%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc2: school admin B on the shared all-schools case',
  mp.attempt(:ADMB, format(:'PUB2', :rs, 'mp-r2')), 'ok:{"reused": false%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc2: school admin B (other school) on school A restricted case (TODAY allowed: MAR scope treats NULL available list as all schools)',
  mp.attempt(:ADMB, format(:'PUB2', :rp, 'mp-r2')), 'ok:{"reused": false%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc2: school admin A re-publishing the existing version (reuse path)',
  mp.attempt(:ADMA, format('select public.publish_mar_case_version_from_manual_packet(%s, null)::text', :rp)), 'ok:{%"reused": true%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc2: learner', mp.attempt(:LRN, format(:'PUB2', :rp, 'mp-r2')), 'err:P0001:MAR_ADMIN_REQUIRED%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc2: test user', mp.attempt(:TST, format(:'PUB2', :rp, 'mp-r2')), 'err:P0001:MAR_ADMIN_REQUIRED%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc2: unknown educator role', mp.attempt(:EDU, format(:'PUB2', :rp, 'mp-r2')), 'err:P0001:MAR_ADMIN_REQUIRED%', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'rpc2: anon (no EXECUTE)', mp.attempt('anon', format(:'PUB2', :rp, 'mp-r2')), 'err:42501:permission denied%', 'err:42501:permission denied%');
select mp.expect(:'phase', 'rpc2: service role (no end user, unchanged)', mp.attempt('service', format(:'PUB2', :rp, 'mp-r2')), 'err:P0001:MAR_AUTH_REQUIRED%', 'err:P0001:MAR_AUTH_REQUIRED%');
select mp.expect(:'phase', 'rpc2: Super Admin publishes exactly one new version',
  mp.attempt(:SUP, format(:'PUB2', :rp, 'mp-r2')), 'ok:{"reused": false%rows=2%', 'ok:{"reused": false%rows=2%');
insert into mp.sem select :'phase', 'rpc2-super', mp.attempt(:SUP, format(:'PUB2', :rp, 'mp-r2')) on conflict (phase, name) do update set val = excluded.val;
select mp.expect(:'phase', 'rpc2: Super Admin re-publish of the same packet is idempotent (reused)',
  mp.attempt(:SUP, format('select public.publish_mar_case_version_from_manual_packet(%s, null)::text', :rp)), 'ok:{%"reused": true%', 'ok:{%"reused": true%');

-- Shared version write (table)
select mp.expect(:'phase', 'table: school admin A direct API insert (grants)',
  mp.attempt(:ADMA, format('insert into public.mar_authored_case_versions(room_id, patient_id, school_id, case_version, order_snapshot, event_snapshot, content_hash, created_by) select id, patient_id, school_id, ''x'', ''[]'', ''[]'', ''x'', %L from public.rooms where id = %s', :ADMA, :rl)),
  'err:42501:permission denied%', 'err:42501:permission denied%');
select mp.expect(:'phase', 'table: school admin A via a SECURITY DEFINER writer: insert', mp.attempt(:ADMA, format('select mp.definer_write(%s, ''insert'')', :rl)), 'ok:1', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%(insert)%');
select mp.expect(:'phase', 'table: school admin A via a SECURITY DEFINER writer: update', mp.attempt(:ADMA, format('select mp.definer_write(%s, ''update'')', :rl)), 'ok:1', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%(update)%');
select mp.expect(:'phase', 'table: school admin A via a SECURITY DEFINER writer: delete', mp.attempt(:ADMA, format('select mp.definer_write(%s, ''delete'')', :rl)), 'ok:1', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%(delete)%');
select mp.expect(:'phase', 'table: school admin B via a SECURITY DEFINER writer: insert', mp.attempt(:ADMB, format('select mp.definer_write(%s, ''insert'')', :rs)), 'ok:1', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'table: learner via a SECURITY DEFINER writer: insert', mp.attempt(:LRN, format('select mp.definer_write(%s, ''insert'')', :rl)), 'ok:1', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'table: anon via a SECURITY DEFINER writer: insert', mp.attempt('anon', format('select mp.definer_write(%s, ''insert'')', :rl)), 'ok:1', 'err:42501:MAR_PUBLISH_SUPER_ADMIN_ONLY%');
select mp.expect(:'phase', 'table: Super Admin via a SECURITY DEFINER writer: insert', mp.attempt(:SUP, format('select mp.definer_write(%s, ''insert'')', :rl)), 'ok:1', 'ok:1');
select mp.expect(:'phase', 'table: Super Admin via a SECURITY DEFINER writer: delete (room lifecycle path)', mp.attempt(:SUP, format('select mp.definer_write(%s, ''delete'')', :rl)), 'ok:1', 'ok:1');
select mp.expect(:'phase', 'table: service role direct insert', mp.attempt('service', format('insert into public.mar_authored_case_versions(room_id, patient_id, school_id, case_version, order_snapshot, event_snapshot, content_hash, created_by) select id, patient_id, school_id, ''svc'', ''[]'', ''[]'', ''svc'', %L from public.rooms where id = %s', :SUP, :rl)), 'ok:1', 'ok:1');
select mp.expect(:'phase', 'table: no-JWT session (psql/migration) direct insert', mp.attempt('nojwt', format('insert into public.mar_authored_case_versions(room_id, patient_id, school_id, case_version, order_snapshot, event_snapshot, content_hash, created_by) select id, patient_id, school_id, ''psql'', ''[]'', ''[]'', ''psql'', %L from public.rooms where id = %s', :SUP, :rl)), 'ok:1', 'ok:1');

-- View / assign / launch / frozen MAR (must be unchanged)
select mp.expect(:'phase', 'view: school admin A reads own-school versions (RLS)', mp.attempt(:ADMA, 'select count(*) from public.mar_authored_case_versions'), 'ok:2', 'ok:2');
select mp.expect(:'phase', 'view: school admin A get_mar_published_case_version', mp.attempt(:ADMA, format('select public.get_mar_published_case_version(%s)->>''caseVersion''', :rl)), 'ok:room-%-mar-v1', 'ok:room-%-mar-v1');
select mp.expect(:'phase', 'view: school admin B get_mar_published_case_version on shared 204', mp.attempt(:ADMB, format('select public.get_mar_published_case_version(%s)->>''caseVersion''', :rs)), 'ok:room-%-manual-r1', 'ok:room-%-manual-r1');
select mp.expect(:'phase', 'assign: school admin A assigns the existing version to own learner (materialized)',
  mp.attempt(:ADMA, format('select (public.create_assignment_with_mar_materialization(gen_random_uuid(), ''18180000-0000-4000-8000-0000000000a9'', %L, %s, ''a0000000-0000-4000-8000-00000000000a'', %L, now(), now(), now() + interval ''7 days''))->>''caseVersion''', :LRN, :rl, 'room-' || :rl || '-mar-v1')),
  'ok:room-%-mar-v1', 'ok:room-%-mar-v1');
select mp.expect(:'phase', 'assign: school admin B assigns the shared 204 version to own learner (materialized)',
  mp.attempt(:ADMB, format('select (public.create_assignment_with_mar_materialization(gen_random_uuid(), ''18180000-0000-4000-8000-0000000000b9'', %L, %s, ''a0000000-0000-4000-8000-00000000000b'', %L, now(), now(), now() + interval ''7 days''))->>''eventCount''', :LRNB, :rs, 'room-' || :rs || '-manual-r1')),
  'ok:1', 'ok:1');
select mp.expect(:'phase', 'assign: school admin A plain assignment (snapshot trigger freezes the manual MAR packet: rows/snapshots)',
  mp.attempt(:ADMA, format('select mp.assign_plain(%L, %s, %L, %L)', :LRN, :rp, :ADMA, 'room-' || :rp || '-mar-v1')), 'ok:1/2', 'ok:1/2');
select mp.expect(:'phase', 'launch: learner starts own attempt', mp.attempt(:LRN, 'update public.student_room_assignments set status = ''in_progress'' where id = ''18180000-0000-4000-8000-0000000000a2'''), 'ok:1', 'ok:1');
select mp.expect(:'phase', 'frozen MAR: learner reads own attempt packet (snapshot)',
  mp.attempt(:LRN, format('select jsonb_array_length(public.get_manual_mar_packet(%L, %s, ''18180000-0000-4000-8000-0000000000a2'', %L)->''events'')', :'pp', :rp, 'room-' || :rp || '-mar-v1')), 'ok:1', 'ok:1');
select mp.expect(:'phase', 'frozen MAR: snapshot exists for the existing attempt',
  (select 'ok:' || count(*) from public.manual_mar_assignment_snapshots where assignment_id = '18180000-0000-4000-8000-0000000000a2'), 'ok:1', 'ok:1');
select mp.expect(:'phase', 'frozen MAR: materialized attempt events pinned to the published version',
  (select 'ok:' || count(*) from public.mar_administration_events where assignment_id = '18180000-0000-4000-8000-0000000000a1'), 'ok:2', 'ok:2');  -- seed v1 = 1 published MAR event + 1 saved-history event

-- Semantics: Super Admin output identical to the unguarded functions on the same fixture.
select mp.expect(:'phase', 'semantics: rpc1 Super Admin result+row identical to pre',
  (select case when s.val = p.val then 'same' else 'diff:' || left(s.val, 80) end from mp.sem s join mp.sem p on p.name = s.name and p.phase = 'pre' where s.phase = :'phase' and s.name = 'rpc1-super'), 'same', 'same');
select mp.expect(:'phase', 'semantics: rpc2 Super Admin result+row identical to pre',
  (select case when s.val = p.val then 'same' else 'diff:' || left(s.val, 80) end from mp.sem s join mp.sem p on p.name = s.name and p.phase = 'pre' where s.phase = :'phase' and s.name = 'rpc2-super'), 'same', 'same');
select mp.expect(:'phase', 'guard objects present', (select 'trigger=' || count(*) from pg_trigger where tgname = 'zz_guard_mar_authored_case_versions'), 'trigger=0', 'trigger=1');

-- Added by the item 18 review: the saved-history publish wrapper publish_manual_mar_packet_from_history (the UI
-- "Publish from saved history" button; it calls save_manual_mar_packet then publish_mar_case_version_from_manual_packet)
-- and FK cascades from a patient delete (patients RLS today lets any signed-in user delete a patient row).
-- Setup: mar-publish-seed.sql saves baseline MAR history on A-LOCAL-1 (case version mp-hist-v1) as Super Admin.
select revision as hrev from public.mar_history_revisions h join public.rooms r on h.scope_key = r.patient_id::text || ':' || r.id || ':baseline' where r.id = :rl \gset
\set HIST 'select public.publish_manual_mar_packet_from_history(gen_random_uuid(), %s, %s, %L)::text || '' versions='' || mp.vcount(%s)'
select mp.expect(:'phase', 'history wrapper: school admin A (owning school) publish from saved history',
  mp.attempt(:ADMA, format(:'HIST', :rl, :hrev, 'mp-hist-v1', :rl)), 'err:42501:CASE_READ_ONLY%', 'err:42501:CASE_READ_ONLY%');  -- item 16 refuses the packet save first
select mp.expect(:'phase', 'history wrapper: school admin B (other school) publish from saved history',
  mp.attempt(:ADMB, format(:'HIST', :rl, :hrev, 'mp-hist-v1', :rl)), 'err:P0001:MANUAL_MAR_SCHOOL_SCOPE_MISMATCH%', 'err:%');
select mp.expect(:'phase', 'history wrapper: learner publish from saved history',
  mp.attempt(:LRN, format(:'HIST', :rl, :hrev, 'mp-hist-v1', :rl)), 'err:P0001:MANUAL_MAR_ADMIN_REQUIRED%', 'err:P0001:MANUAL_MAR_ADMIN_REQUIRED%');
select mp.expect(:'phase', 'history wrapper: Super Admin publishes packet r1 + exactly one new version',
  mp.attempt(:SUP, format(:'HIST', :rl, :hrev, 'mp-hist-v1', :rl)), 'ok:{%"publishedCaseVersion": "room-%-manual-r1"%versions=2', 'ok:{%"publishedCaseVersion": "room-%-manual-r1"%versions=2');
select mp.expect(:'phase', 'cascade: school admin A deletes the A-LOCAL-1 patient (has an authored version)',
  mp.attempt(:ADMA, format('delete from public.patients where id = (select patient_id from public.rooms where id = %s)', :rl)), 'err:42501:TEACHING_CHART_READ_ONLY%', 'err:42501:TEACHING_CHART_READ_ONLY%');
select mp.expect(:'phase', 'cascade: learner deletes the A-LOCAL-1 patient (RLS: 0 rows)',
  mp.attempt(:LRN, format('delete from public.patients where id = (select patient_id from public.rooms where id = %s)', :rl)), 'ok:0', 'ok:0');
