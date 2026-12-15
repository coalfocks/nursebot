-- PR 95 attempt-orders write-scope suite. DISPOSABLE scratch Postgres ONLY (run-attempt-orders-write-scope.sh).
-- psql -v phase=pre      : before 20261215050000 (documents TODAY's behaviour: the gap)
-- psql -v phase=post     : after it
-- psql -v phase=rollback : after the rollback file (must behave like pre)
-- psql -v phase=reapply  : after re-applying the migration (must behave like post)
-- Every write runs as a synthetic JWT caller (SET LOCAL ROLE) and is ROLLED BACK. Synthetic data only.
\set ON_ERROR_STOP on
\set QUIET on

create schema if not exists ao;
create table if not exists ao.results (n serial, phase text, name text, ok boolean, got text);
create table if not exists ao.matrix (phase text, actor text, tbl text, op text, attempt text, outcome text, exp text, got text);

create or replace function ao.claims(p_actor text) returns text language sql as $$
  select case p_actor when 'nojwt' then '' when 'service' then '{"role":"service_role"}' when 'anon' then '{"role":"anon"}'
    else json_build_object('sub', p_actor::uuid, 'role', 'authenticated')::text end $$;

-- Runs p_sql as the actor; returns 'ok:<first column / row count>' or 'err:<sqlstate>:<message>'. Always rolled back.
create or replace function ao.attempt(p_actor text, p_sql text) returns text language plpgsql as $$
declare n bigint; v text; st text; m text; d text;
begin
  begin
    perform set_config('request.jwt.claims', ao.claims(p_actor), true);
    if p_actor = 'service' then set local role service_role;
    elsif p_actor = 'anon' then set local role anon;
    elsif p_actor <> 'nojwt' then set local role authenticated; end if;
    if p_sql ~* '^\s*(select|with)' then execute p_sql into v; else execute p_sql; get diagnostics n = row_count; v := n::text; end if;
    reset role;
    raise exception 'ao_rollback' using detail = coalesce(v, '<null>');
  exception when others then
    get stacked diagnostics st = returned_sqlstate, m = message_text, d = pg_exception_detail;
    perform set_config('request.jwt.claims', '', true);
    if m = 'ao_rollback' then return 'ok:' || d; end if;
    return 'err:' || st || ':' || left(m, 110);
  end;
end; $$;

create or replace function ao.outcome(p_got text) returns text language sql immutable as $$
  select case when p_got like 'err:%' then 'deny' when p_got in ('ok:0', 'ok:<null>') then 'noop' else 'allow' end $$;

create or replace function ao.expect(p_phase text, p_name text, p_got text, p_pre text, p_post text) returns void language sql as $$
  insert into ao.results(phase, name, ok, got)
  values (p_phase, p_name, p_got like (case when p_phase in ('pre', 'rollback') then p_pre else p_post end), p_got) $$;

-- Hash of every order/lab/imaging/assignment/grading table (must never change).
create or replace function ao.digest() returns text language sql as $$
  select md5(concat_ws('#',
    (select string_agg(t::text, '|' order by t::text) from public.medical_orders t),
    (select string_agg(t::text, '|' order by t::text) from public.lab_results t),
    (select string_agg(t::text, '|' order by t::text) from public.imaging_studies t),
    (select string_agg(t::text, '|' order by t::text) from public.imaging_study_versions t),
    (select string_agg(t::text, '|' order by t::text) from public.student_room_assignments t),
    (select string_agg(t::text, '|' order by t::text) from public.case_feedback t),
    (select string_agg(t::text, '|' order by t::text) from public.clinical_notes t),
    (select string_agg(t::text, '|' order by t::text) from public.vital_signs t),
    (select string_agg(t::text, '|' order by t::text) from public.mar_administration_events t))) $$;

create table if not exists ao.actors (key text primary key, id text not null, role text not null, is_admin boolean not null default false);
insert into ao.actors values
  ('adm_a', 'b9100000-0000-4000-8000-000000000003', 'school_admin', true),
  ('adm_b', 'b9100000-0000-4000-8000-000000000004', 'school_admin', false),
  ('super', 'b9100000-0000-4000-8000-000000000001', 'super_admin', true),
  ('lrn_a', 'b9100000-0000-4000-8000-000000000006', 'student', false),
  ('lrn_b', 'b9100000-0000-4000-8000-000000000007', 'student', false),
  ('tst',   '16160000-0000-4000-8000-0000000000f1', 'test_user', false),
  ('edu',   '18180000-0000-4000-8000-0000000000e1', 'educator', false),
  ('anon',  'anon', 'anon', false), ('service', 'service', 'service_role', false), ('nojwt', 'nojwt', 'maintenance', false)
on conflict (key) do nothing;

-- TODAY (pre): RLS "allow authenticated write" (any signed-in user), guard_completed_assignment_emr_write (school
-- admins / Super Admin may write any attempt incl. completed; others see below), imaging versions insert needs profiles.is_admin and have no update/delete
-- policy (RLS filters to 0 rows), anon has no grants.
create or replace function ao.exp_pre(p_actor text, p_tbl text, p_op text, p_attempt text) returns text language sql as $$
  select case
    when a.key = 'anon' then 'deny'
    when a.key in ('service', 'nojwt') then 'allow'
    when p_tbl = 'imaging_study_versions' then case when p_op = 'insert' then case when a.is_admin then 'allow' else 'deny' end else 'noop' end
    when a.role in ('school_admin', 'super_admin') then 'allow'
    -- Others: guard_completed_assignment_emr_write is SECURITY INVOKER, so it reads the assignment through the
    -- caller's RLS: an attempt the caller cannot see (not their own) has a NULL status and is refused like a
    -- completed one. Net effect today: learners/test users/educators write only their own active attempts (direct
    -- API only; inside a SECURITY DEFINER function that invoker check sees every assignment).
    when (p_actor, p_attempt) in (('lrn_a', 'la_act'), ('lrn_b', 'lb_act'), ('tst', 'tu_act')) then 'allow'
    else 'deny' end
  from ao.actors a where a.key = p_actor $$;

-- AFTER: only the owning learner on an active attempt, Super Admin, service role, no-JWT maintenance.
create or replace function ao.exp_post(p_actor text, p_tbl text, p_op text, p_attempt text) returns text language sql as $$
  select case
    when p_actor in ('super', 'service', 'nojwt') or (p_actor, p_attempt) in (('lrn_a', 'la_act'), ('lrn_b', 'lb_act'), ('tst', 'tu_act')) then ao.exp_pre(p_actor, p_tbl, p_op, p_attempt)
    when ao.exp_pre(p_actor, p_tbl, p_op, p_attempt) = 'noop' then 'noop'
    else 'deny' end $$;

\set ph :'phase'

-- Role matrix: 10 actors x 5 attempts x 4 tables x {insert, update, delete}.
with cases as (
  select a.key as actor, a.id, t.tbl, o.op, x.key as attempt, x.n,
    ('19190000-0000-4000-8000-0000000' || t.k || lpad(x.n::text, 2, '0') || '00') as row_id,
    ('19190000-0000-4000-8000-00000003' || lpad(x.n::text, 2, '0') || '00') as study_id
  from ao.actors a
  cross join (values ('medical_orders', '1'), ('lab_results', '2'), ('imaging_studies', '3'), ('imaging_study_versions', '4')) t(tbl, k)
  cross join (values ('insert'), ('update'), ('delete')) o(op)
  cross join ao.attempts x where x.key <> 'la_del'
), sqls as (
  select c.*, case
    when op = 'delete' then format('delete from public.%I where id = %L', tbl, row_id)
    when op = 'update' then format('update public.%I set %I = %I || %L where id = %L', tbl,
      case tbl when 'medical_orders' then 'order_name' when 'lab_results' then 'value' else 'report' end,
      case tbl when 'medical_orders' then 'order_name' when 'lab_results' then 'value' else 'report' end, ' (ao)', row_id)
    when tbl = 'medical_orders' then format('insert into public.medical_orders (patient_id, school_id, room_id, assignment_id, override_scope, order_name) select patient_id, school_id, room_id, assignment_id, override_scope, %L from public.medical_orders where id = %L', 'ao insert', row_id)
    when tbl = 'lab_results' then format('insert into public.lab_results (patient_id, school_id, room_id, assignment_id, override_scope, test_name, value) select patient_id, school_id, room_id, assignment_id, override_scope, %L, %L from public.lab_results where id = %L', 'ao insert', '1', row_id)
    when tbl = 'imaging_studies' then format('insert into public.imaging_studies (patient_id, school_id, room_id, assignment_id, override_scope, order_name, study_type) select patient_id, school_id, room_id, assignment_id, override_scope, %L, %L from public.imaging_studies where id = %L', 'ao insert', 'X-Ray', row_id)
    else format('insert into public.imaging_study_versions (study_id, version, report) values (%L, 99, %L)', study_id, 'ao insert') end as q
  from cases c
)
insert into ao.matrix (phase, actor, tbl, op, attempt, outcome, exp, got)
select :ph, actor, tbl, op, attempt, ao.outcome(g.got),
  case when :ph in ('pre', 'rollback') then ao.exp_pre(actor, tbl, op, attempt) else ao.exp_post(actor, tbl, op, attempt) end, g.got
from sqls cross join lateral (select ao.attempt(id, q) as got) g;

-- Refusals from the new guard carry the explicit code/message.
insert into ao.results(phase, name, ok, got)
select :ph, 'matrix: new refusals are 42501 ATTEMPT_ORDERS_READ_ONLY',
  count(*) filter (where got not like 'err:42501:ATTEMPT_ORDERS_READ_ONLY%') = 0, count(*)::text
from ao.matrix where phase = :ph and outcome = 'deny' and ao.exp_pre(actor, tbl, op, attempt) <> 'deny';
insert into ao.results(phase, name, ok, got)
select :ph, 'matrix: ' || actor || ' (' || count(*) || ' cases)', bool_and(outcome = exp),
  'allow ' || count(*) filter (where outcome = 'allow') || ' / deny ' || count(*) filter (where outcome = 'deny') || ' / noop ' || count(*) filter (where outcome = 'noop')
  || coalesce(' MISMATCH ' || string_agg(tbl || '.' || op || '@' || attempt || '=' || outcome || '!=' || exp, ', ') filter (where outcome <> exp), '')
from ao.matrix where phase = :ph group by actor;

-- Assignment deletion by the owning school admin: FK "on delete set null" detaches the attempt's orders/labs/imaging.
create or replace function ao.delete_assignment_and_count(p_assignment uuid) returns text language plpgsql as $$
declare n int; m int;
begin
  delete from public.student_room_assignments where id = p_assignment;
  get diagnostics n = row_count;
  select (select count(*) from public.medical_orders where id = '19190000-0000-4000-8000-000000010600' and assignment_id is null)
       + (select count(*) from public.lab_results where id = '19190000-0000-4000-8000-000000020600' and assignment_id is null)
       + (select count(*) from public.imaging_studies where id = '19190000-0000-4000-8000-000000030600' and assignment_id is null)
       + (select count(*) from public.imaging_study_versions where id = '19190000-0000-4000-8000-000000040600') into m;
  return n || ' deleted, ' || m || ' rows kept';
end; $$;
grant execute on function ao.delete_assignment_and_count(uuid) to authenticated;
select ao.expect(:ph, 'cascade: school admin A deletes own-student assignment (orders/labs/imaging set null, kept)',
  ao.attempt('b9100000-0000-4000-8000-000000000003', 'select ao.delete_assignment_and_count(''16160000-0000-4000-8000-0000000000a3'')'),
  'ok:1 deleted, 4 rows kept', 'ok:1 deleted, 4 rows kept');
select ao.expect(:ph, 'cascade: maintenance deletes an assignment',
  ao.attempt('nojwt', 'select ao.delete_assignment_and_count(''16160000-0000-4000-8000-0000000000a3'')'),
  'ok:1 deleted, 4 rows kept', 'ok:1 deleted, 4 rows kept');

select ao.expect(:ph, 'pre-existing: deleting an attempt with assignment-scope labs fails the lab CHECK (unchanged)',
  ao.attempt('nojwt', 'delete from public.student_room_assignments where id = ''16160000-0000-4000-8000-0000000000f2'''),
  'err:23514:%lab_results_assignment_scope_check%', 'err:23514:%lab_results_assignment_scope_check%');

-- A SECURITY DEFINER writer cannot be used to bypass the rule (identity = JWT claims, not current_user).
create or replace function ao.definer_update_order(p_id uuid) returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin update public.medical_orders set order_name = order_name || ' (definer)' where id = p_id; get diagnostics n = row_count; return n; end; $$;
grant execute on function ao.definer_update_order(uuid) to authenticated;
select ao.expect(:ph, 'definer: school admin A via SECURITY DEFINER on learner active attempt',
  ao.attempt('b9100000-0000-4000-8000-000000000003', 'select ao.definer_update_order(''19190000-0000-4000-8000-000000010100'')'), 'ok:1', 'err:42501:ATTEMPT_ORDERS_READ_ONLY%');
select ao.expect(:ph, 'definer: school admin B via SECURITY DEFINER on completed attempt',
  ao.attempt('b9100000-0000-4000-8000-000000000004', 'select ao.definer_update_order(''19190000-0000-4000-8000-000000010200'')'), 'ok:1', 'err:42501:ATTEMPT_ORDERS_READ_ONLY%');
select ao.expect(:ph, 'definer: learner A via SECURITY DEFINER on own active attempt',
  ao.attempt('b9100000-0000-4000-8000-000000000006', 'select ao.definer_update_order(''19190000-0000-4000-8000-000000010100'')'), 'ok:1', 'ok:1');

-- Moving / detaching rows.
select ao.expect(:ph, 'learner A moves own active order into learner B attempt',
  ao.attempt('b9100000-0000-4000-8000-000000000006', 'update public.medical_orders set assignment_id = ''19190000-0000-4000-8000-0000000000b1'' where id = ''19190000-0000-4000-8000-000000010100'''),
  'err:42501:COMPLETED_ASSIGNMENT_READ_ONLY%', 'err:42501:%');
select ao.expect(:ph, 'learner A moves own completed-attempt lab into own active attempt',
  ao.attempt('b9100000-0000-4000-8000-000000000006', 'update public.lab_results set assignment_id = ''16160000-0000-4000-8000-0000000000a1'' where id = ''19190000-0000-4000-8000-000000020200'''),
  'ok:1', 'err:42501:ATTEMPT_ORDERS_READ_ONLY%');
select ao.expect(:ph, 'learner A detaches own active order to case level (item 16 refuses)',
  ao.attempt('b9100000-0000-4000-8000-000000000006', 'update public.medical_orders set assignment_id = null, override_scope = ''baseline'' where id = ''19190000-0000-4000-8000-000000010100'''),
  -- Either 42501 refusal is acceptable (the row is never detached): CASE_READ_ONLY with 20261215050000 alone,
  -- ATTEMPT_ORDER_SCOPE_MISMATCH once 20261215060000+ is applied (zz_guard_attempt_orders fires first).
  'err:42501:CASE_READ_ONLY%', 'err:42501:%');
select ao.expect(:ph, 'school admin A detaches learner order whose assignment still exists',
  ao.attempt('b9100000-0000-4000-8000-000000000003', 'update public.medical_orders set assignment_id = null where id = ''19190000-0000-4000-8000-000000010100'''),
  'err:42501:CASE_READ_ONLY%', 'err:42501:%');

-- Case level unchanged (item 16): Super Admin authors, school admin refused.
select ao.expect(:ph, 'case-level order: Super Admin edits', ao.attempt('b9100000-0000-4000-8000-000000000001',
  'update public.medical_orders set order_name = order_name || '' (sa)'' where id = ''16160000-0000-4000-8000-00000000c004'''), 'ok:1', 'ok:1');
select ao.expect(:ph, 'case-level order: school admin A refused (item 16)', ao.attempt('b9100000-0000-4000-8000-000000000003',
  'update public.medical_orders set order_name = order_name || '' (a)'' where id = ''16160000-0000-4000-8000-00000000c004'''), 'err:42501:CASE_READ_ONLY%', 'err:42501:CASE_READ_ONLY%');

-- Review, grading and assignment keep working.
select ao.expect(:ph, 'review: school admin A reads learner attempt orders/labs/imaging', ao.attempt('b9100000-0000-4000-8000-000000000003',
  'select (select count(*) from public.medical_orders where assignment_id = ''19190000-0000-4000-8000-0000000000c1'') + (select count(*) from public.lab_results where assignment_id = ''19190000-0000-4000-8000-0000000000c1'') + (select count(*) from public.imaging_studies where assignment_id = ''19190000-0000-4000-8000-0000000000c1'')'), 'ok:3', 'ok:3');
select ao.expect(:ph, 'review: school admin B reads (RLS unchanged)', ao.attempt('b9100000-0000-4000-8000-000000000004',
  'select count(*) from public.medical_orders where assignment_id = ''19190000-0000-4000-8000-0000000000c1'''), 'ok:1', 'ok:1');
select ao.expect(:ph, 'grading: school admin A updates completed assignment (status/window)', ao.attempt('b9100000-0000-4000-8000-000000000003',
  'update public.student_room_assignments set status = ''completed'', window_end = now() + interval ''1 day'' where id = ''19190000-0000-4000-8000-0000000000c1'''), 'ok:1', 'ok:1');
select ao.expect(:ph, 'grading: service role writes case_feedback', ao.attempt('service',
  'update public.case_feedback set overall_score = 91 where id = ''18180000-0000-4000-8000-0000000000f1'''), 'ok:1', 'ok:1');
select ao.expect(:ph, 'assignment: school admin A creates assignment for own learner', ao.attempt('b9100000-0000-4000-8000-000000000003',
  'insert into public.student_room_assignments (student_id, room_id, assigned_by, school_id, status) select ''b9100000-0000-4000-8000-000000000006'', id, ''b9100000-0000-4000-8000-000000000003'', ''a0000000-0000-4000-8000-00000000000a'', ''assigned'' from public.rooms where room_number = ''A-LOCAL-1'''), 'ok:1', 'ok:1');
create or replace function ao.complete_then_order(p_assignment uuid) returns text language plpgsql as $$
declare n int; st text; m text;
begin
  update public.student_room_assignments set status = 'completed' where id = p_assignment;
  get diagnostics n = row_count;
  begin
    insert into public.medical_orders (patient_id, school_id, room_id, assignment_id, override_scope, order_name)
    select patient_id, school_id, room_id, assignment_id, override_scope, 'after completion' from public.medical_orders
    where assignment_id = p_assignment and id = '19190000-0000-4000-8000-000000010100';
    return n || ' completed, order placed';
  exception when others then
    get stacked diagnostics st = returned_sqlstate, m = message_text;
    return n || ' completed, order refused ' || st || ' ' || split_part(m, ':', 1);
  end;
end; $$;
grant execute on function ao.complete_then_order(uuid) to authenticated;
select ao.expect(:ph, 'learner A completes own active attempt, then cannot add an order', ao.attempt('b9100000-0000-4000-8000-000000000006',
  'select ao.complete_then_order(''16160000-0000-4000-8000-0000000000a1'')'), 'ok:1 completed, order refused 42501 COMPLETED_ASSIGNMENT_READ_ONLY', 'ok:1 completed, order refused 42501 %');

-- Test-room reset: the test user clears their own active sandbox rows.
select ao.expect(:ph, 'test room reset: test user deletes own sandbox orders', ao.attempt('16160000-0000-4000-8000-0000000000f1',
  'delete from public.medical_orders where assignment_id = ''16160000-0000-4000-8000-0000000000f2'''), 'ok:1', 'ok:1');
select ao.expect(:ph, 'test room reset: test user deletes own sandbox imaging (versions cascade)', ao.attempt('16160000-0000-4000-8000-0000000000f1',
  'delete from public.imaging_studies where assignment_id = ''16160000-0000-4000-8000-0000000000f2'''), 'ok:1', 'ok:1');
