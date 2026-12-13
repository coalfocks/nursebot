-- Disposable fixture + checks for 20261212230000_emr_monitoring_freeze_at_case_start.sql. Never run on a shared database.
-- Uses the REAL repo triggers on student_room_assignments: 20261016190000 (window activation) and 20261120090000 (case_started_at).
\set ON_ERROR_STOP on
create schema if not exists auth;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create table public.profiles (id uuid primary key, role text not null, school_id uuid);
create table public.rooms (id bigint primary key, room_number text);
create table public.schools (id uuid primary key, name text);
create table public.student_room_assignments (id uuid primary key, student_id uuid not null references public.profiles(id), room_id bigint not null references public.rooms(id), school_id uuid not null,
  status text default 'assigned' check (status in ('assigned', 'in_progress', 'bedside', 'completed')), is_sandbox boolean default false, window_start timestamptz, effective_date timestamptz, completed_at timestamptz);

\ir ../migrations/20261016190000_enforce_assignment_window_activation.sql
\ir ../migrations/20261120090000_case_started_at.sql
\ir ../migrations/20261212140000_emr_monitoring_server_state.sql

create schema t;
create function t.eq(name text, got anyelement, want anyelement) returns void language plpgsql as $$ begin if got is distinct from want then raise exception 'FAIL %: got %, wanted %', name, got, want; end if; raise notice 'ok %', name; end $$;
create function t.raises(name text, sql text, want text) returns void language plpgsql as $$ begin
  begin execute sql; exception when others then if sqlerrm like want then raise notice 'ok %', name; return; end if; raise exception 'FAIL %: raised % (wanted %)', name, sqlerrm, want; end;
  raise exception 'FAIL %: did not raise', name; end $$;

-- a1/a2/tu: school A learners; b1: school B learner; ca: school A admin; cb: school B admin; sa: super admin
insert into public.profiles values
  ('00000000-0000-0000-0000-0000000000a1', 'student', '00000000-0000-0000-0000-00000000000a'),
  ('00000000-0000-0000-0000-0000000000a2', 'student', '00000000-0000-0000-0000-00000000000a'),
  ('00000000-0000-0000-0000-0000000000f1', 'test_user', '00000000-0000-0000-0000-00000000000a'),
  ('00000000-0000-0000-0000-0000000000b1', 'student', '00000000-0000-0000-0000-00000000000b'),
  ('00000000-0000-0000-0000-0000000000ca', 'school_admin', '00000000-0000-0000-0000-00000000000a'),
  ('00000000-0000-0000-0000-0000000000cb', 'school_admin', '00000000-0000-0000-0000-00000000000b'),
  ('00000000-0000-0000-0000-0000000000d1', 'super_admin', '00000000-0000-0000-0000-00000000000a');
insert into public.rooms values (1, 'R1'), (2, 'R2'), (3, 'R3'), (4, 'R4'), (5, 'R5');
create function t.sa_save(p_room bigint, p_cfg jsonb) returns integer language sql as $$
  select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000d1', p_room, p_cfg, coalesce((select config_version from public.emr_monitoring_room_configs where room_id = p_room), 0)) $$;
create function t.asg(p_id text, p_user text, p_room bigint, p_status text default 'assigned') returns void language sql as $$
  insert into public.student_room_assignments (id, student_id, room_id, school_id, status)
  select p_id::uuid, p_user::uuid, p_room, school_id, p_status from public.profiles where id = p_user::uuid $$;
create function t.open(p_assignment text, p_user text default '00000000-0000-0000-0000-0000000000a1') returns jsonb language sql as $$ select public.emr_monitoring_open_attempt(p_user::uuid, p_assignment::uuid) $$;
create function t.n(p_assignment text) returns bigint language sql as $$ select count(*) from public.emr_monitoring_attempts where assignment_id = p_assignment::uuid $$;

