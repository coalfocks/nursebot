\set QUIET on
\pset tuples_only on
create or replace function pg_temp.call(u uuid, q text) returns jsonb language plpgsql as $$ declare r jsonb; begin perform set_config('request.jwt.claim.sub', u::text, true); perform set_config('request.jwt.claims', json_build_object('sub',u,'role','authenticated')::text, true); set local role authenticated; execute q into r; reset role; return r; end $$;
do $$
declare L uuid := 'a16fed52-3a5b-4f20-b17c-88597e545222'; c04 uuid; c05 uuid; run uuid; a uuid; r jsonb;
begin
  select id into c04 from linked_case_chains where chain_key='LD-04'; select id into c05 from linked_case_chains where chain_key='LD-05';
  for run in select id from linked_case_runs where learner_id=L and status='active' loop perform pg_temp.call(L, format('select linked_abandon_run(%L)', run)); end loop;
  -- ROOM 04: no order in A, first order in B
  run := (pg_temp.call(L, format('select linked_start_run(%L)', c04)) ->> 'run_id')::uuid;
  a := (select id from linked_case_stage_attempts where run_id=run and stage_index=1);
  perform pg_temp.call(L, format('select linked_complete_stage(%L)', a));
  r := pg_temp.call(L, format('select linked_open_stage(%L, 2)', run)); a := (r->>'attempt_id')::uuid;
  raise notice '04 B variant=% note=% | history=%', r->>'variant_key', (select snapshot->'handoff'->>'opening_note' from linked_case_stage_attempts where id=a), coalesce((select opening_history->>'text' from linked_case_stage_attempts where id=a), '(column absent before fix)');
  perform pg_temp.call(L, format('select linked_record(%L, %L, %L, %L, %L, null, %L::jsonb)', a, 'repro-b-key', 'order', 'ordered', 'ld04-key-order', '{"label":"[Placeholder] Key order 04"}'));
  perform pg_temp.call(L, format('select linked_complete_stage(%L)', a));
  r := pg_temp.call(L, format('select linked_open_stage(%L, 3)', run)); a := (r->>'attempt_id')::uuid;
  raise notice '04 C variant=% note=% | history=%', r->>'variant_key', (select snapshot->'handoff'->>'opening_note' from linked_case_stage_attempts where id=a), coalesce((select opening_history->>'text' from linked_case_stage_attempts where id=a), '(column absent before fix)');
  -- ROOM 05: ordered+started in A, held in B
  run := (pg_temp.call(L, format('select linked_start_run(%L)', c05)) ->> 'run_id')::uuid;
  a := (select id from linked_case_stage_attempts where run_id=run and stage_index=1);
  perform pg_temp.call(L, format('select linked_record(%L, %L, %L, %L, %L, null, %L::jsonb)', a, 'repro-a-key', 'order', 'ordered', 'ld05-key-order', '{"label":"[Placeholder] Key order 05"}'));
  perform pg_temp.call(L, format('select linked_record(%L, %L, %L, %L, null, %L)', a, 'repro-a-start', 'mar', 'started', 'repro-a-key'));
  perform pg_temp.call(L, format('select linked_complete_stage(%L)', a));
  r := pg_temp.call(L, format('select linked_open_stage(%L, 2)', run)); a := (r->>'attempt_id')::uuid;
  raise notice '05 B variant=% note=% | history=%', r->>'variant_key', (select snapshot->'handoff'->>'opening_note' from linked_case_stage_attempts where id=a), coalesce((select opening_history->>'text' from linked_case_stage_attempts where id=a), '(column absent before fix)');
  perform pg_temp.call(L, format('select linked_record(%L, %L, %L, %L, null, %L)', a, 'repro-b-hold', 'mar', 'held', 'repro-a-key'));
  perform pg_temp.call(L, format('select linked_complete_stage(%L)', a));
  r := pg_temp.call(L, format('select linked_open_stage(%L, 3)', run)); a := (r->>'attempt_id')::uuid;
  raise notice '05 C variant=% note=% | history=%', r->>'variant_key', (select snapshot->'handoff'->>'opening_note' from linked_case_stage_attempts where id=a), coalesce((select opening_history->>'text' from linked_case_stage_attempts where id=a), '(column absent before fix)');
  raise notice '05 C MAR=%', (select jsonb_agg(jsonb_build_object('stage',m->>'stage','event',m->>'event','origin',m->>'origin')) from jsonb_array_elements(pg_temp.call(L, format('select linked_stage_context(%L)', a))->'emr'->'mar') m);
end $$;
