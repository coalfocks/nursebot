-- ISOLATED p95emr PREVIEW ONLY: remove QA-owned order rows (seeded 95e0de00-* and Place IV orders created by qa-orders.mjs
-- --writes), then re-run orders-preview.sql to restore the seeded stale/failed lab states. Pre-existing rows are not touched.
-- (The preview lab_results fixture has no source_order_id column, so generated labs can never be saved there.)
delete from public.medical_orders where id::text like '95e0de00-%' or (order_name = 'Place IV' and id::text not like '16160000-%');
