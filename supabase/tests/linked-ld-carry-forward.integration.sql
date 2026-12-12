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

-- =============================================================================================== 2. binding + access (04, learner L1)
do $$
declare r jsonb; r2 jsonb; run uuid; a1 uuid; asg record; ctx jsonb; ok boolean;
begin
  r := t.call(t.l1(), format('select public.linked_start_run(%L)', t.c04()));
  perform t.ok((r ->> 'started')::boolean and (r ->> 'created')::boolean and (r ->> 'run_no')::int = 1, 'L1 starts run 1 of chain 04');
  run := (r ->> 'run_id')::uuid;
  r2 := t.call(t.l1(), format('select public.linked_start_run(%L)', t.c04()));
  perform t.ok(not (r2 ->> 'created')::boolean and (r2 ->> 'run_id')::uuid = run, 'starting again returns the same active run (idempotent, one active run)');
  perform t.ok((select count(*) from public.linked_case_runs where learner_id = t.l1() and chain_id = t.c04()) = 1, 'no duplicate run was created');
  select r.learner_id, r.school_id, r.patient_id into asg from public.linked_case_runs r where r.id = run;
  perform t.ok(asg.learner_id = t.l1() and asg.school_id = 'a0000000-0000-4000-8000-0000000000a1' and asg.patient_id = '11111111-0004-4000-8000-000000000004', 'the run binds one learner, school and patient');
  a1 := t.attempt(run, 1);
  select sra.student_id, sra.school_id, sra.room_id, sra.status into asg from public.student_room_assignments sra join public.linked_case_stage_attempts a on a.assignment_id = sra.id where a.id = a1;
  perform t.ok(asg.student_id = t.l1() and asg.school_id = 'a0000000-0000-4000-8000-0000000000a1' and asg.room_id = 36 and asg.status = 'in_progress', 'stage A has its own assignment bound to the learner, school and room 36');
  perform t.ok((select count(*) from public.linked_case_stage_attempts where run_id = run) = 1, 'only stage A exists: B and C do not exist yet');
  -- other school and other learners
  r := t.call(t.l3(), format('select public.linked_start_run(%L)', t.c04()));
  perform t.ok(not (r ->> 'started')::boolean and r ->> 'reason' = 'school_scope', 'a learner from another school cannot start the chain');
  r := t.call(t.l2(), format('select public.linked_open_stage(%L, 2)', run));
  perform t.ok(not (r ->> 'opened')::boolean and r ->> 'reason' = 'not_your_run', 'another learner cannot open a stage on L1''s run');
  r := t.call(t.l2(), format('select public.linked_record(%L, %L, %L, %L, %L)', a1, 'ld04-key-order', 'order', 'ordered', '{"label":"x"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'not_your_attempt', 'another learner cannot record on L1''s attempt');
  r := t.call(t.l2(), format('select public.linked_complete_stage(%L)', a1));
  perform t.ok(not (r ->> 'completed')::boolean, 'another learner cannot complete L1''s stage');
  perform t.ok(t.call(t.l2(), format('select public.linked_stage_context(%L)', a1)) is null, 'another learner gets no context for L1''s attempt');
  perform t.ok(t.call(t.adm(), format('select public.linked_stage_context(%L)', a1)) is not null, 'a super admin can read it');
  -- direct writes and reads
  perform t.as_user(t.l1());
  begin insert into public.linked_case_ledger (run_id, attempt_id, stage_index, subject_key, kind, event, origin, elapsed_sec) values (run, a1, 1, 'x', 'order', 'ordered', 'learner', 0); ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'a learner cannot write the ledger directly');
  begin update public.linked_case_stage_attempts set status = 'completed' where id = a1; ok := (select status from public.linked_case_stage_attempts where id = a1) <> 'completed'; exception when others then ok := true; end;
  perform t.ok(ok, 'a learner cannot update an attempt directly');
  perform t.ok((select count(*) from public.linked_case_variants) = 0, 'a learner cannot read variant conditions or later-stage wording');
  perform t.ok((select count(*) from public.linked_case_runs) = 1, 'a learner sees only their own run');
  perform t.back();
  perform t.ok(not exists (select 1 from pg_proc where proname in ('linked_record', 'linked_record_as', 'linked_complete_stage', 'linked_open_stage', 'linked_start_run') and pg_get_function_arguments(oid) ~* '(timestamp|occurred|elapsed)'), 'no function accepts a client timestamp or elapsed time');
end $$;

-- =============================================================================================== 3. 04: learner path, gating, freeze once, inheritance, dedupe, order is not a dose
do $$
declare run uuid; a uuid; b uuid; c uuid; r jsonb; ctxA jsonb; ctxB jsonb; ctxC jsonb; snap1 text; snap2 text; n int; ok boolean;
begin
  select id into run from public.linked_case_runs where learner_id = t.l1() and chain_id = t.c04();
  a := t.attempt(run, 1);
  -- gating
  r := t.call(t.l1(), format('select public.linked_open_stage(%L, 2)', run));
  perform t.ok(not (r ->> 'opened')::boolean and r ->> 'reason' = 'previous_stage_not_completed', 'B cannot open before A is completed');
  r := t.call(t.l1(), format('select public.linked_open_stage(%L, 3)', run));
  perform t.ok(not (r ->> 'opened')::boolean, 'C cannot be opened early either (no skipping)');

  -- A: the learner orders; the team cannot duplicate it; a dose needs an order; ordering writes no MAR row
  r := t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld04-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 04"}'));
  perform t.ok((r ->> 'recorded')::boolean and (r ->> 'elapsed_sec')::int >= 0, 'A: the learner order is recorded with a server-side elapsed time');
  r := t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld04-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 04"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'already_recorded', 'A: repeating the same order (double click, retry) is an idempotent no-op');
  r := t.call(t.adm(), format('select public.linked_record_as(%L, %L, %L, %L, %L, %L)', a, 'team', 'ld04-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 04"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' in ('duplicate_order', 'already_recorded'), 'A: the team cannot add a second copy of the learner''s order');
  r := t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld04-no-order', 'mar', 'given', '{}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'no_order', 'A: a dose without an order is refused (a MAR event needs an order)');
  perform t.ok((select count(*) from public.linked_case_ledger where run_id = run and kind = 'mar') = 0, 'A: ordering created no MAR row: an order is not a dose');
  r := t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld04-result', 'result', 'released', '{"label":"[Placeholder] Result 04"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'results_are_released_by_faculty', 'A: a learner cannot release a result');
  r := t.call(t.l1(), format('select public.linked_record_as(%L, %L, %L, %L, %L, %L)', a, 'faculty', 'ld04-result', 'result', 'released', '{"label":"[Placeholder] Result 04"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'faculty_only', 'A: a learner cannot call the faculty recorder');
  r := t.call(t.adm(), format('select public.linked_record_as(%L, %L, %L, %L, %L, %L)', a, 'faculty', 'ld04-result', 'result', 'released', '{"label":"[Placeholder] Result 04","value":"[placeholder]"}'));
  perform t.ok((r ->> 'recorded')::boolean, 'A: faculty releases a result');
  r := t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld04-note', 'note', 'signed', '{"label":"[Placeholder] Signed note","text":"[placeholder text]"}'));
  perform t.ok((r ->> 'recorded')::boolean, 'A: a signed note is recorded');
  r := t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld04-draft', 'note', 'drafted', '{"label":"x"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'bad_event', 'A: there is no way to carry an unsigned draft');
  r := t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld04-bad', 'order', 'ordered', '{}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'label_required', 'A: an order needs a label');

  -- freeze once
  select md5(string_agg(l::text, '|' order by id)) into snap1 from public.linked_case_ledger l where run_id = run;
  r := t.call(t.l1(), format('select public.linked_complete_stage(%L)', a));
  perform t.ok((r ->> 'completed')::boolean and (r ->> 'changed')::boolean, 'A completes');
  r := t.call(t.l1(), format('select public.linked_complete_stage(%L)', a));
  perform t.ok((r ->> 'completed')::boolean and not (r ->> 'changed')::boolean, 'completing A again changes nothing (idempotent)');
  r := t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld04-late', 'order', 'ordered', '{"label":"late"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'stage_closed', 'A is closed: nothing more can be recorded');
  r := t.call(t.adm(), format('select public.linked_record_as(%L, %L, %L, %L, %L, %L)', a, 'team', 'ld04-late2', 'order', 'ordered', '{"label":"late"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'stage_closed', 'A is closed for the team too');
  select md5(string_agg(l::text, '|' order by id)) into snap2 from public.linked_case_ledger l where run_id = run;
  perform t.ok(snap1 = snap2, 'A''s verified actions are frozen: the ledger is byte-identical after completion and repeats');
  begin update public.linked_case_ledger set payload = '{}' where run_id = run; ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'ledger rows are immutable even for an owner-level update');
  begin delete from public.linked_case_ledger where run_id = run; ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'ledger rows cannot be deleted directly');
  begin update public.linked_case_stage_attempts set status = 'open' where id = a; ok := false; exception when others then ok := true; end;
  perform t.ok(ok, 'a completed attempt cannot be reopened');

  -- B inherits A
  r := t.call(t.l1(), format('select public.linked_open_stage(%L, 2)', run));
  perform t.ok((r ->> 'opened')::boolean and (r ->> 'created')::boolean and r ->> 'variant_key' = 'b-learner-order', 'B opens and the learner-order variant is selected');
  b := t.attempt(run, 2);
  r := t.call(t.l1(), format('select public.linked_open_stage(%L, 2)', run));
  perform t.ok(not (r ->> 'created')::boolean and (r ->> 'attempt_id')::uuid = b, 'opening B again returns the same attempt (reload-safe, no second assignment)');
  perform t.ok((select count(*) from public.student_room_assignments where student_id = t.l1() and room_id = 37) = 1, 'exactly one assignment exists for B');
  ctxB := t.call(t.l1(), format('select public.linked_stage_context(%L)', b));
  perform t.ok(ctxB #>> '{variant,key}' = 'b-learner-order' and (ctxB #>> '{variant,handoff,opening_note}') like '%placed by the learner in Stage A%', 'B shows the selected handoff wording');
  perform t.ok(jsonb_array_length(ctxB #> '{emr,orders}') = 1 and ctxB #>> '{emr,orders,0,subject_key}' = 'ld04-key-order' and (ctxB #>> '{emr,orders,0,carried}')::boolean and ctxB #>> '{emr,orders,0,from_stage}' = 'A', 'B inherits A''s order, marked carried from Stage A');
  perform t.ok(ctxB #>> '{emr,orders,0,ordered_by}' = 'learner' and (ctxB #>> '{emr,orders,0,state}') = 'ordered' and (ctxB #>> '{emr,orders,0,doses_given}')::int = 0, 'B keeps the source (learner), the pending state and zero doses');
  perform t.ok(jsonb_array_length(ctxB #> '{emr,orders,0,history}') = 1 and (ctxB #>> '{emr,orders,0,history,0,elapsed_sec}')::int >= 0, 'B keeps the original timing');
  perform t.ok(jsonb_array_length(ctxB #> '{emr,results}') = 1 and jsonb_array_length(ctxB #> '{emr,notes}') = 1 and jsonb_array_length(ctxB #> '{emr,mar}') = 0, 'B inherits the released result and the signed note, and no MAR events');
  perform t.ok((ctxB #>> '{nurse_context,facts}') like '%Key order 04%placed by learner in Stage A%doses given: 0%', 'B''s nurse context carries the same order (placed by learner in A, no dose)');
  perform t.ok(jsonb_array_length(ctxB -> 'own_ledger') = 0, 'B''s own ledger starts empty');
  -- dedupe + credit
  r := t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', b, 'ld04-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 04"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'duplicate_order' and r #>> '{existing,stage}' = 'A', 'B: re-ordering the carried order is refused as a duplicate (it points at Stage A)');
  r := t.call(t.adm(), format('select public.linked_record_as(%L, %L, %L, %L, %L, %L)', b, 'team', 'ld04-key-order', 'order', 'ordered', '{"label":"x"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'duplicate_order', 'B: the team cannot duplicate it either');
  r := t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', b, 'ld04-extra', 'order', 'ordered', '{"label":"[Placeholder] Extra order"}'));
  perform t.ok((r ->> 'recorded')::boolean, 'B: a new order is recorded');
  perform t.ok((select count(*) from public.linked_case_ledger where run_id = run and subject_key = 'ld04-key-order') = 1 and (select count(*) from public.linked_case_ledger where run_id = run and credit_eligible and subject_key = 'ld04-key-order') = 1, 'the key order has exactly one ledger row and one credit-eligible row (no double credit)');
  ctxB := t.call(t.l1(), format('select public.linked_stage_context(%L)', b));
  perform t.ok(ctxB #>> '{emr,orders,0,credit,stage}' = 'A', 'credit points only at the original Stage A order');
  -- A's own view must not show B
  ctxA := t.call(t.l1(), format('select public.linked_stage_context(%L)', a));
  perform t.ok(jsonb_array_length(ctxA #> '{emr,orders}') = 1 and ctxA #>> '{variant,key}' is null, 'A''s view never shows B''s data (no future data) and has no variant');

  -- C inherits A+B
  r := t.call(t.l1(), format('select public.linked_open_stage(%L, 3)', run));
  perform t.ok(not (r ->> 'opened')::boolean, 'C cannot open while B is still open');
  perform t.call(t.l1(), format('select public.linked_complete_stage(%L)', b));
  r := t.call(t.l1(), format('select public.linked_open_stage(%L, 3)', run));
  perform t.ok((r ->> 'opened')::boolean and r ->> 'variant_key' = 'c-learner-order', 'C opens with the learner-order variant');
  c := t.attempt(run, 3);
  ctxC := t.call(t.l1(), format('select public.linked_stage_context(%L)', c));
  perform t.ok(jsonb_array_length(ctxC #> '{emr,orders}') = 2 and (select count(*) from jsonb_array_elements(ctxC #> '{emr,orders}') o where (o ->> 'carried')::boolean) = 2, 'C inherits A and B orders (both carried)');
  perform t.ok(jsonb_array_length(ctxC #> '{emr,results}') = 1 and jsonb_array_length(ctxC #> '{emr,notes}') = 1, 'C still shows A''s released result and signed note');
  perform t.ok((ctxC #>> '{nurse_context,facts}') like '%Key order 04%Stage A%' and (ctxC #>> '{nurse_context,facts}') like '%Extra order%Stage B%', 'C''s nurse context reflects A and B');
  perform t.ok((select (o ->> 'subject_key') from jsonb_array_elements(ctxC #> '{emr,orders}') o where o ->> 'from_stage' = 'B') = 'ld04-extra', 'B''s order keeps its Stage B source');
  perform t.ok(ctxC #>> '{stage,room_id}' = '38' and ctxC ->> 'patient_id' = '11111111-0004-4000-8000-000000000004', 'C is room 38 for the same patient');
  -- reload stability + editing variants after open
  ctxC := t.call(t.l1(), format('select public.linked_stage_context(%L)', c));
  update public.linked_case_variants set handoff = '{"opening_note":"EDITED later by faculty"}' where chain_id = t.c04() and variant_key in ('b-learner-order', 'c-learner-order');
  perform t.ok(t.call(t.l1(), format('select public.linked_stage_context(%L)', c)) = ctxC, 'reload gives the identical context');
  perform t.ok((t.call(t.l1(), format('select public.linked_stage_context(%L)', b)) #>> '{variant,handoff,opening_note}') like '%placed by the learner in Stage A%', 'editing a variant later does not change a stage that is already open');
  select count(*) into n from public.linked_case_stage_attempts where run_id = run;
  perform t.ok(n = 3, 'run 1 has exactly three ordered attempts');
  perform t.call(t.l1(), format('select public.linked_complete_stage(%L)', c));
  perform t.ok((select status from public.linked_case_runs where id = run) = 'completed', 'completing C completes the run');
end $$;

-- =============================================================================================== 4. 04: team path (L2) and isolation between learners
do $$
declare run uuid; a uuid; b uuid; c uuid; r jsonb; ctxC jsonb; l1ctx_before text; l1ctx_after text; l1c uuid;
begin
  select a2.id into l1c from public.linked_case_stage_attempts a2 join public.linked_case_runs rr on rr.id = a2.run_id where rr.learner_id = t.l1() and rr.chain_id = t.c04() and a2.stage_index = 3;
  l1ctx_before := t.call(t.adm(), format('select public.linked_stage_context(%L)', l1c))::text;
  r := t.call(t.l2(), format('select public.linked_start_run(%L)', t.c04()));
  run := (r ->> 'run_id')::uuid; a := t.attempt(run, 1);
  r := t.call(t.adm(), format('select public.linked_record_as(%L, %L, %L, %L, %L, %L)', a, 'team', 'ld04-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 04"}'));
  perform t.ok((r ->> 'recorded')::boolean, 'team path: the team places the key order in A');
  r := t.call(t.l2(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld04-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 04"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'duplicate_order' and r #>> '{existing,origin}' = 'team', 'team path: the learner cannot place the same order afterwards (and gets no credit)');
  perform t.ok((select count(*) from public.linked_case_ledger where run_id = run and credit_eligible) = 0, 'team path: no learner credit exists for the team order');
  perform t.call(t.l2(), format('select public.linked_complete_stage(%L)', a));
  perform t.call(t.l2(), format('select public.linked_open_stage(%L, 2)', run)); b := t.attempt(run, 2);
  perform t.ok((select variant_key from public.linked_case_stage_attempts where id = b) = 'b-team-order', 'team path: B gets the team-order variant');
  perform t.ok(t.call(t.l2(), format('select public.linked_stage_context(%L)', b)) #>> '{variant,handoff,team_care,0,role}' = 'Team', 'team path: B carries the faculty team-care line');
  perform t.call(t.l2(), format('select public.linked_complete_stage(%L)', b));
  perform t.call(t.l2(), format('select public.linked_open_stage(%L, 3)', run)); c := t.attempt(run, 3);
  ctxC := t.call(t.l2(), format('select public.linked_stage_context(%L)', c));
  perform t.ok((select variant_key from public.linked_case_stage_attempts where id = c) = 'c-team-order' and ctxC #>> '{emr,orders,0,ordered_by}' = 'team' and ctxC #>> '{emr,orders,0,credit}' is null, 'team path: C reflects the team order with no learner credit');
  perform t.ok((t.call(t.l1(), format('select public.linked_stage_context(%L)', l1c)) #>> '{emr,orders,0,ordered_by}') = 'learner' and (select variant_key from public.linked_case_stage_attempts where id = l1c) = 'c-learner-order', 'the learner path is unchanged: C reflects the learner order (the two paths differ)');
  l1ctx_after := t.call(t.adm(), format('select public.linked_stage_context(%L)', l1c))::text;
  perform t.ok(l1ctx_before = l1ctx_after, 'L2''s run did not change L1''s run at all');
end $$;

-- =============================================================================================== 5. 05: ordered only vs started then held in B; order is not a dose
do $$
declare run1 uuid; run2 uuid; a uuid; b uuid; c uuid; r jsonb; ctx jsonb; res jsonb;
begin
  -- L1: ordered in A, nothing in B
  r := t.call(t.l1(), format('select public.linked_start_run(%L)', t.c05())); run1 := (r ->> 'run_id')::uuid; a := t.attempt(run1, 1);
  perform t.ok((t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld05-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 05"}')) ->> 'recorded')::boolean, '05/L1: ordered in A');
  perform t.call(t.l1(), format('select public.linked_complete_stage(%L)', a));
  perform t.call(t.l1(), format('select public.linked_open_stage(%L, 2)', run1)); b := t.attempt(run1, 2);
  perform t.ok((select variant_key from public.linked_case_stage_attempts where id = b) = 'b-ordered', '05/L1: B reads "ordered, pending"');
  perform t.call(t.l1(), format('select public.linked_complete_stage(%L)', b));
  perform t.call(t.l1(), format('select public.linked_open_stage(%L, 3)', run1)); c := t.attempt(run1, 3);
  ctx := t.call(t.l1(), format('select public.linked_stage_context(%L)', c));
  perform t.ok((select variant_key from public.linked_case_stage_attempts where id = c) = 'c-ordered-only', '05/L1: C reflects ordered-only');
  perform t.ok(ctx #>> '{emr,orders,0,state}' = 'ordered' and (ctx #>> '{emr,orders,0,doses_given}')::int = 0 and jsonb_array_length(ctx #> '{emr,mar}') = 0 and jsonb_array_length(ctx #> '{emr,orders,0,history}') = 1, '05/L1: C shows a pending order with no MAR event and no dose');
  perform t.ok((ctx #>> '{nurse_context,facts}') like '%state now: ordered; doses given: 0%', '05/L1: the nurse context says ordered and no dose');
  perform t.call(t.l1(), format('select public.linked_complete_stage(%L)', c));

  -- L2: ordered in A, started then held in B
  r := t.call(t.l2(), format('select public.linked_start_run(%L)', t.c05())); run2 := (r ->> 'run_id')::uuid; a := t.attempt(run2, 1);
  perform t.call(t.l2(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld05-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 05"}'));
  perform t.call(t.l2(), format('select public.linked_complete_stage(%L)', a));
  perform t.call(t.l2(), format('select public.linked_open_stage(%L, 2)', run2)); b := t.attempt(run2, 2);
  r := t.call(t.l2(), format('select public.linked_record(%L, %L, %L, %L, %L)', b, 'ld05-key-order', 'mar', 'held', '{}'));
  perform t.ok((r ->> 'recorded')::boolean, '05/L2: hold is allowed on a pending order (not started yet) and is recorded');
  -- fresh path for the real demo: start then hold (use a second subject to also test the illegal ones)
  r := t.call(t.l2(), format('select public.linked_record(%L, %L, %L, %L, %L)', b, 'ld05-key-order', 'mar', 'given', '{}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'invalid_transition', '05/L2: a dose cannot be given while the order is held');
  r := t.call(t.l2(), format('select public.linked_record(%L, %L, %L, %L, %L)', b, 'ld05-key-order', 'mar', 'started', '{}'));
  perform t.ok((r ->> 'recorded')::boolean, '05/L2: started after a hold is allowed');
  r := t.call(t.l2(), format('select public.linked_record(%L, %L, %L, %L, %L, %L)', b, 'ld05-key-order', 'mar', 'held', '{"reason":"[placeholder]"}', 2));
  perform t.ok((r ->> 'recorded')::boolean, '05/L2: held again (second hold event) is recorded');
  perform t.call(t.l2(), format('select public.linked_complete_stage(%L)', b));
  perform t.call(t.l2(), format('select public.linked_open_stage(%L, 3)', run2)); c := t.attempt(run2, 3);
  ctx := t.call(t.l2(), format('select public.linked_stage_context(%L)', c));
  perform t.ok((select variant_key from public.linked_case_stage_attempts where id = c) = 'c-held-after-start', '05/L2: C reflects started then held');
  perform t.ok(ctx #>> '{emr,orders,0,state}' = 'held' and (ctx #>> '{emr,orders,0,doses_given}')::int = 0, '05/L2: C shows held with no dose given');
  perform t.ok(jsonb_array_length(ctx #> '{emr,mar}') = 3 and (select string_agg(m ->> 'event' || '@' || (m ->> 'stage'), ',' order by (m ->> 'stage'), (m ->> 'at_elapsed_sec')::int, (m ->> 'seq')::int) from jsonb_array_elements(ctx #> '{emr,mar}') m) like 'held@B,started@B,held@B', '05/L2: C keeps every MAR event with its stage, in order');
  perform t.ok(jsonb_array_length(ctx #> '{emr,orders,0,history}') = 4 and ctx #>> '{emr,orders,0,history,0,stage}' = 'A' and ctx #>> '{emr,orders,0,history,0,event}' = 'ordered', '05/L2: the order''s history starts with the original Stage A order');
  perform t.ok((t.call(t.l1(), format('select public.linked_stage_context(%L)', t.attempt(run1, 3))) #>> '{emr,orders,0,state}') = 'ordered', 'the two 05 paths differ in C: ordered vs held');

  -- a dose, separately: given is its own event and the only thing that counts as a dose
  perform t.call(t.l2(), format('select public.linked_complete_stage(%L)', c));
end $$;

-- =============================================================================================== 6. released results over time, retake isolation, one active run
do $$
declare run1 uuid; run2 uuid; a uuid; b uuid; r jsonb; ctxB jsonb; ctx2 jsonb; before_ctx text; c uuid; n int;
begin
  -- L4 on 05: a result released only in B must not be visible in A, but is visible in B and C
  r := t.call(t.l4(), format('select public.linked_start_run(%L)', t.c05())); run1 := (r ->> 'run_id')::uuid; a := t.attempt(run1, 1);
  perform t.call(t.l4(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld05-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 05"}'));
  perform t.call(t.l4(), format('select public.linked_complete_stage(%L)', a));
  perform t.call(t.l4(), format('select public.linked_open_stage(%L, 2)', run1)); b := t.attempt(run1, 2);
  perform t.call(t.adm(), format('select public.linked_record_as(%L, %L, %L, %L, %L, %L)', b, 'faculty', 'ld05-later-result', 'result', 'released', '{"label":"[Placeholder] Result released in B"}'));
  perform t.ok(jsonb_array_length(t.call(t.l4(), format('select public.linked_stage_context(%L)', a)) #> '{emr,results}') = 0, 'a result released in B is not visible from A (no future data)');
  perform t.ok(jsonb_array_length(t.call(t.l4(), format('select public.linked_stage_context(%L)', b)) #> '{emr,results}') = 1, 'it is visible in B once released');
  perform t.call(t.l4(), format('select public.linked_record(%L, %L, %L, %L, %L)', b, 'ld05-key-order', 'mar', 'started', '{}'));
  perform t.call(t.l4(), format('select public.linked_record(%L, %L, %L, %L, %L, %L)', b, 'ld05-key-order', 'mar', 'given', '{"dose":"[placeholder]"}', 1));
  perform t.ok((t.call(t.l4(), format('select public.linked_stage_context(%L)', b)) #>> '{emr,orders,0,doses_given}')::int = 1, 'a dose is counted only when a "given" MAR event exists');
  perform t.call(t.l4(), format('select public.linked_complete_stage(%L)', b));
  perform t.call(t.l4(), format('select public.linked_open_stage(%L, 3)', run1)); c := t.attempt(run1, 3);
  perform t.ok(jsonb_array_length(t.call(t.l4(), format('select public.linked_stage_context(%L)', c)) #> '{emr,results}') = 1, 'C inherits the result released in B');
  perform t.call(t.l4(), format('select public.linked_complete_stage(%L)', c));
  before_ctx := t.call(t.adm(), format('select public.linked_stage_context(%L)', c))::text;

  -- retake: a new run, nothing shared, run 1 untouched
  r := t.call(t.l4(), format('select public.linked_start_run(%L)', t.c05()));
  perform t.ok((r ->> 'created')::boolean and (r ->> 'run_no')::int = 2, 'retake creates run 2 only after run 1 is finished');
  run2 := (r ->> 'run_id')::uuid;
  ctx2 := t.call(t.l4(), format('select public.linked_stage_context(%L)', t.attempt(run2, 1)));
  perform t.ok(jsonb_array_length(ctx2 #> '{emr,orders}') = 0 and jsonb_array_length(ctx2 #> '{emr,results}') = 0 and jsonb_array_length(ctx2 #> '{emr,mar}') = 0 and ctx2 #>> '{nurse_context,facts}' = '[]', 'run 2 starts clean: nothing from run 1 is inherited');
  perform t.ok((select count(*) from public.student_room_assignments where student_id = t.l4() and room_id = 39) = 2, 'run 2 has its own stage A assignment (a retake is isolated, not a reopen)');
  r := t.call(t.l4(), format('select public.linked_record(%L, %L, %L, %L, %L)', t.attempt(run2, 1), 'ld05-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 05"}'));
  perform t.ok((r ->> 'recorded')::boolean, 'run 2 can order the same key: it is a different run, so it is not a duplicate of run 1''s order');
  perform t.ok(t.call(t.adm(), format('select public.linked_stage_context(%L)', c))::text = before_ctx, 'run 1''s context is byte-identical after run 2 activity');
  r := t.call(t.l4(), format('select public.linked_start_run(%L)', t.c05()));
  perform t.ok(not (r ->> 'created')::boolean and (r ->> 'run_id')::uuid = run2, 'while run 2 is active, starting again returns run 2 (one active run)');
  perform t.ok((t.call(t.l4(), format('select public.linked_abandon_run(%L)', run2)) ->> 'abandoned')::boolean, 'a learner can abandon the active run');
  r := t.call(t.l4(), format('select public.linked_start_run(%L)', t.c05()));
  perform t.ok((r ->> 'created')::boolean and (r ->> 'run_no')::int = 3, 'after abandoning, a retake is run 3');
  r := t.call(t.l4(), format('select public.linked_record(%L, %L, %L, %L, %L)', t.attempt(run2, 1), 'ld05-after-abandon', 'order', 'ordered', '{"label":"x"}'));
  perform t.ok(not (r ->> 'recorded')::boolean and r ->> 'reason' = 'stage_closed', 'an abandoned run accepts nothing more');
  -- a new run uses the CURRENT definitions (faculty edits apply to later runs, never to opened stages)
  select count(*) into n from public.linked_case_runs where learner_id = t.l4();
  perform t.ok(n = 3, 'three isolated runs exist for the learner');
end $$;

-- =============================================================================================== 7. 05 clean paths: started then held; held without ever starting
do $$
declare r jsonb; runA uuid; runB uuid; a uuid; b uuid; c uuid; ctx jsonb;
begin
  -- L1 retakes 05 (run 1 finished): order in A, STARTED then HELD in B
  r := t.call(t.l1(), format('select public.linked_start_run(%L)', t.c05())); runA := (r ->> 'run_id')::uuid; a := t.attempt(runA, 1);
  perform t.ok((r ->> 'run_no')::int = 2, '05 retake for L1 is run 2');
  perform t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld05-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 05"}'));
  perform t.call(t.l1(), format('select public.linked_complete_stage(%L)', a));
  perform t.call(t.l1(), format('select public.linked_open_stage(%L, 2)', runA)); b := t.attempt(runA, 2);
  perform t.ok((t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', b, 'ld05-key-order', 'mar', 'started', '{}')) ->> 'recorded')::boolean, 'started in B (a started order, not yet a dose)');
  perform t.ok((t.call(t.l1(), format('select public.linked_record(%L, %L, %L, %L, %L)', b, 'ld05-key-order', 'mar', 'held', '{}')) ->> 'recorded')::boolean, 'held in B');
  perform t.call(t.l1(), format('select public.linked_complete_stage(%L)', b));
  perform t.call(t.l1(), format('select public.linked_open_stage(%L, 3)', runA)); c := t.attempt(runA, 3);
  ctx := t.call(t.l1(), format('select public.linked_stage_context(%L)', c));
  perform t.ok((select variant_key from public.linked_case_stage_attempts where id = c) = 'c-held-after-start' and ctx #>> '{emr,orders,0,state}' = 'held' and (ctx #>> '{emr,orders,0,doses_given}')::int = 0 and jsonb_array_length(ctx #> '{emr,mar}') = 2, 'started then held: C reflects it (held, started and held kept in order, no dose)');
  perform t.call(t.l1(), format('select public.linked_complete_stage(%L)', c));

  -- L2 retakes 05 (run 1 finished): held WITHOUT ever starting
  r := t.call(t.l2(), format('select public.linked_start_run(%L)', t.c05())); runB := (r ->> 'run_id')::uuid; a := t.attempt(runB, 1);
  perform t.call(t.l2(), format('select public.linked_record(%L, %L, %L, %L, %L)', a, 'ld05-key-order', 'order', 'ordered', '{"label":"[Placeholder] Key order 05"}'));
  perform t.call(t.l2(), format('select public.linked_complete_stage(%L)', a));
  perform t.call(t.l2(), format('select public.linked_open_stage(%L, 2)', runB)); b := t.attempt(runB, 2);
  perform t.call(t.l2(), format('select public.linked_record(%L, %L, %L, %L, %L)', b, 'ld05-key-order', 'mar', 'held', '{}'));
  perform t.call(t.l2(), format('select public.linked_complete_stage(%L)', b));
  perform t.call(t.l2(), format('select public.linked_open_stage(%L, 3)', runB)); c := t.attempt(runB, 3);
  ctx := t.call(t.l2(), format('select public.linked_stage_context(%L)', c));
  perform t.ok(ctx #>> '{emr,orders,0,state}' = 'held' and (select variant_key from public.linked_case_stage_attempts where id = c) = 'c-default', 'held without ever starting: the data carries (state held) but no demo variant matches, so faculty''s default applies (a faculty decision to cover this path)');
end $$;

select 'ALL LINKED L&D TESTS PASSED';
