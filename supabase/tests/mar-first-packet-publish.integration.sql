-- Step 3 of the first-MAR-packet suite: after 20261210010000. Scratch DB only.
\set ON_ERROR_STOP on

-- 1. Grants: authenticated may call it, anon/public may not.
do $$ begin
  if not has_function_privilege('authenticated', 'public.publish_manual_mar_packet_from_history(uuid,integer,integer,text)', 'EXECUTE') then raise exception 'authenticated lacks execute'; end if;
  if has_function_privilege('anon', 'public.publish_manual_mar_packet_from_history(uuid,integer,integer,text)', 'EXECUTE') then raise exception 'anon can execute'; end if;
end $$;
-- The function is SECURITY DEFINER: its search_path must be pinned empty (every reference is schema-qualified).
do $$
declare cfg text[]; defn boolean;
begin
  select p.proconfig, p.prosecdef into cfg, defn from pg_proc p
   where p.oid = 'public.publish_manual_mar_packet_from_history(uuid,integer,integer,text)'::regprocedure;
  if not defn then raise exception 'function is not SECURITY DEFINER'; end if;
  if cfg is null or not (cfg @> array['search_path=""']) then raise exception 'search_path is not pinned to empty: %', cfg; end if;
end $$;
select 'grants (authenticated only) and pinned empty search_path: ok';

-- 2. Refusals write nothing: unauthenticated, student, test_user, other-school admin,
--    invalid/stale history revision, missing history, order-linked (invalid) history.
do $$
declare stmt text := 'select public.publish_manual_mar_packet_from_history(''30000000-0000-0000-0000-000000000001'', 9119, 1, null)';
begin
  perform mfp_test.act_as(null);
  perform mfp_test.expect(stmt, 'MANUAL_MAR_AUTH_REQUIRED');
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000b1');
  perform mfp_test.expect(stmt, 'MANUAL_MAR_ADMIN_REQUIRED');
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000c1');
  perform mfp_test.expect(stmt, 'MANUAL_MAR_ADMIN_REQUIRED');
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000a3');
  perform mfp_test.expect(stmt, 'MANUAL_MAR_SCHOOL_SCOPE_MISMATCH');
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000a1');
  perform mfp_test.expect('select public.publish_manual_mar_packet_from_history(''30000000-0000-0000-0000-000000000001'', 9119, 0, null)', 'MANUAL_MAR_INVALID_REQUEST');
  perform mfp_test.expect('select public.publish_manual_mar_packet_from_history(''30000000-0000-0000-0000-000000000001'', 9119, 2, null)', 'MANUAL_MAR_HISTORY_REVISION_CONFLICT');
  perform mfp_test.expect('select public.publish_manual_mar_packet_from_history(''30000000-0000-0000-0000-000000000001'', 9119, 1, ''room-9119-mar-v2'')', 'MANUAL_MAR_HISTORY_EMPTY');
  perform mfp_test.expect('select public.publish_manual_mar_packet_from_history(''30000000-0000-0000-0000-000000000001'', 9127, 1, null)', 'MANUAL_MAR_HISTORY_NOT_FOUND');
  perform mfp_test.expect('select public.publish_manual_mar_packet_from_history(''30000000-0000-0000-0000-000000000001'', 424242, 1, null)', 'MANUAL_MAR_ROOM_NOT_FOUND');
  perform mfp_test.expect('select public.publish_manual_mar_packet_from_history(''30000000-0000-0000-0000-000000009126'', 9126, 1, null)', 'MANUAL_MAR_ORDER_ID_NOT_ALLOWED');
  if mfp_test.counts(9119) <> 'packets=0 audit=0 versions=0' or mfp_test.counts(9126) <> 'packets=0 audit=0 versions=0' or mfp_test.counts(9127) <> 'packets=0 audit=0 versions=0' then
    raise exception 'refusal left rows: % / % / %', mfp_test.counts(9119), mfp_test.counts(9126), mfp_test.counts(9127);
  end if;
  if exists (select 1 from public.manual_mar_packet_audit where request_id in ('30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000009126')) then raise exception 'refusal wrote audit'; end if;
  perform mfp_test.act_as(null);
end $$;
select 'refusals (auth, roles, school scope, revision, empty/missing history, invalid events) write nothing: ok';

