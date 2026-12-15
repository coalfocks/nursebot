-- PREVIEW / SCRATCH ONLY. Synthetic data. Tests for public.reset_test_user_active_session (migration 20261215160000).
-- Run against a DISPOSABLE database that has the p96tr seed (never shared or production):
--   psql -X -v ON_ERROR_STOP=1 -d <scratch> -f atomic-reset-tests.sql
-- Everything runs in one transaction and is rolled back; each scenario runs in a sub-transaction (PROBE) that is also
-- rolled back. Output: one PASS/FAIL line per check; the script fails loudly if any check fails.
begin;
-- Results are emitted as NOTICEs (a table insert would be undone by each scenario's rollback).
create or replace function pg_temp.rec(p_name text, p_ok boolean, p_detail text) returns void language plpgsql as $$
begin raise notice 'RESULT|%|%|%', case when coalesce(p_ok, false) then 'PASS' else 'FAIL' end, p_name, coalesce(p_detail, ''); end $$;

-- Fingerprint of everything that belongs to one assignment (row + attempt rows + MAR snapshot + library marker).
create or replace function pg_temp.fp(p_id uuid) returns text language sql as $$
  select md5(concat_ws('|',
    (select coalesce(string_agg(to_jsonb(a)::text, ','), '') from public.student_room_assignments a where a.id = p_id),
    (select coalesce(string_agg(to_jsonb(x)::text, ',' order by x.id), '') from public.lab_results x where x.assignment_id = p_id),
    (select coalesce(string_agg(to_jsonb(x)::text, ',' order by x.id), '') from public.medical_orders x where x.assignment_id = p_id),
    (select coalesce(string_agg(to_jsonb(x)::text, ',' order by x.id), '') from public.vital_signs x where x.assignment_id = p_id),
    (select coalesce(string_agg(to_jsonb(x)::text, ',' order by x.id), '') from public.clinical_notes x where x.assignment_id = p_id),
    (select coalesce(string_agg(to_jsonb(x)::text, ',' order by x.id), '') from public.imaging_studies x where x.assignment_id = p_id),
    (select coalesce(string_agg(to_jsonb(x)::text, ',' order by x.id), '') from public.chat_messages x where x.assignment_id = p_id),
    (select coalesce(string_agg(to_jsonb(x)::text, ',' order by x.assignment_id), '') from public.manual_mar_assignment_snapshots x where x.assignment_id = p_id)))
$$;
-- Fingerprint of ALL other sandbox/classroom sessions except the listed ones (isolation check).
create or replace function pg_temp.fp_others(p_except uuid[]) returns text language sql as $$
  select md5(coalesce(string_agg(pg_temp.fp(a.id), ',' order by a.id), ''))
  from public.student_room_assignments a where a.id <> all (p_except)
$$;
create or replace function pg_temp.act_as(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;
create or replace function pg_temp.fail_with(p_sql text) returns void language plpgsql as $$ begin execute p_sql; end $$;

do $suite$
declare
  t1 uuid := 'c9600000-0000-4000-8000-000000000001';
  t2 uuid := 'c9600000-0000-4000-8000-000000000002';
  a_done uuid := 'c9620000-0000-4000-8000-00000000000a';   -- completed sandbox, T1, room 9601
  c_act  uuid := 'c9620000-0000-4000-8000-00000000000c';   -- ACTIVE sandbox, T1, room 9603
  d_cls  uuid := 'c9620000-0000-4000-8000-00000000000d';   -- classroom (non-sandbox), T1
  e_lib_done uuid := 'c9620000-0000-4000-8000-00000000000e'; -- completed Library, T1
  f_t2   uuid := 'c9620000-0000-4000-8000-00000000000f';   -- T2 active sandbox
  lib_act uuid := 'c9620000-0000-4000-8000-0000000000e1';  -- ACTIVE Library session (scratch fixture)
  newid uuid := 'c9630000-0000-4000-8000-000000000001';
  newid2 uuid := 'c9630000-0000-4000-8000-000000000002';
  tbl text;
  before_c text; before_others text; err text; r jsonb; n int;
  student uuid;
  procedure_ok boolean;
begin
  select id into student from public.profiles where role = 'student' limit 1;

  -- Scratch fixture: an ACTIVE Library session for T1 (assignment + Library marker + one attempt row).
  insert into public.student_room_assignments(id, student_id, room_id, assigned_by, status, is_sandbox, school_id, case_key_version,
    effective_date, window_start, created_at)
  values (lib_act, t1, 9605, t1, 'assigned', true, '5c000000-0000-4000-8000-000000000001', 'syn-mar-v1', now(), now(), now());
  update public.student_room_assignments set status = 'in_progress', case_started_at = now() where id = lib_act;
  insert into public.learning_library_test_room_attempts(assignment_id, test_user_id, room_id) values (lib_act, t1, 9605);
  insert into public.chat_messages(id, assignment_id, school_id, role, content)
  values (gen_random_uuid(), lib_act, '5c000000-0000-4000-8000-000000000001', 'user', 'Synthetic library chat');

  -- 0. precondition sanity
  select count(*) into n from public.lab_results where assignment_id = c_act;
  perform pg_temp.rec('fixture: active session C has attempt rows', n > 0, n::text);

  ---------------------------------------------------------------- 1. happy path (non-library)
  before_others := pg_temp.fp_others(array[c_act]);
  begin
    perform pg_temp.act_as(t1);
    r := public.reset_test_user_active_session(c_act, newid);
    reset role;
    perform pg_temp.rec('happy: returns the new id, replayed=false', r->>'assignmentId' = newid::text and (r->>'replayed')::boolean = false, r::text);
    perform pg_temp.rec('happy: old session and all its attempt rows are gone',
      not exists (select 1 from public.student_room_assignments where id = c_act)
      and not exists (select 1 from public.lab_results where assignment_id = c_act)
      and not exists (select 1 from public.medical_orders where assignment_id = c_act)
      and not exists (select 1 from public.vital_signs where assignment_id = c_act)
      and not exists (select 1 from public.clinical_notes where assignment_id = c_act)
      and not exists (select 1 from public.imaging_studies where assignment_id = c_act)
      and not exists (select 1 from public.chat_messages where assignment_id = c_act), '');
    perform pg_temp.rec('happy: replacement is an active own sandbox session with a MAR snapshot',
      exists (select 1 from public.student_room_assignments where id = newid and student_id = t1 and is_sandbox and status = 'assigned' and room_id = 9603)
      and exists (select 1 from public.manual_mar_assignment_snapshots where assignment_id = newid), '');
    perform pg_temp.rec('happy: no other session of anyone changed (completed A/B/E, classroom D, T2 F, scratch fixtures)',
      pg_temp.fp_others(array[c_act, newid]) = before_others, '');
    -- replay / repeat click with the same ids: nothing changes
    perform pg_temp.act_as(t1);
    r := public.reset_test_user_active_session(c_act, newid);
    reset role;
    perform pg_temp.rec('repeat click (same ids): replayed=true, still exactly one replacement',
      (r->>'replayed')::boolean and (select count(*) from public.student_room_assignments where student_id = t1 and room_id = 9603 and is_sandbox) = 1, r::text);
    -- repeat click with a DIFFERENT new id after the old one is gone: refused, nothing created
    begin
      perform pg_temp.act_as(t1);
      perform public.reset_test_user_active_session(c_act, newid2);
      err := null;
    exception when others then err := sqlerrm; end;
    reset role;
    perform pg_temp.rec('repeat click (different new id, old gone): refused, no extra session',
      err = 'TEST_RESET_SESSION_NOT_FOUND' and not exists (select 1 from public.student_room_assignments where id = newid2), coalesce(err, 'no error'));
    raise exception 'PROBE_OK';
  exception when others then
    reset role;
    if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('happy path block', false, sqlerrm); end if;
  end;

  ---------------------------------------------------------------- 2. injected failure at EACH step: original fully intact
  foreach tbl in array array['lab_results','medical_orders','vital_signs','clinical_notes','imaging_studies','chat_messages'] loop
    begin
      before_c := pg_temp.fp(c_act); before_others := pg_temp.fp_others(array[c_act]);
      execute format($f$create function pg_temp.boom_%1$s() returns trigger language plpgsql as $b$ begin raise exception 'INJECTED_%1$s'; end $b$$f$, tbl);
      execute format('create trigger zz_boom before delete on public.%I for each row execute function pg_temp.boom_%s()', tbl, tbl);
      begin
        perform pg_temp.act_as(t1);
        perform public.reset_test_user_active_session(c_act, newid);
        err := null;
      exception when others then err := sqlerrm; end;
      reset role;
      perform pg_temp.rec('failure at delete of ' || tbl || ': error raised', err = 'INJECTED_' || tbl, coalesce(err, 'no error'));
      perform pg_temp.rec('failure at delete of ' || tbl || ': original session + every row intact',
        pg_temp.fp(c_act) = before_c and exists (select 1 from public.student_room_assignments where id = c_act and status = 'in_progress'), '');
      perform pg_temp.rec('failure at delete of ' || tbl || ': no replacement created, nothing else changed',
        not exists (select 1 from public.student_room_assignments where id = newid) and pg_temp.fp_others(array[c_act]) = before_others, '');
      raise exception 'PROBE_OK';
    exception when others then
      reset role;
      if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('inject ' || tbl, false, sqlerrm); end if;
    end;
  end loop;

  -- assignment-row delete fails
  begin
    before_c := pg_temp.fp(c_act); before_others := pg_temp.fp_others(array[c_act]);
    create function pg_temp.boom_asg() returns trigger language plpgsql as $b$ begin raise exception 'INJECTED_ASSIGNMENT_DELETE'; end $b$;
    create trigger zz_boom before delete on public.student_room_assignments for each row execute function pg_temp.boom_asg();
    begin perform pg_temp.act_as(t1); perform public.reset_test_user_active_session(c_act, newid); err := null;
    exception when others then err := sqlerrm; end;
    reset role;
    perform pg_temp.rec('failure at assignment delete: original intact, nothing created',
      err = 'INJECTED_ASSIGNMENT_DELETE' and pg_temp.fp(c_act) = before_c and not exists (select 1 from public.student_room_assignments where id = newid)
      and pg_temp.fp_others(array[c_act]) = before_others, coalesce(err, 'no error'));
    raise exception 'PROBE_OK';
  exception when others then reset role; if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('inject assignment delete', false, sqlerrm); end if; end;

  -- replacement creation fails AFTER every delete succeeded: whole reset rolls back, original still exists
  begin
    before_c := pg_temp.fp(c_act); before_others := pg_temp.fp_others(array[c_act]);
    create function pg_temp.boom_ins() returns trigger language plpgsql as $b$ begin if new.id = 'c9630000-0000-4000-8000-000000000001' then raise exception 'INJECTED_REPLACEMENT_INSERT'; end if; return new; end $b$;
    create trigger zz_boom before insert on public.student_room_assignments for each row execute function pg_temp.boom_ins();
    begin perform pg_temp.act_as(t1); perform public.reset_test_user_active_session(c_act, newid); err := null;
    exception when others then err := sqlerrm; end;
    reset role;
    perform pg_temp.rec('failed replacement creation: original session and rows still exist, unchanged',
      err = 'INJECTED_REPLACEMENT_INSERT' and pg_temp.fp(c_act) = before_c and pg_temp.fp_others(array[c_act]) = before_others, coalesce(err, 'no error'));
    raise exception 'PROBE_OK';
  exception when others then reset role; if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('inject replacement insert', false, sqlerrm); end if; end;

  -- no published MAR version for the room (creation path refuses): original intact
  begin
    before_c := pg_temp.fp(c_act);
    delete from public.manual_mar_packets where room_id = 9603;
    begin perform pg_temp.act_as(t1); perform public.reset_test_user_active_session(c_act, newid); err := null;
    exception when others then err := sqlerrm; end;
    reset role;
    perform pg_temp.rec('no published MAR packet: refused, original intact',
      err is not null and pg_temp.fp(c_act) = before_c, coalesce(err, 'no error'));
    raise exception 'PROBE_OK';
  exception when others then reset role; if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('no packet', false, sqlerrm); end if; end;

  ---------------------------------------------------------------- 3. completed / other user / classroom / role / ids
  for tbl in select unnest(array['completed A','completed Library E','other user F','classroom D','missing id','non-test user']) loop
    begin
      before_others := pg_temp.fp_others(array[]::uuid[]);
      begin
        if tbl = 'non-test user' then perform pg_temp.act_as(student); else perform pg_temp.act_as(t1); end if;
        perform public.reset_test_user_active_session(
          case tbl when 'completed A' then a_done when 'completed Library E' then e_lib_done when 'other user F' then f_t2
                   when 'classroom D' then d_cls when 'non-test user' then c_act else gen_random_uuid() end, newid);
        err := null;
      exception when others then err := sqlerrm; end;
      reset role;
      perform pg_temp.rec('refused: ' || tbl || ' (nothing changed anywhere)',
        err = case tbl when 'completed A' then 'TEST_RESET_SESSION_NOT_ACTIVE' when 'completed Library E' then 'TEST_RESET_SESSION_NOT_ACTIVE'
                       when 'non-test user' then 'TEST_RESET_TEST_USER_REQUIRED' else 'TEST_RESET_SESSION_NOT_FOUND' end
        and pg_temp.fp_others(array[]::uuid[]) = before_others and not exists (select 1 from public.student_room_assignments where id = newid),
        coalesce(err, 'no error'));
      raise exception 'PROBE_OK';
    exception when others then reset role; if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('refuse ' || tbl, false, sqlerrm); end if; end;
  end loop;

  -- T2 may not reset T1's session either
  begin
    before_others := pg_temp.fp_others(array[]::uuid[]);
    begin perform pg_temp.act_as(t2); perform public.reset_test_user_active_session(c_act, newid); err := null;
    exception when others then err := sqlerrm; end;
    reset role;
    perform pg_temp.rec('refused: T2 resetting T1''s active session (nothing changed)',
      err = 'TEST_RESET_SESSION_NOT_FOUND' and pg_temp.fp_others(array[]::uuid[]) = before_others, coalesce(err, 'no error'));
    raise exception 'PROBE_OK';
  exception when others then reset role; if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('t2 on t1', false, sqlerrm); end if; end;

  -- same ids / replacement id already in use
  begin
    before_others := pg_temp.fp_others(array[]::uuid[]);
    begin perform pg_temp.act_as(t1); perform public.reset_test_user_active_session(c_act, c_act); err := null; exception when others then err := sqlerrm; end;
    perform pg_temp.rec('refused: old id = new id', err = 'TEST_RESET_REQUEST_INVALID', coalesce(err, 'no error'));
    begin perform pg_temp.act_as(t1); perform public.reset_test_user_active_session(c_act, a_done); err := null; exception when others then err := sqlerrm; end;
    reset role;
    perform pg_temp.rec('refused: replacement id already used by another session (completed A untouched)',
      err = 'TEST_RESET_REPLACEMENT_ID_IN_USE' and pg_temp.fp_others(array[]::uuid[]) = before_others, coalesce(err, 'no error'));
    raise exception 'PROBE_OK';
  exception when others then reset role; if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('ids', false, sqlerrm); end if; end;

  -- the function is not callable anonymously
  perform pg_temp.rec('anon has no execute grant',
    not has_function_privilege('anon', 'public.reset_test_user_active_session(uuid,uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.reset_test_user_active_session(uuid,uuid)', 'execute'), '');

  ---------------------------------------------------------------- 4. Library room (Room 101) gate
  begin  -- gate CLOSED (no videos watched in the fixture): refused, active Library session intact
    before_c := pg_temp.fp(lib_act);
    begin perform pg_temp.act_as(t1); perform public.reset_test_user_active_session(lib_act, newid); err := null; exception when others then err := sqlerrm; end;
    reset role;
    perform pg_temp.rec('Library, gate closed: reset refused, active Library session + rows intact, nothing created',
      err like '%PRACTICE_PLAYBACK_INCOMPLETE%' and pg_temp.fp(lib_act) = before_c and not exists (select 1 from public.student_room_assignments where id = newid), coalesce(err, 'no error'));
    raise exception 'PROBE_OK';
  exception when others then reset role; if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('library closed', false, sqlerrm); end if; end;

  begin  -- gate OPEN (stubbed in this scratch transaction only): replacement created through the gated RPC, old removed
    create or replace function public.learning_library_playback_gate(p_actor uuid) returns jsonb language sql stable as $g$ select '{"covered":7,"total":7,"complete":true}'::jsonb $g$;
    perform pg_temp.act_as(t1);
    r := public.reset_test_user_active_session(lib_act, newid);
    reset role;
    perform pg_temp.rec('Library, gate open: old removed, replacement created with a Library marker',
      not exists (select 1 from public.student_room_assignments where id = lib_act)
      and exists (select 1 from public.learning_library_test_room_attempts where assignment_id = newid and test_user_id = t1)
      and (r->>'library')::boolean, r::text);
    raise exception 'PROBE_OK';
  exception when others then reset role; if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('library open', false, sqlerrm); end if; end;

  begin  -- Library: gate open but replacement creation fails: original intact (rollback of the deletes)
    before_c := pg_temp.fp(lib_act);
    create or replace function public.learning_library_playback_gate(p_actor uuid) returns jsonb language sql stable as $g$ select '{"covered":7,"total":7,"complete":true}'::jsonb $g$;
    create function pg_temp.boom_ins2() returns trigger language plpgsql as $b$ begin if new.id = 'c9630000-0000-4000-8000-000000000001' then raise exception 'INJECTED_REPLACEMENT_INSERT'; end if; return new; end $b$;
    create trigger zz_boom before insert on public.student_room_assignments for each row execute function pg_temp.boom_ins2();
    begin perform pg_temp.act_as(t1); perform public.reset_test_user_active_session(lib_act, newid); err := null; exception when others then err := sqlerrm; end;
    reset role;
    perform pg_temp.rec('Library, failed replacement: original Library session + marker + rows intact',
      err = 'INJECTED_REPLACEMENT_INSERT' and pg_temp.fp(lib_act) = before_c
      and exists (select 1 from public.learning_library_test_room_attempts where assignment_id = lib_act), coalesce(err, 'no error'));
    raise exception 'PROBE_OK';
  exception when others then reset role; if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('library fail', false, sqlerrm); end if; end;


  ---------------------------------------------------------------- 5. assessed work under the row lock
  -- Each variant is applied to the otherwise ordinary ACTIVE session C (as postgres, the way a late grading write would),
  -- then the reset is attempted. REFUSED variants must change nothing; ALLOWED variants are ordinary defaults and reset fine.
  declare
    v record;
  begin
    for v in select * from (values
      ('grade 0',                                'grade = 0', true),
      ('grade 87.5',                             'grade = 87.5', true),
      ('communication_score 0',                  'communication_score = 0', true),
      ('mdm_score 0',                            'mdm_score = 0', true),
      ('saved feedback text',                    $q$feedback = 'Synthetic saved feedback'$q$, true),
      ('feedback_generated_at',                  'feedback_generated_at = now()', true),
      ('feedback_error text',                    $q$feedback_error = 'Synthetic generation error'$q$, true),
      ('nurse_feedback json',                    $q$nurse_feedback = '{"summary":"x"}'::jsonb$q$, true),
      ('feedback_status processing',             $q$feedback_status = 'processing'$q$, true),
      ('feedback_status completed',              $q$feedback_status = 'completed'$q$, true),
      ('feedback_status failed',                 $q$feedback_status = 'failed'$q$, true),
      ('student_progress_note',                  $q$student_progress_note = 'Synthetic progress note'$q$, true),
      ('completion_token_matched true',          'completion_token_matched = true', true),
      ('communication_breakdown score 2',        $q$communication_breakdown = jsonb_set(communication_breakdown, '{information_sharing,score}', '2')$q$, true),
      ('communication_breakdown feedback text',  $q$communication_breakdown = jsonb_set(communication_breakdown, '{responsive_communication,feedback}', '"good"')$q$, true),
      ('communication_breakdown cau_count 1',    $q$communication_breakdown = jsonb_set(communication_breakdown, '{efficiency_deduction,cau_count}', '1')$q$, true),
      ('mdm_breakdown score 3',                  $q$mdm_breakdown = jsonb_set(mdm_breakdown, '{safety_deduction,score}', '3')$q$, true),
      ('ALLOWED: untouched real defaults',       'id = id', false),
      ('ALLOWED: blank feedback / blank note',   $q$feedback = '  ', student_progress_note = ''$q$, false),
      ('ALLOWED: feedback_status pending, token false', $q$feedback_status = 'pending', completion_token_matched = false$q$, false),
      ('ALLOWED: null breakdowns and null status', 'communication_breakdown = null, mdm_breakdown = null, feedback_status = null', false)
    ) as t(label, set_sql, refused)
    loop
      begin
        execute format('update public.student_room_assignments set %s where id = %L', v.set_sql, c_act);
        before_c := pg_temp.fp(c_act); before_others := pg_temp.fp_others(array[c_act]);
        begin perform pg_temp.act_as(t1); r := public.reset_test_user_active_session(c_act, newid); err := null;
        exception when others then err := sqlerrm; end;
        reset role;
        if v.refused then
          perform pg_temp.rec('assessed work refused: ' || v.label,
            err = 'TEST_RESET_ASSESSED_WORK' and pg_temp.fp(c_act) = before_c and pg_temp.fp_others(array[c_act]) = before_others
            and not exists (select 1 from public.student_room_assignments where id = newid), coalesce(err, 'no error'));
        else
          perform pg_temp.rec('ordinary session still resets: ' || v.label,
            err is null and not exists (select 1 from public.student_room_assignments where id = c_act)
            and exists (select 1 from public.student_room_assignments where id = newid and status = 'assigned'), coalesce(err, 'ok'));
        end if;
        raise exception 'PROBE_OK';
      exception when others then reset role; if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('assessed matrix ' || v.label, false, sqlerrm); end if; end;
    end loop;

    -- the seeded stale assessed row of T2 (grade 0, feedback, status completed) is refused as seeded
    begin
      before_others := pg_temp.fp_others(array[]::uuid[]);
      begin perform pg_temp.act_as(t2); r := public.reset_test_user_active_session('c9620000-0000-4000-8000-000000000010', newid); err := null;
      exception when others then err := sqlerrm; end;
      reset role;
      perform pg_temp.rec('seeded stale assessed row (grade 0 + feedback) is refused, nothing changed',
        err = 'TEST_RESET_ASSESSED_WORK' and pg_temp.fp_others(array[]::uuid[]) = before_others, coalesce(err, 'no error'));
      raise exception 'PROBE_OK';
    exception when others then reset role; if sqlerrm <> 'PROBE_OK' then perform pg_temp.rec('seeded stale', false, sqlerrm); end if; end;
  end;

  -- scratch fixtures are removed by the final rollback
end
$suite$;

rollback;
