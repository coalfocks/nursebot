-- Regression for 20261209230000_learning_library_practice_card.sql, the
-- 201-207 retire script and the Room 101 card data script. Scratch DB only;
-- run via supabase/tests/run-learning-library-practice-card.sh. Each failure
-- raises; the last line prints "learning library practice card integration: ok".
\set ON_ERROR_STOP on

---------------------------------------------------------------------------
-- 1. Pre-existing objects (incl. PR #77 functions/policies) unchanged;
--    the retire script deleted nothing.
---------------------------------------------------------------------------
do $$ begin
  if llpc_test.digest() is distinct from (select digest from llpc_test.before) then
    raise exception 'a pre-existing function/policy/trigger/grant/column changed';
  end if;
  if llpc_test.rows_digest() is distinct from (select digest from llpc_test.rows_before) then
    raise exception 'retire script changed or deleted assignment/snapshot/marker/registry/room rows';
  end if;
  if (select count(*) from public.learning_library_practice_rooms) <> 7 + 8 then
    raise exception 'registry rows must all be kept';
  end if;
  if exists (select 1 from public.learning_library_practice_rooms where enabled and room_id in (24,25,26,27,43,44,45)) then
    raise exception '201-207 still enabled';
  end if;
  if (select is_nullable from information_schema.columns where table_schema = 'public'
        and table_name = 'learning_library_practice_attempts' and column_name = 'video_id') <> 'YES' then
    raise exception 'video_id must be nullable for card attempts';
  end if;
end $$;

---------------------------------------------------------------------------
-- 2. Hardening + grants.
---------------------------------------------------------------------------
do $$
declare fn text;
begin
  foreach fn in array array[
    'public.learning_library_practice_card_room(uuid)', 'public.get_learning_library_practice_card()',
    'public.start_learning_library_practice_card(uuid)'
  ] loop
    if not (select prosecdef from pg_proc where oid = fn::regprocedure) then raise exception '% must be SECURITY DEFINER', fn; end if;
    if not coalesce((select proconfig @> array['search_path=""'] from pg_proc where oid = fn::regprocedure), false) then
      raise exception '% must pin search_path to empty', fn;
    end if;
    if has_function_privilege('anon', fn, 'execute') then raise exception 'anon must not execute %', fn; end if;
    if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               where p.oid = fn::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
      raise exception 'PUBLIC must not execute %', fn;
    end if;
  end loop;
  if has_function_privilege('authenticated', 'public.learning_library_practice_card_room(uuid)', 'execute') then
    raise exception 'internal card eligibility must not be client-executable';
  end if;
  if not has_function_privilege('authenticated', 'public.get_learning_library_practice_card()', 'execute')
     or not has_function_privilege('authenticated', 'public.start_learning_library_practice_card(uuid)', 'execute') then
    raise exception 'authenticated must execute the two card functions';
  end if;
  if has_table_privilege('authenticated', 'public.learning_library_practice_card', 'select')
     or has_table_privilege('authenticated', 'public.learning_library_practice_card', 'insert')
     or has_table_privilege('authenticated', 'public.learning_library_practice_card', 'update')
     or has_table_privilege('anon', 'public.learning_library_practice_card', 'select') then
    raise exception 'card config table is over-granted';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.learning_library_practice_card'::regclass) then
    raise exception 'card table must have RLS';
  end if;
end $$;
-- anon cannot call at all.
set role anon;
do $$ begin
  if llp_test.sqlstate_of($q$select public.get_learning_library_practice_card()$q$) not like '42501%' then raise exception 'anon get'; end if;
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice_card(gen_random_uuid())$q$) not like '42501%' then raise exception 'anon start'; end if;
end $$;
reset role;

---------------------------------------------------------------------------
-- 3. Existing practice attempts after the 201-207 retire: still open via the
--    /practice guard and listed as earlier attempts on the card; the
--    per-video list is empty for 201-207 and per-video starts are refused.
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$
declare r record; card jsonb;
begin
  for r in select * from llpc_test.open_practice where student_id = '00000000-0000-0000-0000-00000000000a' loop
    if not public.learning_library_practice_attempt(r.assignment_id) then
      raise exception 'existing practice attempt % stranded by the retire script', r.assignment_id;
    end if;
  end loop;
  if exists (select 1 from jsonb_array_elements(public.list_learning_library_practice()) e where (e->>'roomId')::int in (43,44,45,24,25,26,27)) then
    raise exception 'retired mappings still listed';
  end if;
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', gen_random_uuid())$q$) <> '42501:PRACTICE_NOT_AVAILABLE' then
    raise exception 'retired per-video start must be refused';
  end if;
  card := public.get_learning_library_practice_card();
  if not exists (select 1 from jsonb_array_elements(card->'earlierAttempts') e where e->>'assignmentId' = 'a1000000-0000-0000-0000-000000000201' and e->>'roomNumber' = '201') then
    raise exception 'open 201 practice attempt must be listed as an earlier attempt: %', card;
  end if;
  if exists (select 1 from jsonb_array_elements(card->'earlierAttempts') e where e->>'assignmentId' = 'c0000000-0000-0000-0000-0000000000a3') then
    raise exception 'completed attempts are not earlier open attempts';
  end if;
