-- Disposable fixture + checks for 20261212140000_emr_monitoring_server_state.sql. Never run on a shared database.
\set ON_ERROR_STOP on
create schema if not exists auth;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create table public.profiles (id uuid primary key, role text not null, school_id uuid);
create table public.rooms (id bigint primary key, room_number text);
create table public.student_room_assignments (id uuid primary key, student_id uuid not null references public.profiles(id), room_id bigint not null references public.rooms(id), school_id uuid not null, case_started_at timestamptz,
  status text default 'assigned', is_sandbox boolean default false, window_start timestamptz, effective_date timestamptz, completed_at timestamptz);
create table public.schools (id uuid primary key, name text);

\ir ../migrations/20261212140000_emr_monitoring_server_state.sql

create schema t;
create function t.eq(name text, got anyelement, want anyelement) returns void language plpgsql as $$ begin if got is distinct from want then raise exception 'FAIL %: got %, wanted %', name, got, want; end if; end $$;
create function t.raises(name text, sql text, want text) returns void language plpgsql as $$ begin
  begin execute sql; exception when others then if sqlerrm like want then return; end if; raise exception 'FAIL %: raised % (wanted %)', name, sqlerrm, want; end;
  raise exception 'FAIL %: did not raise', name; end $$;

insert into public.profiles values
  ('00000000-0000-0000-0000-0000000000a1', 'student', '00000000-0000-0000-0000-00000000000a'),
  ('00000000-0000-0000-0000-0000000000a2', 'student', '00000000-0000-0000-0000-00000000000a'),
  ('00000000-0000-0000-0000-0000000000b1', 'student', '00000000-0000-0000-0000-00000000000b'),
  ('00000000-0000-0000-0000-0000000000c1', 'school_admin', '00000000-0000-0000-0000-00000000000b'),
  ('00000000-0000-0000-0000-0000000000d1', 'super_admin', '00000000-0000-0000-0000-00000000000a'),
  ('00000000-0000-0000-0000-0000000000e1', 'student', null);
insert into public.rooms values (1, 'R1'), (2, 'R2'), (3, 'R3');
insert into public.student_room_assignments values
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a', null),
  ('10000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000b1', 1, '00000000-0000-0000-0000-00000000000b', null),
  ('10000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000a1', 2, '00000000-0000-0000-0000-00000000000a', null),
  -- B1 holds an assignment row recorded under school A: the school on the assignment must match the school on the profile
  ('10000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000b1', 1, '00000000-0000-0000-0000-00000000000a', null),
  ('10000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-0000000000a2', 1, '00000000-0000-0000-0000-00000000000a', now() - interval '10 minutes'),
  ('10000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-0000000000e1', 1, '00000000-0000-0000-0000-00000000000a', null);

