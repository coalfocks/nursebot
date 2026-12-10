-- Step 2 of the first-MAR-packet suite. Runs after the pre step and the real
-- Learning Library card script (Room 101 id substituted to 9119), still BEFORE
-- 20261210010000. Reproduces the bug and captures the before-digests.
\set ON_ERROR_STOP on

-- REPRODUCTION (before the fix): saved history exists, but nothing publishes it.
do $$
begin
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000a1');
  if (select revision from public.mar_history_revisions where scope_key = '00000000-0000-0000-0000-000000009119:9119:baseline') <> 1 then raise exception 'history not saved'; end if;
  -- The editor's author-packet read is EMPTY -> it falls back to the automatic path.
  if public.get_manual_mar_packet('00000000-0000-0000-0000-000000009119', 9119, null, 'room-9119-mar-v1') is not null then raise exception 'unexpected packet'; end if;
  -- The only publish RPC needs a manual packet that the editor never wrote.
  perform mfp_test.expect('select public.publish_mar_case_version_from_manual_packet(9119, null)', 'MAR_MANUAL_PACKET_NOT_PUBLISHED');
  perform mfp_test.act_as('00000000-0000-0000-0000-0000000000c1');
  perform mfp_test.expect('select public.get_mar_eligible_case_version(9119)', 'MAR_MANUAL_PACKET_NOT_PUBLISHED');
  perform mfp_test.act_as(null);
  if public.learning_library_practice_card_room('00000000-0000-0000-0000-0000000000b1') is not null then raise exception 'card unexpectedly eligible'; end if;
  if mfp_test.counts(9119) <> 'packets=0 audit=0 versions=0' then raise exception 'unexpected rows %', mfp_test.counts(9119); end if;
end $$;
select 'reproduced: saved history, no packet, publish/Test Room/card all refuse: ok';

create table mfp_test.before as
  select mfp_test.schema_digest() as schema_digest,
         mfp_test.rows_digest_except(array[9119, 9128, 9129]) as rows_except_rooms,
         mfp_test.history_digest(9119) as history_9119;