-- 3. Concurrency with a history save: the history moves to revision 2 after the
--    admin loaded revision 1 -> stale publish is refused; then publish revision 2.
do $$
declare r jsonb;
begin
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000a1');
  -- Editor re-saves the same history (no content change, revision 1 -> 2).
  perform public.save_mar_history_atomic('20000000-0000-0000-0000-000000019119', '00000000-0000-0000-0000-000000009119', 9119, null, 'room-9119-mar-v1', 1,
    (select jsonb_agg(jsonb_build_object('id', id, 'occurrenceKey', occurrence_key, 'relativeOffsetHours', relative_offset_hours, 'medicationName', medication_name,
       'orderedDose', ordered_dose, 'administeredDose', administered_dose, 'unit', unit, 'route', route, 'frequency', frequency, 'category', category,
       'status', status, 'simulatedClinician', simulated_clinician, 'reason', reason, 'infusionDetails', infusion_details, 'source', source, 'actorLabel', actor_label))
       from public.mar_administration_events where room_id = 9119));
  perform mfp_test.expect('select public.publish_manual_mar_packet_from_history(''30000000-0000-0000-0000-000000000002'', 9119, 1, null)', 'MANUAL_MAR_HISTORY_REVISION_CONFLICT');
  if mfp_test.counts(9119) <> 'packets=0 audit=0 versions=0' then raise exception 'stale publish wrote rows'; end if;
  perform mfp_test.act_as(null);
end $$;
-- refresh the history digest: the re-save above is the editor's own write, not the publish.
update mfp_test.before set history_9119 = mfp_test.history_digest(9119);
select 'stale history revision after a concurrent history save is refused: ok';

-- 4. First packet from saved history (ATSU-SOMA school_admin, existing auth rule).
create table mfp_test.first as select null::jsonb as result;
do $$
declare r jsonb; p public.manual_mar_packets%rowtype; a public.manual_mar_packet_audit%rowtype; v public.mar_authored_case_versions%rowtype;
begin
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000a2');
  r := public.publish_manual_mar_packet_from_history('30000000-0000-0000-0000-000000000003', 9119, 2, null);
  update mfp_test.first set result = r;
  if (r->>'revision')::int <> 1 or r->>'caseVersion' <> 'room-9119-mar-v1' or (r->>'reused')::boolean or (r->>'eventCount')::int <> 2
     or (r->>'sourceHistoryRevision')::int <> 2 or r->>'publishedCaseVersion' <> 'room-9119-manual-r1' then raise exception 'unexpected result %', r; end if;
  if mfp_test.counts(9119) <> 'packets=1 audit=1 versions=1' then raise exception 'rows %', mfp_test.counts(9119); end if;
  select * into p from public.manual_mar_packets where room_id = 9119;
  if p.patient_id <> '00000000-0000-0000-0000-000000009119' or p.revision <> 1 or p.case_version <> 'room-9119-mar-v1' or p.created_by <> '00000000-0000-0000-0000-0000000000a2' then raise exception 'packet %', to_jsonb(p); end if;
  -- Events carry the saved history verbatim (editor envelope; ordered by prior hours desc).
  if jsonb_array_length(p.events) <> 2
     or p.events->0->>'medicationName' <> 'Normal saline' or (p.events->0->>'relativeOffsetHours')::numeric <> 12.5 or p.events->0->'infusionDetails'->>'note' <> '125 mL/h'
     or p.events->1->>'medicationName' <> 'Ondansetron' or (p.events->1->>'relativeOffsetHours')::numeric <> 4 or p.events->1->>'id' <> 'b18bca6c-f07f-460b-a6aa-c858f3fb5b31'
     or p.events->1->>'occurrenceKey' <> 'manual:b18bca6c-f07f-460b-a6aa-c858f3fb5b31' or p.events->1->>'status' <> 'Given' or p.events->1->>'category' <> 'one_time'
     or p.events->1->>'reason' <> 'Nausea earlier in this fictional encounter' or p.events->1->'orderId' <> 'null'::jsonb then raise exception 'events %', p.events; end if;
  -- Audit row exactly like an editor first save (prior 0 -> next 1, expected 0).
  select * into a from public.manual_mar_packet_audit where packet_id = p.id;
  if a.request_id <> '30000000-0000-0000-0000-000000000003' or a.prior_revision <> 0 or a.next_revision <> 1 or a.expected_revision <> 0
     or a.actor_id <> '00000000-0000-0000-0000-0000000000a2' or a.events <> p.events or a.case_version <> 'room-9119-mar-v1' then raise exception 'audit %', to_jsonb(a); end if;
  -- Published through the existing publish function.
  select * into v from public.mar_authored_case_versions where room_id = 9119;
  if v.case_version <> 'room-9119-manual-r1' or v.source_packet_id <> p.id or v.source_packet_revision <> 1 or jsonb_array_length(v.event_snapshot) <> 2 then raise exception 'version %', to_jsonb(v); end if;
  -- Saved history is untouched.
  if mfp_test.history_digest(9119) <> (select history_9119 from mfp_test.before) then raise exception 'history changed'; end if;
  perform mfp_test.act_as(null);
