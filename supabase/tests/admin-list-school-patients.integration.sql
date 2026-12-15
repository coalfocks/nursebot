-- admin_list_school_patients integration suite. DISPOSABLE scratch Postgres ONLY.
-- Order: fixtures/admin-patients-schema.sql -> migrations/20250319000000_room_all_schools_access.sql
--        -> migrations/20261214213000_admin_list_school_patients.sql -> fixtures/admin-patients-seed.sql -> this file.
-- Prints one line per check and fails (non-zero exit) if any check fails.
\set ON_ERROR_STOP on
\set QUIET on

create schema adm_test;
create table adm_test.results (n serial, name text, ok boolean, detail text);
create function adm_test.ok(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into adm_test.results(name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail)
$$;
create function adm_test.digest() returns text language sql as $$
  select md5(coalesce((select string_agg(t::text, '|' order by t.id) from public.patients t), '')
          || coalesce((select string_agg(t::text, '|' order by t.id) from public.rooms t), ''))
$$;
create table adm_test.seen (case_name text, actor text, row_data jsonb);
create table adm_test.errs (case_name text, sqlstate text, message text);
grant usage on schema adm_test to authenticated, anon;
grant insert, select on adm_test.seen, adm_test.errs to authenticated, anon;

create temp table before_digest as select adm_test.digest() d;

-- Run the RPC as a synthetic caller and capture rows or the error.
create procedure adm_test.run(p_case text, p_actor uuid, p_school uuid) language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    case when p_actor is null then '{"role":"anon"}'
         else json_build_object('sub', p_actor, 'role', 'authenticated')::text end, true);
  begin
    insert into adm_test.seen select p_case, coalesce(p_actor::text, 'anon'), to_jsonb(r)
      from public.admin_list_school_patients(p_school) r;
  exception when others then
    insert into adm_test.errs values (p_case, sqlstate, sqlerrm);
  end;
end $$;
grant execute on procedure adm_test.run(text, uuid, uuid) to authenticated, anon;

\set SUPER '''b9100000-0000-4000-8000-000000000001'''
\set SCOPED '''b9100000-0000-4000-8000-000000000002'''
\set ADMIN_A '''b9100000-0000-4000-8000-000000000003'''
\set ADMIN_B '''b9100000-0000-4000-8000-000000000004'''
\set ADMIN_N '''b9100000-0000-4000-8000-000000000005'''
\set LEARNER '''b9100000-0000-4000-8000-000000000006'''
\set A '''a0000000-0000-4000-8000-00000000000a'''
\set B '''a0000000-0000-4000-8000-00000000000b'''
\set N '''a0000000-0000-4000-8000-00000000000d'''
\set Q '''a0000000-0000-4000-8000-00000000000e'''
\set R '''a0000000-0000-4000-8000-00000000000f'''

begin; set local role authenticated;
call adm_test.run('new_admin', :ADMIN_N, null);
call adm_test.run('super_new', :SUPER, :N);
call adm_test.run('admin_a', :ADMIN_A, null);
call adm_test.run('admin_a_own', :ADMIN_A, :A);
call adm_test.run('admin_a_asks_b', :ADMIN_A, :B);
call adm_test.run('scoped_a', :SCOPED, :A);
call adm_test.run('super_b', :SUPER, :B);
call adm_test.run('super_r', :SUPER, :R);
call adm_test.run('super_q', :SUPER, :Q);
call adm_test.run('super_all', :SUPER, null);
call adm_test.run('super_unknown', :SUPER, 'a0000000-0000-4000-8000-0000000000ff');
call adm_test.run('learner', :LEARNER, :A);
call adm_test.run('admin_b', :ADMIN_B, null);
-- school switching: same session, A -> N -> B -> A, results must equal the single-scope calls.
call adm_test.run('switch_1_a', :SCOPED, :A);
call adm_test.run('switch_2_n', :SCOPED, :N);
call adm_test.run('switch_3_b', :SCOPED, :B);
call adm_test.run('switch_4_a', :SCOPED, :A);
commit;
begin; set local role anon;
call adm_test.run('anon', null, :A);
commit;

create view adm_test.v as
  select case_name, row_data->>'mrn' mrn, row_data->>'access' access, (row_data->>'editable')::boolean editable,
         (row_data->>'default_all_schools')::boolean all_schools,
         array(select jsonb_array_elements_text(row_data->'room_labels')) labels
  from adm_test.seen;

-- Scope rule (pure helper).
select adm_test.ok('scope: empty list = all schools', public.admin_patients_room_visible_to_school(:A, '{}', :N));
select adm_test.ok('scope: NULL list = primary only (primary)', public.admin_patients_room_visible_to_school(:A, null, :A));
select adm_test.ok('scope: NULL list = primary only (other school refused)', not public.admin_patients_room_visible_to_school(:A, null, :N));
select adm_test.ok('scope: primary + listed (listed)', public.admin_patients_room_visible_to_school(:R, array[:R, :A]::uuid[], :A));
select adm_test.ok('scope: primary + listed (primary)', public.admin_patients_room_visible_to_school(:R, array[:A]::uuid[], :R));
select adm_test.ok('scope: primary + listed (unlisted refused)', not public.admin_patients_room_visible_to_school(:R, array[:R, :A]::uuid[], :B));
select adm_test.ok('scope: null school never visible', not public.admin_patients_room_visible_to_school(:A, '{}', null));

