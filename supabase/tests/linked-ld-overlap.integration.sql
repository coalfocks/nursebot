-- Two-session OVERLAP tests for linked L&D run transitions (20261212200000), THROWAWAY Postgres only (see run-linked-ld-overlap.sh).
-- Synthetic data only. Every action runs in a REAL second/third backend through dblink (sessions c1, c2), impersonated exactly as
-- PostgREST does (request.jwt.claim.sub + SET ROLE authenticated). Sequencing is deterministic:
--   * the "holder" session runs BEGIN; <action>; and keeps its transaction open,
--   * the other session sends its action asynchronously; the harness waits until that backend is either finished ('done') or
--     waiting on a lock in pg_stat_activity ('blocked'), bounded at 5 s ('timeout'),
--   * then the holder COMMITs or ROLLs BACK and the waiting session's result is collected.
-- Remote sessions run with lock_timeout 6 s, statement_timeout 20 s and deadlock_timeout 200 ms, so a hang or a deadlock turns into
-- an error result (and a FAIL) instead of blocking the run. Every result is checked for "no error".
\set ON_ERROR_STOP on
\set VERBOSITY terse
create extension if not exists dblink;

create schema if not exists t;
create or replace function t.ok(c boolean, label text) returns void language plpgsql as $$ begin
  if c is not true then
    if coalesce(current_setting('t.keep_going', true), '') = '1' then raise notice 'FAIL: %', label; return; end if;
    raise exception 'FAIL: %', label;
  end if;
  raise notice 'ok: %', label; end $$;

insert into public.schools (id, name) values ('a0000000-0000-4000-8000-0000000000a1', 'School A') on conflict do nothing;
insert into public.profiles (id, email, role, school_id)
  select format('b0000000-0000-4000-8000-%s', lpad((200 + i)::text, 12, '0'))::uuid, format('race%s@example.test', i), 'student', 'a0000000-0000-4000-8000-0000000000a1'
  from generate_series(1, 40) i on conflict do nothing;
\i supabase/preview/linked-ld/demo-chains.sql

create schema if not exists o;
create table if not exists o.conns (name text primary key, pid int);
create or replace function o.u(i int) returns uuid language sql immutable as $$ select format('b0000000-0000-4000-8000-%s', lpad((200 + i)::text, 12, '0'))::uuid $$;
create or replace function o.chain() returns uuid language sql immutable as $$ select 'c0000004-0000-4000-8000-000000000004'::uuid $$;
create or replace function o.att(p_run uuid, k int) returns uuid language sql as $$ select id from public.linked_case_stage_attempts where run_id = p_run and stage_index = k $$;

-- SQL text of each call
create or replace function o.s_start() returns text language sql as $$ select format('select public.linked_start_run(%L)', o.chain()) $$;
create or replace function o.s_complete(att uuid) returns text language sql as $$ select format('select public.linked_complete_stage(%L)', att) $$;
create or replace function o.s_abandon(run uuid) returns text language sql as $$ select format('select public.linked_abandon_run(%L)', run) $$;
create or replace function o.s_open(run uuid, k int) returns text language sql as $$ select format('select public.linked_open_stage(%L, %s)', run, k) $$;
create or replace function o.s_record(att uuid, eid text) returns text language sql as $$
  select format('select public.linked_record(%L, %L, ''note'', ''signed'', %L, null, ''{"label":"[PLACEHOLDER] race note"}''::jsonb)', att, eid, eid) $$;

-- a session = a real backend, impersonating learner u
create or replace function o.connect(n text, u uuid) returns void language plpgsql as $$
begin
  if n = any(coalesce(dblink_get_connections(), '{}')) then perform dblink_disconnect(n); end if;
  perform dblink_connect(n, format('dbname=%s user=postgres application_name=ldrace_%s', current_database(), n));
  insert into o.conns values (n, (select p from dblink(n, 'select pg_backend_pid()') as x(p int))) on conflict (name) do update set pid = excluded.pid;
  perform dblink_exec(n, 'set lock_timeout = ''6s''');
  perform dblink_exec(n, 'set statement_timeout = ''20s''');
  perform dblink_exec(n, 'set deadlock_timeout = ''200ms''');
  perform dblink_exec(n, 'set client_min_messages = warning');
  perform dblink_exec(n, format('set request.jwt.claim.sub = %L', u));
  perform dblink_exec(n, 'set role authenticated');
