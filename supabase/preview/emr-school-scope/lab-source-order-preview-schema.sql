-- ISOLATED p95emr PREVIEW ONLY. NOT a migration; never run against a shared or production database.
-- Schema PARITY fixture for the lab source-order work (draft migration 20261215070000): the preview lab_results
-- stand-in predates the real migrations, so generated labs could never be saved here. Adds the REAL columns the app
-- writes, as nullable columns WITHOUT defaults so every existing row just reads NULL (no data rewrite/backfill):
--   20251119220436_create_emr_tables: reference_range, status, collection_time, result_time, ordered_by, deleted_at
--   20261002213043_add_typed_lab_results: value_type, text_value, narrative, interpretation, abnormal_flag, specimen,
--     lifecycle_status (real: value_type/lifecycle_status NOT NULL with defaults; here nullable, no default)
--   20261103161841_lab_generation_state: source_order_id uuid references medical_orders(id) on delete set null, and
--     unique index lab_results_source_order_test_unique (source_order_id, test_name)
--     where source_order_id is not null and deleted_at is null (exactly as the real migration)
-- Not mirrored: the real numeric type of value (preview keeps text), baseline set columns, record_version.
-- Idempotent. Reloads the PostgREST schema cache.
\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '', false);
alter table public.lab_results
  add column if not exists reference_range text,
  add column if not exists status text,
  add column if not exists collection_time timestamptz,
  add column if not exists result_time timestamptz,
  add column if not exists ordered_by text,
  add column if not exists deleted_at timestamptz,
  add column if not exists value_type text,
  add column if not exists text_value text,
  add column if not exists narrative text,
  add column if not exists interpretation text,
  add column if not exists abnormal_flag boolean,
  add column if not exists specimen text,
  add column if not exists lifecycle_status text,
  add column if not exists source_order_id uuid references public.medical_orders (id) on delete set null;
create unique index if not exists lab_results_source_order_test_unique
  on public.lab_results (source_order_id, test_name)
  where source_order_id is not null and deleted_at is null;
notify pgrst, 'reload schema';
