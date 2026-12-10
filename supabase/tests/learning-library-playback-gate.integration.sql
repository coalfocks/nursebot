-- Regression for 20261210200000_learning_library_playback_gate.sql. Scratch DB
-- only; run via supabase/tests/run-learning-library-playback-gate.sh. Each
-- failure raises; the last line prints "learning library playback gate integration: ok".
\set ON_ERROR_STOP on

-- 1. The migration changed no existing row or object.
do $$ begin
  if llpg_test.rows_digest() is distinct from (select rows_digest from llpg_test.before) then raise exception 'migration changed existing rows'; end if;
  if llpg_test.objects_digest() is distinct from (select objects_digest from llpg_test.before) then raise exception 'migration changed an existing object'; end if;
  if exists (select 1 from public.walkthrough_playback_coverage) then raise exception 'coverage must ship empty'; end if;
end $$;

-- 2. Hardening + grants.
do $$
declare fn text;
begin
  foreach fn in array array['public.record_walkthrough_playback(uuid,integer,numeric,numeric)', 'public.get_walkthrough_playback_progress()',
    'public.learning_library_playback_videos(uuid)', 'public.learning_library_playback_gate(uuid)',
    'public.get_learning_library_practice_card()', 'public.start_learning_library_practice_card(uuid)'] loop
    if not (select prosecdef from pg_proc where oid = fn::regprocedure) then raise exception '% must be SECURITY DEFINER', fn; end if;
    if not (select proconfig @> array['search_path=""'] from pg_proc where oid = fn::regprocedure) then raise exception '% search_path', fn; end if;
    if has_function_privilege('anon', fn, 'execute') then raise exception 'anon can execute %', fn; end if;
    if has_function_privilege('public', fn, 'execute') then raise exception 'public can execute %', fn; end if;
  end loop;
  foreach fn in array array['public.record_walkthrough_playback(uuid,integer,numeric,numeric)', 'public.get_walkthrough_playback_progress()',
    'public.get_learning_library_practice_card()', 'public.start_learning_library_practice_card(uuid)'] loop
    if not has_function_privilege('authenticated', fn, 'execute') then raise exception 'authenticated cannot execute %', fn; end if;
  end loop;
  foreach fn in array array['public.learning_library_playback_videos(uuid)', 'public.learning_library_playback_gate(uuid)'] loop
    if has_function_privilege('authenticated', fn, 'execute') then raise exception 'internal % exposed', fn; end if;
  end loop;
  if not (select relrowsecurity from pg_class where oid = 'public.walkthrough_playback_coverage'::regclass) then raise exception 'RLS off'; end if;
  if (select relacl from pg_class where oid = 'public.walkthrough_playback_coverage'::regclass)::text ~ '(anon|authenticated)=|[{,]=' then
    raise exception 'client grant on coverage: %', (select relacl from pg_class where oid = 'public.walkthrough_playback_coverage'::regclass);
  end if;
end $$;

-- 3. anon and session-less callers get nothing.
set role anon;
select llp_test.act_as(null);
do $$ begin
  if split_part(llp_test.sqlstate_of($q$select public.record_walkthrough_playback('8d70f650-bfad-40d8-b52e-bf39f549db62', 1, 0, 5)$q$), ':', 1) <> '42501' then raise exception 'anon record'; end if;
  if split_part(llp_test.sqlstate_of($q$select public.get_walkthrough_playback_progress()$q$), ':', 1) <> '42501' then raise exception 'anon progress'; end if;
  if split_part(llp_test.sqlstate_of($q$select count(*) from public.walkthrough_playback_coverage$q$), ':', 1) <> '42501' then raise exception 'anon read'; end if;
end $$;
reset role;
set role authenticated;
do $$ begin
  if llp_test.sqlstate_of($q$select public.record_walkthrough_playback('8d70f650-bfad-40d8-b52e-bf39f549db62', 1, 0, 5)$q$) <> '42501:PLAYBACK_AUTH_REQUIRED' then raise exception 'no-session record'; end if;
  if llp_test.sqlstate_of($q$select public.get_walkthrough_playback_progress()$q$) <> '42501:PLAYBACK_AUTH_REQUIRED' then raise exception 'no-session progress'; end if;
end $$;

