-- PR 95 attempt-orders PATIENT/ROOM scope suite. DISPOSABLE scratch Postgres ONLY
-- (run-attempt-orders-patient-room-scope.sh). Baseline already has 20261215050000 applied.
-- psql -v phase=pre      : on 20261215050000 only (documents the gap: owner may write wrong patient / stage / moves)
-- psql -v phase=post     : after 20261215060000
-- psql -v phase=rollback : after the 20261215060000 rollback file (must behave like pre)
-- psql -v phase=reapply  : after re-applying 20261215060000 (must behave like post)
-- Every write runs as a synthetic JWT caller (SET LOCAL ROLE) and is ROLLED BACK. Synthetic data only.
\set ON_ERROR_STOP on
\set QUIET on

create schema if not exists aps;
create table if not exists aps.results (n serial, phase text, name text, ok boolean, got text);
create table if not exists aps.matrix (phase text, actor text, ckey text, tbl text, op text, outcome text, exp text, got text);

create or replace function aps.v(p_key text) returns text language sql stable as $$ select val from aps.k where key = p_key $$;

create or replace function aps.claims(p_actor text) returns text language sql as $$
  select case p_actor when 'nojwt' then '' when 'service' then '{"role":"service_role"}' when 'anon' then '{"role":"anon"}'
    else json_build_object('sub', p_actor::uuid, 'role', 'authenticated')::text end $$;

-- Runs p_sql as the actor; returns 'ok:<first column / row count>' or 'err:<sqlstate>:<message>'. Always rolled back.
create or replace function aps.attempt(p_actor text, p_sql text) returns text language plpgsql as $$
declare n bigint; v text; st text; m text; d text;
begin
  begin
    perform set_config('request.jwt.claims', aps.claims(p_actor), true);
    if p_actor = 'service' then set local role service_role;
    elsif p_actor = 'anon' then set local role anon;
    elsif p_actor <> 'nojwt' then set local role authenticated; end if;
    if p_sql ~* '^\s*(select|with)' then execute p_sql into v; else execute p_sql; get diagnostics n = row_count; v := n::text; end if;
    reset role;
    raise exception 'aps_rollback' using detail = coalesce(v, '<null>');
  exception when others then
    get stacked diagnostics st = returned_sqlstate, m = message_text, d = pg_exception_detail;
    perform set_config('request.jwt.claims', '', true);
    if m = 'aps_rollback' then return 'ok:' || d; end if;
    return 'err:' || st || ':' || left(m, 110);
  end;
end; $$;

-- Stand-in for a SECURITY DEFINER writer (RPC / materializer): bypasses RLS, keeps the caller's JWT.
create or replace function aps.definer(p_sql text) returns bigint language plpgsql security definer as $$
declare n bigint; begin execute p_sql; get diagnostics n = row_count; return n; end; $$;
grant execute on function aps.definer(text) to authenticated, service_role;
revoke execute on function aps.definer(text) from anon, public;

create or replace function aps.outcome(p_got text) returns text language sql immutable as $$
  select case when p_got like 'err:%' then 'deny' when p_got in ('ok:0', 'ok:<null>') then 'noop' else 'allow' end $$;

create or replace function aps.expect(p_phase text, p_name text, p_got text, p_pre text, p_post text) returns void language sql as $$
  insert into aps.results(phase, name, ok, got)
  values (p_phase, p_name, p_got like (case when p_phase in ('pre', 'rollback') then p_pre else p_post end), p_got) $$;