end $$;
select 'first packet r1 from saved history + audit + published version, history untouched: ok';

-- 5. Idempotent retries: same request ID, a new request ID, another admin -> reused, no new rows.
do $$
declare r jsonb; packet_before text := (select to_jsonb(p)::text from public.manual_mar_packets p where room_id = 9119);
begin
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000a2');
  r := public.publish_manual_mar_packet_from_history('30000000-0000-0000-0000-000000000003', 9119, 2, null);
  if not (r->>'reused')::boolean or (r->>'revision')::int <> 1 or r->'packetId' <> (select result->'packetId' from mfp_test.first) then raise exception 'same-id retry %', r; end if;
  r := public.publish_manual_mar_packet_from_history('30000000-0000-0000-0000-000000000004', 9119, 2, null);
  if not (r->>'reused')::boolean then raise exception 'new-id retry %', r; end if;
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000a1');
  r := public.publish_manual_mar_packet_from_history('30000000-0000-0000-0000-000000000005', 9119, 2, null);
  if not (r->>'reused')::boolean or r->>'publishedCaseVersion' <> 'room-9119-manual-r1' then raise exception 'other-admin retry %', r; end if;
  if mfp_test.counts(9119) <> 'packets=1 audit=1 versions=1' then raise exception 'retry wrote rows %', mfp_test.counts(9119); end if;
  if (select to_jsonb(p)::text from public.manual_mar_packets p where room_id = 9119) <> packet_before then raise exception 'retry changed the packet'; end if;
  -- A same-ID replay with a different payload is still refused by save_manual_mar_packet's contract.
  perform mfp_test.expect('select public.save_manual_mar_packet(''30000000-0000-0000-0000-000000000003'', ''00000000-0000-0000-0000-000000009119'', 9119, ''room-9119-mar-v1'', 0, ''[]'')', 'MANUAL_MAR_RETRY_PAYLOAD_MISMATCH');
  perform mfp_test.act_as(null);
end $$;
select 'idempotent retries (same id, new id, other admin) write nothing: ok';

-- 6. Nothing else changed: other rooms' packets/audit/versions/snapshots/history/assignments, every other function/policy/trigger/grant.
do $$ begin
  if mfp_test.rows_digest_except(array[9119, 9128, 9129]) <> (select rows_except_rooms from mfp_test.before) then raise exception 'other rooms changed'; end if;
  if mfp_test.schema_digest() <> (select schema_digest from mfp_test.before) then raise exception 'existing schema objects changed'; end if;
  if mfp_test.counts(9125) <> 'packets=0 audit=0 versions=0' then raise exception 'room 9125 touched'; end if;
end $$;
select 'other rooms and existing functions/policies/triggers/grants unchanged: ok';

