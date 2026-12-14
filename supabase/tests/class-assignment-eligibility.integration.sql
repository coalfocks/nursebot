-- Class assignment eligibility suite (item 15). DISPOSABLE scratch Postgres ONLY (see
-- run-class-assignment-eligibility.sh). Every attempt runs as a synthetic JWT caller and is rolled back,
-- except ONE committed valid assignment. Fails (exit != 0) if any expectation fails.
\set ON_ERROR_STOP on
\set QUIET on

create schema if not exists ca;
create table if not exists ca.results (n serial, name text, ok boolean, got text);

create or replace function ca.claims(p_actor text) returns text language sql as $$
  select case p_actor
    when 'nojwt' then ''
    when 'service' then '{"role":"service_role"}'
    else json_build_object('sub', p_actor::uuid, 'role', 'authenticated')::text end
$$;

-- Runs p_sql as the caller (optionally after p_setup as postgres). Rolled back unless p_keep.
create or replace function ca.attempt(p_actor text, p_sql text, p_keep boolean default false, p_setup text default null)
returns text language plpgsql as $$
declare n bigint; st text; m text; d text; out text;
begin
  begin
    if p_setup is not null then execute p_setup; end if;
    perform set_config('request.jwt.claims', ca.claims(p_actor), true);
    if p_actor = 'service' then set local role service_role;
    elsif p_actor <> 'nojwt' then set local role authenticated; end if;
    if p_sql ilike 'select%' then execute p_sql into out; n := 1; else execute p_sql; get diagnostics n = row_count; end if;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    if not p_keep then raise exception 'ca_rollback' using detail = coalesce(out, 'ok:' || n); end if;
    return coalesce(out, 'ok:' || n);
  exception when others then
    get stacked diagnostics st = returned_sqlstate, m = message_text, d = pg_exception_detail;
    if m = 'ca_rollback' then return d; end if;
    return 'err:' || st || ':' || left(m, 120);
  end;
end; $$;

create or replace function ca.check(p_name text, p_got text, p_ok boolean) returns void language sql as $$
  insert into ca.results (name, ok, got)
  values (p_name, coalesce(p_ok, false),
          case when p_name like 'list:%' and p_got not like 'err:%'
               then coalesce(array_length(string_to_array(p_got, ','), 1), 0) || ' rooms: ' || p_got else p_got end);
$$;

create or replace function ca.rid(p_number text) returns bigint language sql stable as $$
  select id from public.rooms where room_number = p_number
$$;

-- Picker list for a caller, as sorted room numbers.
create or replace function ca.list_sql(p_school text) returns text language sql as $$
  select format('select string_agg(r.room_number, %L order by r.room_number) from public.list_class_assignable_rooms(%s) l join public.rooms r on r.id = l.room_id',
                ',', coalesce(quote_literal(p_school) || '::uuid', 'null'))
$$;

create or replace function ca.ins_sql(p_student text, p_room text, p_school text, p_id text default null, p_sandbox boolean default false)
returns text language sql as $$
  select format('insert into public.student_room_assignments (id, student_id, room_id, assigned_by, school_id, is_sandbox) values (%s, %L, %s, %L, %L, %L::boolean)',
    coalesce(quote_literal(p_id) || '::uuid', 'gen_random_uuid()'), p_student, ca.rid(p_room),
    'b9100000-0000-4000-8000-000000000001', p_school, p_sandbox::text)
$$;

\set SUPER '''b9100000-0000-4000-8000-000000000001'''
\set SCOPEDSUPER '''b9100000-0000-4000-8000-000000000002'''
\set ADMA '''b9100000-0000-4000-8000-000000000003'''
\set ADMB '''b9100000-0000-4000-8000-000000000004'''
\set LEARNA '''b9100000-0000-4000-8000-000000000006'''
\set LEARNB '''b9100000-0000-4000-8000-000000000007'''
\set SA '''a0000000-0000-4000-8000-00000000000a'''
\set SB '''a0000000-0000-4000-8000-00000000000b'''

