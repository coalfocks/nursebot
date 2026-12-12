-- Integration tests for 20261212200000_linked_case_runs_carry_forward.sql on a THROWAWAY Postgres (see the runner script).
-- Synthetic data only. Roles are impersonated with SET ROLE + request.jwt.claim.sub, exactly as PostgREST does.
\set ON_ERROR_STOP on
\set VERBOSITY terse

create schema if not exists t;
grant usage on schema t to public;
create or replace function t.ok(c boolean, label text) returns void language plpgsql as $$ begin
  if c is not true then
    if coalesce(current_setting('t.keep_going', true), '') = '1' then raise notice 'FAIL: %', label; return; end if;   -- mutation runs: report every failure
    raise exception 'FAIL: %', label;
  end if;
  raise notice 'ok: %', label; end $$;
create or replace function t.as_user(u uuid) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', u::text, false); set role authenticated; end $$;
create or replace function t.as_service() returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', '', false); set role service_role; end $$;
create or replace function t.back() returns void language plpgsql as $$ begin reset role; perform set_config('request.jwt.claim.sub', '', false); end $$;

-- ---- people (fixed ids) ------------------------------------------------------------------------------------------
insert into public.schools (id, name) values ('a0000000-0000-4000-8000-0000000000a1', 'School A'), ('a0000000-0000-4000-8000-0000000000b2', 'School B');
insert into public.profiles (id, email, role, school_id) values
  ('b0000000-0000-4000-8000-000000000001', 'l1@example.test', 'student', 'a0000000-0000-4000-8000-0000000000a1'),
  ('b0000000-0000-4000-8000-000000000002', 'l2@example.test', 'student', 'a0000000-0000-4000-8000-0000000000a1'),
  ('b0000000-0000-4000-8000-000000000003', 'l3-otherschool@example.test', 'student', 'a0000000-0000-4000-8000-0000000000b2'),
  ('b0000000-0000-4000-8000-000000000004', 'l4@example.test', 'student', 'a0000000-0000-4000-8000-0000000000a1'),
  ('b0000000-0000-4000-8000-0000000000c1', 'admin@example.test', 'super_admin', null);
\i supabase/preview/linked-ld/demo-chains.sql

-- shorthand ids
create or replace function t.l1() returns uuid language sql immutable as $$ select 'b0000000-0000-4000-8000-000000000001'::uuid $$;
create or replace function t.l2() returns uuid language sql immutable as $$ select 'b0000000-0000-4000-8000-000000000002'::uuid $$;
create or replace function t.l3() returns uuid language sql immutable as $$ select 'b0000000-0000-4000-8000-000000000003'::uuid $$;
create or replace function t.l4() returns uuid language sql immutable as $$ select 'b0000000-0000-4000-8000-000000000004'::uuid $$;
create or replace function t.adm() returns uuid language sql immutable as $$ select 'b0000000-0000-4000-8000-0000000000c1'::uuid $$;
create or replace function t.c04() returns uuid language sql immutable as $$ select 'c0000004-0000-4000-8000-000000000004'::uuid $$;
create or replace function t.c05() returns uuid language sql immutable as $$ select 'c0000005-0000-4000-8000-000000000005'::uuid $$;
-- act(user, sql-returning-jsonb): run one statement as a user and come back
create or replace function t.call(u uuid, q text) returns jsonb language plpgsql as $$ declare r jsonb; begin perform t.as_user(u); execute q into r; perform t.back(); return r; exception when others then perform t.back(); raise; end $$;
create or replace function t.attempt(p_run uuid, p_stage int) returns uuid language sql as $$ select id from public.linked_case_stage_attempts where run_id = p_run and stage_index = p_stage $$;

-- =============================================================================================== 1. authoring validation
do $$
declare ok boolean;
begin
  perform t.ok((select count(*) from public.linked_case_chains where is_active) = 2, 'both demo chains validate and are active (one patient, three ordered rooms, continues_from lineage, a default variant per later stage)');
  perform t.ok(public.linked_validate_chain(t.c04()) = '{}', 'the 04 chain has no validation problems');
  -- a chain that mixes patients / breaks lineage cannot be activated
  insert into public.linked_case_chains (id, chain_key, title, school_id, patient_id) values ('c0000099-0000-4000-8000-000000000099', 'LD-BAD', 'bad', 'a0000000-0000-4000-8000-0000000000a1', '11111111-0004-4000-8000-000000000004');
  insert into public.linked_case_chain_stages values ('c0000099-0000-4000-8000-000000000099', 1, 36), ('c0000099-0000-4000-8000-000000000099', 2, 39), ('c0000099-0000-4000-8000-000000000099', 3, 38);
  begin update public.linked_case_chains set is_active = true where chain_key = 'LD-BAD'; ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'a chain with another patient''s room / broken continues_from / no default variant cannot be activated');
  perform t.ok(array_to_string(public.linked_validate_chain('c0000099-0000-4000-8000-000000000099'), '; ') like '%not bound to the chain patient%' and array_to_string(public.linked_validate_chain('c0000099-0000-4000-8000-000000000099'), '; ') like '%must continue from%', 'the validation names both problems');
  begin insert into public.linked_case_chains (chain_key, title, patient_id, is_active) values ('LD-X', 'x', '11111111-0004-4000-8000-000000000004', true); ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'a chain cannot be created already active');
  -- a variant can never carry goals or unknown keys; conditions are validated
  begin insert into public.linked_case_variants (chain_id, stage_index, variant_key, handoff) values (t.c04(), 2, 'bad-goals', '{"case_goals":"changed"}'); ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'a variant cannot set goals in handoff');
  begin insert into public.linked_case_variants (chain_id, stage_index, variant_key, patient_state) values (t.c04(), 2, 'bad-goals2', '{"goals":["x"]}'); ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'a variant cannot set goals in patient_state');
  begin insert into public.linked_case_variants (chain_id, stage_index, variant_key, conditions) values (t.c04(), 2, 'bad-cond', '{"all":[{"state":"ordered"}]}'); ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'conditions without a subject are rejected');
  begin insert into public.linked_case_variants (chain_id, stage_index, variant_key, conditions) values (t.c04(), 2, 'bad-cond2', '{"all":[{"subject":"x","state":"exploded"}]}'); ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'conditions with an unknown state are rejected');
  begin insert into public.linked_case_variants (chain_id, stage_index, variant_key) values (t.c04(), 1, 'stage-one'); ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'stage A has no variants (nothing precedes it)');
  perform t.ok((select count(*) from public.rooms where id in (36, 37, 38) and case_goals like '%Placeholder goals 04-%') = 3, 'each stage room keeps its own goals (variants never touch rooms)');
  delete from public.linked_case_chains where chain_key = 'LD-BAD';
end $$;


-- ---- helpers for the event-id API
create table if not exists t.kv (k text primary key, v jsonb);
create or replace function t.put(k text, v jsonb) returns void language sql as $$ insert into t.kv values (k, v) on conflict (k) do update set v = excluded.v $$;
create or replace function t.get(k text) returns jsonb language sql as $$ select v from t.kv where kv.k = get.k $$;
create or replace function t.rec(u uuid, att uuid, eid text, kind text, ev text, subj text, parent text, payload jsonb default '{}') returns jsonb language sql as $$
  select t.call(u, format('select public.linked_record(%L, %L, %L, %L, %L, %L, %L::jsonb)', att, eid, kind, ev, subj, parent, payload)) $$;
create or replace function t.recas(att uuid, origin text, eid text, kind text, ev text, subj text, parent text, payload jsonb default '{}') returns jsonb language sql as $$
  select t.call(t.adm(), format('select public.linked_record_as(%L, %L, %L, %L, %L, %L, %L, %L::jsonb)', att, origin, eid, kind, ev, subj, parent, payload)) $$;
create or replace function t.ctx(u uuid, att uuid) returns jsonb language sql as $$ select t.call(u, format('select public.linked_stage_context(%L)', att)) $$;
create or replace function t.open(u uuid, run uuid, st int) returns jsonb language sql as $$ select t.call(u, format('select public.linked_open_stage(%L, %s)', run, st)) $$;
create or replace function t.done(u uuid, att uuid) returns jsonb language sql as $$ select t.call(u, format('select public.linked_complete_stage(%L)', att)) $$;
create or replace function t.start(u uuid, chain uuid) returns jsonb language sql as $$ select t.call(u, format('select public.linked_start_run(%L)', chain)) $$;
create or replace function t.ids(ctx jsonb, section text) returns text[] language sql immutable as $$
  select coalesce(array_agg(e ->> 'event_id' order by e ->> 'event_id'), '{}') from jsonb_array_elements(ctx -> 'emr' -> section) e $$;
create or replace function t.nurse_ids(ctx jsonb) returns text[] language sql immutable as $$
  select coalesce(array_agg(e ->> 'event_id' order by e ->> 'event_id'), '{}') from jsonb_array_elements(ctx -> 'nurse_context' -> 'carried_facts') e $$;
create or replace function t.order(ctx jsonb, eid text) returns jsonb language sql immutable as $$
  select e from jsonb_array_elements(ctx -> 'emr' -> 'orders') e where e ->> 'event_id' = eid $$;
create or replace function t.nledger() returns bigint language sql as $$ select count(*) from public.linked_case_ledger $$;