end $$;
create or replace function o.close(n text) returns void language plpgsql as $$
begin if n = any(coalesce(dblink_get_connections(), '{}')) then perform dblink_disconnect(n); end if; end $$;
create or replace function o.exec(n text, cmd text) returns text language plpgsql as $$ begin return dblink_exec(n, cmd); end $$;
-- synchronous call; a remote error comes back as {"error": ...}
create or replace function o.q(n text, q text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  select x.r into r from dblink(n, q) as x(r jsonb);
  return r;
exception when others then return jsonb_build_object('error', sqlerrm, 'sqlstate', sqlstate);
end $$;
create or replace function o.send(n text, q text) returns void language plpgsql as $$ begin perform dblink_send_query(n, q); end $$;
-- 'done' | 'blocked' (waiting on a heavyweight lock) | 'timeout' (neither within 5 s)
create or replace function o.wait(n text) returns text language plpgsql as $$
declare i int := 0; v_pid int := (select pid from o.conns where name = n);
begin
  loop
    if dblink_is_busy(n) = 0 then return 'done'; end if;
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity a where a.pid = v_pid and a.wait_event_type = 'Lock') then return 'blocked'; end if;
    i := i + 1; if i > 100 then return 'timeout'; end if;
    perform pg_sleep(0.05);
  end loop;
end $$;
create or replace function o.result(n text) returns jsonb language plpgsql as $$
declare i int := 0; r jsonb; msg text;
begin
  while dblink_is_busy(n) = 1 loop
    i := i + 1; if i > 500 then return jsonb_build_object('error', 'harness_timeout'); end if;
    perform pg_sleep(0.05);
  end loop;
  select x.r into r from dblink_get_result(n, false) as x(r jsonb);
  msg := dblink_error_message(n);
  perform 1 from dblink_get_result(n, false) as x(r jsonb);   -- drain the terminating empty result
  if r is null and msg is distinct from 'OK' then return jsonb_build_object('error', msg); end if;
  return r;
end $$;
create or replace function o.noerr(variadic rs jsonb[]) returns boolean language sql as $$ select bool_and(r is not null and not (r ? 'error')) from unnest(rs) r $$;

-- state of a run: status + each stage (attempt status, frozen?, assignment status) + ledger rows
create or replace function o.snap(p_run uuid) returns jsonb language sql as $$
  select jsonb_build_object('run_no', r.run_no, 'run', r.status, 'finished', r.finished_at is not null, 'ledger', (select count(*) from public.linked_case_ledger l where l.run_id = r.id),
    'stages', coalesce((select jsonb_agg(jsonb_build_object('k', a.stage_index, 'att', a.status, 'frozen', a.frozen_sha is not null, 'asg', s.status) order by a.stage_index)
                        from public.linked_case_stage_attempts a join public.student_room_assignments s on s.id = a.assignment_id where a.run_id = r.id), '[]'))
  from public.linked_case_runs r where r.id = p_run $$;
create or replace function o.stage(p_run uuid, k int) returns jsonb language sql as $$ select e from jsonb_array_elements(o.snap(p_run) -> 'stages') e where (e ->> 'k')::int = k $$;
create or replace function o.shas(p_run uuid) returns text language sql as $$
  select string_agg(coalesce(frozen_sha, '-') || '/' || coalesce(opening_history_sha, '-'), ',' order by stage_index) from public.linked_case_stage_attempts where run_id = p_run $$;
create or replace function o.info(label text, v jsonb) returns void language plpgsql as $$ begin raise notice 'info: % %', label, v; end $$;

-- a run for learner u with stages 1..upto open (one learner order in A; stages < upto completed)
create or replace function o.prep(u uuid, upto int) returns uuid language plpgsql as $$
declare r jsonb; run uuid;
begin
  perform o.connect('S', u);
  r := o.q('S', o.s_start()); run := (r ->> 'run_id')::uuid;
  if run is null then raise exception 'prep: start failed %', r; end if;
  r := o.q('S', format('select public.linked_record(%L, %L, ''order'', ''ordered'', ''key'', null, ''{"label":"Key order"}''::jsonb)', o.att(run, 1), 'key-' || left(run::text, 8)));
  for k in 1 .. upto - 1 loop
    r := o.q('S', o.s_complete(o.att(run, k)));
    r := o.q('S', o.s_open(run, k + 1));
    if not (r ->> 'opened')::boolean then raise exception 'prep: open % failed %', k + 1, r; end if;
  end loop;
  perform o.close('S');
  return run;
end $$;