end $$;
-- The formal /assignment path for A's formal rows does not consult the registry.
do $$ begin
  if not exists (select 1 from public.student_room_assignments where id = 'f0000000-0000-0000-0000-0000000000a4') then raise exception 'formal row not readable'; end if;
  if public.learning_library_practice_attempt('f0000000-0000-0000-0000-0000000000a4') then raise exception 'formal must not pass the practice guard'; end if;
end $$;
reset role;

---------------------------------------------------------------------------
-- 4. Room 101 configured but its packet is not published yet: unavailable.
---------------------------------------------------------------------------
do $$ begin
  if (select count(*) from public.learning_library_practice_card where enabled) <> 1
     or (select room_id from public.learning_library_practice_card where card_key = 'library') <> 9101 then
    raise exception 'card script must leave exactly one enabled library row for 9101';
  end if;
end $$;
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ declare card jsonb; begin
  card := public.get_learning_library_practice_card();
  if (card->>'available')::boolean or card ? 'roomId' then raise exception 'no packet -> unavailable: %', card; end if;
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice_card(gen_random_uuid())$q$) <> '42501:PRACTICE_NOT_AVAILABLE' then raise exception 'no packet start'; end if;
end $$;
select llp_test.act_as('00000000-0000-0000-0000-00000000000f');
do $$ begin
  if (public.get_learning_library_practice_card()->>'available')::boolean then raise exception 'test user: no packet -> unavailable'; end if;
end $$;
reset role;

insert into public.manual_mar_packets(patient_id, room_id, case_version, revision, events, created_by, updated_at)
values ('00000000-0000-0000-0000-000000009101', 9101, 'room-9101-mar-v1', 1, '[{"room":101}]'::jsonb, '00000000-0000-0000-0000-0000000000ad', now());

---------------------------------------------------------------------------
-- 5. Eligible learner: start -> replay -> resume; snapshot pinned; marker
--    has no video; guard accepts it.
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ declare card jsonb; r jsonb; begin
  card := public.get_learning_library_practice_card();
  if not (card->>'available')::boolean or (card->>'roomId')::int <> 9101 or card->>'roomNumber' <> '101'
     or card->>'openAttemptId' is not null or (card->>'completedAttempts')::int <> 0 or card->>'role' <> 'student' then
    raise exception 'eligible card: %', card;
  end if;
  r := public.start_learning_library_practice_card('a1010000-0000-0000-0000-00000000000a');
  if not (r->>'created')::boolean or (r->>'roomId')::int <> 9101 or r->>'caseVersion' <> 'room-9101-mar-v1' then raise exception 'start: %', r; end if;
  r := public.start_learning_library_practice_card('a1010000-0000-0000-0000-00000000000a');
  if not (r->>'replayed')::boolean then raise exception 'replay: %', r; end if;
  r := public.start_learning_library_practice_card(gen_random_uuid());
  if not (r->>'resumed')::boolean or r->>'assignmentId' <> 'a1010000-0000-0000-0000-00000000000a' then raise exception 'resume: %', r; end if;
  card := public.get_learning_library_practice_card();
  if card->>'openAttemptId' <> 'a1010000-0000-0000-0000-00000000000a' then raise exception 'card resume state: %', card; end if;
  if exists (select 1 from jsonb_array_elements(card->'earlierAttempts') e where (e->>'roomId')::int = 9101) then raise exception 'card room attempt listed as earlier'; end if;
  if not public.learning_library_practice_attempt('a1010000-0000-0000-0000-00000000000a') then raise exception 'guard must accept card attempt'; end if;
  -- the old per-video start cannot replay a card attempt
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice('8d70f650-bfad-40d8-b52e-bf39f549db62', 'a1010000-0000-0000-0000-00000000000a')$q$) <> '42501:PRACTICE_ATTEMPT_MISMATCH' then raise exception 'per-video replay of card attempt'; end if;
  -- someone else's formal id cannot be replayed into practice
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice_card('f0000000-0000-0000-0000-0000000000a4')$q$) <> '42501:PRACTICE_ATTEMPT_MISMATCH' then raise exception 'formal replay'; end if;
end $$;
reset role;
do $$ begin
  if not exists (select 1 from public.student_room_assignments a join public.manual_mar_assignment_snapshots s on s.assignment_id = a.id
                 where a.id = 'a1010000-0000-0000-0000-00000000000a' and a.is_sandbox and a.student_id = '00000000-0000-0000-0000-00000000000a'
                   and a.room_id = 9101 and a.status = 'assigned' and a.case_key_version = 'room-9101-mar-v1' and s.case_version = 'room-9101-mar-v1') then
    raise exception 'card attempt row/snapshot';
  end if;
  if not exists (select 1 from public.learning_library_practice_attempts where assignment_id = 'a1010000-0000-0000-0000-00000000000a' and video_id is null and room_id = 9101) then
    raise exception 'card marker';
  end if;