-- ---------- pre-migration state (7: existing frozen traces are preserved, no backfill) ----------
select t.sa_save(5, '{"enabled":true,"marker":"pre"}'::jsonb);
select t.asg('50000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 5, 'in_progress');
select t.eq('pre: old code captured on first open', (t.open('50000000-0000-0000-0000-000000000001') #>> '{config,marker}'), 'pre');
select t.asg('50000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a1', 5, 'in_progress'); -- started, never opened
create table t.pre_rows as select * from public.emr_monitoring_attempts;

\ir ../migrations/20261212230000_emr_monitoring_freeze_at_case_start.sql
-- -v with_20261213010000=1: run every check below on top of the next migration too (reads wait for a pending completion).
\if :{?with_20261213010000}
\ir ../migrations/20261213010000_emr_monitoring_read_waits_for_completion.sql
\endif

select t.eq('7 existing frozen trace kept byte-for-byte', (select count(*) from public.emr_monitoring_attempts a join t.pre_rows p using (assignment_id)
  where (a.*)::text = (p.*)::text), 1::bigint);
select t.eq('7 no backfill for a started assignment that never captured', t.n('50000000-0000-0000-0000-000000000002'), 0::bigint);
select t.eq('7 ...and it stays not enabled', t.open('50000000-0000-0000-0000-000000000002'), '{"enabled": false}'::jsonb);
select t.eq('7 ...still no row after the read', t.n('50000000-0000-0000-0000-000000000002'), 0::bigint);
select t.eq('7 preserved trace still opens with its frozen settings', (t.open('50000000-0000-0000-0000-000000000001') #>> '{config,marker}'), 'pre');

-- ---------- 1: delayed first open ----------
select t.eq('1 v1 saved', t.sa_save(1, '{"enabled":true,"marker":"v1"}'::jsonb), 1);
select t.asg('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 1);
select t.eq('1 assigned, not started: not enabled', t.open('10000000-0000-0000-0000-000000000001'), '{"enabled": false}'::jsonb);
select t.eq('1 ...and the read created nothing', t.n('10000000-0000-0000-0000-000000000001'), 0::bigint);
update public.student_room_assignments set status = 'in_progress' where id = '10000000-0000-0000-0000-000000000001'; -- Case Start
select t.eq('1 captured at Case Start (before any open)', t.n('10000000-0000-0000-0000-000000000001'), 1::bigint);
select t.eq('1 clock origin = case_started_at', (select t2.started_at = a.case_started_at from public.emr_monitoring_attempts t2 join public.student_room_assignments a on a.id = t2.assignment_id where a.id = '10000000-0000-0000-0000-000000000001'), true);
select t.eq('1 v2 saved after start, before first open', t.sa_save(1, '{"enabled":true,"marker":"v2"}'::jsonb), 2);
select pg_sleep(1.3);
select t.eq('1 first open gets v1', (t.open('10000000-0000-0000-0000-000000000001') #>> '{config,marker}'), 'v1');
select t.eq('1 ...configVersion 1', (t.open('10000000-0000-0000-0000-000000000001') ->> 'configVersion')::int, 1);
select t.eq('1 elapsed counts from Case Start, not from the first open', (t.open('10000000-0000-0000-0000-000000000001') ->> 'elapsedSec')::float8 >= 1.3, true);
select t.eq('1 repeat open: same v1, one row', ((t.open('10000000-0000-0000-0000-000000000001') #>> '{config,marker}'), t.n('10000000-0000-0000-0000-000000000001'))::text, '(v1,1)');

-- ---------- 2: OFF -> ON and ON -> OFF mid-case ----------
select t.sa_save(2, '{"enabled":false,"marker":"off"}'::jsonb);
select t.asg('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 2, 'in_progress');
select t.eq('2 started while OFF: nothing captured', t.n('20000000-0000-0000-0000-000000000001'), 0::bigint);
select t.sa_save(2, '{"enabled":true,"marker":"on"}'::jsonb);
select t.eq('2 turned ON mid-case: open still not enabled', t.open('20000000-0000-0000-0000-000000000001'), '{"enabled": false}'::jsonb);
select t.eq('2 ...again after reload', t.open('20000000-0000-0000-0000-000000000001'), '{"enabled": false}'::jsonb);
select t.eq('2 ...no row ever created by a read', t.n('20000000-0000-0000-0000-000000000001'), 0::bigint);
update public.student_room_assignments set status = 'bedside' where id = '20000000-0000-0000-0000-000000000001';
update public.student_room_assignments set status = 'in_progress' where id = '20000000-0000-0000-0000-000000000001';
select t.eq('2 resume after ON does not capture', t.n('20000000-0000-0000-0000-000000000001'), 0::bigint);
select t.asg('20000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a1', 3, 'in_progress'); -- room 3: no config at all
select t.sa_save(3, '{"enabled":true}'::jsonb);
select t.eq('2 unconfigured at start, configured ON later: not enabled', (t.open('20000000-0000-0000-0000-000000000002'), t.n('20000000-0000-0000-0000-000000000002'))::text, '("{""enabled"": false}",0)');
select t.sa_save(4, '{"enabled":true,"marker":"on4"}'::jsonb);
select t.asg('20000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000a1', 4);
update public.student_room_assignments set status = 'in_progress' where id = '20000000-0000-0000-0000-000000000003';
select t.sa_save(4, '{"enabled":false}'::jsonb);
select t.eq('2 ON -> OFF mid-case: this attempt stays ON', (t.open('20000000-0000-0000-0000-000000000003') #>> '{config,marker}'), 'on4');

-- ---------- 6: idempotence (concurrent starts are checked by the runner with two sessions) ----------
select t.sa_save(1, '{"enabled":true,"marker":"v3"}'::jsonb);
create table t.before6 as select * from public.emr_monitoring_attempts where assignment_id = '10000000-0000-0000-0000-000000000001';
update public.student_room_assignments set status = 'in_progress' where id = '10000000-0000-0000-0000-000000000001';
update public.student_room_assignments set status = 'bedside' where id = '10000000-0000-0000-0000-000000000001';
update public.student_room_assignments set status = 'in_progress' where id = '10000000-0000-0000-0000-000000000001';
update public.student_room_assignments set status = 'assigned' where id = '10000000-0000-0000-0000-000000000001';
update public.student_room_assignments set status = 'in_progress' where id = '10000000-0000-0000-0000-000000000001';
select t.eq('6 repeated start / pause / resume: one row, unchanged', (select count(*) from public.emr_monitoring_attempts a join t.before6 b using (assignment_id) where (a.*)::text = (b.*)::text), 1::bigint);
select t.eq('6 ...still v1', (t.open('10000000-0000-0000-0000-000000000001') #>> '{config,marker}'), 'v1');
select t.asg('60000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 1, 'in_progress');
select t.eq('6 created already in_progress: captured once at insert with the server start', (select (count(*), bool_and(t2.started_at = a.case_started_at))::text from public.emr_monitoring_attempts t2 join public.student_room_assignments a on a.id = t2.assignment_id where a.id = '60000000-0000-0000-0000-000000000001'), '(1,t)');
-- real window trigger: a scheduled assignment cannot start early, so nothing is captured
insert into public.student_room_assignments (id, student_id, room_id, school_id, window_start) values ('60000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a', now() + interval '1 hour');
select t.raises('6 early start refused by the window trigger', $q$update public.student_room_assignments set status = 'in_progress' where id = '60000000-0000-0000-0000-000000000002'$q$, 'assignment_not_active%');
select t.eq('6 ...nothing captured', t.n('60000000-0000-0000-0000-000000000002'), 0::bigint);

-- ---------- 3: new attempt picks up the current edits ----------
select t.asg('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 1, 'in_progress');
select t.eq('3 new attempt gets the current version', ((t.open('30000000-0000-0000-0000-000000000001') #>> '{config,marker}'), (t.open('30000000-0000-0000-0000-000000000001') ->> 'configVersion'))::text, '(v3,3)');
select t.eq('3 old attempt unchanged', (t.open('10000000-0000-0000-0000-000000000001') #>> '{config,marker}'), 'v1');

-- ---------- 4: completion settles in the same statement ----------
update public.student_room_assignments set status = 'completed' where id = '10000000-0000-0000-0000-000000000001';
select t.eq('4 ended_at = completed_at, without any read', (select t2.ended_at = a.completed_at from public.emr_monitoring_attempts t2 join public.student_room_assignments a on a.id = t2.assignment_id where a.id = '10000000-0000-0000-0000-000000000001'), true);
create table t.r1 as select t.open('10000000-0000-0000-0000-000000000001') j;
select pg_sleep(1.1);
select t.eq('4 reload identical (frozen config, version, elapsed, ended)', t.open('10000000-0000-0000-0000-000000000001'), (select j from t.r1));
select t.eq('4 elapsed = completed_at - case_started_at', (select round(((j ->> 'elapsedSec')::numeric), 3) from t.r1), (select round(extract(epoch from completed_at - case_started_at)::numeric, 3) from public.student_room_assignments where id = '10000000-0000-0000-0000-000000000001'));
select t.eq('4 ended and still viewable with v1', ((select j ->> 'ended' from t.r1), (select j #>> '{config,marker}' from t.r1))::text, '(true,v1)');
update public.student_room_assignments set status = 'completed', completed_at = completed_at + interval '1 hour' where id = '10000000-0000-0000-0000-000000000001';
update public.student_room_assignments set status = 'in_progress' where id = '10000000-0000-0000-0000-000000000001';
select t.eq('4 later writes cannot move the stop or restart the trace', t.open('10000000-0000-0000-0000-000000000001'), (select j from t.r1));
select t.raises('4 no fetal events after completion', $q$select public.emr_monitoring_harness_cas_fetal('00000000-0000-0000-0000-0000000000d1', '10000000-0000-0000-0000-000000000001', '{"prerequisiteAtSec":null,"orderAtSec":null,"connectedAtSec":null}'::jsonb, '{"prerequisiteAtSec":null,"orderAtSec":1,"connectedAtSec":null}'::jsonb)$q$, 'attempt_ended');

-- ---------- pre-start clamp: nothing before Case Start ----------
select t.asg('70000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 2);
insert into public.emr_monitoring_attempts (assignment_id, student_id, school_id, room_id, frozen_config, frozen_config_version, started_at)
  values ('70000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 2, '{"enabled":true}', 1, clock_timestamp() + interval '1 hour'); -- clock skew fixture
select t.eq('clamp: an origin in the future reads 0, never negative', (t.open('70000000-0000-0000-0000-000000000001') ->> 'elapsedSec')::float8, 0::float8);

-- ---------- 5: isolation (identical denial, no existence leak) ----------
select t.raises('5 classmate', $q$select t.open('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a2')$q$, 'forbidden');
select t.raises('5 other-school learner', $q$select t.open('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1')$q$, 'forbidden');
select t.raises('5 same-school admin', $q$select t.open('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000ca')$q$, 'forbidden');
select t.raises('5 other-school admin', $q$select t.open('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000cb')$q$, 'forbidden');
select t.raises('5 super admin as learner', $q$select t.open('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1')$q$, 'forbidden');
select t.raises('5 unknown assignment looks the same', $q$select t.open('3fffffff-0000-0000-0000-000000000001')$q$, 'forbidden');
select t.raises('5 classmate on a not-enabled assignment looks the same', $q$select t.open('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a2')$q$, 'forbidden');
select t.raises('5 learner cannot save', $q$select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000a1', 1, '{"enabled":true}'::jsonb, 3)$q$, 'forbidden');
select t.raises('5 school admin cannot save', $q$select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000ca', 1, '{"enabled":true}'::jsonb, 3)$q$, 'forbidden');
select t.eq('5 trigger function not executable by clients', has_function_privilege('authenticated', 'public.emr_monitoring_capture_at_case_start()', 'execute'), false);
select t.eq('5 open not executable by clients', has_function_privilege('authenticated', 'public.emr_monitoring_open_attempt(uuid, uuid)', 'execute') or has_function_privilege('anon', 'public.emr_monitoring_open_attempt(uuid, uuid)', 'execute'), false);
select t.eq('5 service role can open', has_function_privilege('service_role', 'public.emr_monitoring_open_attempt(uuid, uuid)', 'execute'), true);
select 'emr monitoring freeze at case start: ok';

\if :{?with_20261213010000}
select count(*) as n_att_before, string_agg((a.*)::text, '|' order by assignment_id) as att_rows_before from public.emr_monitoring_attempts a \gset
\ir ../rollbacks/20261213010000_emr_monitoring_read_waits_for_completion_rollback.sql
select t.eq('rollback 20261213010000: open/harness no longer take the assignment row lock', (select bool_and(position('for share' in pg_get_functiondef(f)) = 0) from unnest(array[
  'public.emr_monitoring_open_attempt(uuid,uuid)'::regprocedure, 'public.emr_monitoring_harness_state(uuid,uuid)'::regprocedure, 'public.emr_monitoring_harness_cas_fetal(uuid,uuid,jsonb,jsonb)'::regprocedure]) f), true);
select t.eq('rollback 20261213010000: attempt rows kept byte-for-byte', (select string_agg((a.*)::text, '|' order by assignment_id) from public.emr_monitoring_attempts a), :'att_rows_before');
select t.eq('rollback 20261213010000: restored open still serves the frozen attempt', (t.open('30000000-0000-0000-0000-000000000001') ->> 'enabled')::boolean, true);
select t.eq('rollback 20261213010000: restored functions still service-role only', has_function_privilege('authenticated', 'public.emr_monitoring_open_attempt(uuid, uuid)', 'execute')
  or has_function_privilege('authenticated', 'public.emr_monitoring_harness_state(uuid, uuid)', 'execute') or has_function_privilege('authenticated', 'public.emr_monitoring_harness_cas_fetal(uuid, uuid, jsonb, jsonb)', 'execute'), false);
\endif
\ir ../rollbacks/20261212230000_emr_monitoring_freeze_at_case_start_rollback.sql
select t.eq('rollback: trigger and capture function gone', (select count(*) from pg_trigger where tgname = 'emr_monitoring_capture_at_case_start') = 0 and to_regprocedure('public.emr_monitoring_capture_at_case_start()') is null, true);
select t.eq('rollback: attempts kept', (select count(*) from public.emr_monitoring_attempts) > 0, true);
select t.eq('rollback: previous open restored (captures on first open again)', (t.open('20000000-0000-0000-0000-000000000001') ->> 'enabled')::boolean, true);
\ir ../rollbacks/20261212140000_emr_monitoring_server_state_rollback.sql
select t.eq('rollback: base rollback still clean', to_regclass('public.emr_monitoring_attempts') is null, true);
select 'emr monitoring freeze at case start rollback: ok';