-- Expected lists. REG = the 60 regular all-school teaching rooms (every all-school room that is not
-- Library 101, 00, 0101, QA-LIB-1, ARCH-1, DEL-1, EMPTY-1, LIB-77; Q-101 belongs to a QA school).
create temp table expect_reg as
select room_number from public.rooms
where available_school_ids = '{}'
  and room_number not in ('101', '00', '0101', 'QA-LIB-1', 'Q-101', 'ARCH-1', 'DEL-1', 'EMPTY-1', 'LIB-77');
create or replace function pg_temp.exp(p_extra text[]) returns text language sql as $$
  select string_agg(x, ',' order by x) from (select room_number x from expect_reg union all select unnest(p_extra)) s
$$;

select ca.check('fixture: 60 regular all-school teaching rooms', (select count(*)::text from expect_reg), (select count(*) from expect_reg) = 60);
select ca.check('fixture: staged L&D 04 A/B/C share one chart', (select count(distinct patient_id)::text from public.rooms where room_number like 'L&D 04 _'),
  (select count(distinct patient_id) = 1 and count(*) = 3 from public.rooms where room_number like 'L&D 04 _'));

-- 1. Picker lists by role/school.
select ca.check('list: school admin A = REG + A-LOCAL-1 + R-LIST', x, x = pg_temp.exp(array['A-LOCAL-1', 'R-LIST']))
  from (select ca.attempt(:ADMA, ca.list_sql(null)) x) s;
select ca.check('list: school admin A passing its own school = same', x, x = pg_temp.exp(array['A-LOCAL-1', 'R-LIST']))
  from (select ca.attempt(:ADMA, ca.list_sql(:SA)) x) s;
select ca.check('list: school admin B = REG + B-PRIV', x, x = pg_temp.exp(array['B-PRIV']))
  from (select ca.attempt(:ADMB, ca.list_sql(null)) x) s;
select ca.check('list: school admin A asking for school B refused', x, x like 'err:42501:CLASS_ASSIGNMENT_SCHOOL_FORBIDDEN%')
  from (select ca.attempt(:ADMA, ca.list_sql(:SB)) x) s;
select ca.check('list: learner refused', x, x like 'err:42501:CLASS_ASSIGNMENT_FORBIDDEN%')
  from (select ca.attempt(:LEARNA, ca.list_sql(null)) x) s;
select ca.check('list: Super Admin all schools = REG + A-LOCAL-1 + B-PRIV + R-LIST + R-PRIM', x, x = pg_temp.exp(array['A-LOCAL-1', 'B-PRIV', 'R-LIST', 'R-PRIM']))
  from (select ca.attempt(:SUPER, ca.list_sql(null)) x) s;
select ca.check('list: Super Admin school A = school admin A list', x, x = pg_temp.exp(array['A-LOCAL-1', 'R-LIST']))
  from (select ca.attempt(:SUPER, ca.list_sql(:SA)) x) s;
select ca.check('list: Super Admin school B = school admin B list', x, x = pg_temp.exp(array['B-PRIV']))
  from (select ca.attempt(:SUPER, ca.list_sql(:SB)) x) s;
select ca.check('list: Super Admin Content Library school = REG', x, x = pg_temp.exp('{}'))
  from (select ca.attempt(:SUPER, ca.list_sql('a0000000-0000-4000-8000-00000000000c')) x) s;
select ca.check('list: Super Admin New School = REG', x, x = pg_temp.exp('{}'))
  from (select ca.attempt(:SUPER, ca.list_sql('a0000000-0000-4000-8000-00000000000d')) x) s;
select ca.check('list: Super Admin QA Campus = REG (its QA room Q-101 excluded)', x, x = pg_temp.exp('{}'))
  from (select ca.attempt(:SUPER, ca.list_sql('a0000000-0000-4000-8000-00000000000e')) x) s;
select ca.check('list: Super Admin Restricted Partner = REG + R-LIST + R-PRIM', x, x = pg_temp.exp(array['R-LIST', 'R-PRIM']))
  from (select ca.attempt(:SUPER, ca.list_sql('a0000000-0000-4000-8000-00000000000f')) x) s;
