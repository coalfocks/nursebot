-- ISOLATED p95emr PREVIEW ONLY. Removes every QA row of lab-source-order-preview.sql (ids 95e0b000-*), labs generated
-- for those orders and probe inserts. Leaves the schema-parity columns/index in place (they are NULL on other rows).
\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '', false);
begin;
delete from public.lab_results where test_name = 'als-rest insert' or left(id::text, 8) = '95e0b000'
  or source_order_id in (select id from public.medical_orders where left(id::text, 8) = '95e0b000');
delete from public.medical_orders where left(id::text, 8) = '95e0b000';
commit;