-- Hash of orders/labs/imaging/versions/assignments/grading/notes/vitals/MAR tables (must never change).
create or replace function aps.digest() returns text language plpgsql as $$
declare t text; h text := ''; x text;
begin
  foreach t in array array['medical_orders', 'lab_results', 'imaging_studies', 'imaging_study_versions',
    'student_room_assignments', 'case_feedback', 'clinical_notes', 'vital_signs', 'mar_administration_events',
    'mar_history_revisions', 'mar_history_snapshots', 'manual_mar_packets', 'patients', 'rooms'] loop
    if to_regclass('public.' || t) is not null then
      execute format('select md5(coalesce(string_agg(r::text, ''|'' order by r::text), '''')) from public.%I r', t) into x;
      h := h || t || '=' || x || ';';
    end if;
  end loop;
  return md5(h);
end; $$;

create table if not exists aps.actors (key text primary key, id text not null);
insert into aps.actors values
  ('adm_a', 'b9100000-0000-4000-8000-000000000003'), ('adm_b', 'b9100000-0000-4000-8000-000000000004'),
  ('super', 'b9100000-0000-4000-8000-000000000001'), ('lrn_a', 'b9100000-0000-4000-8000-000000000006'),
  ('lrn_b', 'b9100000-0000-4000-8000-000000000007'), ('tst', '16160000-0000-4000-8000-0000000000f1'),
  ('edu', '18180000-0000-4000-8000-0000000000e1'), ('anon', 'anon'), ('service', 'service'), ('nojwt', 'nojwt')
on conflict (key) do nothing;

-- Attempt -> owner, active.
create table if not exists aps.attempts (key text primary key, owner text, active boolean);
insert into aps.attempts values ('lda', 'lrn_a', true), ('ldb', 'lrn_a', true), ('ldc', 'lrn_a', false),
  ('lleg', 'lrn_a', true), ('larc', 'lrn_a', true), ('la_act', 'lrn_a', true), ('lb_act', 'lrn_b', true), ('tu_act', 'tst', true)
on conflict (key) do nothing;

-- Cases: key, table, op, attempt, mismatch (should be refused for the owner after the migration), via definer, sql.
create table if not exists aps.cases (ckey text, tbl text, op text, att text, mismatch boolean, definer boolean, q text,
  primary key (ckey, tbl, definer));
create or replace function aps.ins(p_tbl text, p_att text, p_patient text, p_room text, p_src text default null) returns text language sql stable as $$
  select case p_tbl
    when 'medical_orders' then format('insert into public.medical_orders (patient_id, school_id, room_id, assignment_id, override_scope, order_name) values (%L, %L, %s, %L, ''assignment'', ''aps order'')',
      aps.v(p_patient), 'a0000000-0000-4000-8000-00000000000a', coalesce(aps.v(p_room), 'null'), aps.v(p_att))
    when 'lab_results' then format('insert into public.lab_results (patient_id, school_id, room_id, assignment_id, override_scope, test_name, value, source_order_id) values (%L, %L, %s, %L, ''assignment'', ''aps lab'', ''1'', %L)',
      aps.v(p_patient), 'a0000000-0000-4000-8000-00000000000a', coalesce(aps.v(p_room), 'null'), aps.v(p_att), p_src)
    else format('insert into public.imaging_studies (patient_id, school_id, room_id, assignment_id, override_scope, order_name, study_type) values (%L, %L, %s, %L, ''assignment'', ''aps cxr'', ''X-Ray'')',
      aps.v(p_patient), 'a0000000-0000-4000-8000-00000000000a', coalesce(aps.v(p_room), 'null'), aps.v(p_att)) end $$;
create or replace function aps.rid(p_tbl text, p_k text) returns text language sql immutable as $$
  select '20200000-0000-4000-8000-0000000000' || case p_tbl when 'medical_orders' then '1' when 'lab_results' then '2' when 'imaging_studies' then '3' else '4' end || p_k $$;
create or replace function aps.col(p_tbl text) returns text language sql immutable as $$
  select case p_tbl when 'medical_orders' then 'order_name' when 'lab_results' then 'value' else 'report' end $$;

truncate aps.cases;
insert into aps.cases
select c.ckey, t.tbl, c.op, c.att, c.mm, false, case c.op
    when 'insert' then aps.ins(t.tbl, c.att, c.p, c.r)
    when 'delete' then format('delete from public.%I where id = %L', t.tbl, aps.rid(t.tbl, c.k))
    else format('update public.%I set %s where id = %L', t.tbl, replace(c.setx, '$col', format('%1$I = %1$I || '' (aps)''', aps.col(t.tbl))), aps.rid(t.tbl, c.k)) end
