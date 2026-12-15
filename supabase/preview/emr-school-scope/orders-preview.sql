-- ISOLATED p95emr PREVIEW ONLY. Synthetic data. NOT a migration; never run against a shared or production database.
-- The preview's medical_orders fixture table only had the columns the RLS suites need, so the Orders tab listed nothing.
-- Add the app's order columns (as created by the repo migrations; additive, nullable/defaulted) and seed synthetic
-- orders so Orders-tab QA can reproduce "viewing a stale lab starts an update". No policy/trigger changes.
alter table public.medical_orders
  add column if not exists category text not null default 'General',
  add column if not exists priority text not null default 'Routine',
  add column if not exists frequency text,
  add column if not exists route text,
  add column if not exists dose text,
  add column if not exists ordered_by text,
  add column if not exists order_time timestamptz not null default now(),
  add column if not exists scheduled_time timestamptz,
  add column if not exists instructions text,
  add column if not exists record_version integer not null default 1,
  add column if not exists lab_generation_status text,
  add column if not exists lab_generation_error text,
  add column if not exists lab_generation_attempted_at timestamptz,
  add column if not exists deleted_at timestamptz;

-- ids 95e0de00-... = QA-owned synthetic rows (T-201 = room 53 / patient 200bc59a, T-205 = room 3 / patient 9d746b37,
-- learner A completed attempt 95e...a1 on room 53, learner A active attempt 16160000...a1 on room 212).
insert into public.medical_orders (id, patient_id, school_id, room_id, assignment_id, override_scope, category, order_name, status, priority, ordered_by, order_time, lab_generation_status, lab_generation_attempted_at)
values
  ('95e0de00-0000-4000-8000-000000000001', (select patient_id from public.rooms where room_number = '201'), null, 53, null, 'room', 'Lab', 'CBC with differential', 'Active', 'STAT', 'Synthetic Attending', now() - interval '2 hours', 'generating', now() - interval '1 hour'),
  ('95e0de00-0000-4000-8000-000000000002', (select patient_id from public.rooms where room_number = '201'), null, 53, null, 'room', 'Nursing', 'Synthetic case order T-201', 'Active', 'Routine', 'Synthetic Attending', now() - interval '2 hours', null, null),
  ('95e0de00-0000-4000-8000-000000000003', (select patient_id from public.rooms where room_number = '201'), null, 53, '95e00000-0000-4000-8000-0000000000a1', 'assignment', 'Lab', 'Basic Metabolic Panel', 'Active', 'STAT', 'Student', now() - interval '90 minutes', 'generating', now() - interval '1 hour'),
  ('95e0de00-0000-4000-8000-000000000004', (select patient_id from public.rooms where room_number = '201'), null, 53, '95e00000-0000-4000-8000-0000000000a1', 'assignment', 'Lab', 'CBC with differential', 'Active', 'STAT', 'Student', now() - interval '80 minutes', 'failed', now() - interval '1 hour'),
  ('95e0de00-0000-4000-8000-000000000005', (select patient_id from public.rooms where room_number = '201'), null, 53, '95e00000-0000-4000-8000-0000000000a1', 'assignment', 'Nursing', 'Synthetic learner order (completed attempt)', 'Active', 'Routine', 'Student', now() - interval '70 minutes', null, null),
  ('95e0de00-0000-4000-8000-000000000006', (select patient_id from public.rooms where room_number = '205'), null, 3, null, 'room', 'Lab', 'CBC with differential', 'Active', 'STAT', 'Synthetic Attending', now() - interval '2 hours', 'generating', now() - interval '1 hour'),
  ('95e0de00-0000-4000-8000-000000000007', (select patient_id from public.rooms where room_number = '205'), null, 3, null, 'room', 'Nursing', 'Synthetic case order T-205', 'Active', 'Routine', 'Synthetic Attending', now() - interval '2 hours', null, null),
  ('95e0de00-0000-4000-8000-000000000008', (select patient_id from public.rooms where room_number = 'A-LOCAL-1' and id = 212), null, 212, '16160000-0000-4000-8000-0000000000a1', 'assignment', 'Nursing', 'Synthetic learner order (active attempt)', 'Active', 'Routine', 'Student', now() - interval '30 minutes', null, null)
on conflict (id) do nothing;

-- The Orders tab reads the room's prompt context before stale-lab recovery runs; the fixture rooms table lacked these
-- columns (read failed, so recovery never started in the preview). Additive, nullable, preview only.
alter table public.rooms
  add column if not exists nurse_context text,
  add column if not exists emr_context jsonb,
  add column if not exists case_goals text,
  add column if not exists progress_note text,
  add column if not exists completion_hint text;
notify pgrst, 'reload schema';
