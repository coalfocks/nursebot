-- Integration tests for 20261212200000_linked_case_runs_carry_forward.sql on a THROWAWAY Postgres (see the runner script).
-- Synthetic data only. Roles are impersonated with SET ROLE + request.jwt.claim.sub, exactly as PostgREST does.
\set ON_ERROR_STOP on
\set VERBOSITY terse

create schema if not exists t;
grant usage on schema t to public;
create or replace function t.ok(c boolean, label text) returns void language plpgsql as $$ begin if c is not true then raise exception 'FAIL: %', label; end if; raise notice 'ok: %', label; end $$;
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
  perform t.ok(t.rec(t.l1(), a1, 'l1-a-late', 'order', 'ordered', 'late', null, '{"label":"late"}') ->> 'reason' = 'stage_closed', 'freeze: nothing new can be recorded into completed A');
  perform t.ok((t.rec(t.l1(), a1, 'l1-a-cbc', 'order', 'ordered', 'cbc', null, '{"label":"CBC"}') ->> 'idempotent')::boolean, 'a late retry of an A event id stays an idempotent no-op');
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
  perform t.ok(ctxB -> 'nurse_context' -> 'opening_facts' -> 'handoff' ->> 'opening_note' like '%placed by the learner in Stage A%'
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
  perform t.ok(ctxC -> 'nurse_context' -> 'opening_facts' -> 'handoff' ->> 'opening_note' like '%team placed the key order%', '04 team path: C handoff reflects the team path');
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
  perform t.ok(ctxC -> 'nurse_context' -> 'opening_facts' -> 'handoff' ->> 'opening_note' like '%started in Stage B and then held%', '05: C handoff text is the held-after-start variant');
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

select 'linked-ld carry-forward suite: all ok';
