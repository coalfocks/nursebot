-- PR 95 lab SOURCE-ORDER scope suite. DISPOSABLE scratch Postgres ONLY (run-attempt-lab-source-order-scope.sh).
-- Baseline already has 20261215050000 + 20261215060000 + fixtures/attempt-lab-source-order-seed.sql.
-- psql -v phase=pre      : on 20261215060000 (documents the gap: a sibling-stage case-level order is accepted as the
--                          source order of a learner lab row)
-- psql -v phase=post     : after 20261215070000
-- psql -v phase=rollback : after the 20261215070000 rollback file (must behave like pre)
-- psql -v phase=reapply  : after re-applying 20261215070000 (must behave like post)
-- Reuses aps.attempt/aps.claims/aps.definer/aps.outcome/aps.digest/aps.actors/aps.attempts from the patient/room
-- suite (loaded first by the runner). Every write runs as a synthetic JWT caller and is ROLLED BACK.
\set ON_ERROR_STOP on
\set QUIET on

create schema if not exists als;
create table if not exists als.results (n serial, phase text, name text, ok boolean, got text);
create table if not exists als.matrix (phase text, actor text, ckey text, outcome text, exp text, got text);

create or replace function als.id(p text) returns text language sql immutable as $$
  select '21210000-0000-4000-8000-0000000000' || p $$;
create or replace function als.ins(p_att text, p_patient text, p_room text, p_src text, p_tests text[]) returns text language sql stable as $$
  select format('insert into public.lab_results (patient_id, school_id, room_id, assignment_id, override_scope, test_name, value, status, source_order_id) select %L, %L, %s, %L, ''assignment'', t, ''1'', ''Normal'', %L from unnest(%L::text[]) t',
    aps.v(p_patient), 'a0000000-0000-4000-8000-00000000000a', coalesce(aps.v(p_room), 'null'), aps.v(p_att), case when p_src is null then null else als.id(p_src) end, p_tests) $$;