-- ================================================================================= 1. abandon held, the other tab completes the stage
-- (Connor's scenario 1). Abandon wins: the waiting complete is rejected and writes nothing, for A, B and C.
do $$
declare u uuid; run uuid; att uuid; r1 jsonb; r2 jsonb; r3 jsonb; st text; before text; lbl text; n0 bigint;
begin
  for k in 1 .. 3 loop
    lbl := 'S1/' || chr(64 + k) || ': ';
    u := o.u(k); run := o.prep(u, k); att := o.att(run, k); before := o.shas(run); n0 := (o.snap(run) ->> 'ledger')::bigint;
    perform o.connect('c1', u); perform o.connect('c2', u);
    perform o.exec('c1', 'begin');
    r1 := o.q('c1', o.s_abandon(run));
    perform o.send('c2', o.s_complete(att));
    st := o.wait('c2');
    perform o.exec('c1', 'commit');
    r2 := o.result('c2');
    r3 := o.q('c2', o.s_complete(att));   -- a later retry of the stale complete
    perform o.info(lbl || 'wait=' || st || ' abandon/complete/retry', jsonb_build_array(r1, r2, r3));
    perform o.info(lbl || 'final', o.snap(run));
    perform t.ok(st = 'blocked', lbl || 'the complete waits behind the uncommitted abandon (it does not read a stale "active")');
    perform t.ok(o.noerr(r1, r2, r3), lbl || 'no error, no deadlock, no lock timeout');
    perform t.ok((r1 ->> 'abandoned')::boolean and (r1 ->> 'changed')::boolean, lbl || 'abandon reports abandoned + changed');
    perform t.ok(r2 ->> 'reason' = 'run_not_active' and not coalesce((r2 ->> 'completed')::boolean, true), lbl || 'the waiting complete is rejected cleanly (run_not_active)');
    perform t.ok(r3 ->> 'reason' = 'run_not_active', lbl || 'a later retry of that complete is rejected too');
    perform t.ok(o.snap(run) ->> 'run' = 'abandoned', lbl || 'run ends ABANDONED (stage ' || chr(64 + k) || ' complete never flips it)');
    perform t.ok(o.stage(run, k) = jsonb_build_object('k', k, 'att', 'open', 'frozen', false, 'asg', 'in_progress'),
                 lbl || 'stage ' || chr(64 + k) || ': no freeze row, assignment NOT finalised (still in_progress)');
    perform t.ok(o.shas(run) = before and (o.snap(run) ->> 'ledger')::bigint = n0, lbl || 'earlier frozen hashes and the ledger are unchanged');
    perform o.close('c1'); perform o.close('c2');
  end loop;
end $$;

-- ================================================================================= 2. complete held, the other tab abandons
do $$
declare u uuid; run uuid; att uuid; r1 jsonb; r2 jsonb; r3 jsonb; st text; lbl text; fin timestamptz;
begin
  for k in 1 .. 3 loop
    lbl := 'S2/' || chr(64 + k) || ': ';
    u := o.u(3 + k); run := o.prep(u, k); att := o.att(run, k);
    perform o.connect('c1', u); perform o.connect('c2', u);
    perform o.exec('c1', 'begin');
    r1 := o.q('c1', o.s_complete(att));
    perform o.send('c2', o.s_abandon(run));
    st := o.wait('c2');
    perform o.exec('c1', 'commit');
    r2 := o.result('c2');
    perform o.info(lbl || 'wait=' || st || ' complete/abandon', jsonb_build_array(r1, r2));
    perform o.info(lbl || 'final', o.snap(run));
    perform t.ok(st = 'blocked', lbl || 'the abandon waits behind the uncommitted complete');
    perform t.ok(o.noerr(r1, r2), lbl || 'no error, no deadlock, no lock timeout');
    perform t.ok((r1 ->> 'completed')::boolean and (r1 ->> 'changed')::boolean, lbl || 'the complete commits');
    perform t.ok(o.stage(run, k) = jsonb_build_object('k', k, 'att', 'completed', 'frozen', true, 'asg', 'completed'), lbl || 'stage frozen and its assignment completed');
    if k < 3 then
      perform t.ok((r2 ->> 'abandoned')::boolean and (r2 ->> 'changed')::boolean and o.snap(run) ->> 'run' = 'abandoned'
                   and o.att(run, k + 1) is null, lbl || 'then the abandon applies: run abandoned, the completed stage stays frozen, no later stage opened');
    else
      select finished_at into fin from public.linked_case_runs where id = run;
      r3 := o.q('c2', o.s_abandon(run));
      perform t.ok(not (r2 ->> 'abandoned')::boolean and r2 ->> 'reason' = 'run_completed' and not (r2 ->> 'changed')::boolean and o.snap(run) ->> 'run' = 'completed',
                   lbl || 'the abandon of a COMPLETED run is rejected (run_completed) and changes nothing');
      perform t.ok(r3 ->> 'reason' = 'run_completed' and (select finished_at from public.linked_case_runs where id = run) = fin, lbl || 'a later abandon is rejected too; finished_at unchanged');
    end if;
    perform o.close('c1'); perform o.close('c2');
  end loop;
end $$;

-- ================================================================================= 3. rollback paths + idempotent abandon + double complete
do $$
declare u uuid; run uuid; att uuid; r1 jsonb; r2 jsonb; r3 jsonb; st text; sha text; fin timestamptz;
begin
  -- 3a. a rolled-back complete leaves nothing: no freeze, assignment unchanged, run active; the stage completes later as normal
  u := o.u(7); run := o.prep(u, 2); att := o.att(run, 2);
  perform o.connect('c1', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_complete(att)); perform o.exec('c1', 'rollback');
  perform t.ok((r1 ->> 'changed')::boolean and o.snap(run) ->> 'run' = 'active' and o.stage(run, 2) = '{"k":2,"att":"open","frozen":false,"asg":"in_progress"}'::jsonb,
               'S3a: rolled-back complete of B: no freeze, assignment in_progress, run active');
  r2 := o.q('c1', o.s_complete(att));
  perform t.ok((r2 ->> 'completed')::boolean and (r2 ->> 'changed')::boolean and o.stage(run, 2) ->> 'att' = 'completed', 'S3a: B then completes normally');

  -- 3b. a rolled-back abandon leaves the run active and completable
  u := o.u(8); run := o.prep(u, 3); att := o.att(run, 3);
  perform o.connect('c1', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_abandon(run)); perform o.exec('c1', 'rollback');
  perform t.ok((r1 ->> 'abandoned')::boolean and o.snap(run) ->> 'run' = 'active' and not (o.snap(run) ->> 'finished')::boolean, 'S3b: rolled-back abandon: run still active, not finished');
  r2 := o.q('c1', o.s_complete(att));
  perform t.ok((r2 ->> 'completed')::boolean and (r2 ->> 'run_completed')::boolean and o.snap(run) ->> 'run' = 'completed', 'S3b: the run is still completable (C completes, run completed)');

  -- 3c. abandon held, complete of C waiting, abandon ROLLED BACK -> the complete proceeds
  u := o.u(9); run := o.prep(u, 3); att := o.att(run, 3);
  perform o.connect('c1', u); perform o.connect('c2', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_abandon(run));
  perform o.send('c2', o.s_complete(att)); st := o.wait('c2');
  perform o.exec('c1', 'rollback'); r2 := o.result('c2');
  perform o.info('S3c: wait=' || st, jsonb_build_array(r1, r2, o.snap(run)));
  perform t.ok(st = 'blocked' and o.noerr(r2) and (r2 ->> 'completed')::boolean and (r2 ->> 'changed')::boolean and o.snap(run) ->> 'run' = 'completed',
               'S3c: abandon rolled back -> the waiting complete of C proceeds and completes the run');

  -- 3d. complete of C held, abandon waiting, complete ROLLED BACK -> the abandon proceeds; C stays unfrozen and unfinalised
  u := o.u(10); run := o.prep(u, 3); att := o.att(run, 3);
  perform o.connect('c1', u); perform o.connect('c2', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_complete(att));
  perform o.send('c2', o.s_abandon(run)); st := o.wait('c2');
  perform o.exec('c1', 'rollback'); r2 := o.result('c2');
  perform o.info('S3d: wait=' || st, jsonb_build_array(r1, r2, o.snap(run)));
  perform t.ok(st = 'blocked' and o.noerr(r2) and (r2 ->> 'abandoned')::boolean and o.snap(run) ->> 'run' = 'abandoned'
               and o.stage(run, 3) = '{"k":3,"att":"open","frozen":false,"asg":"in_progress"}'::jsonb,
               'S3d: complete rolled back -> the waiting abandon proceeds; C not frozen, its assignment not finalised');

  -- 3e. abandon is idempotent: a second abandon (other tab) reports abandoned without changing anything
  select finished_at into fin from public.linked_case_runs where id = run;
  r3 := o.q('c2', o.s_abandon(run));
  perform t.ok((r3 ->> 'abandoned')::boolean and not (r3 ->> 'changed')::boolean and (select finished_at from public.linked_case_runs where id = run) = fin,
               'S3e: second abandon = {abandoned: true, changed: false}; finished_at unchanged');
  -- abandon of an active run that already completed A and B: A/B stay frozen, C stays open and unfinalised (checked in S2/A, S2/B, S3d)
  r3 := o.q('c2', o.s_abandon(o.prep(o.u(30), 1)));
  perform t.ok(r3 ->> 'reason' = 'not_your_run' and not (r3 ->> 'abandoned')::boolean, 'S3e: abandoning another learner''s run is rejected (not_your_run)');

  -- 3f. two tabs complete the SAME stage at once: one freezes, the other waits and gets the same hash, changed = false
  u := o.u(11); run := o.prep(u, 1); att := o.att(run, 1);
  perform o.connect('c1', u); perform o.connect('c2', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_complete(att));
  perform o.send('c2', o.s_complete(att)); st := o.wait('c2');
  perform o.exec('c1', 'commit'); r2 := o.result('c2');
  sha := (select frozen_sha from public.linked_case_stage_attempts where id = att);
  perform t.ok(st = 'blocked' and o.noerr(r1, r2) and (r1 ->> 'changed')::boolean and not (r2 ->> 'changed')::boolean
               and r1 ->> 'frozen_sha' = sha and r2 ->> 'frozen_sha' = sha, 'S3f: double complete: one freeze, the second waits and returns the same sha (changed = false)');
  perform o.close('c1'); perform o.close('c2');
end $$;

-- ================================================================================= 4. double start (Connor's scenario 2, part 1)
do $$
declare u uuid; r1 jsonb; r2 jsonb; st text; run uuid; nbad int := 0; ncreated int; i int;
begin
  -- 4a. two starts at once for a learner with no run: exactly one run, no duplicate-key error, both callers get it
  u := o.u(12);
  perform o.connect('c1', u); perform o.connect('c2', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_start());
  perform o.send('c2', o.s_start()); st := o.wait('c2');
  perform o.exec('c1', 'commit'); r2 := o.result('c2');
  perform o.info('S4a: wait=' || st, jsonb_build_array(r1, r2));
  perform t.ok(st = 'blocked', 'S4a: the second start waits for the first (serialised per learner + chain)');
  perform t.ok(o.noerr(r1, r2), 'S4a: no duplicate-key error (or any error)');
  perform t.ok((r1 ->> 'created')::boolean and not coalesce((r2 ->> 'created')::boolean, true) and r1 ->> 'run_id' = r2 ->> 'run_id',
               'S4a: first creates run 1, second returns the SAME run (created = false)');
  perform t.ok((select count(*) from public.linked_case_runs where learner_id = u) = 1 and (select count(*) from public.linked_case_runs where learner_id = u and status = 'active') = 1
               and (select count(*) from public.linked_case_stage_attempts a join public.linked_case_runs r on r.id = a.run_id where r.learner_id = u) = 1,
               'S4a: exactly one run, one active run, one stage-A attempt');

  -- 4b. double start after an abandon: exactly one NEW run (run 2)
  run := (r1 ->> 'run_id')::uuid;
  perform o.q('c1', o.s_abandon(run));
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_start());
  perform o.send('c2', o.s_start()); st := o.wait('c2');
  perform o.exec('c1', 'commit'); r2 := o.result('c2');
  perform t.ok(st = 'blocked' and o.noerr(r1, r2) and (r1 ->> 'run_no')::int = 2 and (r1 ->> 'created')::boolean and r2 ->> 'run_id' = r1 ->> 'run_id'
               and not (r2 ->> 'created')::boolean and (select count(*) from public.linked_case_runs where learner_id = u) = 2
               and (select count(*) from public.linked_case_runs where learner_id = u and status = 'active') = 1,
               'S4b: double start after abandon -> exactly one new run (run 2), both callers get it');

  -- 4c. unsequenced bursts: both sessions fire start at the same moment, 15 rounds (abandon between rounds)
  u := o.u(13);
  perform o.connect('c1', u); perform o.connect('c2', u);
  for i in 1 .. 15 loop
    perform o.send('c1', o.s_start()); perform o.send('c2', o.s_start());
    r1 := o.result('c1'); r2 := o.result('c2');
    ncreated := coalesce((r1 ->> 'created')::boolean::int, 0) + coalesce((r2 ->> 'created')::boolean::int, 0);
    if not o.noerr(r1, r2) or ncreated <> 1 or r1 ->> 'run_id' is distinct from r2 ->> 'run_id' then
      nbad := nbad + 1; perform o.info('S4c: round ' || i, jsonb_build_array(r1, r2));
    end if;
    if r1 ->> 'run_id' is not null then perform o.q('c1', o.s_abandon((r1 ->> 'run_id')::uuid)); end if;
  end loop;
  perform t.ok(nbad = 0, 'S4c: 15 simultaneous start bursts: every round one created + one same run, no errors');
  perform t.ok((select count(*) from public.linked_case_runs where learner_id = u and status = 'active') = 0 and (select max(run_no) from public.linked_case_runs where learner_id = u) = (select count(*) from public.linked_case_runs where learner_id = u),
               'S4c: run numbers are gapless (no lost/duplicate run_no)');
  perform o.close('c1'); perform o.close('c2');
end $$;

-- ================================================================================= 5. start racing a close (Connor's scenario 2, part 2)
-- Defined behaviour: a start NEVER returns a closing or closed run. If the close commits, the waiting start creates a fresh retake;
-- if it rolls back, the start returns the still-active run. A start that ran FIRST returned a run that was active at that moment,
-- and the close that waited behind it then applies normally.
do $$
declare u uuid; run uuid; r1 jsonb; r2 jsonb; st text; lbl text; closer text; fin text;
begin
  foreach closer in array array['abandon', 'complete-C'] loop
    foreach fin in array array['commit', 'rollback'] loop
      lbl := 'S5/' || closer || '-' || fin || ': ';
      u := o.u(case closer when 'abandon' then 14 else 16 end + (fin = 'rollback')::int);
      run := o.prep(u, 3);
      perform o.connect('c1', u); perform o.connect('c2', u);
      perform o.exec('c1', 'begin');
      r1 := o.q('c1', case closer when 'abandon' then o.s_abandon(run) else o.s_complete(o.att(run, 3)) end);
      perform o.send('c2', o.s_start()); st := o.wait('c2');
      perform o.exec('c1', fin); r2 := o.result('c2');
      perform o.info(lbl || 'wait=' || st, jsonb_build_array(r1, r2, o.snap(run)));
      perform t.ok(st = 'blocked' and o.noerr(r1, r2), lbl || 'the start waits for the closing transaction; no error');
      if fin = 'commit' then
        perform t.ok(r2 ->> 'run_id' <> run::text and (r2 ->> 'created')::boolean and (r2 ->> 'run_no')::int = 2,
                     lbl || 'after the close commits the start creates a FRESH retake (run 2), never the closing run');
        perform t.ok(o.snap(run) ->> 'run' = case closer when 'abandon' then 'abandoned' else 'completed' end
                     and (select count(*) from public.linked_case_runs where learner_id = u and status = 'active') = 1, lbl || 'old run closed coherently, exactly one active run');
      else
        perform t.ok(r2 ->> 'run_id' = run::text and not (r2 ->> 'created')::boolean and o.snap(run) ->> 'run' = 'active',
                     lbl || 'after the close rolls back the start returns the still-active run');
      end if;
      perform o.close('c1'); perform o.close('c2');
    end loop;
  end loop;

  -- start FIRST (holds the active run), then the other tab closes it
  foreach closer in array array['abandon', 'complete-C'] loop
    lbl := 'S5/start-first-' || closer || ': ';
    u := o.u(case closer when 'abandon' then 18 else 19 end); run := o.prep(u, 3);
    perform o.connect('c1', u); perform o.connect('c2', u);
    perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_start());
    perform o.send('c2', case closer when 'abandon' then o.s_abandon(run) else o.s_complete(o.att(run, 3)) end); st := o.wait('c2');
    perform o.exec('c1', 'commit'); r2 := o.result('c2');
    perform o.info(lbl || 'wait=' || st, jsonb_build_array(r1, r2, o.snap(run)));
    perform t.ok(st = 'blocked' and o.noerr(r1, r2) and r1 ->> 'run_id' = run::text and not (r1 ->> 'created')::boolean,
                 lbl || 'the start returns the run while it is still active; the close waits for it; no error');
    perform t.ok(case closer when 'abandon' then (r2 ->> 'abandoned')::boolean and o.snap(run) ->> 'run' = 'abandoned'
                             else (r2 ->> 'run_completed')::boolean and o.snap(run) ->> 'run' = 'completed' end, lbl || 'then the close applies normally');
    perform o.close('c1'); perform o.close('c2');
  end loop;
end $$;

-- ================================================================================= 6. fresh retakes after each close type stay isolated
do $$
declare u uuid; run uuid; run2 uuid; old text; oldsnap jsonb; r jsonb; closer text;
begin
  foreach closer in array array['abandon', 'complete-C'] loop
    u := o.u(case closer when 'abandon' then 20 else 21 end); run := o.prep(u, 3);
    perform o.connect('c1', u); perform o.connect('c2', u);
    perform o.exec('c1', 'begin');
    perform o.q('c1', case closer when 'abandon' then o.s_abandon(run) else o.s_complete(o.att(run, 3)) end);
    perform o.send('c2', o.s_start()); perform o.wait('c2');
    perform o.exec('c1', 'commit'); r := o.result('c2'); run2 := (r ->> 'run_id')::uuid;
    old := o.shas(run); oldsnap := o.snap(run);
    r := o.q('c2', o.s_record(o.att(run2, 1), 'retake-note-1'));
    perform t.ok(run2 <> run and (r ->> 'recorded')::boolean and (o.snap(run2) ->> 'ledger')::int = 1 and o.snap(run2) -> 'stages' = '[{"k":1,"att":"open","frozen":false,"asg":"in_progress"}]'::jsonb,
                 'S6/' || closer || ': the retake has a new run id, its own stage A and its own ledger');
    perform t.ok(o.shas(run) = old and o.snap(run) = oldsnap, 'S6/' || closer || ': the old run''s frozen hashes, attempts and ledger are unchanged by the retake');
    r := o.q('c2', o.s_record(o.att(run, case closer when 'abandon' then 3 else 3 end), 'stale-after-retake'));
    perform t.ok(r ->> 'reason' in ('run_not_active', 'stage_not_open') and o.snap(run) = oldsnap, 'S6/' || closer || ': a write to the old run''s stage C is rejected');
    perform t.ok((select opening_history_sha from public.linked_case_stage_attempts where id = o.att(run2, 1)) is null
                 and (select count(*) from public.linked_case_ledger where run_id = run2 and event_id like 'key-%') = 0, 'S6/' || closer || ': nothing from the old run leaks into the retake');
    perform o.close('c1'); perform o.close('c2');
  end loop;
end $$;

-- ================================================================================= 7. no deadlocks: every pair, both orders, incl. record
-- (complete x abandon and complete x start and abandon x start are covered in 1, 2, 5; here: record x complete, record x abandon,
--  record x start, and multi-call transactions that take locks in a different order than a single call would.)
do $$
declare u uuid; run uuid; run2 uuid; att uuid; r1 jsonb; r2 jsonb; r3 jsonb; st text;
begin
  -- record held -> complete of the same stage waits, then freezes the new note
  u := o.u(22); run := o.prep(u, 2); att := o.att(run, 2);
  perform o.connect('c1', u); perform o.connect('c2', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_record(att, 'dl-note-1'));
  perform o.send('c2', o.s_complete(att)); st := o.wait('c2');
  perform o.exec('c1', 'commit'); r2 := o.result('c2');
  perform t.ok(st = 'blocked' and o.noerr(r1, r2) and (r2 ->> 'frozen_rows')::int = 1, 'S7: record held -> complete waits, then freezes the note (1 row); no deadlock');
  -- complete held -> record waits, then is rejected (stage_not_open)
  u := o.u(23); run := o.prep(u, 2); att := o.att(run, 2);
  perform o.connect('c1', u); perform o.connect('c2', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_complete(att));
  perform o.send('c2', o.s_record(att, 'dl-note-2')); st := o.wait('c2');
  perform o.exec('c1', 'commit'); r2 := o.result('c2');
  perform t.ok(st = 'blocked' and o.noerr(r1, r2) and r2 ->> 'reason' = 'stage_not_open' and (o.snap(run) ->> 'ledger')::int = 1, 'S7: complete held -> record waits, then stage_not_open, nothing written');
  -- abandon held -> record waits, then run_not_active
  u := o.u(24); run := o.prep(u, 2); att := o.att(run, 2);
  perform o.connect('c1', u); perform o.connect('c2', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_abandon(run));
  perform o.send('c2', o.s_record(att, 'dl-note-3')); st := o.wait('c2');
  perform o.exec('c1', 'commit'); r2 := o.result('c2');
  perform t.ok(st = 'blocked' and o.noerr(r1, r2) and r2 ->> 'reason' = 'run_not_active' and (o.snap(run) ->> 'ledger')::int = 1, 'S7: abandon held -> record waits, then run_not_active, nothing written');
  -- record held -> abandon waits, then applies
  u := o.u(25); run := o.prep(u, 2); att := o.att(run, 2);
  perform o.connect('c1', u); perform o.connect('c2', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_record(att, 'dl-note-4'));
  perform o.send('c2', o.s_abandon(run)); st := o.wait('c2');
  perform o.exec('c1', 'commit'); r2 := o.result('c2');
  perform t.ok(st = 'blocked' and o.noerr(r1, r2) and (r2 ->> 'abandoned')::boolean and (o.snap(run) ->> 'ledger')::int = 2, 'S7: record held -> abandon waits, then applies (note kept)');
  -- record held -> start waits (same learner + chain), then returns the active run
  u := o.u(26); run := o.prep(u, 2); att := o.att(run, 2);
  perform o.connect('c1', u); perform o.connect('c2', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_record(att, 'dl-note-5'));
  perform o.send('c2', o.s_start()); st := o.wait('c2');
  perform o.exec('c1', 'commit'); r2 := o.result('c2');
  perform t.ok(st = 'blocked' and o.noerr(r1, r2) and r2 ->> 'run_id' = run::text, 'S7: record held -> start waits, then returns the active run');
  -- multi-call transaction A: abandon + start in ONE transaction while the other tab records into the old run
  u := o.u(27); run := o.prep(u, 2); att := o.att(run, 2);
  perform o.connect('c1', u); perform o.connect('c2', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_abandon(run));
  perform o.send('c2', o.s_record(att, 'dl-note-6')); st := o.wait('c2');
  r3 := o.q('c1', o.s_start());
  perform o.exec('c1', 'commit'); r2 := o.result('c2');
  perform t.ok(st = 'blocked' and o.noerr(r1, r2, r3) and (r3 ->> 'created')::boolean and r2 ->> 'reason' = 'run_not_active',
               'S7: abandon + start in one transaction vs a record: no deadlock; retake created; the record is rejected');
  -- multi-call transaction B: record + complete in ONE transaction while the other tab starts and then abandons
  u := o.u(28); run := o.prep(u, 3); att := o.att(run, 3);
  perform o.connect('c1', u); perform o.connect('c2', u);
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_record(att, 'dl-note-7'));
  perform o.send('c2', o.s_abandon(run)); st := o.wait('c2');
  r3 := o.q('c1', o.s_complete(att));
  perform o.exec('c1', 'commit'); r2 := o.result('c2');
  perform t.ok(st = 'blocked' and o.noerr(r1, r2, r3) and (r3 ->> 'run_completed')::boolean and r2 ->> 'reason' = 'run_completed' and o.snap(run) ->> 'run' = 'completed',
               'S7: record + complete C in one transaction vs an abandon: no deadlock; run completed; the abandon is rejected');
  -- two different runs of two learners never block each other
  u := o.u(29); run := o.prep(u, 1); run2 := o.prep(o.u(31), 1);
  perform o.connect('c1', u); perform o.connect('c2', o.u(31));
  perform o.exec('c1', 'begin'); r1 := o.q('c1', o.s_abandon(run));
  perform o.send('c2', o.s_complete(o.att(run2, 1))); st := o.wait('c2');
  perform o.exec('c1', 'commit'); r2 := o.result('c2');
  perform t.ok(st = 'done' and (r2 ->> 'changed')::boolean, 'S7: other learners are never serialised behind this learner''s lock');
  perform t.ok((select count(*) from pg_stat_database where datname = current_database() and deadlocks > 0) = 0, 'S7: pg_stat_database reports zero deadlocks in this database');
  perform o.close('c1'); perform o.close('c2');
