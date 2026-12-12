-- Disposable fixture + checks for 20261212140000_emr_monitoring_server_state.sql. Never run on a shared database.
\set ON_ERROR_STOP on
create schema if not exists auth;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create table public.profiles (id uuid primary key, role text not null, school_id uuid);
create table public.rooms (id bigint primary key, room_number text);
create table public.student_room_assignments (id uuid primary key, student_id uuid not null references public.profiles(id), room_id bigint not null references public.rooms(id), school_id uuid not null, case_started_at timestamptz);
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