-- New school inheritance.
select adm_test.ok('new school: 0 own rows', (select count(*) = 0 from adm_test.v where case_name = 'new_admin' and access = 'owned'));
select adm_test.ok('new school: 57 distinct shared charts', (select count(*) = 57 and count(distinct mrn) = 57 from adm_test.v where case_name = 'new_admin' and access = 'shared'), (select count(*)::text from adm_test.v where case_name = 'new_admin'));
select adm_test.ok('new school: 61 room labels across charts', (select sum(cardinality(labels)) = 61 from adm_test.v where case_name = 'new_admin'));
select adm_test.ok('new school: every row Default · All schools + read-only', (select bool_and(all_schools and not editable) from adm_test.v where case_name = 'new_admin'));
select adm_test.ok('new school: super admin scoped to N sees same 57', (select count(*) = 57 from adm_test.v where case_name = 'super_new'));

-- L&D stages: one row, labels together.
select adm_test.ok('L&D 04: one row with A/B/C labels', (select count(*) = 1 and bool_and(labels = array['L&D 04 A','L&D 04 B','L&D 04 C']) from adm_test.v where case_name = 'new_admin' and mrn = 'SYN-T-L&D 04'));
select adm_test.ok('L&D 05: owned by A -> one owned editable row with A/B/C labels', (select count(*) = 1 and bool_and(access = 'owned' and editable and labels = array['L&D 05 A','L&D 05 B','L&D 05 C']) from adm_test.v where case_name = 'scoped_a' and mrn = 'SYN-T-L&D 05'));

-- Existing school with own patients.
select adm_test.ok('school A: own rows unchanged (4 live, deleted excluded)', (select count(*) = 4 from adm_test.v where case_name = 'scoped_a' and access = 'owned') and not exists (select 1 from adm_test.v where case_name = 'scoped_a' and mrn = 'SYN-DEL-A'));
select adm_test.ok('school A: own + shared, no duplicate charts', (select count(*) = 60 and count(distinct mrn) = 60 from adm_test.v where case_name = 'scoped_a'), (select count(*)::text from adm_test.v where case_name = 'scoped_a'));
select adm_test.ok('school A: owned+shared chart appears once as owned', (select count(*) = 1 and bool_and(access = 'owned') from adm_test.v where case_name = 'scoped_a' and mrn = 'SYN-T-301'));
select adm_test.ok('school A: listed-school room shared (not default badge)', (select count(*) = 1 and bool_and(access = 'shared' and not all_schools and labels = array['R-LIST']) from adm_test.v where case_name = 'scoped_a' and mrn = 'SYN-R-LISTED'));
select adm_test.ok('school admin A: implicit scope == scoped super admin A rows', (select array_agg(mrn order by mrn) from adm_test.v where case_name = 'admin_a') = (select array_agg(mrn order by mrn) from adm_test.v where case_name = 'scoped_a'));
select adm_test.ok('school admin A: explicit own school allowed', (select count(*) = 60 from adm_test.v where case_name = 'admin_a_own'));
select adm_test.ok('school admin: no row editable (as today, no actions)', (select bool_and(not editable) from adm_test.v where case_name = 'admin_a'));
select adm_test.ok('scoped super admin: owned editable, shared read-only', (select bool_and(editable = (access = 'owned')) from adm_test.v where case_name = 'scoped_a'));

-- Restrictions.
select adm_test.ok('restricted: primary-only room visible to its primary school', exists (select 1 from adm_test.v where case_name = 'super_r' and mrn = 'SYN-R-PRIMARY'));
select adm_test.ok('restricted: primary-only room not leaking to A/B/N', not exists (select 1 from adm_test.v where case_name in ('scoped_a', 'super_b', 'new_admin') and mrn = 'SYN-R-PRIMARY'));
select adm_test.ok('restricted: listed room not leaking to B/N', not exists (select 1 from adm_test.v where case_name in ('super_b', 'new_admin') and mrn = 'SYN-R-LISTED'));
select adm_test.ok('restricted: B private room not leaking to A/N/R', not exists (select 1 from adm_test.v where case_name in ('scoped_a', 'new_admin', 'super_r') and mrn = 'SYN-R-B'));
select adm_test.ok('restricted: R sees 57 + primary + listed = 59', (select count(*) = 59 from adm_test.v where case_name = 'super_r'));