-- 4. Acknowledgment-only learner (old completions in walkthrough_progress): locked; start writes nothing.
select llp_test.act_as('00000000-0000-0000-0000-0000000000e3');
do $$ declare card jsonb; n bigint := (select count(*) from public.student_room_assignments); begin
  card := public.get_learning_library_practice_card();
  if (card->>'available')::boolean or not (card->>'locked')::boolean or card->'playback' <> '{"covered":0,"total":7}'
     or (card->>'roomId')::int <> 9101 or card->>'role' <> 'student' then raise exception 'ack-only card: %', card; end if;
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice_card('e3000000-0000-0000-0000-000000000001')$q$) <> '42501:PRACTICE_PLAYBACK_INCOMPLETE' then raise exception 'ack-only start'; end if;
  if (select count(*) from public.student_room_assignments) <> n then raise exception 'refused start wrote rows'; end if;
end $$;

-- 5. S1: validation, forgery limits, seek-skip, 6 of 7, unknown duration, 7 of 7.
select llp_test.act_as('00000000-0000-0000-0000-0000000000e1');
do $$ declare r jsonb; p jsonb; card jsonb; card2 jsonb; v uuid; begin
  p := public.get_walkthrough_playback_progress();
  if (p->>'total')::int <> 7 or (p->>'covered')::int <> 0 or (p->>'complete')::boolean or p->>'courseId' <> 'c0c0c0c0-0000-0000-0000-00000000005a'
     or jsonb_array_length(p->'videos') <> 7
     or not exists (select 1 from jsonb_array_elements(p->'videos') e where e->>'videoId' = 'ef3cf2ec-2091-4db7-86ac-5910aaced43c' and not (e->>'required')::boolean)
  then raise exception 'progress: %', p; end if;
  if llp_test.sqlstate_of($q$select public.record_walkthrough_playback('aaaaaaaa-0000-0000-0000-000000000301', 1, 0, 5)$q$) <> '42501:PLAYBACK_VIDEO_NOT_AVAILABLE' then raise exception 'non-current video'; end if;
  if llp_test.sqlstate_of($q$select public.record_walkthrough_playback('8d70f650-bfad-40d8-b52e-bf39f549db62', 2, 0, 5)$q$) <> '42501:PLAYBACK_VIDEO_NOT_AVAILABLE' then raise exception 'wrong version'; end if;
  if llp_test.sqlstate_of($q$select public.record_walkthrough_playback('8d70f650-bfad-40d8-b52e-bf39f549db62', 1, 5, 5)$q$) <> '22023:PLAYBACK_REQUEST_INVALID' then raise exception 'empty interval'; end if;
  if llp_test.sqlstate_of($q$select public.record_walkthrough_playback('8d70f650-bfad-40d8-b52e-bf39f549db62', 1, -1, 5)$q$) <> '22023:PLAYBACK_REQUEST_INVALID' then raise exception 'negative'; end if;
  if llp_test.sqlstate_of($q$select public.record_walkthrough_playback('8d70f650-bfad-40d8-b52e-bf39f549db62', 1, 'NaN', 5)$q$) <> '22023:PLAYBACK_REQUEST_INVALID' then raise exception 'NaN'; end if;
  if llp_test.sqlstate_of($q$select public.record_walkthrough_playback(null, 1, 0, 5)$q$) <> '22023:PLAYBACK_REQUEST_INVALID' then raise exception 'null'; end if;
  -- Instant forgery 0..duration: first report credits 10 s only, the immediate follow-up nothing.
  v := '8d70f650-bfad-40d8-b52e-bf39f549db62';
  r := public.record_walkthrough_playback(v, 1, 0, 40);
  if not (r->>'accepted')::boolean or (r->>'acceptedEnd')::numeric <> 10 or (r->>'covered')::boolean or (r->>'durationSeconds')::int <> 40 then raise exception 'forgery 1: %', r; end if;
  r := public.record_walkthrough_playback(v, 1, 10, 40);
  if (r->>'accepted')::boolean or (r->>'coveredSeconds')::numeric <> 10 or (r->>'covered')::boolean then raise exception 'forgery 2: %', r; end if;
  -- 5 s later: at most 2 x 5 = 10 s more; a 100 s gap still caps one call at 30 s; past-the-end is clamped.
  perform llpg_test.backdate(auth.uid(), 5);
  r := public.record_walkthrough_playback(v, 1, 10, 40);
  if (r->>'acceptedEnd')::numeric <> 20 or (r->>'coveredSeconds')::numeric <> 20 then raise exception 'rate limit: %', r; end if;
  -- Seek-skip on another video: played 0-10, jumped to 30-40 -> 20 of 40, not covered.
  v := '623d49a5-3400-4d32-9a84-3a82b536841c';
  r := public.record_walkthrough_playback(v, 1, 0, 10);
  perform llpg_test.backdate(auth.uid(), 15);
  r := public.record_walkthrough_playback(v, 1, 30, 400);
  if (r->>'coveredSeconds')::numeric <> 20 or (r->>'covered')::boolean or (r->>'acceptedEnd')::numeric <> 40 then raise exception 'seek-skip: %', r; end if;
  card := public.get_learning_library_practice_card();
  if (card->>'available')::boolean or card->'playback' <> '{"covered":0,"total":7}' then raise exception 'seek-skip card: %', card; end if;
  -- Six videos genuinely watched (all required), optional lesson not: still locked; refresh changes nothing.
  for v in select video_id from llpg_test.videos where required loop perform llpg_test.watch(v); end loop;
  card := public.get_learning_library_practice_card();
  card2 := public.get_learning_library_practice_card();
  if card is distinct from card2 or (card->>'available')::boolean or not (card->>'locked')::boolean or card->'playback' <> '{"covered":6,"total":7}' then raise exception '6 of 7: %', card; end if;
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice_card('e1000000-0000-0000-0000-000000000001')$q$) <> '42501:PRACTICE_PLAYBACK_INCOMPLETE' then raise exception '6 of 7 start'; end if;
  if exists (select 1 from public.student_room_assignments where id = 'e1000000-0000-0000-0000-000000000001') then raise exception '6 of 7 start wrote'; end if;
