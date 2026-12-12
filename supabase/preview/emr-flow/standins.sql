-- ISOLATED p85mon PREVIEW ONLY. Stand-ins for the Test Rooms prerequisites (published MAR version, manual MAR readiness,
-- test-user assignment creation) so the real Test Rooms -> Start Room -> EMR flow runs on a disposable database.
-- Same names/signatures as the real functions; NOT the real MAR packet logic. Never apply to a shared database.
\set ON_ERROR_STOP on
alter table public.profiles add column if not exists learner_program text default 'medical';
alter table public.rooms add column if not exists learner_program text default 'medical';
alter table public.rooms add column if not exists record_version integer default 1;
alter table public.student_room_assignments add column if not exists learner_program text;

create or replace function public.is_super_admin() returns boolean language sql stable security definer set search_path = pg_catalog, public
as $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'super_admin') $$;
grant execute on function public.is_super_admin() to anon, authenticated;

alter table public.profiles enable row level security;
alter table public.schools enable row level security;
alter table public.student_room_assignments enable row level security;
create policy profiles_read on public.profiles for select using (id = auth.uid() or public.is_super_admin());
create policy schools_read on public.schools for select using (true);
create policy assignments_read on public.student_room_assignments for select using (student_id = auth.uid() or public.is_super_admin());
create policy assignments_update_own on public.student_room_assignments for update using (student_id = auth.uid()) with check (student_id = auth.uid());
create policy assignments_delete_own_sandbox on public.student_room_assignments for delete using (student_id = auth.uid() and is_sandbox);

create or replace function public.get_mar_eligible_case_version(p_room_id integer) returns jsonb
language sql stable security definer set search_path = pg_catalog, public
as $$ select case when exists (select 1 from public.rooms where id = p_room_id and is_active) then jsonb_build_object('caseVersion', 'syn-preview-v1') else null end $$;
create or replace function public.get_manual_mar_readiness() returns jsonb language sql stable as $$ select '{"ready": true, "available": true}'::jsonb $$;

create or replace function public.create_test_user_assignment_with_manual_snapshot(
  p_assignment_id uuid, p_room_id integer, p_case_version text, p_effective_date timestamptz, p_window_start timestamptz, p_window_end timestamptz)
returns uuid language plpgsql security definer set search_path = pg_catalog, public
as $$
declare p record;
begin
  select id, role, school_id into p from public.profiles where id = auth.uid();
  if p.id is null or p.role <> 'test_user' or p.school_id is null then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into public.student_room_assignments (id, student_id, room_id, school_id, assigned_by, status, is_sandbox, case_key_version, effective_date, window_start, window_end, learner_program)
  values (p_assignment_id, p.id, p_room_id, p.school_id, p.id, 'assigned', true, p_case_version, p_effective_date, p_window_start, p_window_end, 'medical')
  on conflict (id) do nothing;
  return p_assignment_id;
end $$;
revoke all on function public.get_mar_eligible_case_version(integer) from public, anon;
revoke all on function public.get_manual_mar_readiness() from public, anon;
revoke all on function public.create_test_user_assignment_with_manual_snapshot(uuid, integer, text, timestamptz, timestamptz, timestamptz) from public, anon;
grant execute on function public.get_mar_eligible_case_version(integer), public.get_manual_mar_readiness(),
  public.create_test_user_assignment_with_manual_snapshot(uuid, integer, text, timestamptz, timestamptz, timestamptz) to authenticated;

-- Tables the learner gate reads that the generated preview schema predates (empty: no mandatory course, so the gate allows).
create table if not exists public.walkthrough_courses (id uuid primary key default gen_random_uuid(), version integer not null default 1, status text, is_mandatory boolean default false, audience text, updated_at timestamptz default now());
create table if not exists public.walkthrough_enrollments (id uuid primary key default gen_random_uuid(), user_id uuid, course_id uuid, course_version integer, completed_at timestamptz);
