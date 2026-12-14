-- ISOLATED p91adm PREVIEW ONLY. Synthetic data only; never run against a shared database.
-- Adds public.chat_messages (EMPTY), which the Assignment Manager reads for per-assignment chat evidence once the list
-- is non-empty. Definition mirrors the repo migrations:
--   20250205000001_add_chat_messages.sql (table, enum, check, indexes)
--   20250206000000_multi_school_support.sql (school_id + index, current SELECT/INSERT policies)
--   20251202000001_add_test_user_role.sql (test-user DELETE policy)
-- Idempotent: safe to apply to a running preview DB; never touches student_room_assignments rows.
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
notify pgrst, 'reload schema';