end $$;
-- Unknown duration fails closed.
reset role;
update public.walkthrough_videos set duration_seconds = null where id = 'ef3cf2ec-2091-4db7-86ac-5910aaced43c';
set role authenticated;
do $$ begin
  if llp_test.sqlstate_of($q$select public.record_walkthrough_playback('ef3cf2ec-2091-4db7-86ac-5910aaced43c', 1, 0, 5)$q$) <> 'P0001:PLAYBACK_DURATION_UNKNOWN' then raise exception 'unknown duration'; end if;
  if (public.get_learning_library_practice_card()->>'available')::boolean then raise exception 'unknown duration unlocked'; end if;
end $$;
reset role;
update public.walkthrough_videos set duration_seconds = 40 where id = 'ef3cf2ec-2091-4db7-86ac-5910aaced43c';
set role authenticated;
do $$ declare card jsonb; r jsonb; n bigint; begin
  r := llpg_test.watch('ef3cf2ec-2091-4db7-86ac-5910aaced43c');
  if not (r->>'covered')::boolean then raise exception 'optional watch: %', r; end if;
  -- covered never unsets
  r := public.record_walkthrough_playback('ef3cf2ec-2091-4db7-86ac-5910aaced43c', 1, 0, 1);
  if not (r->>'covered')::boolean then raise exception 'covered unset'; end if;
  card := public.get_learning_library_practice_card();
  if not (card->>'available')::boolean or (card->>'locked')::boolean or card->'playback' <> '{"covered":7,"total":7}'
     or card->>'openAttemptId' is not null or (card->>'roomId')::int <> 9101 then raise exception '7 of 7: %', card; end if;
  if not (public.get_walkthrough_playback_progress()->>'complete')::boolean then raise exception 'progress complete'; end if;
  r := public.start_learning_library_practice_card('e1000000-0000-0000-0000-000000000001');
  if not (r->>'created')::boolean then raise exception 'start: %', r; end if;
  r := public.start_learning_library_practice_card('e1000000-0000-0000-0000-000000000001');
  if not (r->>'replayed')::boolean then raise exception 'replay: %', r; end if;
  r := public.start_learning_library_practice_card(gen_random_uuid());
  if not (r->>'resumed')::boolean or r->>'assignmentId' <> 'e1000000-0000-0000-0000-000000000001' then raise exception 'resume: %', r; end if;
  n := (select count(*) from public.learning_library_practice_attempts where student_id = auth.uid());
  if n <> 1 then raise exception 'S1 attempts: %', n; end if;
end $$;
-- Resume needs no gate: wipe S1 coverage, the open attempt stays reachable.
reset role;
delete from public.walkthrough_playback_coverage where user_id = '00000000-0000-0000-0000-0000000000e1';
set role authenticated;
do $$ declare card jsonb; r jsonb; begin
  card := public.get_learning_library_practice_card();
  if not (card->>'available')::boolean or (card->>'locked')::boolean or card->>'openAttemptId' <> 'e1000000-0000-0000-0000-000000000001'
     or card->'playback' <> '{"covered":0,"total":7}' then raise exception 'resume card: %', card; end if;
  r := public.start_learning_library_practice_card(gen_random_uuid());
  if not (r->>'resumed')::boolean or r->>'assignmentId' <> 'e1000000-0000-0000-0000-000000000001' then raise exception 'ungated resume: %', r; end if;
  if not public.learning_library_practice_attempt('e1000000-0000-0000-0000-000000000001') then raise exception 'guard'; end if;
