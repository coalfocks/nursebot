-- Disposable fixture for the rooms read-only suite (scratch/preview Postgres ONLY).
-- Loaded AFTER fixtures/admin-patients-schema.sql and migrations/20250319000000_room_all_schools_access.sql.
-- Mirrors (read-only from pg_policies / pg_trigger / pg_proc, 2026-12-14) the live objects the guard
-- interacts with: student_room_assignments + its admin/student/test-user policies, set_assignment_school_id,
-- check_room_accepts_new_assignments, and the rooms<->patients sync triggers. The default school_id
-- mirrors the live column default (a fixed school) with a synthetic id.
\set ON_ERROR_STOP on

create table public.student_room_assignments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.profiles(id),
  room_id integer not null references public.rooms(id),
  assigned_by uuid not null references public.profiles(id),
  status text default 'assigned',
  effective_date timestamptz,
  window_start timestamptz,
  window_end timestamptz,
  school_id uuid not null default 'cccccccc-0000-4000-8000-00000000000c' references public.schools(id) on delete cascade,
  learner_program text not null default 'medical',
  is_sandbox boolean not null default false,
  updated_at timestamptz default now()
);
grant select, insert, update, delete on public.student_room_assignments to authenticated, service_role;
alter table public.student_room_assignments enable row level security;

create policy "Admins manage assignments" on public.student_room_assignments for all
  using ((auth.role() = 'service_role') or exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role = any (array['school_admin','super_admin']) and (p.role = 'super_admin' or p.school_id = student_room_assignments.school_id)))
  with check ((auth.role() = 'service_role') or exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role = any (array['school_admin','super_admin']) and (p.role = 'super_admin' or p.school_id = student_room_assignments.school_id)));
create policy "Students view own assignments" on public.student_room_assignments for select using (student_id = auth.uid());
create policy "Test users create assignments" on public.student_room_assignments for insert
  with check ((student_id = auth.uid()) and exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role = 'test_user' and (p.school_id = student_room_assignments.school_id or student_room_assignments.school_id is null)));
create policy "Students update own assignments" on public.student_room_assignments for update
  using ((student_id = auth.uid()) and exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role = any (array['student','test_user']) and (p.school_id = student_room_assignments.school_id or student_room_assignments.school_id is null)))
  with check ((student_id = auth.uid()) and exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role = any (array['student','test_user']) and (p.school_id = student_room_assignments.school_id or student_room_assignments.school_id is null)));

create or replace function public.set_assignment_school_id() returns trigger language plpgsql as $$
begin
  if new.school_id is null then select school_id into new.school_id from profiles where id = new.student_id; end if;
  return new;
end; $$;
create trigger assignments_set_school_id before insert on public.student_room_assignments
  for each row execute function public.set_assignment_school_id();

create or replace function public.check_room_accepts_new_assignments() returns trigger language plpgsql security definer set search_path to '' as $$
declare room_is_active boolean;
begin
  if tg_op = 'UPDATE' and new.room_id is not distinct from old.room_id then return new; end if;
  select is_active into room_is_active from public.rooms where id = new.room_id for share;
  if room_is_active is false then raise exception using errcode = '23514', message = 'Archived rooms cannot receive new assignments.'; end if;
  return new;
end; $$;
create trigger check_room_accepts_new_assignments before insert or update on public.student_room_assignments
  for each row execute function public.check_room_accepts_new_assignments();

create or replace function public.sync_patient_room_id() returns trigger language plpgsql security definer as $$
begin
  if new.patient_id is distinct from old.patient_id or (tg_op = 'INSERT' and new.patient_id is not null) then
    if old.patient_id is not null and old.patient_id is distinct from new.patient_id then
      update public.patients set room_id = null where id = old.patient_id;
    end if;
    if new.patient_id is not null then update public.patients set room_id = new.id where id = new.patient_id; end if;
  end if;
  return new;
end; $$;
create trigger sync_patient_room_on_room_insert after insert on public.rooms for each row when (new.patient_id is not null) execute function public.sync_patient_room_id();
create trigger sync_patient_room_on_room_update after update of patient_id on public.rooms for each row execute function public.sync_patient_room_id();
create or replace function public.clear_patient_room_id() returns trigger language plpgsql security definer set search_path to '' as $$
begin update public.patients set room_id = null where id = old.patient_id and room_id = old.id; return old; end; $$;
create trigger clear_patient_room_on_room_delete after delete on public.rooms for each row when (old.patient_id is not null) execute function public.clear_patient_room_id();
-- Live FK action: patients.room_id -> rooms ON DELETE SET NULL.
alter table public.patients drop constraint patients_room_id_fkey;
alter table public.patients add constraint patients_room_id_fkey foreign key (room_id) references public.rooms(id) on delete set null;

-- SECURITY DEFINER stand-ins for the app's admin RPCs (bodies reduced to the write they perform).
-- Super-admin-only lifecycle RPC (manage_room_lifecycle checks the caller itself).
create or replace function public.fixture_lifecycle_archive(p_room bigint) returns text language plpgsql security definer set search_path to '' as $$
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'super_admin') then
    raise exception using errcode = '42501', message = 'Super Admin access is required to manage room lifecycle.';
  end if;
  update public.rooms set is_active = false where id = p_room;
  return 'archived';
end; $$;
-- A definer function that writes rooms without its own role check (bypass attempt vector).
create or replace function public.fixture_definer_touch_room(p_room bigint) returns void language plpgsql security definer set search_path to '' as $$
begin update public.rooms set updated_at = now() where id = p_room; end; $$;
-- Mirrors create_assignment_with_mar_materialization's checks: student school = p_school, room available to
-- the student's school (NULL list = all there), actor school may see the room; it does NOT check actor school = student school.
create or replace function public.fixture_definer_create_assignment(p_student uuid, p_room integer, p_school uuid) returns uuid
language plpgsql security definer set search_path to 'public' as $$
declare actor_role text; actor_school uuid; student_school uuid; v uuid := gen_random_uuid();
begin
  select role, school_id into actor_role, actor_school from profiles where id = auth.uid();
  if actor_role is null or actor_role not in ('school_admin','super_admin') then raise exception 'MAR_ADMIN_REQUIRED'; end if;
  select school_id into student_school from profiles where id = p_student;
  if p_school is distinct from student_school then raise exception 'MAR_ASSIGNMENT_SCHOOL_MISMATCH'; end if;
  insert into student_room_assignments(id, student_id, room_id, assigned_by, school_id) values (v, p_student, p_room, auth.uid(), p_school);
  return v;
end; $$;
grant execute on function public.fixture_lifecycle_archive(bigint), public.fixture_definer_touch_room(bigint),
  public.fixture_definer_create_assignment(uuid, integer, uuid) to authenticated, service_role;