select ca.check('list: scoped Super Admin (profile school A) all schools = Super Admin list', x, x = pg_temp.exp(array['A-LOCAL-1', 'B-PRIV', 'R-LIST', 'R-PRIM']))
  from (select ca.attempt(:SCOPEDSUPER, ca.list_sql(null)) x) s;

-- 2. Direct inserts refused for each excluded category (school admin A, learner A).
select ca.check('school admin A direct insert ' || room || ' refused', x,
  x like 'err:42501:ASSIGNMENT_ROOM_INELIGIBLE (' || reason || ')%' or x like 'err:' || alt || '%')
from (values ('00', 'ROOM_RESERVED_OR_QA', 'x'), ('0101', 'ROOM_RESERVED_OR_QA', 'x'), ('QA-LIB-1', 'ROOM_RESERVED_OR_QA', 'x'),
             ('Q-101', 'ROOM_RESERVED_OR_QA', '42501:ASSIGNMENT_ROOM_NOT_VISIBLE'), ('101', 'ROOM_LIBRARY_ONLY', 'x'),
             ('EMPTY-1', 'ROOM_NO_CHART', 'x'), ('DEL-1', 'ROOM_CHART_DELETED', 'x'), ('LIB-77', 'ROOM_RESERVED_OR_QA', 'x'),
             ('ARCH-1', 'ROOM_ARCHIVED', '23514:Archived rooms cannot receive new assignments'),
             ('R-PRIM', 'ROOM_NOT_VISIBLE', '42501:ASSIGNMENT_ROOM_NOT_VISIBLE'), ('B-PRIV', 'ROOM_NOT_VISIBLE', '42501:ASSIGNMENT_ROOM_NOT_VISIBLE')) v(room, reason, alt),
lateral (select ca.attempt(:ADMA, ca.ins_sql(:LEARNA, room, :SA)) x) s;
select ca.check('school admin A cross-school learner (B) refused', x, x like 'err:42501:ASSIGNMENT_CROSS_SCHOOL%')
  from (select ca.attempt(:ADMA, ca.ins_sql(:LEARNB, '204', :SB)) x) s;
select ca.check('school admin A sandbox insert of 101 refused (no admin Library bypass)', x, x like 'err:42501:ASSIGNMENT_ROOM_INELIGIBLE%')
  from (select ca.attempt(:ADMA, ca.ins_sql(:LEARNA, '101', :SA, null, true)) x) s;

-- Super Admin ordinary path: same eligibility, against the LEARNER's school.
select ca.check('Super Admin direct insert ' || room || ' for learner A refused', x,
  x like 'err:42501:ASSIGNMENT_ROOM_INELIGIBLE (' || reason || ')%' or x like 'err:' || alt || '%')
from (values ('00', 'ROOM_RESERVED_OR_QA', 'x'), ('0101', 'ROOM_RESERVED_OR_QA', 'x'), ('QA-LIB-1', 'ROOM_RESERVED_OR_QA', 'x'),
             ('Q-101', 'ROOM_RESERVED_OR_QA', 'x'), ('101', 'ROOM_LIBRARY_ONLY', 'x'), ('EMPTY-1', 'ROOM_NO_CHART', 'x'),
             ('DEL-1', 'ROOM_CHART_DELETED', 'x'), ('LIB-77', 'ROOM_RESERVED_OR_QA', 'x'),
             ('ARCH-1', 'ROOM_ARCHIVED', '23514:Archived rooms cannot receive new assignments'),
             ('R-PRIM', 'ROOM_NOT_VISIBLE', 'x'), ('B-PRIV', 'ROOM_NOT_VISIBLE', 'x')) v(room, reason, alt),
lateral (select ca.attempt(:SUPER, ca.ins_sql(:LEARNA, room, :SA)) x) s;
select ca.check('Super Admin learner A with school_id B refused (cross-school)', x, x like 'err:42501:ASSIGNMENT_SCHOOL_MISMATCH%')
  from (select ca.attempt(:SUPER, ca.ins_sql(:LEARNA, '204', :SB)) x) s;
