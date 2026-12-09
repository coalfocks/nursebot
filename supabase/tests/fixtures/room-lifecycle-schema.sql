-- Minimal disposable fixture for 20261208223000_manage_room_lifecycle.sql.
-- This is deliberately not a production schema or a replay of the historical
-- migration chain. It mirrors the shapes the migration depends on, as read
-- (read-only) from the shared project on 2026-12-09:
--   * FK delete actions into public.rooms: CASCADE (learner_action_events,
--     mar_history_revisions as a representative MAR table), NO ACTION
--     (student_room_assignments, clinical_notes), SET NULL (patients.room_id,
--     rooms.continues_from, case_blueprints.continues_from_room_id),
--     RESTRICT (walkthrough_sandbox_launches).
--   * rooms.id bigint, student_room_assignments.room_id integer,
--     rooms.is_active nullable default true.
--   * the existing rooms triggers and the pre-migration clear_patient_room_id()
--     body (copied from pg_get_functiondef), plus the existing
--     assignments_program_consistency BEFORE trigger for ordering coverage.
-- Never run this against a shared or production database.
\set ON_ERROR_STOP on

create schema if not exists auth;
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;

create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;

create table public.profiles (
  id uuid primary key,
  role text not null check (role in ('student', 'school_admin', 'test_user', 'super_admin')),
  learner_program text not null default 'medical'
);

create table public.patients (
  id uuid primary key,
  name text not null,
  room_id bigint,
  updated_at timestamptz not null default now()
);

create table public.rooms (
  id bigint primary key,
  room_number text not null,
  patient_id uuid references public.patients(id),
  continues_from integer references public.rooms(id) on delete set null,
  is_active boolean default true,
  learner_program text not null default 'medical',
  record_version integer not null default 1,
  updated_at timestamptz not null default now()
);

alter table public.patients
  add constraint patients_room_id_fkey foreign key (room_id) references public.rooms(id) on delete set null;

create table public.student_room_assignments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.profiles(id),
  room_id integer references public.rooms(id),
  status text not null default 'assigned'
    check (status in ('assigned', 'in_progress', 'bedside', 'completed')),
  learner_program text,
  is_sandbox boolean not null default false,
  updated_at timestamptz not null default now()
);

create table public.walkthrough_sandbox_launches (
  slug text primary key,
  room_id bigint not null references public.rooms(id) on delete restrict
);

create table public.clinical_notes (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references public.patients(id),
  room_id bigint references public.rooms(id),
  assignment_id uuid
);

create table public.case_blueprints (
  id uuid primary key default gen_random_uuid(),
  continues_from_room_id bigint references public.rooms(id) on delete set null
);

create table public.learner_action_events (
  id uuid primary key default gen_random_uuid(),
  room_id bigint references public.rooms(id) on delete cascade
);

create table public.mar_history_revisions (
  id uuid primary key default gen_random_uuid(),
  room_id bigint not null references public.rooms(id) on delete cascade
);

-- Existing functions/triggers (pre-migration bodies).
create or replace function public.clear_patient_room_id()
returns trigger language plpgsql security definer as $function$
BEGIN
  IF OLD.patient_id IS NOT NULL THEN
    UPDATE public.patients SET room_id = NULL WHERE id = OLD.patient_id;
  END IF;
  RETURN OLD;
END;
$function$;

create or replace function public.sync_patient_room_id()
returns trigger language plpgsql security definer as $function$
BEGIN
  IF NEW.patient_id IS DISTINCT FROM OLD.patient_id OR (TG_OP = 'INSERT' AND NEW.patient_id IS NOT NULL) THEN
    IF OLD.patient_id IS NOT NULL AND OLD.patient_id IS DISTINCT FROM NEW.patient_id THEN
      UPDATE public.patients SET room_id = NULL WHERE id = OLD.patient_id;
    END IF;
    IF NEW.patient_id IS NOT NULL THEN
      UPDATE public.patients SET room_id = NEW.id WHERE id = NEW.patient_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

create or replace function public.bump_room_record_version()
returns trigger language plpgsql as $function$
begin
  new.record_version = old.record_version + 1;
  return new;
end;
$function$;

create or replace function public.update_updated_at_column()
returns trigger language plpgsql as $function$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$function$;

create or replace function public.enforce_program_track_consistency()
returns trigger language plpgsql set search_path to 'public' as $function$
declare
  room_program text;
  student_program text;
begin
  select learner_program into room_program from public.rooms where id = new.room_id;
  select learner_program into student_program from public.profiles where id = new.student_id;
  if room_program is null or student_program is null or room_program <> student_program then
    raise exception 'Assignment program must match both the room and learner program';
  end if;
  new.learner_program := room_program;
  return new;
end;
$function$;

create trigger clear_patient_room_on_room_delete after delete on public.rooms
  for each row when (old.patient_id is not null) execute function public.clear_patient_room_id();
create trigger rooms_bump_record_version before update on public.rooms
  for each row execute function public.bump_room_record_version();
create trigger sync_patient_room_on_room_insert after insert on public.rooms
  for each row when (new.patient_id is not null) execute function public.sync_patient_room_id();
create trigger sync_patient_room_on_room_update after update of patient_id on public.rooms
  for each row execute function public.sync_patient_room_id();
create trigger update_rooms_updated_at before update on public.rooms
  for each row execute function public.update_updated_at_column();
create trigger assignments_program_consistency
  before insert or update of room_id, student_id, learner_program on public.student_room_assignments
  for each row execute function public.enforce_program_track_consistency();

-- Table privileges so the test can act as `authenticated` (RLS is out of scope here).
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
