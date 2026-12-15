-- ISOLATED p95emr PREVIEW ONLY. Synthetic data. NOT a migration; never run against a shared or production database.
-- QA fixture for the lab SOURCE-ORDER scope (draft migration 20261215070000). Requires lab-source-order-preview-schema.sql
-- and patient-room-scope-preview.sql (learner A attempts on the shared L&D 04 chart: a1 stage A, a2 stage B active).
-- QA-owned ids 95e0b000-0000-4000-8000-0000000000NN:
--   REST matrix orders: 01 chart-wide baseline (assignment/room NULL), 02 case-level L&D 04 B, 03 case-level L&D 04 A,
--     04 order on stage A attempt a1, 05 BMP on stage B attempt a2 with result 21 (Sodium)
--   REST matrix labs: 21 Sodium of 05; 22 legacy-shaped stage B attempt lab with room_id NULL
--   Browser orders on learner A's ACTIVE attempt 16160000-..a1 (A-LOCAL-1): 11 BMP (failed) WITH a complete result
--     set (seeded below), 12 BMP (failed, repeat +6h, no results), 13 CBC with differential (failed, no results)
-- Re-running restores canonical values and removes probe inserts (marker 'als-rest insert') and any labs generated for
-- the browser orders. Runs as a no-JWT maintenance session. No policy/trigger changes.
\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '', false);
delete from public.lab_results where test_name = 'als-rest insert'
  or (source_order_id in ('95e0b000-0000-4000-8000-000000000012', '95e0b000-0000-4000-8000-000000000013'))
  or (source_order_id = '95e0af00-0000-4000-8000-000000000011' and test_name = 'Sodium'); -- REST repeat-panel probe
begin;
insert into public.medical_orders (id, patient_id, school_id, room_id, assignment_id, override_scope, category, order_name, status, priority, ordered_by, order_time, lab_generation_status, lab_generation_error)
select v.id::uuid, r.patient_id, 'a0000000-0000-4000-8000-00000000000a', case when v.scope = 'baseline' then null else r.id end, v.att::uuid, v.scope, 'Lab', v.name, 'Active', 'STAT', v.by,
  now() - (v.hrs || ' hours')::interval, v.gen, case when v.gen = 'failed' then 'QA: synthetic failed generation' end
from (values
  ('95e0b000-0000-4000-8000-000000000001', 'L&D 04 B', null, 'baseline', 'QA baseline CBC (chart-wide)', 'Instructor', 30, 'completed'),
  ('95e0b000-0000-4000-8000-000000000002', 'L&D 04 B', null, 'room', 'QA case CBC L&D 04 B', 'Instructor', 30, 'completed'),
  ('95e0b000-0000-4000-8000-000000000003', 'L&D 04 A', null, 'room', 'QA case CBC L&D 04 A', 'Instructor', 30, 'completed'),
  ('95e0b000-0000-4000-8000-000000000004', 'L&D 04 A', '95e0af00-0000-4000-8000-0000000000a1', 'assignment', 'QA stage A CBC', 'Student', 20, 'completed'),
  ('95e0b000-0000-4000-8000-000000000005', 'L&D 04 B', '95e0af00-0000-4000-8000-0000000000a2', 'assignment', 'QA stage B BMP', 'Student', 20, 'completed'),
  ('95e0b000-0000-4000-8000-000000000011', 'A-LOCAL-1', '16160000-0000-4000-8000-0000000000a1', 'assignment', 'BMP', 'Student', 12, 'failed'),
  ('95e0b000-0000-4000-8000-000000000012', 'A-LOCAL-1', '16160000-0000-4000-8000-0000000000a1', 'assignment', 'BMP', 'Student', 6, 'failed'),
  ('95e0b000-0000-4000-8000-000000000013', 'A-LOCAL-1', '16160000-0000-4000-8000-0000000000a1', 'assignment', 'CBC with differential', 'Student', 5, 'failed')
) v(id, room, att, scope, name, by, hrs, gen)
join public.rooms r on r.room_number = v.room
on conflict (id) do update set patient_id = excluded.patient_id, room_id = excluded.room_id, assignment_id = excluded.assignment_id,
  override_scope = excluded.override_scope, order_name = excluded.order_name, status = excluded.status, order_time = excluded.order_time,
  lab_generation_status = excluded.lab_generation_status, lab_generation_error = excluded.lab_generation_error, deleted_at = null;
insert into public.lab_results (id, patient_id, school_id, room_id, assignment_id, override_scope, test_name, value, unit, status, source_order_id)
select v.id::uuid, o.patient_id, o.school_id, case when v.null_room then null else o.room_id end, o.assignment_id, 'assignment', v.test, v.val, v.unit, 'Normal', case when v.src then o.id end
from (values
  ('95e0b000-0000-4000-8000-000000000021', '95e0b000-0000-4000-8000-000000000005', 'Sodium', '139', 'mmol/L', true, false),
  ('95e0b000-0000-4000-8000-000000000022', '95e0b000-0000-4000-8000-000000000005', 'QA legacy K (room NULL)', '3.9', 'mmol/L', false, true),
  ('95e0b000-0000-4000-8000-000000000031', '95e0b000-0000-4000-8000-000000000011', 'Sodium', '138', 'mmol/L', true, false),
  ('95e0b000-0000-4000-8000-000000000032', '95e0b000-0000-4000-8000-000000000011', 'Potassium', '4.0', 'mmol/L', true, false),
  ('95e0b000-0000-4000-8000-000000000033', '95e0b000-0000-4000-8000-000000000011', 'Chloride', '101', 'mmol/L', true, false),
  ('95e0b000-0000-4000-8000-000000000034', '95e0b000-0000-4000-8000-000000000011', 'CO2 (Bicarbonate)', '24', 'mmol/L', true, false),
  ('95e0b000-0000-4000-8000-000000000035', '95e0b000-0000-4000-8000-000000000011', 'BUN', '14', 'mg/dL', true, false),
  ('95e0b000-0000-4000-8000-000000000036', '95e0b000-0000-4000-8000-000000000011', 'Creatinine', '0.9', 'mg/dL', true, false),
  ('95e0b000-0000-4000-8000-000000000037', '95e0b000-0000-4000-8000-000000000011', 'Glucose', '96', 'mg/dL', true, false),
  ('95e0b000-0000-4000-8000-000000000038', '95e0b000-0000-4000-8000-000000000011', 'Calcium', '9.4', 'mg/dL', true, false)
) v(id, oid, test, val, unit, src, null_room)
join public.medical_orders o on o.id = v.oid::uuid
on conflict (id) do update set patient_id = excluded.patient_id, room_id = excluded.room_id, assignment_id = excluded.assignment_id,
  test_name = excluded.test_name, value = excluded.value, status = excluded.status, source_order_id = excluded.source_order_id, deleted_at = null;
commit;
