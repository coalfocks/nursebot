-- ISOLATED p95emr PREVIEW ONLY: remove QA-owned order rows (seeded 95e0de00-* and Place IV orders created by qa-orders.mjs
-- --writes), then re-run orders-preview.sql to restore the seeded stale/failed lab states. Pre-existing rows are not touched.
-- Since lab-source-order-preview-schema.sql (schema parity: real source_order_id etc.) generated labs CAN be saved in
-- the preview, so labs generated for these QA orders are removed first (else the FK would just null their source).
delete from public.lab_results where source_order_id in (select id from public.medical_orders where id::text like '95e0de00-%' or (order_name = 'Place IV' and id::text not like '16160000-%'));
delete from public.medical_orders where id::text like '95e0de00-%' or (order_name = 'Place IV' and id::text not like '16160000-%');