insert into public.profiles (id, email, full_name, role, school_id, study_year) values
  ('c15c15c1-0000-4000-8000-0000000000f2', 'ca.noschool@example.test', 'No School Learner (synthetic)', 'student', null, 1)
  on conflict (id) do nothing;
select ca.check('Super Admin learner without a school refused', x, x like 'err:42501:ASSIGNMENT_LEARNER_SCHOOL_REQUIRED%')
  from (select ca.attempt(:SUPER, ca.ins_sql('c15c15c1-0000-4000-8000-0000000000f2', '204', :SA)) x) s;
select ca.check('Super Admin sandbox insert of 101 refused', x, x like 'err:42501:ASSIGNMENT_ROOM_INELIGIBLE%')
  from (select ca.attempt(:SUPER, ca.ins_sql(:LEARNA, '101', :SA, null, true)) x) s;
select ca.check('Super Admin learner B -> B-PRIV allowed (rolled back)', x, x = 'ok:1')
  from (select ca.attempt(:SUPER, ca.ins_sql(:LEARNB, 'B-PRIV', :SB)) x) s;
select ca.check('Super Admin learner A -> R-LIST allowed (rolled back)', x, x = 'ok:1')
  from (select ca.attempt(:SUPER, ca.ins_sql(:LEARNA, 'R-LIST', :SA)) x) s;

-- Library card names the room: any room on the card is Library-only (card moved to 204 in a rolled-back txn).
select ca.check('card room (moved to 204) excluded from school admin A list', x, x <> '' and (',' || x || ',') not like '%,204,%')
  from (select ca.attempt(:ADMA, ca.list_sql(null), false, format('update public.learning_library_practice_card set room_id = %s', ca.rid('204'))) x) s;
select ca.check('card room (moved to 204) direct insert refused', x, x like 'err:42501:ASSIGNMENT_ROOM_INELIGIBLE (ROOM_LIBRARY_ONLY)%')
  from (select ca.attempt(:ADMA, ca.ins_sql(:LEARNA, '204', :SA), false, format('update public.learning_library_practice_card set room_id = %s', ca.rid('204'))) x) s;

-- 3. Valid assignments.
select ca.check('school admin A -> A-LOCAL-1 allowed (rolled back)', x, x = 'ok:1')
  from (select ca.attempt(:ADMA, ca.ins_sql(:LEARNA, 'A-LOCAL-1', :SA)) x) s;
select ca.check('school admin A -> R-LIST allowed (rolled back)', x, x = 'ok:1')
  from (select ca.attempt(:ADMA, ca.ins_sql(:LEARNA, 'R-LIST', :SA)) x) s;
select ca.check('school admin A -> staged L&D 04 B allowed (rolled back)', x, x = 'ok:1')
  from (select ca.attempt(:ADMA, ca.ins_sql(:LEARNA, 'L&D 04 B', :SA)) x) s;
select ca.check('school admin B -> B-PRIV allowed (rolled back)', x, x = 'ok:1')
  from (select ca.attempt(:ADMB, ca.ins_sql(:LEARNB, 'B-PRIV', :SB)) x) s;
select ca.check('school admin A -> 204 COMMITTED once', x, x = 'ok:1')
  from (select ca.attempt(:ADMA, ca.ins_sql(:LEARNA, '204', :SA, 'c15c15c1-0000-4000-8000-000000000001'), true) x) s;
select ca.check('same request replayed: refused as duplicate', x, x like 'err:23505%')
  from (select ca.attempt(:ADMA, ca.ins_sql(:LEARNA, '204', :SA, 'c15c15c1-0000-4000-8000-000000000001')) x) s;
select ca.check('exactly one committed row for learner A / 204', c::text, c = 1)
  from (select count(*) c from public.student_room_assignments where student_id = :LEARNA and room_id = ca.rid('204')) s;

-- 4. Existing rows: never re-validated unless re-pointed.
select ca.check('legacy 0101 row: school admin window edit allowed', x, x = 'ok:1')
  from (select ca.attempt(:ADMA, 'update public.student_room_assignments set window_end = now() + interval ''9 days'' where id = ''c15c15c1-0000-4000-8000-0000000000a2''') x) s;