-- =============================================================================================== 2. binding, access, ordering gate (04, L1)
do $$
declare r jsonb; run uuid; a1 uuid; asg record; ok boolean;
begin
  r := t.start(t.l1(), t.c04());
  perform t.ok((r ->> 'created')::boolean and (r ->> 'run_no')::int = 1, 'L1 starts run 1 of chain 04');
  run := (r ->> 'run_id')::uuid; perform t.put('l1_run04', to_jsonb(run));
  perform t.ok((t.start(t.l1(), t.c04()) ->> 'run_id')::uuid = run and not (t.start(t.l1(), t.c04()) ->> 'created')::boolean, 'starting again returns the same active run');
  select r2.learner_id, r2.school_id, r2.patient_id into asg from public.linked_case_runs r2 where r2.id = run;
  perform t.ok(asg.learner_id = t.l1() and asg.school_id = 'a0000000-0000-4000-8000-0000000000a1' and asg.patient_id = '11111111-0004-4000-8000-000000000004', 'binding: the run is bound to ONE learner, school and patient');
  a1 := t.attempt(run, 1);
  select sra.student_id, sra.school_id, sra.room_id into asg from public.student_room_assignments sra join public.linked_case_stage_attempts a on a.assignment_id = sra.id where a.id = a1;
  perform t.ok(asg.student_id = t.l1() and asg.room_id = 36, 'stage A has its own assignment for L1 in room 36');
  perform t.ok(t.open(t.l1(), run, 2) ->> 'reason' = 'previous_stage_not_completed', 'gate: B cannot open before A is completed');
  perform t.ok(t.open(t.l1(), run, 3) ->> 'reason' = 'previous_stage_not_completed', 'gate: C cannot open before B is completed');
  perform t.ok((select count(*) from public.linked_case_stage_attempts where run_id = run) = 1, 'gate: no B/C attempt rows exist');
  -- cross-learner / cross-school
  perform t.ok(t.open(t.l2(), run, 1) ->> 'reason' = 'not_your_run', 'cross-learner: L2 cannot open a stage of L1''s run');
  perform t.ok(t.rec(t.l2(), a1, 'x-1', 'order', 'ordered', 'ld04-key-order', null, '{"label":"x"}') ->> 'reason' = 'not_your_attempt', 'cross-learner: L2 cannot record into L1''s attempt');
  perform t.ok(t.ctx(t.l2(), a1) is null, 'cross-learner: L2 cannot read L1''s stage context');
  perform t.ok(t.done(t.l2(), a1) ->> 'reason' = 'not_your_attempt', 'cross-learner: L2 cannot complete L1''s stage');
  perform t.ok(t.start(t.l3(), t.c04()) ->> 'reason' = 'school_scope', 'cross-school: a School B learner cannot start a School A chain');
  -- direct table writes are not possible (the gate lives in the functions, not the client)
  begin perform t.call(t.l1(), format('with x as (insert into public.linked_case_stage_attempts (run_id, stage_index, room_id, assignment_id) values (%L, 2, 37, %L) returning 1) select to_jsonb(count(*)) from x', run, (select assignment_id from public.linked_case_stage_attempts where id = a1)));
        ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'gate: an authenticated client cannot insert a stage attempt directly');
  begin perform t.call(t.l1(), format('with x as (update public.linked_case_ledger set origin = %L returning 1) select to_jsonb(count(*)) from x', 'learner')); ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'an authenticated client cannot write the ledger directly');
end $$;

-- =============================================================================================== 3. 04 learner path (L1): event-id dedupe, unreleased results, freeze once
do $$
declare run uuid := (t.get('l1_run04') #>> '{}')::uuid; a1 uuid; r jsonb; r2 jsonb; n bigint; ctxA jsonb; ok boolean;
begin
  a1 := t.attempt(run, 1);
  r := t.rec(t.l1(), a1, 'l1-a-key', 'order', 'ordered', 'ld04-key-order', null, '{"label":"[PLACEHOLDER] key order"}');
  perform t.ok((r ->> 'recorded')::boolean and r ->> 'state' = 'ordered', 'A: learner places the key order');
  perform t.ok((select count(*) from public.linked_case_ledger where run_id = run and kind = 'mar') = 0, 'order is not a dose: ordering writes no MAR row');
  perform t.ok((t.rec(t.l1(), a1, 'l1-a-cbc', 'order', 'ordered', 'cbc', null, '{"label":"CBC"}') ->> 'recorded')::boolean, 'A: learner orders a CBC (event l1-a-cbc)');
  n := t.nledger();
  r := t.rec(t.l1(), a1, 'l1-a-cbc', 'order', 'ordered', 'cbc', null, '{"label":"CBC"}');
  perform t.ok(r ->> 'reason' = 'already_recorded' and (r ->> 'idempotent')::boolean and t.nledger() = n, 'dedupe: a retried write with the same event id is idempotent (no duplicate row)');
  r := t.rec(t.l1(), a1, 'l1-a-cbc', 'order', 'ordered', 'cbc', null, '{"label":"CBC STAT"}');
  perform t.ok(r ->> 'reason' = 'event_id_conflict' and t.nledger() = n, 'dedupe: the same event id with different content is rejected, nothing written');
  perform t.ok((select count(*) from public.linked_case_ledger where run_id = run and credit_eligible) = 2, 'retries did not add credit (2 learner rows)');
  r := t.recas(a1, 'team', 'team-a-fluids', 'order', 'ordered', 'ivf', null, '{"label":"[PLACEHOLDER] IV fluids (team)"}');
  perform t.ok((r ->> 'recorded')::boolean, 'A: the team places an IV fluids order (origin = team, explicit)');
  r := t.rec(t.l1(), a1, 'l1-a-team', 'order', 'ordered', 'ivf2', null, '{"label":"x","origin":"team"}');
  perform t.ok((r ->> 'recorded')::boolean and (select origin from public.linked_case_ledger where event_id = 'l1-a-team' and run_id = run) = 'learner', 'a learner cannot claim team origin via payload (origin is server-set)');
  perform t.ok(t.call(t.l1(), format('select public.linked_record_as(%L, %L, %L, %L, %L, %L)', a1, 'team', 'fake-team', 'order', 'ordered', 'x')) ->> 'reason' = 'faculty_only', 'a learner cannot record as team');
  perform t.ok((t.rec(t.l1(), a1, 'l1-a-note', 'note', 'signed', 'progress-a', null, '{"label":"Stage A progress note","body":"[synthetic] note A"}') ->> 'recorded')::boolean, 'A: learner signs a note');
  perform t.ok(t.rec(t.l1(), a1, 'l1-a-res', 'result', 'released', null, 'l1-a-cbc', '{"label":"x","value":"1"}') ->> 'reason' = 'results_are_released_by_faculty', 'a learner cannot release a result');
  -- faculty returns the CBC value but does NOT release it
  perform t.ok((t.recas(a1, 'faculty', 'fac-a-cbc-resulted', 'result', 'resulted', null, 'l1-a-cbc', '{"label":"CBC result","value":"WBC 14.2"}') ->> 'recorded')::boolean, 'A: CBC value returned to faculty, not released');
  ctxA := t.ctx(t.l1(), a1);
  perform t.ok(jsonb_array_length(ctxA -> 'emr' -> 'results') = 0 and ctxA::text not like '%14.2%', 'no unreleased results: the unreleased value is in neither EMR nor nurse context');
  perform t.ok(t.order(ctxA, 'l1-a-cbc') ->> 'state' = 'ordered' and (t.order(ctxA, 'l1-a-cbc') ->> 'pending')::boolean, 'the CBC shows as pending while unreleased');
  perform t.ok(t.rec(t.l1(), a1, 'l1-a-mar-x', 'mar', 'given', null, 'nope', '{}') ->> 'reason' = 'no_order', 'a MAR event needs an existing order event id');
  -- complete A twice
  r := t.done(t.l1(), a1);
  perform t.ok((r ->> 'changed')::boolean and r ->> 'frozen_sha' is not null and (r ->> 'frozen_rows')::int = 6, 'freeze: completing A freezes its 6 verified rows once');
  n := t.nledger();
  r2 := t.done(t.l1(), a1);
  perform t.ok(not (r2 ->> 'changed')::boolean and r2 ->> 'frozen_sha' = r ->> 'frozen_sha' and t.nledger() = n, 'freeze: completing A again changes nothing (same hash, no new rows)');
  perform t.ok((select frozen_sha = encode(sha256(convert_to(frozen::text, 'UTF8')), 'hex') from public.linked_case_stage_attempts where id = a1), 'freeze: stored hash matches the frozen rows');
  perform t.ok((select count(*) from public.linked_case_ledger where run_id = run and credit_eligible) = 4, 'freeze: double completion did not double credit (4 learner rows)');
  perform t.ok(t.rec(t.l1(), a1, 'l1-a-late', 'order', 'ordered', 'late', null, '{"label":"late"}') ->> 'reason' = 'stage_not_open', 'freeze: nothing new can be recorded into completed A');
  n := t.nledger(); r := t.rec(t.l1(), a1, 'l1-a-cbc', 'order', 'ordered', 'cbc', null, '{"label":"CBC"}');
  perform t.ok(r ->> 'reason' = 'stage_not_open' and (r ->> 'already_recorded')::boolean and t.nledger() = n, 'a late retry of an A event id is rejected (stage_not_open, already_recorded) and writes nothing');
  begin update public.linked_case_stage_attempts set frozen = '[]' where id = a1; ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'freeze: a completed attempt cannot be modified, even by the owner role');
  begin update public.linked_case_ledger set payload = '{}' where run_id = run; ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'ledger rows are immutable');
  perform t.put('l1_ctxA_before', t.ctx(t.l1(), a1));
