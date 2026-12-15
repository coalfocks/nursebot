-- ISOLATED p91adm PREVIEW ONLY. New synthetic rows only (existing preview rows are not modified).
\set ON_ERROR_STOP on
alter table public.student_room_assignments
  add column if not exists created_at timestamptz default now(),
  add column if not exists completed_at timestamptz,
  add column if not exists feedback_status text,
  add column if not exists scenario_baseline jsonb;
alter table public.student_room_assignments alter column school_id set default 'a0000000-0000-4000-8000-00000000000c';
insert into public.profiles (id, email, full_name, role, school_id, study_year) values
  ('b9100000-0000-4000-8000-000000000007', 'p91adm.student.b@example.test', 'Student B (synthetic)', 'student', 'a0000000-0000-4000-8000-00000000000b', 1)
on conflict (id) do nothing;
insert into public.rooms (room_number, school_id, available_school_ids, is_active)
select 'QA-OWN-A', 'a0000000-0000-4000-8000-00000000000a', null, true
where not exists (select 1 from public.rooms where room_number = 'QA-OWN-A');
grant select, insert, update, delete on public.student_room_assignments to authenticated;
notify pgrst, 'reload schema';