from (values ('medical_orders'), ('lab_results'), ('imaging_studies')) t(tbl)
cross join (values
  -- insert: right / wrong patient / sibling L&D stage / other room / NULL room / other attempts
  ('ins_right',         'insert', 'ldb',    false, 'p04',   'room_4b',  null, null),
  ('ins_wrong_patient', 'insert', 'ldb',    true,  'p_loc', 'room_4b',  null, null),
  ('ins_sibling_stage', 'insert', 'ldb',    true,  'p04',   'room_4a',  null, null),
  ('ins_other_room',    'insert', 'ldb',    true,  'p_loc', 'room_loc', null, null),
  ('ins_null_room',     'insert', 'ldb',    true,  'p04',   'room_none', null, null),
  ('ins_stage_a_right', 'insert', 'lda',    false, 'p04',   'room_4a',  null, null),
  ('ins_completed',     'insert', 'ldc',    false, 'p04',   'room_4c',  null, null),
  ('ins_legacy_right',  'insert', 'lleg',   false, 'p_leg', 'room_leg', null, null),
  ('ins_legacy_wrong',  'insert', 'lleg',   true,  'p04',   'room_leg', null, null),
  ('ins_archived_right','insert', 'larc',   false, 'p_arc', 'room_arc', null, null),
  ('ins_tu_right',      'insert', 'tu_act', false, 'p_loc', 'room_loc', null, null),
  ('ins_tu_wrong',      'insert', 'tu_act', true,  'p04',   'room_loc', null, null),
  ('ins_lb_right',      'insert', 'lb_act', false, 'p_204', 'room_204', null, null),
  ('ins_lb_wrong',      'insert', 'lb_act', true,  'p04',   'room_204', null, null),
  -- update (row 1 = ldb right, row 2 = lda right, row 3 = ldb pre-existing mismatch)
  ('upd_value',         'update', 'ldb',    false, null, null, '1', '$col'),
  ('upd_patient',       'update', 'ldb',    true,  null, null, '1', format('patient_id = %L', aps.v('p_loc'))),
  ('upd_sibling_stage', 'update', 'ldb',    true,  null, null, '1', format('room_id = %s', aps.v('room_4a'))),
  ('upd_move_attempt',  'update', 'ldb',    true,  null, null, '1', format('assignment_id = %L, room_id = %s', aps.v('lda'), aps.v('room_4a'))),
  ('upd_null_room',     'update', 'ldb',    true,  null, null, '1', 'room_id = null'),
  ('upd_stage_a_value', 'update', 'lda',    false, null, null, '2', '$col'),
  ('upd_legacy_value',  'update', 'ldb',    false, null, null, '3', '$col'),
  ('del_right',         'delete', 'ldb',    false, null, null, '1', null),
  ('del_legacy',        'delete', 'ldb',    false, null, null, '3', null)
) c(ckey, op, att, mm, p, r, k, setx);

-- lab_results.source_order_id (parent order) cases.
insert into aps.cases values
  ('ins_src_right',        'lab_results', 'insert', 'ldb', false, false, aps.ins('lab_results', 'ldb', 'p04', 'room_4b', aps.rid('medical_orders', '1'))),
  ('ins_src_other_attempt','lab_results', 'insert', 'ldb', true,  false, aps.ins('lab_results', 'ldb', 'p04', 'room_4b', aps.rid('medical_orders', '2'))),
  ('ins_src_other_patient','lab_results', 'insert', 'ldb', true,  false, aps.ins('lab_results', 'ldb', 'p04', 'room_4b', aps.rid('medical_orders', '3'))),
  ('upd_src_other_attempt','lab_results', 'update', 'ldb', true,  false, format('update public.lab_results set source_order_id = %L where id = %L', aps.rid('medical_orders', '2'), aps.rid('lab_results', '1'))),
  ('upd_src_clear',        'lab_results', 'update', 'ldb', false, false, format('update public.lab_results set source_order_id = null where id = %L', aps.rid('lab_results', '1')));

-- imaging_study_versions (verified through the parent study).
insert into aps.cases values
  ('ver_ins_right',        'imaging_study_versions', 'insert', 'ldb', false, false, format('insert into public.imaging_study_versions (study_id, version, report) values (%L, 99, ''aps v'')', aps.rid('imaging_studies', '1'))),
  ('ver_ins_mismatch_parent','imaging_study_versions', 'insert', 'ldb', true, false, format('insert into public.imaging_study_versions (study_id, version, report) values (%L, 99, ''aps v'')', aps.rid('imaging_studies', '3'))),
  ('ver_upd_value',        'imaging_study_versions', 'update', 'ldb', false, false, format('update public.imaging_study_versions set report = report || '' (aps)'' where id = %L', aps.rid('v', '1'))),
  ('ver_upd_move',         'imaging_study_versions', 'update', 'ldb', true,  false, format('update public.imaging_study_versions set study_id = %L, version = 98 where id = %L', aps.rid('imaging_studies', '2'), aps.rid('v', '1'))),
  ('ver_del',              'imaging_study_versions', 'delete', 'ldb', false, false, format('delete from public.imaging_study_versions where id = %L', aps.rid('v', '1')));

