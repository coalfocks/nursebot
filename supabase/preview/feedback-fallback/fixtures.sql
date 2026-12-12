-- ISOLATED PREVIEW ONLY (synthetic data). Fixtures for the "stuck on Generating feedback" fix.
-- Each fixture is a completed case whose feedback is not saved yet; the preview gateway saves the result after a delay
-- (counted from the moment the owner first loads the assignment), with realtime unavailable. The app itself never writes.
-- Re-running this file re-creates and re-arms everything. Needs the p85 synthetic schema/users (see ../README.md).
\set ON_ERROR_STOP on
-- Empty stand-ins so the learner "learning access" gate (no mandatory course) lets the assignment page open.
create table if not exists public.walkthrough_courses (id uuid primary key default gen_random_uuid(), version integer, status text, is_mandatory boolean, audience text, updated_at timestamptz default now());
create table if not exists public.walkthrough_enrollments (user_id uuid, course_id uuid, course_version integer, completed_at timestamptz);

create table if not exists public.preview_feedback_fixtures (
  assignment_id uuid primary key references public.student_room_assignments(id) on delete cascade,
  label text not null,
  delay_sec integer,                 -- null = never saved (control for the bounded polling)
  result_status text not null default 'completed' check (result_status in ('completed', 'failed')),
  armed_at timestamptz,              -- set when the owner first loads the assignment
  save_at timestamptz,
  saved_at timestamptz
);
revoke all on public.preview_feedback_fixtures from anon, authenticated;
alter table public.preview_feedback_fixtures enable row level security;

delete from public.preview_feedback_fixtures;
delete from public.student_room_assignments where id in (
  'f0000000-0000-4000-8000-000000000001','f0000000-0000-4000-8000-000000000002','f0000000-0000-4000-8000-000000000003','f0000000-0000-4000-8000-000000000004','f0000000-0000-4000-8000-000000000005','f0000000-0000-4000-8000-000000000006');

with a1 as (select id, school_id from public.profiles where email = 'p85.learner.a1@example.test'),
     sa as (select id from public.profiles where role = 'super_admin' limit 1)
insert into public.student_room_assignments (id, student_id, room_id, school_id, assigned_by, status, is_sandbox, learner_program, case_started_at, completed_at, feedback_status, updated_at)
select v.id::uuid, a1.id, v.room, a1.school_id, sa.id, 'completed', false, 'medical', now() - interval '30 minutes', now() - interval '5 minutes', v.fs, now()
from a1, sa, (values
  ('f0000000-0000-4000-8000-000000000001', 1001, 'pending'),
  ('f0000000-0000-4000-8000-000000000002', 1002, 'processing'),
  ('f0000000-0000-4000-8000-000000000003', 1003, 'processing'),
  ('f0000000-0000-4000-8000-000000000004', 1001, 'completed'),
  ('f0000000-0000-4000-8000-000000000005', 1002, 'processing'),
  ('f0000000-0000-4000-8000-000000000006', 1003, 'processing')
) as v(id, room, fs);

-- already-saved control: scores present, nothing to wait for
update public.student_room_assignments set communication_score = 4, mdm_score = 3, feedback_generated_at = now() - interval '4 minutes' where id = 'f0000000-0000-4000-8000-000000000004';

insert into public.preview_feedback_fixtures (assignment_id, label, delay_sec, result_status) values
  ('f0000000-0000-4000-8000-000000000001', 'Pending, saved 20s after you open it (like 401)', 20, 'completed'),
  ('f0000000-0000-4000-8000-000000000002', 'Processing, saved 100s after you open it (like ED 24: stale ~2 min)', 100, 'completed'),
  ('f0000000-0000-4000-8000-000000000003', 'Processing, ends failed after 25s (terminal failure)', 25, 'failed'),
  ('f0000000-0000-4000-8000-000000000004', 'Control: feedback already saved (no waiting, no polling)', null, 'completed'),
  ('f0000000-0000-4000-8000-000000000005', 'Control: never saves (polling stays bounded)', null, 'completed'),
  ('f0000000-0000-4000-8000-000000000006', 'Late-event example: saved 20s after you open it; then use the harness buttons to send a late / mismatched / retry realtime event', 20, 'completed');