end $$;

-- 6. Learner A's pre-existing open attempt (no coverage at all) stays resumable.
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ declare card jsonb; r jsonb; begin
  card := public.get_learning_library_practice_card();
  if not (card->>'available')::boolean or card->>'openAttemptId' <> 'a1010000-0000-0000-0000-00000000000a' then raise exception 'A card: %', card; end if;
  r := public.start_learning_library_practice_card(gen_random_uuid());
  if not (r->>'resumed')::boolean or r->>'assignmentId' <> 'a1010000-0000-0000-0000-00000000000a' then raise exception 'A resume: %', r; end if;
end $$;

-- 7. Other users: own progress only, no table access; admin gets nothing.
select llp_test.act_as('00000000-0000-0000-0000-0000000000e2');
do $$ begin
  if (public.get_walkthrough_playback_progress()->>'covered')::int <> 0 then raise exception 'S2 sees S1 coverage'; end if;
  if split_part(llp_test.sqlstate_of($q$select count(*) from public.walkthrough_playback_coverage$q$), ':', 1) <> '42501' then raise exception 'table readable'; end if;
  if split_part(llp_test.sqlstate_of($q$update public.walkthrough_playback_coverage set covered_at = now()$q$), ':', 1) <> '42501' then raise exception 'table writable'; end if;
  if split_part(llp_test.sqlstate_of($q$select public.learning_library_playback_gate(auth.uid())$q$), ':', 1) <> '42501' then raise exception 'internal gate callable'; end if;
end $$;
select llp_test.act_as('00000000-0000-0000-0000-0000000000ad');
do $$ declare p jsonb := public.get_walkthrough_playback_progress(); begin
  if (p->>'total')::int <> 0 or (p->>'complete')::boolean or p->'videos' <> '[]' then raise exception 'admin progress: %', p; end if;
  if llp_test.sqlstate_of($q$select public.record_walkthrough_playback('8d70f650-bfad-40d8-b52e-bf39f549db62', 1, 0, 5)$q$) <> '42501:PLAYBACK_VIDEO_NOT_AVAILABLE' then raise exception 'admin record'; end if;
end $$;

-- 8. Test user (ack-only): locked on the Test Room course; unlocked after real playback.
select llp_test.act_as('00000000-0000-0000-0000-0000000000e4');
do $$ declare card jsonb; v uuid; begin
  card := public.get_learning_library_practice_card();
  if card->>'role' <> 'test_user' or (card->>'available')::boolean or not (card->>'locked')::boolean
     or card->'playback' <> '{"covered":0,"total":7}' or (card->>'roomId')::int <> 9101 then raise exception 'T2 locked: %', card; end if;
  if public.get_walkthrough_playback_progress()->>'courseId' <> 'c0c0c0c0-0000-0000-0000-00000000007a' then raise exception 'T2 course'; end if;
  for v in select video_id from llpg_test.videos where required loop perform llpg_test.watch(v); end loop;
  if (public.get_learning_library_practice_card()->>'available')::boolean then raise exception 'T2 6 of 7 unlocked'; end if;
  perform llpg_test.watch('ef3cf2ec-2091-4db7-86ac-5910aaced43c');
  card := public.get_learning_library_practice_card();
  if not (card->>'available')::boolean or (card->>'locked')::boolean or card->'playback' <> '{"covered":7,"total":7}' then raise exception 'T2 unlocked: %', card; end if;
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice_card(gen_random_uuid())$q$) <> '42501:PRACTICE_STUDENT_REQUIRED' then raise exception 'T2 start_card'; end if;
end $$;

-- 9. S2 unlocks (the runner then races two sessions).
select llp_test.act_as('00000000-0000-0000-0000-0000000000e2');
do $$ declare v uuid; begin
  for v in select video_id from llpg_test.videos loop perform llpg_test.watch(v); end loop;
  if not (public.get_learning_library_practice_card()->>'available')::boolean then raise exception 'S2 unlock'; end if;
end $$;
reset role;

-- 10. Every pre-existing assignment row (grades, feedback, status) is untouched.
do $$ begin
  if exists (select * from llpg_test.assign_before except select a.* from public.student_room_assignments a)
     or (select count(*) from public.student_room_assignments) <> (select assignments from llpg_test.before) + 1 then
    raise exception 'pre-existing assignments changed';
  end if;
end $$;
select 'learning library playback gate integration: ok';