end $$;

-- =============================================================================================== 4. 04 learner path: B inherits A, deliberate repeat CBC, release timing, nurse narrower
do $$
declare run uuid := (t.get('l1_run04') #>> '{}')::uuid; a1 uuid; a2 uuid; r jsonb; ctxB jsonb; n bigint;
begin
  a1 := t.attempt(run, 1);
  r := t.open(t.l1(), run, 2);
  perform t.ok((r ->> 'created')::boolean and r ->> 'variant_key' = 'b-learner-order', '04: B opens with the learner-order variant (key order placed by learner in A)');
  perform t.ok(not (t.open(t.l1(), run, 2) ->> 'created')::boolean, 'opening B again is idempotent');
  a2 := t.attempt(run, 2);
  -- deliberate repeat CBC in B: new event id, same order name
  r := t.rec(t.l1(), a2, 'l1-b-cbc2', 'order', 'ordered', 'cbc', null, '{"label":"CBC"}');
  perform t.ok((r ->> 'recorded')::boolean, 'dedupe: a deliberate repeat CBC in B (new event id, same name) is recorded as a distinct order');
  n := t.nledger();
  perform t.ok((t.rec(t.l1(), a2, 'l1-b-cbc2', 'order', 'ordered', 'cbc', null, '{"label":"CBC"}') ->> 'idempotent')::boolean and t.nledger() = n, 'dedupe: retrying the repeat CBC is idempotent');
  -- faculty releases A's CBC in B (value returned in A)
  perform t.ok((t.recas(a2, 'faculty', 'fac-b-cbc-release', 'result', 'released', null, 'l1-a-cbc', '{"label":"CBC result","value":"WBC 14.2"}') ->> 'recorded')::boolean, 'B: faculty releases the A CBC result');
  perform t.ok(t.recas(a2, 'faculty', 'fac-b-cbc-release2', 'result', 'released', null, 'l1-a-cbc', '{"label":"CBC result","value":"WBC 9"}') ->> 'reason' = 'already_released', 'a result is released once');
  -- MAR change in B on the team fluids order
  perform t.ok((t.rec(t.l1(), a2, 'l1-b-ivf-start', 'mar', 'started', null, 'team-a-fluids') ->> 'recorded')::boolean, 'B: learner starts the team IV fluids (MAR change)');
  ctxB := t.ctx(t.l1(), a2);
  perform t.ok(t.ids(ctxB, 'orders') @> t.ids(t.get('l1_ctxA_before'), 'orders') and t.ids(ctxB, 'notes') @> t.ids(t.get('l1_ctxA_before'), 'notes'), 'EMR: B contains every A order and note (B ⊇ A)');
  perform t.ok(t.nurse_ids(ctxB) @> t.nurse_ids(t.get('l1_ctxA_before')), 'nurse: B contains every A nurse fact (B ⊇ A)');
  perform t.ok(t.order(ctxB, 'l1-a-cbc') ->> 'state' = 'released' and t.order(ctxB, 'l1-b-cbc2') ->> 'state' = 'ordered'
               and (t.order(ctxB, 'l1-b-cbc2') ->> 'pending')::boolean, 'dedupe: the two CBCs keep their own ids and status (A released, B pending)');
  perform t.ok((select count(*) from jsonb_array_elements(ctxB -> 'emr' -> 'orders') e where e ->> 'subject_key' = 'cbc') = 2, 'the EMR shows two CBC orders, not one');
  perform t.ok(t.order(ctxB, 'l1-a-key') ->> 'from_stage' = 'A' and (t.order(ctxB, 'l1-a-key') ->> 'carried')::boolean and (t.order(ctxB, 'l1-a-key') ->> 'pending')::boolean
               and t.order(ctxB, 'l1-a-key') ->> 'ordered_by' = 'learner', 'pending order carried as pending, with source (learner) and stage (A)');
  perform t.ok((ctxB -> 'emr' -> 'results' -> 0 ->> 'released_in_stage') = 'B' and (ctxB -> 'emr' -> 'results' -> 0 -> 'value' ->> 'value') = 'WBC 14.2'
               and (ctxB -> 'emr' -> 'results' -> 0 ? 'released_at_elapsed_sec'), 'EMR: released result shows its value with release stage and timing');
  perform t.ok(ctxB -> 'nurse_context' ->> 'carried_facts' not like '%14.2%' and (ctxB -> 'nurse_context')::text not like '%14.2%'
               and not (ctxB -> 'nurse_context' ? 'results'), 'nurse NARROWER: the newly returned lab value is chart-only, absent from the nurse context');
  perform t.ok(exists (select 1 from jsonb_array_elements(ctxB -> 'nurse_context' -> 'carried_facts') f where f ->> 'event_id' = 'l1-a-cbc' and f ->> 'actor' = 'learner'),
               'nurse: may reference the prior CBC order and who placed it');
  perform t.ok(exists (select 1 from jsonb_array_elements(ctxB -> 'nurse_context' -> 'carried_facts') f where f ->> 'type' = 'mar' and f ->> 'event_id' = 'l1-b-ivf-start'), 'nurse: includes MAR events');
  perform t.ok(ctxB -> 'nurse_context' -> 'opening_facts' -> 'handoff' ->> 'opening_note' like '%PLACEHOLDER patient-state note%'
               and ctxB -> 'nurse_context' -> 'opening_handoff' ->> 'text' like '%Order l1-a-key (key order): A — learner ordered.%'
               and not exists (select 1 from jsonb_array_elements(ctxB -> 'nurse_context' -> 'carried_facts') f where f ->> 'text' like '%Handoff%'), 'nurse: authored opening facts are kept separate from carried facts');
  perform t.ok(exists (select 1 from jsonb_array_elements(ctxB -> 'nurse_context' -> 'carried_facts') f where f ->> 'event_id' = 'team-a-fluids' and f ->> 'actor' = 'team'), 'team care appears in context, explicitly as team');
  perform t.ok(t.ids(jsonb_build_object('emr', jsonb_build_object('x', ctxB -> 'credit_evidence')), 'x') = array['l1-b-cbc2', 'l1-b-ivf-start'], 'credit evidence for B = B''s own learner rows only (no carried A rows, no faculty release)');
  perform t.ok(t.ctx(t.l1(), a1) = t.get('l1_ctxA_before'), 'no future data: A''s context is unchanged after B activity (no B rows, no release)');
  perform t.ok(t.ctx(t.l1(), a2) = t.ctx(t.l1(), a2), 'reload stability: the same B context on repeated reads');
  perform t.put('l1_ctxB', ctxB);
  perform t.ok((t.done(t.l1(), a2) ->> 'changed')::boolean, 'B completed');
end $$;

-- =============================================================================================== 5. 04 learner path: C inherits A+B; no future; team never credited
do $$
declare run uuid := (t.get('l1_run04') #>> '{}')::uuid; a2 uuid; a3 uuid; r jsonb; ctxC jsonb; ev jsonb;
begin
  a2 := t.attempt(run, 2);
  r := t.open(t.l1(), run, 3);
  perform t.ok(r ->> 'variant_key' = 'c-learner-order', '04 learner path: C opens with c-learner-order');
  a3 := t.attempt(run, 3);
  ctxC := t.ctx(t.l1(), a3);
  perform t.ok(t.ids(ctxC, 'orders') @> t.ids(t.get('l1_ctxB'), 'orders') and t.ids(ctxC, 'mar') @> t.ids(t.get('l1_ctxB'), 'mar')
               and t.ids(ctxC, 'results') @> t.ids(t.get('l1_ctxB'), 'results') and t.ids(ctxC, 'notes') @> t.ids(t.get('l1_ctxB'), 'notes'), 'EMR: C ⊇ A+B (orders, MAR, results, notes)');
  perform t.ok(t.nurse_ids(ctxC) @> t.nurse_ids(t.get('l1_ctxB')), 'nurse: C ⊇ A+B');
  perform t.ok(t.ids(ctxC, 'orders') = array['l1-a-cbc', 'l1-a-key', 'l1-a-team', 'l1-b-cbc2', 'team-a-fluids'], 'C shows exactly the five A+B orders');
  perform t.ok(ctxC -> 'emr' -> 'mar' -> 0 ->> 'event_id' = 'l1-b-ivf-start' and ctxC -> 'emr' -> 'mar' -> 0 ->> 'stage' = 'B', 'MAR change from B carried into C');
  perform t.ok(t.order(ctxC, 'team-a-fluids') ->> 'state' = 'started' and (t.order(ctxC, 'team-a-fluids') ->> 'doses_given')::int = 0, 'started is not a dose (doses_given 0)');
  perform t.ok(ctxC -> 'emr' -> 'notes' -> 0 ->> 'title' = 'Stage A progress note' and ctxC -> 'emr' -> 'notes' -> 0 ->> 'from_stage' = 'A', 'signed note from A carried into C');
  perform t.ok(ctxC -> 'emr' -> 'results' -> 0 ->> 'released_in_stage' = 'B' and (ctxC -> 'emr' -> 'results' -> 0 ->> 'carried')::boolean, 'released result carried into C with its release stage');
  perform t.ok((ctxC -> 'nurse_context')::text not like '%14.2%', 'nurse C: still no lab values');
  perform t.ok(jsonb_array_length(ctxC -> 'prior_stages') = 2 and ctxC -> 'prior_stages' -> 0 ->> 'frozen_sha' is not null, 'C lists the frozen hashes of A and B');
  -- activity in C never reaches B
  perform t.ok((t.rec(t.l1(), a3, 'l1-c-hold', 'mar', 'held', null, 'team-a-fluids') ->> 'recorded')::boolean, 'C: learner holds the IV fluids');
  perform t.ok(t.ctx(t.l1(), a2) = t.get('l1_ctxB') || jsonb_build_object('stage', (t.get('l1_ctxB') -> 'stage') || jsonb_build_object('status', 'completed', 'frozen_sha', (select frozen_sha from public.linked_case_stage_attempts where id = a2))),
               'no future data: B context after C activity equals B at completion (only status/hash differ)');
  -- team never credited
  ev := t.call(t.l1(), format('select public.linked_learner_credit_evidence(%L)', run));
  perform t.ok(not exists (select 1 from jsonb_array_elements(ev) e where e ->> 'event_id' in ('team-a-fluids', 'fac-b-cbc-release', 'fac-a-cbc-resulted')), 'team / faculty rows are never learner credit evidence');
  perform t.ok(jsonb_array_length(ev) = (select count(*) from public.linked_case_ledger where run_id = run and origin = 'learner'), 'credit evidence = learner-origin rows exactly (each once)');
  perform t.ok(t.ctx(t.l1(), a3) = t.ctx(t.l1(), a3), 'reload stability: C context identical on repeated reads');
  perform t.ok((t.done(t.l1(), a3) ->> 'run_completed')::boolean, 'C completes and closes the run');
  perform t.put('l1_ctxC_final', t.ctx(t.l1(), a3));
end $$;

-- =============================================================================================== 6. 04 team path (L2): C reflects team; team order never credited
do $$
declare r jsonb; run uuid; ctxC jsonb; ev jsonb;
begin
  run := (t.start(t.l2(), t.c04()) ->> 'run_id')::uuid; perform t.put('l2_run04', to_jsonb(run));
  perform t.ok((t.recas(t.attempt(run, 1), 'team', 'l2-team-key', 'order', 'ordered', 'ld04-key-order', null, '{"label":"[PLACEHOLDER] key order"}') ->> 'recorded')::boolean, '04 team path: the team places the key order in A');
  perform t.ok(t.rec(t.l2(), t.attempt(run, 1), 'l2-x', 'mar', 'given', null, 'l1-a-cbc') ->> 'reason' = 'no_order', 'cross-run: L2 cannot act on an order event id from L1''s run');
  perform t.done(t.l2(), t.attempt(run, 1));
  perform t.ok(t.open(t.l2(), run, 2) ->> 'variant_key' = 'b-team-order', '04 team path: B opens with b-team-order');
  perform t.done(t.l2(), t.attempt(run, 2));
  perform t.ok(t.open(t.l2(), run, 3) ->> 'variant_key' = 'c-team-order', '04 team path: C opens with c-team-order');
  ctxC := t.ctx(t.l2(), t.attempt(run, 3));
  perform t.ok(t.order(ctxC, 'l2-team-key') ->> 'ordered_by' = 'team' and (t.order(ctxC, 'l2-team-key') ->> 'carried')::boolean, '04 team path: C shows the key order as placed by the team');
  perform t.ok(ctxC -> 'nurse_context' -> 'opening_handoff' ->> 'text' = '[PLACEHOLDER] Key order history: Order l2-team-key (key order): A — team ordered.', '04 team path: C handoff (ledger history) shows the team order, actor team');
  perform t.ok(ctxC -> 'opening_handoff' -> 'history' -> 'subjects' -> 0 -> 'learner_orders' = '[]'::jsonb and not (ctxC -> 'opening_handoff' -> 'history' -> 'subjects' -> 0 ->> 'no_order')::boolean,
               '04 team path: team-only order is not "no order" and is not listed as a learner order');
  ev := t.call(t.l2(), format('select public.linked_learner_credit_evidence(%L)', run));
  perform t.ok(jsonb_array_length(ev) = 0, '04 team path: the team key order earns the learner no credit');
  perform t.ok(not exists (select 1 from jsonb_array_elements(ctxC -> 'emr' -> 'orders') e where e ->> 'event_id' like 'l1-%'), 'L1''s run data never appears in L2''s run');
end $$;

-- =============================================================================================== 7. 05: ordered-only vs started-then-held
do $$
declare run uuid; ctxC jsonb; ctxB jsonb;
begin
  -- path 1 (L1): ordered in A, never started
  run := (t.start(t.l1(), t.c05()) ->> 'run_id')::uuid;
  perform t.rec(t.l1(), t.attempt(run, 1), 'p1-a-key', 'order', 'ordered', 'ld05-key-order', null, '{"label":"[PLACEHOLDER] key infusion"}');
  perform t.done(t.l1(), t.attempt(run, 1));
  perform t.ok(t.open(t.l1(), run, 2) ->> 'variant_key' = 'b-ordered', '05 ordered path: B = b-ordered');
  perform t.done(t.l1(), t.attempt(run, 2));
  perform t.ok(t.open(t.l1(), run, 3) ->> 'variant_key' = 'c-ordered-only', '05 ordered path: C = c-ordered-only');
  ctxC := t.ctx(t.l1(), t.attempt(run, 3));
  perform t.ok(t.order(ctxC, 'p1-a-key') ->> 'state' = 'ordered' and (t.order(ctxC, 'p1-a-key') ->> 'doses_given')::int = 0 and jsonb_array_length(ctxC -> 'emr' -> 'mar') = 0,
               '05 ordered path: C shows ordered, never started, no MAR, no dose');
  -- path 2 (L4): ordered in A, started then held in B
  run := (t.start(t.l4(), t.c05()) ->> 'run_id')::uuid;
  perform t.rec(t.l4(), t.attempt(run, 1), 'p2-a-key', 'order', 'ordered', 'ld05-key-order', null, '{"label":"[PLACEHOLDER] key infusion"}');
  perform t.done(t.l4(), t.attempt(run, 1));
  perform t.open(t.l4(), run, 2);
  perform t.ok((t.rec(t.l4(), t.attempt(run, 2), 'p2-b-start', 'mar', 'started', null, 'p2-a-key', '{"rate":"[PLACEHOLDER]"}') ->> 'recorded')::boolean, '05: B starts the infusion');
  perform t.ok((t.rec(t.l4(), t.attempt(run, 2), 'p2-b-hold', 'mar', 'held', null, 'p2-a-key', '{"reason":"[PLACEHOLDER]"}') ->> 'recorded')::boolean, '05: B holds the infusion');
  perform t.ok(t.rec(t.l4(), t.attempt(run, 2), 'p2-b-start2', 'mar', 'refused', null, 'p2-a-key') ->> 'recorded' = 'true', '05: held -> refused is a legal transition');
  perform t.ok(t.rec(t.l4(), t.attempt(run, 2), 'p2-b-give', 'mar', 'given', null, 'p2-a-key') ->> 'reason' = 'invalid_transition', '05: refused -> given is rejected');
  perform t.done(t.l4(), t.attempt(run, 2));
  perform t.ok(t.open(t.l4(), run, 3) ->> 'variant_key' = 'c-default', '05: refused after hold does not match the held variant (falls to default)');
  -- clean started-then-held path (L4 retake)
  perform t.call(t.l4(), format('select public.linked_abandon_run(%L)', run));
  run := (t.start(t.l4(), t.c05()) ->> 'run_id')::uuid;
  perform t.rec(t.l4(), t.attempt(run, 1), 'p2-a-key', 'order', 'ordered', 'ld05-key-order', null, '{"label":"[PLACEHOLDER] key infusion"}');
  perform t.done(t.l4(), t.attempt(run, 1)); perform t.open(t.l4(), run, 2);
  perform t.rec(t.l4(), t.attempt(run, 2), 'p2-b-start', 'mar', 'started', null, 'p2-a-key');
  perform t.rec(t.l4(), t.attempt(run, 2), 'p2-b-hold', 'mar', 'held', null, 'p2-a-key');
  ctxB := t.ctx(t.l4(), t.attempt(run, 2));
  perform t.done(t.l4(), t.attempt(run, 2));
  perform t.ok(t.open(t.l4(), run, 3) ->> 'variant_key' = 'c-held-after-start', '05 started-then-held path: C = c-held-after-start');
  ctxC := t.ctx(t.l4(), t.attempt(run, 3));
  perform t.ok(t.order(ctxC, 'p2-a-key') ->> 'state' = 'held' and (t.order(ctxC, 'p2-a-key') ->> 'doses_given')::int = 0
               and t.ids(ctxC, 'mar') = array['p2-b-hold', 'p2-b-start'], '05 started-then-held path: C shows started then held from B, 0 doses');
  perform t.ok(t.ids(ctxC, 'mar') @> t.ids(ctxB, 'mar') and t.nurse_ids(ctxC) @> t.nurse_ids(ctxB), '05: C ⊇ B in EMR and nurse');
  perform t.ok((select count(*) from jsonb_array_elements(ctxC -> 'nurse_context' -> 'carried_facts') f where f ->> 'type' = 'mar') = 2, '05: nurse sees both MAR events');
  perform t.ok(ctxC -> 'variant' ->> 'key' = 'c-held-after-start' and ctxC -> 'nurse_context' -> 'opening_handoff' ->> 'text' like '%Order p2-a-key (key order): A — learner ordered; B — learner started; B — learner held.',
               '05: C patient state = held-after-start variant; C handoff history comes from the ledger (ordered in A, started + held in B)');
  perform t.ok((select case_goals from public.rooms where id = 41) = '[Placeholder goals 05-C]', 'C keeps its own goals (variants never overwrite goals)');
end $$;

-- =============================================================================================== 8. retake isolation + reload stability
do $$
declare run1 uuid := (t.get('l1_run04') #>> '{}')::uuid; r jsonb; run2 uuid; ctx jsonb;
begin
  r := t.start(t.l1(), t.c04());
  perform t.ok((r ->> 'created')::boolean and (r ->> 'run_no')::int = 2, 'retake: a completed run is followed by a NEW run (run 2)');
  run2 := (r ->> 'run_id')::uuid;
  ctx := t.ctx(t.l1(), t.attempt(run2, 1));
  perform t.ok(jsonb_array_length(ctx -> 'emr' -> 'orders') = 0 and jsonb_array_length(ctx -> 'nurse_context' -> 'carried_facts') = 0, 'retake: run 2 stage A starts empty (nothing from run 1)');
  perform t.ok((t.rec(t.l1(), t.attempt(run2, 1), 'l1-a-key', 'order', 'ordered', 'ld04-key-order', null, '{"label":"[PLACEHOLDER] key order"}') ->> 'recorded')::boolean,
               'retake: event ids are scoped per run (run 2 may reuse l1-a-key)');
  perform t.ok(t.ctx(t.l1(), t.attempt(run1, 3)) = t.get('l1_ctxC_final'), 'retake: run 1 C context unchanged after run 2 activity (reload stable)');
  perform t.ok(t.open(t.l1(), run2, 2) ->> 'reason' = 'previous_stage_not_completed', 'retake: the gate applies to the new run too');
  perform t.ok((select count(*) from public.linked_case_runs where learner_id = t.l1() and chain_id = t.c04() and status = 'active') = 1, 'one active run per learner and chain');
end $$;

-- =============================================================================================== 9. write target guard: historical / abandoned / stale stages are read-only (server side)
create or replace function t.live_sha(att uuid) returns text language sql as $$
  select encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_object('event_id', l.event_id, 'parent_event_id', l.parent_event_id, 'subject_key', l.subject_key, 'kind', l.kind, 'event', l.event,
           'origin', l.origin, 'payload', l.payload, 'elapsed_sec', l.elapsed_sec, 'credit_eligible', l.credit_eligible) order by l.id), '[]'::jsonb)::text, 'UTF8')), 'hex')
  from public.linked_case_ledger l where l.attempt_id = att $$;
