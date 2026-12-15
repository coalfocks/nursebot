-- Synthetic seed for the PR 95 lab SOURCE-ORDER scope suite (scratch Postgres ONLY; no real people).
-- Loaded after fixtures/attempt-orders-scope-seed.sql + 20261215060000 and BEFORE 20261215070000, as a session
-- without an end-user JWT (maintenance), like the earlier seeds. Reuses aps.k ids (shared L&D 04 A/B/C chart p04,
-- learner A attempts lda/ldb active + ldc completed, test user tu_act, learner B lb_act).
-- Schema parity with the REAL migrations (the scratch lab_results stand-in is older than they are):
--   20251119220436: status text, deleted_at timestamptz
--   20261103161841: source_order_id uuid references medical_orders on delete set null (added by the aps seed) and
--                   unique index lab_results_source_order_test_unique (source_order_id, test_name)
--                   where source_order_id is not null and deleted_at is null
-- Rows 21210000-0000-4000-8000-0000000000NN:
--   orders  o1 chart-wide baseline (assignment NULL, room NULL)      o2 case-level L&D 04 B (same stage as ldb)
--           o3 case-level L&D 04 A (SIBLING stage for ldb)          o4/o5 BMP on ldb (repeat panels, +6h)
--           o6 case-level L&D 04 C (sibling of ldc/completed)       o8 learner B order (test user: placed in-suite)
--           o9 order on lda (other attempt, same chart)
--   labs    l1 Sodium result of o4 (already generated)           l2 legacy ldb row with room_id NULL (pre-guard)
--           l3 legacy ldb row whose source is the sibling case order o3 (pre-existing, must stay untouched)
\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '', false);

alter table public.lab_results add column if not exists status text;
alter table public.lab_results add column if not exists deleted_at timestamptz;
alter table public.lab_results add column if not exists source_order_id uuid references public.medical_orders (id) on delete set null;
create unique index if not exists lab_results_source_order_test_unique
  on public.lab_results (source_order_id, test_name)
  where source_order_id is not null and deleted_at is null;

create or replace function pg_temp.k(p text) returns text language sql stable as $$ select val from aps.k where key = p $$;

insert into public.medical_orders (id, patient_id, school_id, room_id, assignment_id, override_scope, order_name)
select v.id::uuid, pg_temp.k(v.p)::uuid, 'a0000000-0000-4000-8000-00000000000a', pg_temp.k(v.r)::bigint, pg_temp.k(v.a)::uuid, v.sc, v.n
from (values
  ('21210000-0000-4000-8000-000000000001', 'p04',   'none',     'none',   'baseline',   'Baseline CBC (chart-wide)'),
  ('21210000-0000-4000-8000-000000000002', 'p04',   'room_4b',  'none',   'room',       'Case CBC L&D 04 B'),
  ('21210000-0000-4000-8000-000000000003', 'p04',   'room_4a',  'none',   'room',       'Case CBC L&D 04 A'),
  ('21210000-0000-4000-8000-000000000004', 'p04',   'room_4b',  'ldb',    'assignment', 'BMP'),
  ('21210000-0000-4000-8000-000000000005', 'p04',   'room_4b',  'ldb',    'assignment', 'BMP'),
  ('21210000-0000-4000-8000-000000000006', 'p04',   'room_4c',  'none',   'room',       'Case CBC L&D 04 C'),
  ('21210000-0000-4000-8000-000000000008', 'p_204', 'room_204', 'lb_act', 'assignment', 'CBC'),
  ('21210000-0000-4000-8000-000000000009', 'p04',   'room_4a',  'lda',    'assignment', 'CBC')) v(id, p, r, a, sc, n)
on conflict (id) do nothing;

insert into public.lab_results (id, patient_id, school_id, room_id, assignment_id, override_scope, test_name, value, unit, status, source_order_id)
values
  ('21210000-0000-4000-8000-000000000021', pg_temp.k('p04')::uuid, 'a0000000-0000-4000-8000-00000000000a', pg_temp.k('room_4b')::bigint, pg_temp.k('ldb')::uuid, 'assignment', 'Sodium', '139', 'mmol/L', 'Normal', '21210000-0000-4000-8000-000000000004'),
  ('21210000-0000-4000-8000-000000000022', pg_temp.k('p04')::uuid, 'a0000000-0000-4000-8000-00000000000a', null, pg_temp.k('ldb')::uuid, 'assignment', 'Legacy K', '3.9', 'mmol/L', 'Normal', null),
  ('21210000-0000-4000-8000-000000000023', pg_temp.k('p04')::uuid, 'a0000000-0000-4000-8000-00000000000a', pg_temp.k('room_4b')::bigint, pg_temp.k('ldb')::uuid, 'assignment', 'Legacy Hgb', '11.9', 'g/dL', 'Normal', '21210000-0000-4000-8000-000000000003')
on conflict (id) do nothing;
