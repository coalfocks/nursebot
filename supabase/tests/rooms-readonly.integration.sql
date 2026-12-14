-- Rooms read-only / assignment-scope suite. DISPOSABLE scratch Postgres ONLY (see run-rooms-readonly.sh).
-- Usage: psql -v phase=pre  (before 20261214230000 is applied: documents TODAY's behaviour)
--        psql -v phase=post (after it is applied: the guarded behaviour)
-- Every attempt runs as a synthetic JWT caller with SET LOCAL ROLE and is rolled back, except
-- the single committed assignment in the post phase. Fails (exit != 0) if any expectation fails.
\set ON_ERROR_STOP on
\set QUIET on

create schema if not exists rr;
create table if not exists rr.results (n serial, phase text, name text, ok boolean, got text);
create table if not exists rr.digests (label text, d text);

create or replace function rr.claims(p_actor text) returns text language sql as $$
  select case p_actor
    when 'nojwt' then ''
    when 'service' then '{"role":"service_role"}'
    else json_build_object('sub', p_actor::uuid, 'role', 'authenticated')::text end
$$;

-- Runs p_sql as the caller. p_keep=false: always rolled back. Returns ok:<rowcount> or err:<sqlstate>:<message>.
create or replace function rr.attempt(p_actor text, p_sql text, p_keep boolean default false) returns text language plpgsql as $$
declare n bigint; st text; m text; d text;
begin
  begin
    perform set_config('request.jwt.claims', rr.claims(p_actor), true);
    if p_actor = 'service' then set local role service_role;
    elsif p_actor <> 'nojwt' then set local role authenticated; end if;
    execute p_sql;
    get diagnostics n = row_count;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    if not p_keep then raise exception 'rr_rollback' using detail = n::text; end if;
    return 'ok:' || n;
  exception when others then
    get stacked diagnostics st = returned_sqlstate, m = message_text, d = pg_exception_detail;
    if m = 'rr_rollback' then return 'ok:' || d; end if;
    return 'err:' || st || ':' || left(m, 90);
  end;
end; $$;

create or replace function rr.expect(p_phase text, p_name text, p_got text, p_like text) returns void language sql as $$
  insert into rr.results(phase, name, ok, got) values (p_phase, p_name, p_got like p_like, p_got)
$$;

create or replace function rr.digest(p_exclude uuid default null) returns text language sql as $$
  select md5(coalesce((select string_agg(t::text, '|' order by t.id) from public.rooms t), '')
    || coalesce((select string_agg(t::text, '|' order by t.id) from public.patients t), '')
    || coalesce((select string_agg((t.id, t.student_id, t.room_id, t.school_id, t.status, t.window_start, t.window_end)::text, '|' order by t.id)
                 from public.student_room_assignments t where p_exclude is null or t.id <> p_exclude), ''))
$$;

\set SUP   '''aaaaaaaa-0000-4000-8000-000000000001'''
\set ADMA  '''aaaaaaaa-0000-4000-8000-0000000000a1'''
\set ADMB  '''aaaaaaaa-0000-4000-8000-0000000000b1'''
\set STUA  '''aaaaaaaa-0000-4000-8000-0000000000a2'''
\set STUB  '''aaaaaaaa-0000-4000-8000-0000000000b2'''
\set TSTA  '''aaaaaaaa-0000-4000-8000-0000000000a3'''
\set SCHA  '''cccccccc-0000-4000-8000-00000000000a'''
\set SCHB  '''cccccccc-0000-4000-8000-00000000000b'''
\set PFREE '''dddddddd-0000-4000-8000-0000000000f1'''
\set PLINK '''dddddddd-0000-4000-8000-0000000000a1'''
\set ASGA  '''eeeeeeee-0000-4000-8000-0000000000a1'''
-- rooms: 9001 OWN-A (A, NULL list), 9002 SHARED-ALL (C, '{}'), 9003 LISTED-AB (C,{A,B}),
--        9004 RESTRICTED-B (B, NULL), 9005 LISTED-B (C,{B}), 9006 '101' (C,'{}')

select set_config('rr.phase', :'phase', false);
\set P '(select current_setting(''rr.phase''))'

-- ---------- rooms: school admin A (owned + shared) ----------
select rr.expect(:P, 'adminA UPDATE owned room',   rr.attempt(:ADMA, 'update public.rooms set room_number = room_number || ''x'' where id = 9001'), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA UPDATE shared-all room', rr.attempt(:ADMA, 'update public.rooms set room_number = ''hack'' where id = 9002'), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA UPDATE listed room',  rr.attempt(:ADMA, 'update public.rooms set available_school_ids = ''{}'' where id = 9003'), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA UPDATE room 101',     rr.attempt(:ADMA, 'update public.rooms set is_active = false where id = 9006'), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA DELETE owned room',   rr.attempt(:ADMA, 'delete from public.rooms where id = 9001'), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA DELETE shared room (no history)', rr.attempt(:ADMA, 'delete from public.rooms where id = 9006'), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA INSERT own-school room', rr.attempt(:ADMA, format('insert into public.rooms(room_number, school_id) values (''NEW-A'', %L)', :SCHA)), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA INSERT all-schools room', rr.attempt(:ADMA, 'insert into public.rooms(room_number, school_id, available_school_ids) values (''NEW-ALL'', ''cccccccc-0000-4000-8000-00000000000c'', ''{}'')'), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA link patient via rooms.patient_id (shared)', rr.attempt(:ADMA, format('update public.rooms set patient_id = %L where id = 9002', :PFREE)), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA restricted-B room UPDATE hidden by RLS', rr.attempt(:ADMA, 'update public.rooms set room_number = ''x'' where id = 9004'), 'ok:0');
select rr.expect(:P, 'adminA definer fn cannot bypass', rr.attempt(:ADMA, 'select public.fixture_definer_touch_room(9002)'), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA lifecycle RPC refused', rr.attempt(:ADMA, 'select public.fixture_lifecycle_archive(9001)'), 'err:42501:Super Admin access%');
-- ---------- patients: create+link / link / unlink ----------
select rr.expect(:P, 'adminA create patient linked to shared room', rr.attempt(:ADMA, format('insert into public.patients(first_name,last_name,mrn,date_of_birth,gender,school_id,room_id) values (''Syn'',''New'',''SYN-NEW'',''1990-01-01'',''Other'',%L,9002)', :SCHA)), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA link patient via patients.room_id (owned)', rr.attempt(:ADMA, format('update public.patients set room_id = 9001 where id = %L', :PFREE)), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA unlink patient from owned room', rr.attempt(:ADMA, format('update public.patients set room_id = null where id = %L', :PLINK)), case :'phase' when 'pre' then 'ok:1' else 'err:42501:CASE_READ_ONLY%' end);
select rr.expect(:P, 'adminA unlinked patient create (broader patients write, unchanged)', rr.attempt(:ADMA, format('insert into public.patients(first_name,last_name,mrn,date_of_birth,gender,school_id) values (''Syn'',''Free'',''SYN-FREE2'',''1990-01-01'',''Other'',%L)', :SCHA)), 'ok:1');
select rr.expect(:P, 'adminA patient name edit (no room_id, unchanged)', rr.attempt(:ADMA, format('update public.patients set last_name = ''Edited'' where id = %L', :PFREE)), 'ok:1');
-- ---------- super admin / service role / no-JWT / other roles ----------
select rr.expect(:P, 'super UPDATE shared room', rr.attempt(:SUP, 'update public.rooms set room_number = ''S'' where id = 9002'), 'ok:1');
select rr.expect(:P, 'super INSERT room', rr.attempt(:SUP, format('insert into public.rooms(room_number, school_id) values (''NEW-S'', %L)', :SCHA)), 'ok:1');
select rr.expect(:P, 'super DELETE room', rr.attempt(:SUP, 'delete from public.rooms where id = 9006'), 'ok:1');
select rr.expect(:P, 'super link via rooms.patient_id (+sync definer trigger)', rr.attempt(:SUP, format('update public.rooms set patient_id = %L where id = 9002', :PFREE)), 'ok:1');
select rr.expect(:P, 'super create patient linked to room', rr.attempt(:SUP, format('insert into public.patients(first_name,last_name,mrn,date_of_birth,gender,school_id,room_id) values (''Syn'',''S'',''SYN-S'',''1990-01-01'',''Other'',%L,9002)', :SCHA)), 'ok:1');
select rr.expect(:P, 'super unlink patient', rr.attempt(:SUP, format('update public.patients set room_id = null where id = %L', :PLINK)), 'ok:1');
select rr.expect(:P, 'super lifecycle RPC', rr.attempt(:SUP, 'select public.fixture_lifecycle_archive(9001)'), 'ok:1');
select rr.expect(:P, 'super definer touch room', rr.attempt(:SUP, 'select public.fixture_definer_touch_room(9002)'), 'ok:1');
select rr.expect(:P, 'service_role UPDATE room', rr.attempt('service', 'update public.rooms set room_number = ''svc'' where id = 9002'), 'ok:1');
select rr.expect(:P, 'service_role create linked patient', rr.attempt('service', format('insert into public.patients(first_name,last_name,mrn,date_of_birth,gender,school_id,room_id) values (''Syn'',''Svc'',''SYN-SVC'',''1990-01-01'',''Other'',%L,9001)', :SCHA)), 'ok:1');
select rr.expect(:P, 'no-JWT session (migration) UPDATE room', rr.attempt('nojwt', 'update public.rooms set room_number = ''mig'' where id = 9002'), 'ok:1');
select rr.expect(:P, 'student UPDATE room (RLS, unchanged)', rr.attempt(:STUA, 'update public.rooms set room_number = ''x'' where id = 9002'), 'ok:0');
select rr.expect(:P, 'test_user UPDATE room (RLS, unchanged)', rr.attempt(:TSTA, 'update public.rooms set room_number = ''x'' where id = 9002'), 'ok:0');
select rr.expect(:P, 'super DELETE room with linked patient (FK set null + clear trigger)', rr.attempt(:SUP, 'delete from public.rooms where id = 9001'), 'ok:1');
-- ---------- assignments ----------
\set INS 'insert into public.student_room_assignments(student_id, room_id, assigned_by, school_id) values (%L, %s, %L, %L)'
select rr.expect(:P, 'adminA assign own student, shared-all room', rr.attempt(:ADMA, format(:'INS', :STUA, 9002, :ADMA, :SCHA)), 'ok:1');
select rr.expect(:P, 'adminA assign own student, room 101', rr.attempt(:ADMA, format(:'INS', :STUA, 9006, :ADMA, :SCHA)), 'ok:1');
select rr.expect(:P, 'adminA assign own student, owned room', rr.attempt(:ADMA, format(:'INS', :STUA, 9001, :ADMA, :SCHA)), 'ok:1');
select rr.expect(:P, 'adminA assign own student, school_id omitted -> default school', rr.attempt(:ADMA, 'insert into public.student_room_assignments(student_id, room_id, assigned_by) values (''aaaaaaaa-0000-4000-8000-0000000000a2'', 9002, ''aaaaaaaa-0000-4000-8000-0000000000a1'')'), 'err:42501:%');
select rr.expect(:P, 'adminA assign B student with school_id=A (cross-school)', rr.attempt(:ADMA, format(:'INS', :STUB, 9002, :ADMA, :SCHA)), case :'phase' when 'pre' then 'ok:1' else 'err:42501:ASSIGNMENT_CROSS_SCHOOL%' end);
select rr.expect(:P, 'adminA assign B student with school_id=B (RLS)', rr.attempt(:ADMA, format(:'INS', :STUB, 9002, :ADMA, :SCHB)), 'err:42501:%');
select rr.expect(:P, 'adminA assign own student, restricted-B room', rr.attempt(:ADMA, format(:'INS', :STUA, 9004, :ADMA, :SCHA)), case :'phase' when 'pre' then 'ok:1' else 'err:42501:ASSIGNMENT_ROOM_NOT_VISIBLE%' end);
select rr.expect(:P, 'adminA assign own student, listed-B-only room', rr.attempt(:ADMA, format(:'INS', :STUA, 9005, :ADMA, :SCHA)), case :'phase' when 'pre' then 'ok:1' else 'err:42501:ASSIGNMENT_ROOM_NOT_VISIBLE%' end);
select rr.expect(:P, 'adminA definer RPC cross-school (B student, shared room)', rr.attempt(:ADMA, format('select public.fixture_definer_create_assignment(%L, 9002, %L)', :STUB, :SCHB)), case :'phase' when 'pre' then 'ok:1' else 'err:42501:ASSIGNMENT_CROSS_SCHOOL%' end);
select rr.expect(:P, 'adminA edit own assignment window (unchanged)', rr.attempt(:ADMA, format('update public.student_room_assignments set window_end = now() + interval ''2 days'' where id = %L', :ASGA)), 'ok:1');
select rr.expect(:P, 'adminA move own assignment to B student', rr.attempt(:ADMA, format('update public.student_room_assignments set student_id = %L where id = %L', :STUB, :ASGA)), case :'phase' when 'pre' then 'ok:1' else 'err:42501:ASSIGNMENT_CROSS_SCHOOL%' end);
select rr.expect(:P, 'adminA move own assignment to restricted-B room', rr.attempt(:ADMA, format('update public.student_room_assignments set room_id = 9004 where id = %L', :ASGA)), case :'phase' when 'pre' then 'ok:1' else 'err:42501:ASSIGNMENT_ROOM_NOT_VISIBLE%' end);
select rr.expect(:P, 'adminA delete own assignment (unchanged)', rr.attempt(:ADMA, format('delete from public.student_room_assignments where id = %L', :ASGA)), 'ok:1');
select rr.expect(:P, 'adminB sees no school-A assignment rows', rr.attempt(:ADMB, format('update public.student_room_assignments set status = status where id = %L', :ASGA)), 'ok:0');
select rr.expect(:P, 'super assign B student restricted-B room', rr.attempt(:SUP, format(:'INS', :STUB, 9004, :SUP, :SCHB)), 'ok:1');
select rr.expect(:P, 'super assign cross-school (unchanged)', rr.attempt(:SUP, format(:'INS', :STUB, 9002, :SUP, :SCHB)), 'ok:1');
select rr.expect(:P, 'service_role assign', rr.attempt('service', format(:'INS', :STUA, 9004, :SUP, :SCHA)), 'ok:1');
select rr.expect(:P, 'test_user self-assign (unchanged)', rr.attempt(:TSTA, format(:'INS', :TSTA, 9002, :TSTA, :SCHA)), 'ok:1');
select rr.expect(:P, 'student cannot create assignment (unchanged)', rr.attempt(:STUA, format(:'INS', :STUA, 9002, :STUA, :SCHA)), 'err:42501:%');
select rr.expect(:P, 'student updates own assignment status (unchanged)', rr.attempt(:STUA, format('update public.student_room_assignments set status = ''in_progress'' where id = %L', :ASGA)), 'ok:1');