do $$
declare run uuid; run2 uuid; aA uuid; aB uuid; shaA text; nA bigint; n bigint; r jsonb;
begin
  run := (t.start(t.l4(), t.c04()) ->> 'run_id')::uuid; aA := t.attempt(run, 1); perform t.put('l4_run04', to_jsonb(run));
  perform t.rec(t.l4(), aA, 'g-a-key', 'order', 'ordered', 'ld04-key-order', null, '{"label":"[PLACEHOLDER] key order"}');
  perform t.rec(t.l4(), aA, 'g-a-note', 'note', 'signed', 'progress-a', null, '{"label":"[PLACEHOLDER] A note"}');
  shaA := t.done(t.l4(), aA) ->> 'frozen_sha'; nA := (select count(*) from public.linked_case_ledger where attempt_id = aA);
  perform t.ok(t.live_sha(aA) = shaA, 'guard: A''s live rows hash to its frozen sha at completion');
  perform t.open(t.l4(), run, 2); aB := t.attempt(run, 2); n := t.nledger();
  -- the reported bug, at the server: a write aimed at completed A while B is open
  r := t.rec(t.l4(), aA, 'g-a-late-note', 'note', 'signed', 'progress-a2', null, '{"label":"[PLACEHOLDER] late note"}');
  perform t.ok(r ->> 'reason' = 'stage_not_open' and r ->> 'stage' = 'A' and t.nledger() = n, 'guard: learner Sign-a-note into completed A while B is open is rejected (stage_not_open), nothing written');
  perform t.ok(t.rec(t.l4(), aA, 'g-a-late-ord', 'order', 'ordered', 'x', null, '{"label":"x"}') ->> 'reason' = 'stage_not_open' and t.nledger() = n, 'guard: learner order into completed A is rejected');
  perform t.ok(t.rec(t.l4(), aA, 'g-a-late-mar', 'mar', 'started', null, 'g-a-key') ->> 'reason' = 'stage_not_open' and t.nledger() = n, 'guard: MAR into completed A is rejected');
  perform t.ok(t.recas(aA, 'team', 'g-a-late-team', 'order', 'ordered', 'y', null, '{"label":"y"}') ->> 'reason' = 'stage_not_open' and t.nledger() = n, 'guard: team/faculty write into completed A is rejected too');
  r := t.rec(t.l4(), aA, 'g-a-note', 'note', 'signed', 'progress-a', null, '{"label":"[PLACEHOLDER] A note"}');
  perform t.ok(r ->> 'reason' = 'stage_not_open' and (r ->> 'already_recorded')::boolean and t.nledger() = n, 'guard: replaying an A event id into A is rejected (already_recorded) and writes nothing');
  perform t.ok((select frozen_sha from public.linked_case_stage_attempts where id = aA) = shaA and t.live_sha(aA) = shaA
               and (select count(*) from public.linked_case_ledger where attempt_id = aA) = nA, 'frozen A: frozen sha and live-row sha unchanged after every write attempt (before = after)');
  r := t.rec(t.l4(), aB, 'g-b-note', 'note', 'signed', 'progress-b', null, '{"label":"[PLACEHOLDER] B note"}');
  perform t.ok((r ->> 'recorded')::boolean and (select attempt_id from public.linked_case_ledger where run_id = run and event_id = 'g-b-note') = aB, 'control: the same write aimed at the open stage B lands in B only');
  perform t.ok(t.ctx(t.l4(), aA) -> 'emr' -> 'notes' = (select jsonb_agg(e) from jsonb_array_elements(t.ctx(t.l4(), aA) -> 'emr' -> 'notes') e where e ->> 'event_id' = 'g-a-note'), 'A context still shows only A''s own note');
  -- abandoned run: its open stage is read-only
  perform t.call(t.l4(), format('select public.linked_abandon_run(%L)', run)); n := t.nledger();
  perform t.ok(t.rec(t.l4(), aB, 'g-b-after-abandon', 'note', 'signed', 'n', null, '{"label":"x"}') ->> 'reason' = 'run_not_active' and t.nledger() = n, 'guard: write to the open stage of an ABANDONED run is rejected (run_not_active)');
  perform t.ok(t.recas(aB, 'faculty', 'g-b-fac-after-abandon', 'order', 'ordered', 'z', null, '{"label":"z"}') ->> 'reason' = 'run_not_active' and t.nledger() = n, 'guard: team/faculty write to an abandoned stage is rejected');
  perform t.ok(t.done(t.l4(), aB) ->> 'reason' = 'run_not_active' and (select status from public.linked_case_stage_attempts where id = aB) = 'open'
               and (select status from public.linked_case_runs where id = run) = 'abandoned', 'guard: a stage of an abandoned run cannot be completed (run stays abandoned)');
  -- retake: stale run / stage ids from run 1 are rejected; run 2 starts clean
  r := t.start(t.l4(), t.c04()); run2 := (r ->> 'run_id')::uuid; n := t.nledger();
  perform t.ok((r ->> 'run_no')::int = 2 and run2 <> run, 'retake: L4 run 2');
  perform t.ok(t.rec(t.l4(), aB, 'g-stale-b', 'note', 'signed', 'n', null, '{"label":"x"}') ->> 'reason' = 'run_not_active' and t.nledger() = n, 'guard: stale run-1 Stage B attempt id after the retake is rejected');
  perform t.ok(t.rec(t.l4(), aA, 'g-stale-a', 'note', 'signed', 'n', null, '{"label":"x"}') ->> 'reason' = 'run_not_active' and t.nledger() = n, 'guard: stale run-1 Stage A attempt id after the retake is rejected');
  perform t.ok(t.open(t.l4(), run, 3) ->> 'reason' = 'run_not_active', 'guard: opening a stage on the stale run-1 id is rejected');
  perform t.ok((t.rec(t.l4(), t.attempt(run2, 1), 'g-a-key', 'order', 'ordered', 'ld04-key-order', null, '{"label":"[PLACEHOLDER] key order"}') ->> 'recorded')::boolean, 'retake: run 2 Stage A accepts writes');
  perform t.ok((select frozen_sha from public.linked_case_stage_attempts where id = aA) = shaA and t.live_sha(aA) = shaA, 'frozen A (run 1): sha unchanged after abandon + retake + run-2 writes');
  perform t.ok(t.ctx(t.l4(), t.attempt(run2, 1)) -> 'emr' -> 'notes' = '[]'::jsonb, 'retake: run 2 sees none of run 1''s notes');