end $$;

-- ================================================================================= 8. guarded transition (fault injection) + run guard
-- Simulates "the run stopped being active between the locked re-check and the C transition": a test-only trigger abandons the run
-- while the complete is running. The guarded UPDATE ... WHERE status = 'active' sees 0 rows and the whole complete is undone.
create or replace function o.inject() returns trigger language plpgsql as $$
begin
  if current_setting('o.inject', true) = 'abandon_run' then
    update public.linked_case_runs set status = 'abandoned', finished_at = now()
      where id = (select run_id from public.linked_case_stage_attempts where assignment_id = new.id) and status = 'active';
  end if;
  return new;
end $$;
create trigger o_inject before update on public.student_room_assignments for each row execute function o.inject();
do $$
declare u uuid; run uuid; att uuid; r1 jsonb; ok boolean;
begin
  u := o.u(32); run := o.prep(u, 3); att := o.att(run, 3);
  perform o.connect('c1', u); perform o.exec('c1', 'set o.inject = ''abandon_run''');
  r1 := o.q('c1', o.s_complete(att));
  perform o.info('S8: injected', jsonb_build_array(r1, o.snap(run)));
  perform t.ok(r1 ->> 'reason' = 'run_not_active' and not (r1 ? 'error'), 'S8: run closed mid-complete -> the guarded C transition rejects cleanly (run_not_active)');
  perform t.ok(o.stage(run, 3) = '{"k":3,"att":"open","frozen":false,"asg":"in_progress"}'::jsonb and o.snap(run) ->> 'run' <> 'completed',
               'S8: ... and undoes the freeze and the assignment (all or nothing); the run is not completed');
  perform o.close('c1');
  -- run guard: a closed run never changes, even for the table owner
  u := o.u(33); run := o.prep(u, 1);
  perform o.connect('c1', u); perform o.q('c1', o.s_abandon(run)); perform o.close('c1');
  begin update public.linked_case_runs set status = 'completed' where id = run; ok := false; exception when others then ok := true; end;
  perform t.ok(ok and o.snap(run) ->> 'run' = 'abandoned', 'S8: an abandoned run can never be flipped to completed (linked__run_guard)');
  run := o.prep(o.u(34), 1);
  begin update public.linked_case_runs set learner_id = o.u(35) where id = run; ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'S8: a run''s binding (learner) never changes');
end $$;
drop trigger o_inject on public.student_room_assignments;

-- ================================================================================= 9. static: the lock order is the same everywhere
do $$
declare f text; body text;
begin
  foreach f in array array['linked_complete_stage', 'linked_abandon_run', 'linked__record', 'linked__open_stage'] loop
    select prosrc into body from pg_proc where proname = f and pronamespace = 'public'::regnamespace;
    perform t.ok(body like '%linked__lock_run(%', 'S9: ' || f || ' takes advisory(learner, chain) -> run FOR UPDATE through linked__lock_run');
  end loop;
  select prosrc into body from pg_proc where proname = 'linked_start_run' and pronamespace = 'public'::regnamespace;
  perform t.ok(position('pg_advisory_xact_lock' in body) between 1 and position('for update' in body), 'S9: linked_start_run takes the advisory lock BEFORE the active-run lookup (FOR UPDATE)');
  select prosrc into body from pg_proc where proname = 'linked_complete_stage' and pronamespace = 'public'::regnamespace;
  perform t.ok(position('linked__lock_run(' in body) < position('for update' in body), 'S9: complete locks the run before the attempt (advisory -> run -> attempt)');
end $$;

select 'linked-ld overlap suite: done' as result;