-- 7. Learning Library card: eligible for an ATSU-SOMA medical student, start works and snapshots r1.
do $$
declare r jsonb; s public.manual_mar_assignment_snapshots%rowtype;
begin
  if public.learning_library_practice_card_room('00000000-0000-0000-0000-0000000000b1') is distinct from 9119 then raise exception 'card not eligible'; end if;
  if public.learning_library_practice_card_room('00000000-0000-0000-0000-0000000000b2') is not null then raise exception 'other program eligible'; end if;
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000b1');
  r := public.get_learning_library_practice_card();
  if not (r->>'available')::boolean then raise exception 'card RPC %', r; end if;
  r := public.start_learning_library_practice_card('40000000-0000-0000-0000-000000009119');
  if (r->>'roomId')::int <> 9119 then raise exception 'start %', r; end if;
  select * into s from public.manual_mar_assignment_snapshots where assignment_id = '40000000-0000-0000-0000-000000009119';
  if not found or s.packet_revision <> 1 or s.case_version <> 'room-9119-mar-v1' or jsonb_array_length(s.events) <> 2 then raise exception 'practice snapshot %', to_jsonb(s); end if;
  perform mfp_test.act_as(null);
end $$;
select 'Learning Library card eligible (ATSU-SOMA medical student), practice start snapshots r1: ok';

-- 8. Test Room chain: get_mar_eligible_case_version -> get_manual_mar_readiness -> create_test_user_assignment_with_manual_snapshot.
do $$
declare r jsonb; ready jsonb;
begin
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000c1');
  r := public.get_mar_eligible_case_version(9119);
  if r->>'caseVersion' <> 'room-9119-mar-v1' or (r->>'packetRevision')::int <> 1 or (r->>'eventCount')::int <> 2 then raise exception 'eligible %', r; end if;
  ready := public.get_manual_mar_readiness();
  if not (ready->>'ready')::boolean then raise exception 'readiness %', ready; end if;
  r := public.create_test_user_assignment_with_manual_snapshot('50000000-0000-0000-0000-000000009119', 9119, 'room-9119-mar-v1', now(), now(), null);
  if (r->>'packetRevision')::int <> 1 or (r->>'eventCount')::int <> 2 or r->>'source' <> 'manual_packet' then raise exception 'test room %', r; end if;
  -- The admin editor now opens the packet (manual path) instead of the empty fallback.
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000a1');
  r := public.get_manual_mar_packet('00000000-0000-0000-0000-000000009119', 9119, null, 'room-9119-mar-v1');
  if (r->>'revision')::int <> 1 or jsonb_array_length(r->'events') <> 2 then raise exception 'author packet %', r; end if;
  perform mfp_test.act_as(null);
end $$;
select 'Test Room chain ready (eligible version, readiness, sandbox snapshot r1), editor reads packet: ok';

-- 9. After a packet edit the history publish is refused and changes nothing; existing snapshots keep r1.
do $$
declare before_snap text := (select string_agg(to_jsonb(s)::text, '|' order by assignment_id) from public.manual_mar_assignment_snapshots s where room_id = 9119);
begin
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000a1');
  perform public.save_manual_mar_packet('60000000-0000-0000-0000-000000009119', '00000000-0000-0000-0000-000000009119', 9119, 'room-9119-mar-v1', 1,
    '[{"id":"e9","occurrenceKey":"manual:e9","relativeOffsetHours":4,"medicationName":"Ondansetron","category":"one_time","status":"Held","source":"authored_scenario","orderId":null}]');
  perform mfp_test.expect('select public.publish_manual_mar_packet_from_history(''30000000-0000-0000-0000-000000000006'', 9119, 2, null)', 'MANUAL_MAR_PACKET_ALREADY_EXISTS');
  if (select revision from public.manual_mar_packets where room_id = 9119) <> 2 then raise exception 'packet changed'; end if;
  if mfp_test.counts(9119) <> 'packets=1 audit=2 versions=1' then raise exception 'rows %', mfp_test.counts(9119); end if;
  if (select string_agg(to_jsonb(s)::text, '|' order by assignment_id) from public.manual_mar_assignment_snapshots s where room_id = 9119) <> before_snap then raise exception 'snapshots changed'; end if;
  if mfp_test.history_digest(9119) <> (select history_9119 from mfp_test.before) then raise exception 'history changed'; end if;
  -- An existing packet room (9124) is refused too, untouched.
  perform mfp_test.expect('select public.publish_manual_mar_packet_from_history(''30000000-0000-0000-0000-000000009124'', 9124, 1, null)', 'MANUAL_MAR_HISTORY_NOT_FOUND');
  perform mfp_test.act_as(null);
end $$;
select 'existing/edited packets are never overwritten; snapshots and history unchanged: ok';
