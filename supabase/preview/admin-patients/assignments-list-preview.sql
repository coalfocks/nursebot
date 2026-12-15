-- ISOLATED p91adm PREVIEW ONLY. Synthetic data only; never run against a shared database.
-- Fills the preview-fixture gaps on the NON-EMPTY Case Assignments path (and the admin Dashboard it lands on):
-- 1. public.chat_messages (EMPTY), read for per-assignment chat evidence once the list is non-empty. Mirrors:
--    20250205000001_add_chat_messages.sql (table, enum, check, indexes), 20250206000000_multi_school_support.sql
--    (school_id + index, current SELECT/INSERT policies), 20251202000001_add_test_user_role.sql (test-user DELETE policy).
-- 2. student_room_assignments columns the fixture lacked (selected explicitly by the admin Dashboard and present in the
--    Assignment list's `*` rows), each with its FIRST effective repo definition (later ADD COLUMN IF NOT EXISTS are no-ops).
-- Idempotent and additive: safe on a running preview DB; never inserts, updates or deletes assignment rows.
\set ON_ERROR_STOP on
do $$ begin
  if not exists (select 1 from pg_type where typname = 'message_role' and typnamespace = 'public'::regnamespace) then
    create type public.message_role as enum ('student', 'assistant');
  end if;
end $$;
create table if not exists public.chat_messages (
  id uuid default gen_random_uuid() primary key,
  assignment_id uuid not null references public.student_room_assignments(id) on delete cascade,
  role public.message_role not null,
  content text not null,
  created_at timestamptz default timezone('utc'::text, now()) not null,
  tokens_used integer,
  triggered_completion boolean default false,
  school_id uuid not null references public.schools(id) on delete cascade,
  constraint valid_content check (length(trim(content)) > 0)
);
create index if not exists chat_messages_assignment_id_idx on public.chat_messages(assignment_id);
create index if not exists chat_messages_created_at_idx on public.chat_messages(created_at);
create index if not exists idx_chat_messages_school_id on public.chat_messages(school_id);
grant select, insert, delete on public.chat_messages to authenticated, service_role;
alter table public.chat_messages enable row level security;

drop policy if exists "Students read own chat messages" on public.chat_messages;
create policy "Students read own chat messages" on public.chat_messages for select
  using (exists (select 1 from public.student_room_assignments sra where sra.id = chat_messages.assignment_id and sra.student_id = auth.uid()));
drop policy if exists "Students write own chat messages" on public.chat_messages;
create policy "Students write own chat messages" on public.chat_messages for insert
  with check (role = 'student' and exists (select 1 from public.student_room_assignments sra
    where sra.id = chat_messages.assignment_id and sra.student_id = auth.uid()));
drop policy if exists "School admins read school chat messages" on public.chat_messages;
create policy "School admins read school chat messages" on public.chat_messages for select
  using (auth.role() = 'service_role' or exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role in ('school_admin', 'super_admin') and (p.role = 'super_admin' or p.school_id = chat_messages.school_id)));
drop policy if exists "Service role writes chat messages" on public.chat_messages;
create policy "Service role writes chat messages" on public.chat_messages for insert
  with check (auth.role() = 'service_role');
drop policy if exists "Test users delete own chat messages" on public.chat_messages;
create policy "Test users delete own chat messages" on public.chat_messages for delete
  using (exists (select 1 from public.student_room_assignments sra join public.profiles p on p.id = auth.uid()
    where sra.id = chat_messages.assignment_id and sra.student_id = auth.uid() and p.role = 'test_user'
      and (p.school_id = chat_messages.school_id or chat_messages.school_id is null)));

alter table public.student_room_assignments
  add column if not exists diagnosis text,                                   -- 20250204050056
  add column if not exists treatment_plan text[],                            -- 20250204050056
  add column if not exists feedback text,                                    -- 20250204050056
  add column if not exists grade numeric check (grade >= 0 and grade <= 100),-- 20250204050056
  add column if not exists completion_token_matched boolean default false,   -- 20250205000000
  add column if not exists nurse_feedback jsonb,                             -- 20250205000002
  add column if not exists feedback_error text,                              -- 20250205000002
  add column if not exists feedback_generated_at timestamptz,                -- 20250205000002
  add column if not exists notification_sent boolean,                        -- 20250205000006
  add column if not exists notification_sent_at timestamptz,                 -- 20250205000006
  add column if not exists student_progress_note text,                       -- 20260211000000
  add column if not exists communication_score numeric(3,1),                 -- 20260228000000
  add column if not exists mdm_score numeric(3,1),                           -- 20260228000000
  add column if not exists communication_breakdown jsonb default '{
    "information_sharing": {"score": 0, "feedback": ""},
    "responsive_communication": {"score": 0, "feedback": ""},
    "efficiency_deduction": {"score": 0, "feedback": "", "cau_count": 0, "case_difficulty": "intermediate"}
  }'::jsonb,                                                                 -- 20260228000000
  add column if not exists mdm_breakdown jsonb default '{
    "labs_orders_quality": {"score": 0, "feedback": ""},
    "note_thought_process": {"score": 0, "feedback": ""},
    "safety_deduction": {"score": 0, "feedback": ""}
  }'::jsonb,                                                                 -- 20260228000000
  add column if not exists learning_objectives text,                         -- 20260228000000
  add column if not exists case_difficulty text check (case_difficulty in ('easy', 'intermediate', 'advanced')), -- 20260228000000
  add column if not exists completion_hint_views jsonb not null default '{}'::jsonb, -- 20260312000000
  add column if not exists scenario_baseline_version integer,                -- 20261002220423
  add column if not exists case_key_version text,                            -- 20261015055205
  add column if not exists assessment_version text,                          -- 20261015055205
  add column if not exists case_started_at timestamptz,                      -- 20261120090000
  add column if not exists assessment_case_key_version text;                 -- 20261211150000
notify pgrst, 'reload schema';