-- Every case again through a SECURITY DEFINER stand-in (RLS bypassed, caller JWT kept).
insert into aps.cases select ckey, tbl, op, att, mismatch, true, format('select aps.definer(%L)', q) from aps.cases where not definer;

-- Expected outcome (allow / deny / noop) per phase.
create or replace function aps.exp(p_phase text, p_actor text, c aps.cases) returns text language sql stable as $$
  select case
    when p_actor = 'anon' then 'deny'
    -- With the REAL unique index lab_results_source_order_test_unique present (lab source-order suite fixture), re-pointing
    -- the k=1 lab to order k=2 duplicates (order 2, 'Synthetic K') and is refused (23505) even for privileged callers.
    when c.ckey like 'upd_src_other_attempt%' and p_actor in ('super', 'service', 'nojwt')
         and to_regclass('public.lab_results_source_order_test_unique') is not null then 'deny'
    when p_actor in ('service', 'nojwt') then 'allow'
    -- versions via RLS: insert needs profiles.is_admin (then the guard refuses school admins); no update/delete policy.
    when c.tbl = 'imaging_study_versions' and not c.definer then
      case when c.op <> 'insert' then 'noop' when p_actor = 'super' then 'allow' else 'deny' end
    when p_actor = 'super' then 'allow'
    when exists (select 1 from aps.attempts x where x.key = c.att and x.owner = p_actor and x.active) then
      case when c.mismatch and p_phase in ('post', 'reapply') then 'deny' else 'allow' end
    else 'deny' end $$;

\set ph :'phase'

insert into aps.matrix (phase, actor, ckey, tbl, op, outcome, exp, got)
select :ph, a.key, c.ckey || case when c.definer then '@definer' else '' end, c.tbl, c.op,
  aps.outcome(g.got), aps.exp(:ph, a.key, c), g.got
from aps.actors a cross join aps.cases c
cross join lateral (select aps.attempt(a.id, c.q) as got) g;

insert into aps.results(phase, name, ok, got)
select :ph, 'role matrix (' || count(*) || ' cases)', count(*) filter (where outcome <> exp) = 0,
  count(*) filter (where outcome <> exp) || ' mismatches: ' || coalesce(string_agg(actor || '/' || ckey || '/' || tbl || '=' || outcome, ' ') filter (where outcome <> exp), '')
from aps.matrix where phase = :ph;

-- Owner + active attempt + mismatch case that reaches the guard (versions via RLS: only INSERT reaches the BEFORE
-- trigger - it runs before the RLS WITH CHECK - while UPDATE/DELETE without a policy match no rows).
create or replace function aps.scope_case(p_actor text, p_ckey text, p_tbl text) returns boolean language sql stable as $$
  select exists (select 1 from aps.cases c join aps.attempts x on x.key = c.att and x.owner = p_actor and x.active
    where c.ckey || case when c.definer then '@definer' else '' end = p_ckey and c.tbl = p_tbl and c.mismatch
      and (c.tbl <> 'imaging_study_versions' or c.definer or c.op = 'insert')) $$;

-- Post: every owner refusal of a mismatch case carries ATTEMPT_ORDER_SCOPE_MISMATCH (42501); before: none does.
insert into aps.results(phase, name, ok, got)
select :ph, 'scope refusals use 42501 ATTEMPT_ORDER_SCOPE_MISMATCH exactly for owner mismatch cases',
  case when :ph in ('post', 'reapply') then bool_and((m.got like 'err:42501:ATTEMPT_ORDER_SCOPE_MISMATCH%') = aps.scope_case(m.actor, m.ckey, m.tbl))
       else bool_and(m.got not like '%ATTEMPT_ORDER_SCOPE_MISMATCH%') end,
  count(*) filter (where m.got like '%ATTEMPT_ORDER_SCOPE_MISMATCH%') || ' scope refusals of '
    || count(*) filter (where aps.scope_case(m.actor, m.ckey, m.tbl)) || ' owner mismatch cases'