end $$;

---------------------------------------------------------------------------
-- 6. Other learners cannot touch A's attempt.
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-0000000000c3');
do $$ begin
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice_card('a1010000-0000-0000-0000-00000000000a')$q$) <> '42501:PRACTICE_ATTEMPT_MISMATCH' then raise exception 'cross-learner replay'; end if;
  if public.learning_library_practice_attempt('a1010000-0000-0000-0000-00000000000a') then raise exception 'cross-learner guard'; end if;
  if (public.get_learning_library_practice_card()->>'openAttemptId') is not null then raise exception 'cross-learner resume leak'; end if;
  if exists (select 1 from public.student_room_assignments where id = 'a1010000-0000-0000-0000-00000000000a') then raise exception 'cross-learner row read'; end if;
end $$;
reset role;

---------------------------------------------------------------------------
-- 7. Ineligible cases.
---------------------------------------------------------------------------
create function llpc_test.available(sub uuid) returns boolean language plpgsql as $$
declare v boolean;
begin
  perform llp_test.act_as(sub);
  set local role authenticated;
  v := (public.get_learning_library_practice_card()->>'available')::boolean;
  reset role;
  return v;
end $$;
do $$
declare
  a uuid := '00000000-0000-0000-0000-00000000000a';
  b uuid := '00000000-0000-0000-0000-00000000000b';
  d uuid := '00000000-0000-0000-0000-00000000000d';
  nursing uuid := '00000000-0000-0000-0000-0000000000c1';
  noschool uuid := '00000000-0000-0000-0000-0000000000c2';
  atsu uuid := '00000000-0000-0000-0000-0000000000c3';
  admin uuid := '00000000-0000-0000-0000-0000000000ad';
begin
  if not llpc_test.available(a) or not llpc_test.available(d) or not llpc_test.available(atsu) then raise exception 'shared {} room must be eligible'; end if;
  if llpc_test.available(b) then raise exception 'open formal assignment in Room 101 -> ineligible'; end if;
  if llpc_test.available(nursing) then raise exception 'other program -> ineligible'; end if;
  if llpc_test.available(noschool) then raise exception 'no school -> ineligible'; end if;
  if llpc_test.available(admin) then raise exception 'school admin -> unavailable'; end if;
  -- sharing: NULL list = own school only (does NOT qualify other schools)
  update public.rooms set available_school_ids = null where id = 9101;
  if llpc_test.available(a) or llpc_test.available(d) then raise exception 'NULL sharing list must not qualify'; end if;
  if not llpc_test.available(atsu) then raise exception 'own school must qualify'; end if;
  update public.rooms set available_school_ids = array['22222222-2222-2222-2222-222222222222']::uuid[] where id = 9101;
  if llpc_test.available(a) or not llpc_test.available(d) then raise exception 'explicit list'; end if;
  update public.rooms set available_school_ids = '{}', is_active = false where id = 9101;
  if llpc_test.available(a) or llpc_test.available(atsu) then raise exception 'archived -> unavailable'; end if;
  update public.rooms set is_active = true where id = 9101;
  update public.learning_library_practice_card set enabled = false;
  if llpc_test.available(a) then raise exception 'disabled card -> unavailable'; end if;
  update public.learning_library_practice_card set enabled = true;
  -- Room 00 configured directly (the data script refuses it): still never offered.
  update public.learning_library_practice_card set room_id = 113;
  if llpc_test.available(a) or llpc_test.available(atsu) or llpc_test.available('00000000-0000-0000-0000-00000000000f') then raise exception 'Room 00 must never be offered'; end if;
  update public.learning_library_practice_card set room_id = 9101;