end $$;

-- =============================================================================================== 10. team NARRATIVE is separate from ACTUAL team orders (EMR and nurse)
do $$
declare run uuid; ctxB jsonb; ctxC jsonb; r jsonb;
begin
  -- 04 team path (L2, section 6): B has both a narrative (variant team_care) and a real team order in the ledger
  run := (t.get('l2_run04') #>> '{}')::uuid; ctxB := t.ctx(t.l2(), t.attempt(run, 2)); ctxC := t.ctx(t.l2(), t.attempt(run, 3));
  perform t.ok(ctxB -> 'emr' -> 'team_narrative' ->> 'kind' = 'narrative' and not (ctxB -> 'emr' -> 'team_narrative' ->> 'counts_as_order')::boolean
               and jsonb_array_length(ctxB -> 'emr' -> 'team_narrative' -> 'team_care') = 1, 'EMR B: team narrative is its own section, flagged not-an-order');
  perform t.ok(t.ids(jsonb_build_object('emr', jsonb_build_object('x', ctxB -> 'emr' -> 'team_orders')), 'x') = array['l2-team-key'], 'EMR B: team_orders = the actual ledger team order only');
  perform t.ok(ctxB -> 'nurse_context' -> 'team_narrative' = ctxB -> 'emr' -> 'team_narrative'
               and (select array_agg(f ->> 'event_id') from jsonb_array_elements(ctxB -> 'nurse_context' -> 'team_orders') f) = array['l2-team-key'], 'nurse B: separate team_narrative and team_orders sections');
  perform t.ok(t.ids(jsonb_build_object('emr', jsonb_build_object('x', ctxC -> 'emr' -> 'team_orders')), 'x') = array['l2-team-key'] and ctxC -> 'emr' -> 'team_narrative' ->> 'kind' = 'narrative', 'EMR C: team order carried; narrative is C''s own handoff, still separate');
  perform t.ok((ctxB -> 'emr' -> 'orders')::text not like '%Placeholder] key order placed by the team%' and (ctxB -> 'nurse_context' -> 'carried_facts')::text not like '%key order placed by the team"%', 'narrative text never appears as an order or carried fact');
  -- narrative-only: a variant whose team_care TALKS about team care, with no team order in the ledger
  insert into public.linked_case_variants (chain_id, stage_index, variant_key, priority, conditions, handoff, patient_state)
    values (t.c05(), 2, 'b-narrative-only', 99, '{}', '{"opening_note":"[PLACEHOLDER] narrative-only handoff","team_care":[{"role":"Team","text":"[PLACEHOLDER] the team says the key infusion was started and given"}]}', '{"summary":"[PLACEHOLDER]"}');
  run := (t.start(t.l2(), t.c05()) ->> 'run_id')::uuid;
  perform t.done(t.l2(), t.attempt(run, 1));
  perform t.ok(t.open(t.l2(), run, 2) ->> 'variant_key' = 'b-narrative-only', 'narrative-only variant selected for B');
  ctxB := t.ctx(t.l2(), t.attempt(run, 2));
  perform t.ok(jsonb_array_length(ctxB -> 'emr' -> 'orders') = 0 and jsonb_array_length(ctxB -> 'emr' -> 'team_orders') = 0 and jsonb_array_length(ctxB -> 'emr' -> 'mar') = 0
               and jsonb_array_length(ctxB -> 'nurse_context' -> 'team_orders') = 0 and jsonb_array_length(ctxB -> 'nurse_context' -> 'carried_facts') = 0,
               'narrative-only: the team narrative creates no order, no MAR, no team order, no carried fact (EMR and nurse)');
  perform t.ok(ctxB -> 'nurse_context' -> 'team_narrative' -> 'team_care' -> 0 ->> 'text' like '%key infusion was started and given%', 'narrative-only: the narrative is shown, in its own section');
  perform t.ok(jsonb_array_length(ctxB -> 'credit_evidence') = 0 and jsonb_array_length(t.call(t.l2(), format('select public.linked_learner_credit_evidence(%L)', run))) = 0, 'narrative-only: no learner credit');
  perform t.done(t.l2(), t.attempt(run, 2));
  perform t.ok(t.open(t.l2(), run, 3) ->> 'variant_key' = 'c-default', 'narrative-only: C conditions read the ledger, not the narrative (no started/held/ordered path)');
  delete from public.linked_case_variants where variant_key = 'b-narrative-only';
end $$;

-- =============================================================================================== 11. actor is never inferred from ordered_by
do $$
declare run uuid := (t.get('l4_run04') #>> '{}')::uuid; run2 uuid; a uuid; ctx jsonb; src text;
begin
  run2 := (select id from public.linked_case_runs where learner_id = t.l4() and chain_id = t.c04() and status = 'active'); a := t.attempt(run2, 1);
  perform t.rec(t.l4(), a, 'ob-learner', 'order', 'ordered', 'ob1', null, '{"label":"x","ordered_by":"team","origin":"team","actor":"team"}');
  perform t.recas(a, 'team', 'ob-team', 'order', 'ordered', 'ob2', null, '{"label":"y","ordered_by":"learner","actor":"learner"}');
  ctx := t.ctx(t.l4(), a);
  perform t.ok(t.order(ctx, 'ob-learner') ->> 'origin' = 'learner' and t.order(ctx, 'ob-team') ->> 'origin' = 'team'
               and t.order(ctx, 'ob-learner') ->> 'ordered_by' = 'learner' and t.order(ctx, 'ob-team') ->> 'ordered_by' = 'team', 'actor: a payload ordered_by/actor claim never changes the server-set origin');
  perform t.ok(exists (select 1 from jsonb_array_elements(ctx -> 'nurse_context' -> 'carried_facts') f where f ->> 'event_id' = 'ob-team' and f ->> 'actor' = 'team')
               and exists (select 1 from jsonb_array_elements(ctx -> 'nurse_context' -> 'carried_facts') f where f ->> 'event_id' = 'ob-learner' and f ->> 'actor' = 'learner'), 'actor: nurse facts take the actor from origin');
  perform t.ok(exists (select 1 from jsonb_array_elements(ctx -> 'credit_evidence') e where e ->> 'event_id' = 'ob-learner') and not exists (select 1 from jsonb_array_elements(ctx -> 'credit_evidence') e where e ->> 'event_id' = 'ob-team'), 'actor: credit follows origin (learner yes, team no) regardless of payload');
  select string_agg(pg_get_functiondef(p.oid), E'\n') into src from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'linked%';
  perform t.ok(src !~ $re$->>?\s*'ordered_by'$re$ and src !~ $re$payload\s*->>?\s*'(actor|origin)'$re$, 'static: no linked_* function reads an ordered_by field or a payload actor/origin');
end $$;

-- =============================================================================================== 12. linked rooms stay protected (unchanged by phase 2)
do $$
declare ok boolean; rid bigint;
begin
  foreach rid in array array[36, 37, 38, 39, 40, 41] loop
    begin delete from public.rooms where id = rid; ok := false; exception when others then ok := true; end;
    perform t.ok(ok and exists (select 1 from public.rooms where id = rid), format('room %s cannot be deleted while a linked chain uses it', rid));
  end loop;
end $$;

-- =============================================================================================== 13. phase 3: opening handoff history is generated from the ledger, frozen at open
insert into public.profiles (id, email, role, school_id) values
  ('b0000000-0000-4000-8000-000000000005', 'l5@example.test', 'student', 'a0000000-0000-4000-8000-0000000000a1'),
  ('b0000000-0000-4000-8000-000000000006', 'l6@example.test', 'student', 'a0000000-0000-4000-8000-0000000000a1'),
  ('b0000000-0000-4000-8000-000000000007', 'l7@example.test', 'student', 'a0000000-0000-4000-8000-0000000000a1');
create or replace function t.l5() returns uuid language sql immutable as $$ select 'b0000000-0000-4000-8000-000000000005'::uuid $$;
create or replace function t.l6() returns uuid language sql immutable as $$ select 'b0000000-0000-4000-8000-000000000006'::uuid $$;
create or replace function t.l7() returns uuid language sql immutable as $$ select 'b0000000-0000-4000-8000-000000000007'::uuid $$;
create or replace function t.htext(c jsonb) returns text language sql immutable as $$ select c -> 'nurse_context' -> 'opening_handoff' ->> 'text' $$;

-- 13a. Room 04 example (Connor's A2 retake): NO order in A, first order in B. Learner and team orders kept separate.
do $$
declare run uuid; aA uuid; aB uuid; aC uuid; ctxB jsonb; ctxB2 jsonb; ctxC jsonb; h jsonb;
begin
  run := (t.start(t.l5(), t.c04()) ->> 'run_id')::uuid; aA := t.attempt(run, 1);
  perform t.done(t.l5(), aA); perform t.open(t.l5(), run, 2); aB := t.attempt(run, 2);
  ctxB := t.ctx(t.l5(), aB);
  perform t.ok(t.htext(ctxB) = '[PLACEHOLDER] Key order history: no order' and (ctxB -> 'opening_handoff' -> 'history' -> 'subjects' -> 0 ->> 'no_order')::boolean, '04 example: B opening history says "no order" (none in A)');
  perform t.ok((t.rec(t.l5(), aB, 'r4-b-key', 'order', 'ordered', 'ld04-key-order', null, '{"label":"[PLACEHOLDER] key order"}') ->> 'recorded')::boolean, '04 example: learner places the FIRST key order in B');
  perform t.ok((t.recas(aB, 'team', 'r4-b-team', 'order', 'ordered', 'ld04-key-order', null, '{"label":"[PLACEHOLDER] key order (team)"}') ->> 'recorded')::boolean, '04 example: the team places its own key order in B');
  ctxB2 := t.ctx(t.l5(), aB);
  perform t.ok(ctxB2 -> 'opening_handoff' = ctxB -> 'opening_handoff' and t.htext(ctxB2) not like '%r4-b-%', 'scope: B''s opening never includes B''s own rows (unchanged after B writes)');
  h := public.linked__history(run, 2::smallint);
  perform t.ok(h ->> 'text' not like '%r4-b-%' and h -> 'covered_stages' = '["A"]', 'scope: live history through B while B is OPEN covers completed A only');
  perform t.done(t.l5(), aB); perform t.open(t.l5(), run, 3); aC := t.attempt(run, 3);
  ctxC := t.ctx(t.l5(), aC);
  perform t.ok(t.htext(ctxC) = '[PLACEHOLDER] Key order history: Order r4-b-key (key order): B — learner ordered. Order r4-b-team (key order): B — team ordered.',
               '04 example: C history shows the order with stage B, actor learner, status ordered; the team order separately as team');
  perform t.ok(t.htext(ctxC) not like '%A — %' and t.htext(ctxC) not like '%no order%', '04 example: C does NOT credit A with the B order and does not say "no order"');
  perform t.ok(public.linked__history(run, 1::smallint) ->> 'text' = '[PLACEHOLDER] Key order history: no order' and public.linked__history(run, 1::smallint) -> 'covered_stages' = '["A"]',
               'scope: history through A, read after B is COMPLETED, still excludes B (never a later stage)');
  perform t.ok((select array_agg(o ->> 'order_id') from jsonb_array_elements(ctxC -> 'opening_handoff' -> 'history' -> 'subjects' -> 0 -> 'learner_orders') o) = array['r4-b-key']
               and (ctxC -> 'opening_handoff' -> 'history' -> 'subjects' -> 0 -> 'team_orders' -> 0 ->> 'order_id') = 'r4-b-team'
               and (ctxC -> 'opening_handoff' -> 'history' -> 'subjects' -> 0 -> 'team_orders' -> 0 -> 'entries' -> 0 ->> 'actor') = 'team', '04 example: learner orders and team orders are separate sections; team entries carry actor=team');
  perform t.ok(not exists (select 1 from jsonb_array_elements(t.call(t.l5(), format('select public.linked_learner_credit_evidence(%L)', run))) e where e ->> 'event_id' = 'r4-b-team')
               and (ctxC -> 'opening_handoff' -> 'history' ->> 'counts_as_credit') = 'false', '04 example: the team order never counts as learner credit; the history is not credit evidence');
  perform t.ok((t.rec(t.l5(), aC, 'r4-c-key', 'order', 'ordered', 'ld04-key-order', null, '{"label":"[PLACEHOLDER] key order"}') ->> 'recorded')::boolean, 'C: learner orders again in C');
  perform t.ok(t.htext(t.ctx(t.l5(), aC)) = t.htext(ctxC) and t.htext(t.ctx(t.l5(), aC)) not like '%r4-c-%', 'scope: C''s opening never includes C''s own rows');
  perform t.ok(public.linked__history(run, 3::smallint) ->> 'text' not like '%r4-c-%', 'scope: live history through C while C is OPEN excludes C (completed stages only)');
  perform t.put('r4_run', to_jsonb(run)); perform t.put('r4_ctxC', ctxC);
end $$;

-- 13b. Room 05 example: ordered + started in A, HELD in B.
do $$
declare run uuid; aA uuid; aB uuid; aC uuid; ctxB jsonb; ctxC jsonb; mar text; hist text;
begin
  run := (t.start(t.l5(), t.c05()) ->> 'run_id')::uuid; aA := t.attempt(run, 1);
  perform t.rec(t.l5(), aA, 'r5-a-key', 'order', 'ordered', 'ld05-key-order', null, '{"label":"[PLACEHOLDER] key infusion"}');
  perform t.ok((t.rec(t.l5(), aA, 'r5-a-start', 'mar', 'started', null, 'r5-a-key') ->> 'recorded')::boolean, '05 example: ordered and started in A');
  perform t.done(t.l5(), aA); perform t.open(t.l5(), run, 2); aB := t.attempt(run, 2);
  ctxB := t.ctx(t.l5(), aB);
  perform t.ok(t.htext(ctxB) = '[PLACEHOLDER] Key order history: Order r5-a-key (key order): A — learner ordered; A — learner started.', '05 example: B opening says ordered + started in A');
  perform t.ok(t.htext(ctxB) not like '%no order%', '05 example: B opening does NOT say "no order"');
  perform t.ok((t.rec(t.l5(), aB, 'r5-b-hold', 'mar', 'held', null, 'r5-a-key') ->> 'recorded')::boolean, '05 example: held in B');
  perform t.done(t.l5(), aB); perform t.open(t.l5(), run, 3); aC := t.attempt(run, 3);
  ctxC := t.ctx(t.l5(), aC);
  perform t.ok(t.htext(ctxC) = '[PLACEHOLDER] Key order history: Order r5-a-key (key order): A — learner ordered; A — learner started; B — learner held.', '05 example: C opening says ordered + started in A, held in B');
  perform t.ok(t.htext(ctxC) not like '%B — learner started%' and t.htext(ctxC) not like '%no order%', '05 example: C does NOT say "started in B"');
  select string_agg((m ->> 'stage') || ':' || (m ->> 'event'), ',' order by (m ->> 'stage'), m ->> 'event_id') into mar from jsonb_array_elements(ctxC -> 'emr' -> 'mar') m;
  select string_agg((e ->> 'stage') || ':' || (e ->> 'status'), ',' order by (e ->> 'seq')::bigint) into hist
    from jsonb_array_elements(ctxC -> 'opening_handoff' -> 'history' -> 'subjects' -> 0 -> 'learner_orders' -> 0 -> 'entries') e where e ->> 'status' <> 'ordered';
  perform t.ok(mar = 'A:started,B:held' and hist = mar and (t.order(ctxC, 'r5-a-key') ->> 'doses_given')::int = 0, '05 example: history consistent with the MAR (A started, B held, no dose given)');
  perform t.put('r5_run', to_jsonb(run)); perform t.put('r5_ctxC', ctxC);
end $$;

-- 13c. Grouping by ORDER ID + ledger sequence when timestamps tie or run backwards; results status only (no values).
do $$
declare run uuid; aA uuid; aB uuid; ctxB jsonb; r jsonb; n bigint; subj jsonb;
begin
  run := (t.start(t.l6(), t.c05()) ->> 'run_id')::uuid; aA := t.attempt(run, 1);
  perform t.rec(t.l6(), aA, 'g-1', 'order', 'ordered', 'ld05-key-order', null, '{"label":"[PLACEHOLDER] key infusion"}');
  n := t.nledger(); r := t.rec(t.l6(), aA, 'g-1', 'order', 'ordered', 'ld05-key-order', null, '{"label":"[PLACEHOLDER] key infusion"}');
  perform t.ok((r ->> 'idempotent')::boolean and t.nledger() = n, 'grouping: a same-event-id retry adds no row');
  perform t.rec(t.l6(), aA, 'g-2', 'order', 'ordered', 'ld05-key-order', null, '{"label":"[PLACEHOLDER] key infusion (repeat)"}');
  perform t.rec(t.l6(), aA, 'g-1-start', 'mar', 'started', null, 'g-1');
  perform t.rec(t.l6(), aA, 'g-2-give', 'mar', 'given', null, 'g-2');
  perform t.rec(t.l6(), aA, 'g-1-hold', 'mar', 'held', null, 'g-1');
  perform t.rec(t.l6(), aA, 'lab-1', 'order', 'ordered', 'cbc', null, '{"label":"CBC"}');
  perform t.recas(aA, 'faculty', 'lab-1-res', 'result', 'resulted', null, 'lab-1', '{"label":"CBC","value":"K 9.97"}');
  perform t.recas(aA, 'faculty', 'lab-1-rel', 'result', 'released', null, 'lab-1', '{"label":"CBC","value":"K 9.97"}');
  -- tamper timestamps (test-only, superuser): every row at the SAME instant, and elapsed_sec running BACKWARDS vs the ledger sequence
  perform set_config('session_replication_role', 'replica', true);
  update public.linked_case_ledger set occurred_at = '2026-01-01T00:00:00Z', elapsed_sec = 100000 - id::int where run_id = run;
  perform set_config('session_replication_role', 'origin', true);
  perform t.done(t.l6(), aA); perform t.open(t.l6(), run, 2); aB := t.attempt(run, 2);
  ctxB := t.ctx(t.l6(), aB); subj := ctxB -> 'opening_handoff' -> 'history' -> 'subjects';
  perform t.ok(t.htext(ctxB) = E'[PLACEHOLDER] Key order history: Order g-1 (key order): A — learner ordered; A — learner started; A — learner held. Order g-2 (key order): A — learner ordered; A — learner administered (dose given).\n[PLACEHOLDER] cbc history: Order lab-1 (cbc): A — learner ordered; A — faculty result released (value in chart only).',
               'ledger order + grouping: two key orders grouped by order id, entries in ledger sequence despite tied / backwards timestamps');
  perform t.ok(jsonb_array_length(subj -> 0 -> 'learner_orders') = 2 and (select count(*) from regexp_matches(t.htext(ctxB), 'Order g-1 ', 'g')) = 1, 'grouping: a deliberate repeat (new order id) is its own group; the retry did not duplicate');
  perform t.ok(t.htext(ctxB) not like '%9.97%' and (ctxB -> 'nurse_context')::text not like '%9.97%' and (ctxB -> 'opening_handoff')::text not like '%9.97%' and t.htext(ctxB) not like '%resulted%',
               'no values: the opening history and nurse view carry result STATUS only (value stays chart-only; unreleased "resulted" not listed)');
  perform t.ok((ctxB -> 'emr' -> 'results' -> 0 -> 'value' ->> 'value') = 'K 9.97', 'control: the EMR (wider) still shows the released value');
end $$;

-- 13d. Freeze on open, reload stability, faculty template edits, later ledger writes, retake isolation, abandoned runs.
do $$
declare run uuid := (t.get('r4_run') #>> '{}')::uuid; aC uuid; c0 jsonb := t.get('r4_ctxC'); reads text[]; ok boolean; run2 uuid; ctx jsonb; aB uuid; runA uuid;
begin
  aC := t.attempt(run, 3);
  reads := array[t.ctx(t.l5(), aC) -> 'opening_handoff' ->> 'history_sha', t.ctx(t.l5(), aC) -> 'opening_handoff' ->> 'history_sha', t.ctx(t.l5(), aC) -> 'opening_handoff' ->> 'history_sha'];
  perform t.ok(reads[1] = reads[2] and reads[2] = reads[3] and reads[1] = c0 -> 'opening_handoff' ->> 'history_sha', 'freeze: history sha identical across reloads');
  perform t.ok((select opening_history_sha = encode(sha256(convert_to(opening_history::text, 'UTF8')), 'hex') from public.linked_case_stage_attempts where id = aC), 'freeze: stored sha matches the stored history');
  perform t.ok(not (t.open(t.l5(), run, 3) ->> 'created')::boolean and t.ctx(t.l5(), aC) -> 'opening_handoff' = c0 -> 'opening_handoff', 'freeze: re-opening C returns the identical stored text');
  perform t.ok((t.call(t.adm(), format('select public.linked_set_history_template(%L, %L, %L, %L)', t.c04(), 'ld04-key-order', 'key order', '[PLACEHOLDER EDITED] {history}')) ->> 'saved')::boolean, 'faculty edits the history placeholder');
  perform t.ok(t.call(t.l5(), format('select public.linked_set_history_template(%L, %L, %L, %L)', t.c04(), 'ld04-key-order', 'x', 'x {history}')) ->> 'reason' = 'faculty_only', 'a learner cannot edit the history placeholder');
  perform t.ok(t.call(t.adm(), format('select public.linked_set_history_template(%L, %L, %L, %L)', t.c04(), 'ld04-key-order', 'x', 'no token')) ->> 'reason' = 'template_needs_history_token', 'a placeholder must contain {history}');
  perform t.ok(t.ctx(t.l5(), aC) -> 'opening_handoff' = c0 -> 'opening_handoff', 'freeze: a later template edit does not rewrite an opened stage');
  -- a later ledger write into a covered stage (only possible bypassing the guards, test-only superuser insert)
  perform set_config('session_replication_role', 'replica', true);
  insert into public.linked_case_ledger (run_id, attempt_id, stage_index, event_id, subject_key, kind, event, origin, payload, elapsed_sec, credit_eligible, content_sha)
    values (run, t.attempt(run, 2), 2, 'late-injected', 'ld04-key-order', 'order', 'ordered', 'learner', '{"label":"late"}', 1, true, 'x');
  perform set_config('session_replication_role', 'origin', true);
  perform t.ok(t.ctx(t.l5(), aC) -> 'opening_handoff' = c0 -> 'opening_handoff' and t.htext(t.ctx(t.l5(), aC)) not like '%late-injected%', 'freeze: a later ledger row in a covered stage does not rewrite C''s stored text');
  begin update public.linked_case_stage_attempts set opening_history = '{}' where id = aC; ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'freeze: the stored opening history cannot be updated');
  -- retake: run 2 generates from its own run only (new template applies to newly opened stages)
  perform t.call(t.l5(), format('select public.linked_abandon_run(%L)', run));
  run2 := (t.start(t.l5(), t.c04()) ->> 'run_id')::uuid; perform t.done(t.l5(), t.attempt(run2, 1)); perform t.open(t.l5(), run2, 2);
  ctx := t.ctx(t.l5(), t.attempt(run2, 2));
  perform t.ok(t.htext(ctx) = '[PLACEHOLDER EDITED] no order' and (ctx ->> 'run_no')::int = 2, 'retake: run 2 B history comes from run 2 only (no order), with the edited placeholder');
  perform t.ok(t.ctx(t.l5(), aC) -> 'opening_handoff' = c0 -> 'opening_handoff', 'retake: run 1 C text unchanged');
  perform t.call(t.adm(), format('select public.linked_set_history_template(%L, %L, %L, %L)', t.c04(), 'ld04-key-order', 'key order', '[PLACEHOLDER] Key order history: {history}'));
  -- abandoned run's data never reaches a later run
  runA := (t.start(t.l7(), t.c04()) ->> 'run_id')::uuid;
  perform t.rec(t.l7(), t.attempt(runA, 1), 'ab-key', 'order', 'ordered', 'ld04-key-order', null, '{"label":"[PLACEHOLDER] key order"}');
  perform t.done(t.l7(), t.attempt(runA, 1)); perform t.open(t.l7(), runA, 2);
  perform t.call(t.l7(), format('select public.linked_abandon_run(%L)', runA));
  run2 := (t.start(t.l7(), t.c04()) ->> 'run_id')::uuid; perform t.done(t.l7(), t.attempt(run2, 1)); perform t.open(t.l7(), run2, 2);
  ctx := t.ctx(t.l7(), t.attempt(run2, 2));
  perform t.ok(t.htext(ctx) = '[PLACEHOLDER] Key order history: no order' and t.htext(ctx) not like '%ab-key%', 'scope: an abandoned run''s orders never appear in the retake''s history');
  perform t.ok(t.htext(t.ctx(t.l7(), t.attempt(runA, 2))) like '%Order ab-key (key order): A — learner ordered.%', 'control: the abandoned run''s own B text still shows its A order');
end $$;

-- 13e. Actor is the ledger origin, never ordered_by / payload claims (history).
do $$
declare run uuid; aA uuid; ctx jsonb; s jsonb;
begin
  run := (t.start(t.l7(), t.c05()) ->> 'run_id')::uuid; aA := t.attempt(run, 1);
  perform t.rec(t.l7(), aA, 'oh-l', 'order', 'ordered', 'ld05-key-order', null, '{"label":"x","ordered_by":"team","actor":"team","origin":"team"}');
  perform t.recas(aA, 'team', 'oh-t', 'order', 'ordered', 'ld05-key-order', null, '{"label":"y","ordered_by":"learner","actor":"learner"}');
  perform t.rec(t.l7(), aA, 'oh-t-start', 'mar', 'started', null, 'oh-t', '{"actor":"team"}');
  perform t.done(t.l7(), aA); perform t.open(t.l7(), run, 2); ctx := t.ctx(t.l7(), t.attempt(run, 2)); s := ctx -> 'opening_handoff' -> 'history' -> 'subjects' -> 0;
  perform t.ok(t.htext(ctx) = '[PLACEHOLDER] Key order history: Order oh-l (key order): A — learner ordered. Order oh-t (key order): A — team ordered; A — learner started.',
               'actor: history actors come from ledger origin (payload ordered_by/actor claims ignored)');
  perform t.ok(s -> 'learner_orders' -> 0 ->> 'order_id' = 'oh-l' and s -> 'team_orders' -> 0 ->> 'order_id' = 'oh-t' and jsonb_array_length(s -> 'learner_orders') = 1, 'actor: placed_by from origin, sections split by origin');
  perform t.ok(ctx -> 'nurse_context' -> 'opening_facts' -> 'handoff' ->> 'opening_note' not similar to '%(placed|started|held|no key order)%', 'variants no longer assert order history (patient-state note only)');
end $$;

select 'linked-ld carry-forward suite: all ok';