-- Exclusions.
select adm_test.ok('exclusions: QA rooms, QA-school rooms/charts, 00, 0101, archived, deleted, empty never added',
  not exists (select 1 from adm_test.v where case_name in ('new_admin', 'scoped_a', 'super_b', 'super_r') and mrn in
    ('SYN-X-00', 'SYN-X-0101', 'SYN-X-QA-ROOM', 'SYN-X-QA-SCHOOL', 'SYN-X-QA-OWNED', 'SYN-X-ARCHIVED', 'SYN-X-DELETED')));
select adm_test.ok('exclusions: excluded room labels never listed on shared rows', not exists (select 1 from adm_test.v, unnest(labels) l where access = 'shared' and l in ('00', '0101', 'QA-LIB-1', 'Q-101', 'ARCH-1', 'DEL-1', 'EMPTY-1', 'LIB-77')));
select adm_test.ok('exclusions: unlinked private records never shared', not exists (select 1 from adm_test.v where case_name in ('new_admin', 'scoped_a', 'super_r') and mrn in ('SYN-PRIV-B', 'SYN-PRIV-NULL')));
select adm_test.ok('exclusions: no reverse-link inference (patients.room_id)', not exists (select 1 from adm_test.v where case_name in ('new_admin', 'scoped_a') and mrn = 'SYN-REVERSE-B'));
select adm_test.ok('QA school still sees its own charts as owned', (select count(*) = 2 from adm_test.v where case_name = 'super_q' and access = 'owned'));

-- Ownerless charts.
select adm_test.ok('ownerless: 5 linked ownerless charts shared read-only', (select count(*) = 5 and bool_and(access = 'shared' and not editable) from adm_test.v where case_name = 'new_admin' and mrn in ('SYN-T-201','SYN-T-202','SYN-T-203','SYN-T-ED 20','SYN-T-L&D 06')));

-- Unscoped super admin: legacy list unchanged.
select adm_test.ok('super admin unscoped: every live patient, legacy editable',
  (select count(*) from adm_test.v where case_name = 'super_all') = (select count(*) from public.patients where deleted_at is null)
  and (select bool_and(access = 'all' and editable) from adm_test.v where case_name = 'super_all'));

-- Role enforcement.
select adm_test.ok('role: school admin asking for another school refused 42501', exists (select 1 from adm_test.errs where case_name = 'admin_a_asks_b' and sqlstate = '42501' and message = 'ADMIN_PATIENTS_SCHOOL_FORBIDDEN') and not exists (select 1 from adm_test.seen where case_name = 'admin_a_asks_b'));
select adm_test.ok('role: learner refused 42501', exists (select 1 from adm_test.errs where case_name = 'learner' and sqlstate = '42501') and not exists (select 1 from adm_test.seen where case_name = 'learner'));
select adm_test.ok('role: anon refused', exists (select 1 from adm_test.errs where case_name = 'anon' and sqlstate = '42501') and not exists (select 1 from adm_test.seen where case_name = 'anon'));
select adm_test.ok('role: unknown school refused 22023', exists (select 1 from adm_test.errs where case_name = 'super_unknown' and sqlstate = '22023'));
select adm_test.ok('role: school admin B sees own B rows only + shared', (select count(*) = 60 and count(*) filter (where access = 'owned') = 3 from adm_test.v where case_name = 'admin_b'));

-- School switching: each scope is independent of the previous call.
select adm_test.ok('switching: A -> N -> B -> A returns per-scope rows',
  (select array_agg(mrn order by mrn) from adm_test.v where case_name = 'switch_1_a') = (select array_agg(mrn order by mrn) from adm_test.v where case_name = 'scoped_a')
  and (select array_agg(mrn order by mrn) from adm_test.v where case_name = 'switch_2_n') = (select array_agg(mrn order by mrn) from adm_test.v where case_name = 'super_new')
  and (select array_agg(mrn order by mrn) from adm_test.v where case_name = 'switch_3_b') = (select array_agg(mrn order by mrn) from adm_test.v where case_name = 'super_b')
  and (select array_agg(mrn order by mrn) from adm_test.v where case_name = 'switch_4_a') = (select array_agg(mrn order by mrn) from adm_test.v where case_name = 'scoped_a'));

-- No writes / no ownership moves.
select adm_test.ok('no writes: patients+rooms digest unchanged', (select d from before_digest) = adm_test.digest());
select adm_test.ok('function is STABLE + SECURITY DEFINER with empty search_path',
  (select provolatile = 's' and prosecdef and proconfig @> array['search_path=""'] from pg_proc where proname = 'admin_list_school_patients'));
select adm_test.ok('anon has no execute grant', not has_function_privilege('anon', 'public.admin_list_school_patients(uuid)', 'execute'));

\unset QUIET
select format('%s %s%s', case when ok then 'PASS' else 'FAIL' end, name, coalesce(' [' || detail || ']', '')) as result from adm_test.results order by n;
select format('TOTAL %s PASS / %s FAIL', count(*) filter (where ok), count(*) filter (where not ok)) as summary from adm_test.results;
do $$ begin if exists (select 1 from adm_test.results where not ok) then raise exception 'admin_list_school_patients suite FAILED'; end if; end $$;