end $$;
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000b');
do $$ begin
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice_card(gen_random_uuid())$q$) <> '42501:PRACTICE_NOT_AVAILABLE' then raise exception 'open formal start'; end if;
end $$;
select llp_test.act_as('00000000-0000-0000-0000-0000000000ad');
do $$ begin
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice_card(gen_random_uuid())$q$) <> '42501:PRACTICE_STUDENT_REQUIRED' then raise exception 'admin start'; end if;
end $$;
reset role;

---------------------------------------------------------------------------
-- 8. Test Room learner: card returns the room; the unchanged Test Room chain
--    creates the attempt; the student-only start is refused.
---------------------------------------------------------------------------
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000f');
do $$ declare card jsonb; v jsonb; r jsonb; begin
  card := public.get_learning_library_practice_card();
  if card->>'role' <> 'test_user' or not (card->>'available')::boolean or (card->>'roomId')::int <> 9101 then raise exception 'test user card: %', card; end if;
  if card ? 'earlierAttempts' or card ? 'openAttemptId' then raise exception 'test user card must not use student markers'; end if;
  if llp_test.sqlstate_of($q$select public.start_learning_library_practice_card(gen_random_uuid())$q$) <> '42501:PRACTICE_STUDENT_REQUIRED' then raise exception 'test user start_card'; end if;
  v := public.get_mar_eligible_case_version(9101);
  r := public.create_test_user_assignment_with_manual_snapshot('7e570000-0000-0000-0000-000000009101', 9101, v->>'caseVersion', now(), now(), null);
  if (r->>'replayed')::boolean or r->>'caseVersion' <> 'room-9101-mar-v1' then raise exception 'test room chain: %', r; end if;
  if public.learning_library_practice_attempt('7e570000-0000-0000-0000-000000009101') then raise exception 'test room attempt is not a library practice attempt'; end if;
end $$;
reset role;

---------------------------------------------------------------------------
-- 9. Card rollback (data): disabled, row kept; A's card attempt still opens and
--    is listed as an earlier attempt; nothing deleted.
---------------------------------------------------------------------------
create table llpc_test.rows_mid as select llpc_test.rows_digest() as digest;
\ir ../scripts/20261209_enable_learning_library_practice_card_room_101.down.sql
\ir ../scripts/20261209_enable_learning_library_practice_card_room_101.down.sql
set role authenticated;
select llp_test.act_as('00000000-0000-0000-0000-00000000000a');
do $$ declare card jsonb; begin
  card := public.get_learning_library_practice_card();
  if (card->>'available')::boolean then raise exception 'disabled card available'; end if;
  if not public.learning_library_practice_attempt('a1010000-0000-0000-0000-00000000000a') then raise exception 'card attempt stranded after disable'; end if;
  if not exists (select 1 from jsonb_array_elements(card->'earlierAttempts') e where e->>'assignmentId' = 'a1010000-0000-0000-0000-00000000000a') then
    raise exception 'disabled card attempt must remain listed: %', card;
  end if;
end $$;
reset role;
do $$ begin
  if not exists (select 1 from public.learning_library_practice_card where card_key = 'library' and not enabled) then raise exception 'card row must be kept'; end if;
  if llpc_test.rows_digest() is distinct from (select digest from llpc_test.rows_mid) then raise exception 'card down script changed rows'; end if;
end $$;

---------------------------------------------------------------------------
-- 10. Retire rollback (data) re-enables 201-207 exactly; nothing else changes.
---------------------------------------------------------------------------
\ir ../scripts/20261209_disable_learning_library_practice_rooms_201_207.down.sql
do $$ begin
  if (select count(*) from public.learning_library_practice_rooms where enabled and room_id in (24,25,26,27,43,44,45)) <> 7 then raise exception 'retire down'; end if;
  if exists (select 1 from public.learning_library_practice_rooms where note like '%retired%') then raise exception 'retire marker left'; end if;
  if llpc_test.rows_digest() is distinct from (select digest from llpc_test.rows_mid) then raise exception 'retire down changed rows'; end if;
  if llpc_test.digest() is distinct from (select digest from llpc_test.before) then raise exception 'pre-existing objects changed during the suite'; end if;
end $$;

select 'learning library practice card integration: ok';