-- Test user flow: place an own attempt order, then a lab result whose source is that order (two statements, caller's
-- role and JWT; used instead of a seeded test-user order so the earlier suite's sandbox-reset counts stay as they were).
create or replace function als.place_and_result(p_att uuid, p_patient uuid, p_room bigint) returns text language plpgsql as $$
declare o uuid;
begin
  insert into public.medical_orders (patient_id, school_id, room_id, assignment_id, override_scope, order_name)
  values (p_patient, 'a0000000-0000-4000-8000-00000000000a', p_room, p_att, 'assignment', 'als CBC') returning id into o;
  insert into public.lab_results (patient_id, school_id, room_id, assignment_id, override_scope, test_name, value, status, source_order_id)
  values (p_patient, 'a0000000-0000-4000-8000-00000000000a', p_room, p_att, 'assignment', 'WBC', '7', 'Normal', o);
  return '1';
end $$;
grant usage on schema als to authenticated, service_role, anon;
grant execute on function als.place_and_result(uuid, uuid, bigint) to authenticated, service_role, anon;

-- Cases: key, attempt, owner outcome pre (060000) / post (070000), privileged outcome (super/service/no-JWT), sql.
create table if not exists als.cases (ckey text primary key, att text, own_pre text, own_post text, priv text, q text);
truncate als.cases;
insert into als.cases values
  -- INSERTs on learner A's L&D 04 B attempt (row itself = right chart + stage)
  ('ins_src_own_attempt_order', 'ldb', 'allow', 'allow', 'allow', als.ins('ldb', 'p04', 'room_4b', '05', array['Sodium', 'Potassium'])),
  ('ins_src_sibling_case',      'ldb', 'allow', 'deny',  'allow', als.ins('ldb', 'p04', 'room_4b', '03', array['WBC'])),
  ('ins_src_same_stage_case',   'ldb', 'allow', 'allow', 'allow', als.ins('ldb', 'p04', 'room_4b', '02', array['WBC'])),
  ('ins_src_chart_baseline',    'ldb', 'allow', 'allow', 'allow', als.ins('ldb', 'p04', 'room_4b', '01', array['WBC'])),
  ('ins_src_null',              'ldb', 'allow', 'allow', 'allow', als.ins('ldb', 'p04', 'room_4b', null, array['Manual K'])),
  ('ins_src_other_attempt',     'ldb', 'deny',  'deny',  'allow', als.ins('ldb', 'p04', 'room_4b', '09', array['WBC'])),
  ('ins_src_other_stage_c_case','ldb', 'allow', 'deny',  'allow', als.ins('ldb', 'p04', 'room_4b', '06', array['WBC'])),
  -- same order + same test again (a duplicate panel): the REAL unique index refuses it for everyone (23505)
  ('ins_dup_same_order_test',   'ldb', 'deny',  'deny',  'deny',  als.ins('ldb', 'p04', 'room_4b', '04', array['Sodium'])),
  -- repeat panel: same test on a DIFFERENT order of the same attempt stays a separate result
  ('ins_repeat_panel_other_order','ldb','allow', 'allow', 'allow', als.ins('ldb', 'p04', 'room_4b', '05', array['Sodium'])),
  -- learner A on stage A: the stage B case-level order is the sibling there
  ('ins_lda_src_stage_b_case',  'lda', 'allow', 'deny',  'allow', als.ins('lda', 'p04', 'room_4a', '02', array['WBC'])),
  ('ins_lda_src_stage_a_case',  'lda', 'allow', 'allow', 'allow', als.ins('lda', 'p04', 'room_4a', '03', array['WBC'])),
  -- completed attempt (stage C) with its own-stage case order: still refused as completed
  ('ins_ldc_src_stage_c_case',  'ldc', 'deny',  'deny',  'allow', als.ins('ldc', 'p04', 'room_4c', '06', array['WBC'])),
  ('ins_tu_src_own',            'tu_act', 'allow', 'allow', 'allow', format('select als.place_and_result(%L, %L, %s)', aps.v('tu_act'), aps.v('p_loc'), aps.v('room_loc'))),
  ('ins_tu_src_null',           'tu_act', 'allow', 'allow', 'allow', als.ins('tu_act', 'p_loc', 'room_loc', null, array['WBC'])),
  ('ins_lb_src_own',            'lb_act', 'allow', 'allow', 'allow', als.ins('lb_act', 'p_204', 'room_204', '08', array['WBC'])),
  -- UPDATEs (legacy rows are not re-judged unless source_order_id itself changes)
  ('upd_legacy_null_room_status','ldb', 'allow', 'allow', 'allow', format('update public.lab_results set status = ''Abnormal'' where id = %L', als.id('22'))),
  ('upd_legacy_sibling_src_status','ldb','allow','allow', 'allow', format('update public.lab_results set status = ''Abnormal'' where id = %L', als.id('23'))),
  ('upd_legacy_sibling_src_clear','ldb', 'allow', 'allow', 'allow', format('update public.lab_results set source_order_id = null where id = %L', als.id('23'))),
  ('upd_set_src_sibling_case',  'ldb', 'allow', 'deny',  'allow', format('update public.lab_results set source_order_id = %L where id = %L', als.id('03'), als.id('21'))),
  ('upd_set_src_same_stage_case','ldb','allow', 'allow', 'allow', format('update public.lab_results set source_order_id = %L where id = %L', als.id('02'), als.id('21'))),
  ('upd_value_keep_src',        'ldb', 'allow', 'allow', 'allow', format('update public.lab_results set value = ''140'' where id = %L', als.id('21'))),
  ('del_own_result',            'ldb', 'allow', 'allow', 'allow', format('delete from public.lab_results where id = %L', als.id('21')));
insert into als.cases select ckey || '@definer', att, own_pre, own_post, priv, format('select aps.definer(%L)', q) from als.cases where ckey not like '%@definer';

create or replace function als.exp(p_phase text, p_actor text, c als.cases) returns text language sql stable as $$
  select case
    when p_actor = 'anon' then 'deny'
    when p_actor in ('service', 'nojwt', 'super') then c.priv
    when exists (select 1 from aps.attempts x where x.key = c.att and x.owner = p_actor and x.active) then
      case when p_phase in ('post', 'reapply', 'failfirst') then c.own_post else c.own_pre end
    else 'deny' end $$;

\set ph :'phase'
insert into als.matrix (phase, actor, ckey, outcome, exp, got)
select :ph, a.key, c.ckey, aps.outcome(g.got), als.exp(:ph, a.key, c), g.got
from aps.actors a cross join als.cases c cross join lateral (select aps.attempt(a.id, c.q) as got) g;

insert into als.results(phase, name, ok, got)
select :ph, 'lab_results source-order role matrix (' || count(*) || ' cases)', count(*) filter (where outcome <> exp) = 0,
  count(*) filter (where outcome <> exp) || ' mismatches: ' || coalesce(string_agg(actor || '/' || ckey || '=' || outcome || ' ' || left(got, 60), ' ') filter (where outcome <> exp), '')
from als.matrix where phase = :ph;

-- Refusal codes: the new refusals are 42501 ATTEMPT_ORDER_SCOPE_MISMATCH; the duplicate panel is 23505 on the real
-- unique index for everyone who reaches the insert; non-owners keep ATTEMPT_ORDERS_READ_ONLY; completed keeps its own.
insert into als.results(phase, name, ok, got)
select :ph, 'owner gap refusals use 42501 ATTEMPT_ORDER_SCOPE_MISMATCH (post) / none (pre)',
  bool_and(case when c.own_pre = 'allow' and c.own_post = 'deny' and :ph in ('post', 'reapply', 'failfirst')
                then m.got like 'err:42501:ATTEMPT_ORDER_SCOPE_MISMATCH%' else true end)
  and (:ph in ('post', 'reapply', 'failfirst') or bool_and(m.got not like '%ATTEMPT_ORDER_SCOPE_MISMATCH%' or c.own_pre = 'deny')),
  count(*) filter (where m.got like 'err:42501:ATTEMPT_ORDER_SCOPE_MISMATCH%') || ' scope refusals'
from als.matrix m join als.cases c using (ckey)
where m.phase = :ph and m.actor = 'lrn_a';
insert into als.results(phase, name, ok, got)
select :ph, 'duplicate panel (same order + test) refused with 23505 by lab_results_source_order_test_unique',
  bool_and(m.got like 'err:23505:%' or m.actor not in ('lrn_a', 'super', 'service', 'nojwt')), string_agg(m.actor || '=' || left(m.got, 40), ' ')
from als.matrix m where m.phase = :ph and m.ckey like 'ins_dup_same_order_test%';
insert into als.results(phase, name, ok, got)
select :ph, 'admins / educator keep their earlier 42501 refusal (READ_ONLY / COMPLETED), never SCOPE_MISMATCH, on lab inserts',
  bool_and(m.got ~ '^err:42501:(ATTEMPT_ORDERS_READ_ONLY|COMPLETED_ASSIGNMENT_READ_ONLY)'), count(*) || ' cases'
from als.matrix m join als.cases c using (ckey)
where m.phase = :ph and m.actor in ('adm_a', 'adm_b', 'edu')
  and m.ckey not like 'upd_%' and m.ckey not like 'del_%';

-- Every case/actor outside the owner gap cases is byte-identical to the pre phase (same outcome + SQLSTATE + message).
insert into als.results(phase, name, ok, got)
select :ph, 'all cases outside the owner sibling-stage gap unchanged vs pre', count(*) = 0, count(*) || ' differ: ' || coalesce(string_agg(q.actor || '/' || q.ckey, ' '), '')
from als.matrix p join als.matrix q on q.phase = :ph and (q.actor, q.ckey) = (p.actor, p.ckey)
join als.cases c on c.ckey = p.ckey
where p.phase = 'pre' and not (c.own_pre = 'allow' and c.own_post = 'deny' and exists (select 1 from aps.attempts x where x.key = c.att and x.owner = p.actor and x.active))
  and q.got is distinct from p.got;

-- Prior care stays visible: what each signed-in actor can SELECT from lab_results is unchanged (count + hash).
create table if not exists als.visible (phase text, actor text, h text);
insert into als.visible
select :ph, a.key, aps.attempt(a.id, 'select count(*)::text || ''/'' || md5(coalesce(string_agg(id::text, '','' order by id), '''')) from public.lab_results')
from aps.actors a;
insert into als.results(phase, name, ok, got)
select :ph, 'lab_results SELECT visibility per actor unchanged vs pre (history incl. legacy/sibling-source rows)',
  count(*) = 0, count(*) || ' actors differ'
from als.visible p join als.visible q on q.phase = :ph and q.actor = p.actor
where p.phase = 'pre' and q.h is distinct from p.h;
insert into als.results(phase, name, ok, got)
select :ph, 'learner A still reads the legacy sibling-source + NULL-room rows',
  aps.attempt('b9100000-0000-4000-8000-000000000006', format('select count(*)::text from public.lab_results where id in (%L, %L)', als.id('22'), als.id('23'))) = 'ok:2',
  aps.attempt('b9100000-0000-4000-8000-000000000006', format('select count(*)::text from public.lab_results where id in (%L, %L)', als.id('22'), als.id('23')));