select ca.check('legacy 0101 row: Super Admin status edit allowed', x, x = 'ok:1')
  from (select ca.attempt(:SUPER, 'update public.student_room_assignments set status = ''in_progress'' where id = ''c15c15c1-0000-4000-8000-0000000000a2''') x) s;
select ca.check('existing L&D 04 A row re-pointed to 0101 by school admin refused', x, x like 'err:42501:ASSIGNMENT_ROOM_INELIGIBLE%')
  from (select ca.attempt(:ADMA, format('update public.student_room_assignments set room_id = %s where id = ''c15c15c1-0000-4000-8000-0000000000a1''', ca.rid('0101'))) x) s;
select ca.check('existing row re-pointed to 00 by Super Admin refused', x, x like 'err:42501:ASSIGNMENT_ROOM_INELIGIBLE%')
  from (select ca.attempt(:SUPER, format('update public.student_room_assignments set room_id = %s where id = ''c15c15c1-0000-4000-8000-0000000000a1''', ca.rid('00'))) x) s;

-- 5. Other writers untouched.
select ca.check('learner launch: learner A updates own L&D 04 A status', x, x = 'ok:1')
  from (select ca.attempt(:LEARNA, 'update public.student_room_assignments set status = ''in_progress'' where id = ''c15c15c1-0000-4000-8000-0000000000a1''') x) s;
select ca.check('learner launch: learner A updates own legacy 0101 row', x, x = 'ok:1')
  from (select ca.attempt(:LEARNA, 'update public.student_room_assignments set status = ''in_progress'' where id = ''c15c15c1-0000-4000-8000-0000000000a2''') x) s;
select ca.check('Test Rooms: test user own sandbox insert of 101 allowed (rolled back)', x, x = 'ok:1')
  from (select ca.attempt('c15c15c1-0000-4000-8000-0000000000f1', format('insert into public.student_room_assignments (student_id, room_id, assigned_by, school_id, is_sandbox) values (%L, %s, %L, %L, true)',
         'c15c15c1-0000-4000-8000-0000000000f1', ca.rid('101'), 'c15c15c1-0000-4000-8000-0000000000f1', 'a0000000-0000-4000-8000-00000000000a')) x) s;
select ca.check('Test Rooms: test user own sandbox insert of QA-LIB-1 allowed (unchanged)', x, x = 'ok:1')
  from (select ca.attempt('c15c15c1-0000-4000-8000-0000000000f1', format('insert into public.student_room_assignments (student_id, room_id, assigned_by, school_id, is_sandbox) values (%L, %s, %L, %L, true)',
         'c15c15c1-0000-4000-8000-0000000000f1', ca.rid('QA-LIB-1'), 'c15c15c1-0000-4000-8000-0000000000f1', 'a0000000-0000-4000-8000-00000000000a')) x) s;
select ca.check('service role insert of 101 allowed (edge functions unchanged; rolled back)', x, x = 'ok:1')
  from (select ca.attempt('service', ca.ins_sql(:LEARNA, '101', :SA)) x) s;
select ca.check('no-JWT maintenance session insert allowed (rolled back)', x, x = 'ok:1')
  from (select ca.attempt('nojwt', ca.ins_sql(:LEARNA, '00', :SA)) x) s;
select ca.check('Super Admin room edit still allowed (Case Builder path, rolled back)', x, x = 'ok:1')
  from (select ca.attempt(:SUPER, format('update public.rooms set updated_at = now() where id = %s', ca.rid('204'))) x) s;
select ca.check('anon cannot call the list RPC', x, x like 'err:42501%')
  from (select ca.attempt('nojwt', 'select (set_config(''role'', ''anon'', true) is not null)::text || (select count(*)::text from public.list_class_assignable_rooms(null))') x) s;
select ca.check('authenticated cannot call internal eligibility helpers', x, x = 'false|false')
  from (select has_function_privilege('authenticated', 'public.case_room_is_library(bigint, text)', 'execute')::text || '|' ||
               has_function_privilege('authenticated', 'public.class_assignment_room_ineligibility(bigint, uuid)', 'execute')::text x) s;