-- (The functions are SECURITY DEFINER and only service_role may execute them; the grant checks are at the end.)
-- save: only a super admin, version rules
select t.raises('learner cannot save', $q$select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000a1', 1, '{"enabled":true}'::jsonb, 0)$q$, 'forbidden');
select t.raises('school admin cannot save', $q$select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000c1', 1, '{"enabled":true}'::jsonb, 0)$q$, 'forbidden');
select t.eq('first save is version 1', public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000d1', 1, '{"enabled":true,"marker":"v1"}'::jsonb, 0), 1);
select t.raises('stale save', $q$select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000d1', 1, '{"enabled":true}'::jsonb, 0)$q$, 'version_conflict');
select t.raises('unknown room', $q$select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000d1', 99, '{"enabled":true}'::jsonb, 0)$q$, 'room_not_found');
select t.raises('non-object config', $q$select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000d1', 1, '[1]'::jsonb, 1)$q$, 'invalid_config');
select t.eq('room 2 disabled config', public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000d1', 2, '{"enabled":false}'::jsonb, 0), 1);
select t.raises('learner cannot read config', $q$select public.emr_monitoring_get_config('00000000-0000-0000-0000-0000000000a1', 1)$q$, 'forbidden');
select t.raises('learner cannot list rooms', $q$select * from public.emr_monitoring_list_rooms('00000000-0000-0000-0000-0000000000a1')$q$, 'forbidden');

-- open: access matrix
select t.eq('own assignment opens', (public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-000000000001') ->> 'enabled')::boolean, true);
select t.raises('other school learner', $q$select public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-000000000001')$q$, 'forbidden');
select t.raises('classmate', $q$select public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000a2', '10000000-0000-0000-0000-000000000001')$q$, 'forbidden');
select t.raises('school admin', $q$select public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-000000000001')$q$, 'forbidden');
select t.raises('super admin as learner', $q$select public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000d1', '10000000-0000-0000-0000-000000000001')$q$, 'forbidden');
select t.raises('unknown assignment looks the same', $q$select public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000ff')$q$, 'forbidden');
select t.raises('assignment school differs from profile school', $q$select public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-000000000004')$q$, 'forbidden');
select t.raises('profile without a school', $q$select public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000e1', '10000000-0000-0000-0000-000000000006')$q$, 'forbidden');

-- disabled room: nothing created; unconfigured room: nothing created
select t.eq('disabled room', public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-000000000003'), '{"enabled": false}'::jsonb);
select t.eq('no attempt row for a disabled room', (select count(*) from public.emr_monitoring_attempts where assignment_id = '10000000-0000-0000-0000-000000000003'), 0::bigint);

-- freezing and the clock
select t.eq('attempt frozen at v1', (select frozen_config ->> 'marker' from public.emr_monitoring_attempts where assignment_id = '10000000-0000-0000-0000-000000000001'), 'v1');
select pg_sleep(1.2);
select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000d1', 1, '{"enabled":true,"marker":"v2"}'::jsonb, 1);
select t.eq('edit does not reach an open attempt', public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-000000000001') #>> '{config,marker}', 'v1');
select t.eq('clock kept running, not restarted', (public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-000000000001') ->> 'elapsedSec')::float8 >= 1.2, true);
select t.eq('same-room other-school learner gets the new settings', public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-000000000002') #>> '{config,marker}', 'v2');
select t.eq('classmate also starts fresh', (public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000a2', '10000000-0000-0000-0000-000000000005') ->> 'elapsedSec')::float8 >= 600, true); -- case already running for 10 min: the monitor clock follows it
select t.eq('two attempts, two clocks', (select count(distinct started_at) from public.emr_monitoring_attempts), 3::bigint);

-- harness: super admin only, compare-and-set
select t.raises('learner harness list', $q$select * from public.emr_monitoring_harness_list('00000000-0000-0000-0000-0000000000a1')$q$, 'forbidden');
select t.eq('harness cas applies once', public.emr_monitoring_harness_cas_fetal('00000000-0000-0000-0000-0000000000d1', '10000000-0000-0000-0000-000000000001', '{"prerequisiteAtSec":null,"orderAtSec":null,"connectedAtSec":null}'::jsonb, '{"prerequisiteAtSec":null,"orderAtSec":3,"connectedAtSec":null}'::jsonb), true);
select t.eq('harness cas is a no-op when stale', public.emr_monitoring_harness_cas_fetal('00000000-0000-0000-0000-0000000000d1', '10000000-0000-0000-0000-000000000001', '{"prerequisiteAtSec":null,"orderAtSec":null,"connectedAtSec":null}'::jsonb, '{"prerequisiteAtSec":null,"orderAtSec":9,"connectedAtSec":null}'::jsonb), false);
select t.raises('learner cannot cas', $q$select public.emr_monitoring_harness_cas_fetal('00000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-000000000001', '{}'::jsonb, '{}'::jsonb)$q$, 'forbidden');

-- ---------- lifecycle: an attempt follows its assignment ----------
insert into public.student_room_assignments (id, student_id, room_id, school_id, case_started_at, status, is_sandbox, window_start, effective_date, completed_at) values
  ('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a', null, 'assigned', false, now() + interval '1 hour', now() + interval '1 hour', null),
  ('20000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a', null, 'assigned', false, null, now() + interval '1 hour', null),
  ('20000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a', null, 'assigned', true,  now() + interval '1 hour', now() + interval '1 hour', null),
  ('20000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a', null, 'in_progress', false, now() - interval '1 hour', now() - interval '30 minutes', null),
  ('20000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a', now() - interval '20 minutes', 'completed', false, null, null, now() - interval '10 minutes'),
  ('20000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a', null, 'bedside', false, null, null, null),
  ('20000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a', null, null, false, null, null, null),
  ('20000000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a', now() - interval '300 seconds', 'in_progress', false, null, null, null),
  ('20000000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a', null, 'in_progress', false, null, null, null);
create function t.open(p_assignment text) returns jsonb language sql as $$ select public.emr_monitoring_open_attempt('00000000-0000-0000-0000-0000000000a1', p_assignment::uuid) $$;
create function t.attempts(p_assignment text) returns bigint language sql as $$ select count(*) from public.emr_monitoring_attempts where assignment_id = p_assignment::uuid $$;

select t.eq('scheduled an hour early (window and effective date): no monitor', t.open('20000000-0000-0000-0000-000000000001'), '{"enabled": false}'::jsonb);
select t.eq('...and no attempt row was created', t.attempts('20000000-0000-0000-0000-000000000001'), 0::bigint);
select t.eq('effective date still in the future: no monitor', t.open('20000000-0000-0000-0000-000000000002'), '{"enabled": false}'::jsonb);
select t.eq('...no row', t.attempts('20000000-0000-0000-0000-000000000002'), 0::bigint);
select t.eq('sandbox opens immediately even with a future window', (t.open('20000000-0000-0000-0000-000000000003') ->> 'enabled')::boolean, true);
select t.eq('window and effective date passed: eligible', (t.open('20000000-0000-0000-0000-000000000004') ->> 'enabled')::boolean, true);
select t.eq('completed case with no trace: no monitor', t.open('20000000-0000-0000-0000-000000000005'), '{"enabled": false}'::jsonb);
select t.eq('...and nothing was created for it', t.attempts('20000000-0000-0000-0000-000000000005'), 0::bigint);
select t.eq('bedside status is active', (t.open('20000000-0000-0000-0000-000000000006') ->> 'enabled')::boolean, true);
select t.eq('unknown status does not start a monitor', t.open('20000000-0000-0000-0000-000000000007'), '{"enabled": false}'::jsonb);
select t.eq('active case started 300s ago: clock follows the case start', (t.open('20000000-0000-0000-0000-000000000008') ->> 'elapsedSec')::float8 between 299.5 and 303, true);
select t.eq('...and is not ended', (t.open('20000000-0000-0000-0000-000000000008') ->> 'ended')::boolean, false);

-- completes at 75s of a case that started 300s ago: the clock stops at 75
update public.student_room_assignments set status = 'completed', completed_at = case_started_at + interval '75 seconds' where id = '20000000-0000-0000-0000-000000000008';
select t.eq('completed at 75s reads 75s, not 300s', round((t.open('20000000-0000-0000-0000-000000000008') ->> 'elapsedSec')::numeric, 2), 75.00);
select t.eq('...and is marked ended', (t.open('20000000-0000-0000-0000-000000000008') ->> 'ended')::boolean, true);
select pg_sleep(1.1);
select t.eq('...and keeps reading 75s later', round((t.open('20000000-0000-0000-0000-000000000008') ->> 'elapsedSec')::numeric, 2), 75.00);
update public.student_room_assignments set completed_at = completed_at + interval '100 seconds' where id = '20000000-0000-0000-0000-000000000008';
select t.eq('a later edit to completed_at cannot move the stop', round((t.open('20000000-0000-0000-0000-000000000008') ->> 'elapsedSec')::numeric, 2), 75.00);
update public.student_room_assignments set status = 'in_progress' where id = '20000000-0000-0000-0000-000000000008';
select t.eq('reopening the assignment does not restart the trace', (round((t.open('20000000-0000-0000-0000-000000000008') ->> 'elapsedSec')::numeric, 2), (t.open('20000000-0000-0000-0000-000000000008') ->> 'ended')::boolean)::text, '(75.00,t)');
select t.eq('the frozen settings are still served after completion', t.open('20000000-0000-0000-0000-000000000008') #>> '{config,marker}' is not null, true);

-- completed with no completed_at: stops when first seen, never at a later time
select t.eq('opened while live', (t.open('20000000-0000-0000-0000-000000000009') ->> 'enabled')::boolean, true);
select pg_sleep(1.1);
update public.student_room_assignments set status = 'completed' where id = '20000000-0000-0000-0000-000000000009';
select t.eq('completed without a timestamp: ended when first seen (and the start was just now)', (t.open('20000000-0000-0000-0000-000000000009') ->> 'elapsedSec')::float8 between 1.0 and 4.0, true);
select pg_sleep(1.1);
select t.eq('...then frozen', (t.open('20000000-0000-0000-0000-000000000009') ->> 'elapsedSec')::float8 between 1.0 and 4.0, true);
select t.eq('ended_at is recorded once for each ended attempt', (select count(*) from public.emr_monitoring_attempts where ended_at is not null and assignment_id in ('20000000-0000-0000-0000-000000000008', '20000000-0000-0000-0000-000000000009')), 2::bigint);

-- late events are refused, and the saved fetal state is untouched
select t.raises('harness event after completion is refused', $q$select public.emr_monitoring_harness_cas_fetal('00000000-0000-0000-0000-0000000000d1', '20000000-0000-0000-0000-000000000008', '{"prerequisiteAtSec":null,"orderAtSec":null,"connectedAtSec":null}'::jsonb, '{"prerequisiteAtSec":null,"orderAtSec":70,"connectedAtSec":null}'::jsonb)$q$, 'attempt_ended');
select t.eq('...fetal state unchanged', (select fetal_state from public.emr_monitoring_attempts where assignment_id = '20000000-0000-0000-0000-000000000008'), '{"prerequisiteAtSec":null,"orderAtSec":null,"connectedAtSec":null}'::jsonb);
select t.eq('harness state reports ended and the capped time', (public.emr_monitoring_harness_state('00000000-0000-0000-0000-0000000000d1', '20000000-0000-0000-0000-000000000008') ->> 'ended')::boolean, true);
select t.eq('...at 75s', round((public.emr_monitoring_harness_state('00000000-0000-0000-0000-0000000000d1', '20000000-0000-0000-0000-000000000008') ->> 'elapsedSec')::numeric, 2), 75.00);

-- no client role can touch the tables or functions directly
select t.eq('authenticated has no table access', has_table_privilege('authenticated', 'public.emr_monitoring_attempts', 'select'), false);
select t.eq('anon has no table access', has_table_privilege('anon', 'public.emr_monitoring_room_configs', 'select'), false);
select t.eq('authenticated cannot execute open_attempt', has_function_privilege('authenticated', 'public.emr_monitoring_open_attempt(uuid, uuid)', 'execute'), false);
select t.eq('anon cannot execute save_config', has_function_privilege('anon', 'public.emr_monitoring_save_config(uuid, bigint, jsonb, integer)', 'execute'), false);
select t.eq('service_role can execute open_attempt', has_function_privilege('service_role', 'public.emr_monitoring_open_attempt(uuid, uuid)', 'execute'), true);
delete from public.student_room_assignments where id = '10000000-0000-0000-0000-000000000002';
select t.eq('deleting an assignment removes its attempt', (select count(*) from public.emr_monitoring_attempts where assignment_id = '10000000-0000-0000-0000-000000000002'), 0::bigint);
select 'emr monitoring server state: ok';

\ir ../rollbacks/20261212140000_emr_monitoring_server_state_rollback.sql
select t.eq('rollback removes tables and functions', to_regclass('public.emr_monitoring_attempts') is null and to_regclass('public.emr_monitoring_room_configs') is null and to_regprocedure('public.emr_monitoring_open_attempt(uuid, uuid)') is null, true);
select 'emr monitoring server state rollback: ok';