from aps.matrix m where m.phase = :ph;

-- Everything else is byte-identical to the pre phase (non-owners, completed attempts, admins, privileged, anon).
insert into aps.results(phase, name, ok, got)
select :ph, 'all non-scope cases unchanged vs pre (same outcome, SQLSTATE + message)', count(*) = 0, count(*) || ' differ'
from aps.matrix p join aps.matrix q on q.phase = :ph and (q.actor, q.ckey, q.tbl) = (p.actor, p.ckey, p.tbl)
where p.phase = 'pre' and not aps.scope_case(p.actor, p.ckey, p.tbl) and q.got is distinct from p.got;

-- Named flows (same expectation before and after).
select aps.expect(:ph, 'learner A deletes own order: lab source_order_id FK set null passes',
  aps.attempt('b9100000-0000-4000-8000-000000000006', format('delete from public.medical_orders where id = %L', aps.rid('medical_orders', '1'))), 'ok:1', 'ok:1');
select aps.expect(:ph, 'learner A places + completes an order on L&D 04 B (right patient/stage), lab result for it',
  aps.attempt('b9100000-0000-4000-8000-000000000006', format($q$with o as (insert into public.medical_orders (patient_id, school_id, room_id, assignment_id, override_scope, order_name, status)
     values (%L, 'a0000000-0000-4000-8000-00000000000a', %s, %L, 'assignment', 'IV NS', 'Active') returning *),
   u as (update public.medical_orders set status = 'Completed' where id = %L returning 1)
   select (select count(*) from o)::text || '/' || (select count(*) from u)$q$, aps.v('p04'), aps.v('room_4b'), aps.v('ldb'), aps.rid('medical_orders', '1'))), 'ok:1/1', 'ok:1/1');
select aps.expect(:ph, 'school admin A deletes learner A L&D 04 A attempt (FK set null on orders; labs CHECK pre-existing)',
  aps.attempt('b9100000-0000-4000-8000-000000000003', format('delete from public.student_room_assignments where id = %L', aps.v('lda'))), 'err:23514:%', 'err:23514:%');
select aps.expect(:ph, 'maintenance re-points a row to another stage (no JWT, unchanged)',
  aps.attempt('nojwt', format('update public.medical_orders set room_id = %s where id = %L', aps.v('room_4a'), aps.rid('medical_orders', '1'))), 'ok:1', 'ok:1');
select aps.expect(:ph, 'Super Admin inserts a sibling-stage row on a learner attempt (decision: unchanged)',
  aps.attempt('b9100000-0000-4000-8000-000000000001', aps.ins('medical_orders', 'ldb', 'p04', 'room_4a')), 'ok:1', 'ok:1');
select aps.expect(:ph, 'school admin A sibling-stage insert keeps ATTEMPT_ORDERS_READ_ONLY (checked first)',
  aps.attempt('b9100000-0000-4000-8000-000000000003', aps.ins('medical_orders', 'ldb', 'p04', 'room_4a')), 'err:42501:ATTEMPT_ORDERS_READ_ONLY%', 'err:42501:ATTEMPT_ORDERS_READ_ONLY%');
select aps.expect(:ph, 'learner A wrong-patient insert on completed L&D 04 C keeps the completed-attempt refusal (checked first)',
  aps.attempt('b9100000-0000-4000-8000-000000000006', aps.ins('medical_orders', 'ldc', 'p_loc', 'room_4c')), 'err:42501:COMPLETED_ASSIGNMENT_READ_ONLY%', 'err:42501:COMPLETED_ASSIGNMENT_READ_ONLY%');
select aps.expect(:ph, 'case-level rows: learner A insert stays refused (item 16)',
  aps.attempt('b9100000-0000-4000-8000-000000000006', format('insert into public.medical_orders (patient_id, room_id, override_scope, order_name) values (%L, %s, ''room'', ''x'')', aps.v('p04'), aps.v('room_4b'))), 'err:42501:%', 'err:42501:%');
