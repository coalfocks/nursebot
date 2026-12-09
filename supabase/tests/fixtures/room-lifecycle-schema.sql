-- Minimal disposable fixture for 20261208223000_manage_room_lifecycle.sql and
-- 20261209160000_room_lifecycle_learner_history_rules.sql.
-- This is deliberately not a production schema or a replay of the historical
-- migration chain. It mirrors the shapes the migration depends on, as read
-- (read-only) from the shared project on 2026-12-09:
--   * FK delete actions into public.rooms, all 21 as on the shared project:
--     CASCADE (learner_action_events, manual_mar_packets,
--     mar_authored_case_versions, mar_administration_events,
--     mar_history_revisions, mar_save_operations; the four
--     mar_assignment_* / manual_mar_assignment_snapshots tables are omitted
--     because their assignment_id is NOT NULL and the rule is identical),
--     NO ACTION (student_room_assignments, clinical_notes, lab_results,
--     medical_orders, vital_signs), SET NULL (patients.room_id,
--     rooms.continues_from, case_blueprints.continues_from_room_id,
--     consultant_requests.room_id, imaging_studies.room_id),
--     RESTRICT (walkthrough_sandbox_launches).
--   * chart tables' override_scope ('baseline' | 'room' | 'assignment') with
--     the same scope checks, the FKs between authored tables
--     (lab_results.source_order_id, mar_administration_events.order_id,
--     consultant_requests.consult_order_id, mar_authored_case_versions
--     .source_packet_id RESTRICT, imaging_study_versions and
--     manual_mar_packet_audit CASCADE), and patient_id CASCADE from chart rows.
--   * the student RLS policies on rooms/student_room_assignments that keep an
--     archived room readable to its assigned learner.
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
  patient_id uuid references public.patients(id) on delete cascade,
  room_id integer references public.rooms(id),
  assignment_id uuid,
  override_scope text not null default 'baseline'
    check (override_scope in ('baseline', 'room', 'assignment')),
  check (override_scope <> 'assignment' or assignment_id is not null),
  check (override_scope <> 'room' or room_id is not null)
);

create table public.medical_orders (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references public.patients(id) on delete cascade,
  room_id integer references public.rooms(id),
  assignment_id uuid references public.student_room_assignments(id) on delete set null,
  override_scope text not null default 'baseline'
    check (override_scope in ('baseline', 'room', 'assignment')),
  check (override_scope <> 'assignment' or assignment_id is not null),
  check (override_scope <> 'room' or room_id is not null)
);

create table public.lab_results (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references public.patients(id) on delete cascade,
  room_id integer references public.rooms(id),
  assignment_id uuid references public.student_room_assignments(id) on delete set null,
  source_order_id uuid references public.medical_orders(id) on delete set null,
  override_scope text not null default 'baseline'
    check (override_scope in ('baseline', 'room', 'assignment')),
  check (override_scope <> 'assignment' or assignment_id is not null),
  check (override_scope <> 'room' or room_id is not null)
);

create table public.vital_signs (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references public.patients(id) on delete cascade,
  room_id integer references public.rooms(id),
  assignment_id uuid,
  override_scope text not null default 'baseline'
    check (override_scope in ('baseline', 'room', 'assignment')),
  check (override_scope <> 'assignment' or assignment_id is not null),
  check (override_scope <> 'room' or room_id is not null)
);

create table public.imaging_studies (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references public.patients(id) on delete cascade,
  room_id integer references public.rooms(id) on delete set null,
  assignment_id uuid references public.student_room_assignments(id) on delete set null,
  override_scope text not null default 'baseline'
    check (override_scope in ('baseline', 'room', 'assignment')),
  check (override_scope <> 'assignment' or assignment_id is not null),
  check (override_scope <> 'room' or room_id is not null)
);

create table public.imaging_study_versions (
  id uuid primary key default gen_random_uuid(),
  study_id uuid not null references public.imaging_studies(id) on delete cascade
);

create table public.consultant_requests (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.student_room_assignments(id) on delete cascade,
  patient_id uuid references public.patients(id) on delete set null,
  room_id bigint references public.rooms(id) on delete set null,
  consult_order_id uuid references public.medical_orders(id) on delete set null
);

create table public.manual_mar_packets (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patients(id) on delete cascade,
  room_id integer not null references public.rooms(id) on delete cascade,
  case_version text not null,
  unique (patient_id, room_id, case_version)
);

-- No FK to rooms on the shared project; owned by its packet.
create table public.manual_mar_packet_audit (
  id uuid primary key default gen_random_uuid(),
  packet_id uuid not null references public.manual_mar_packets(id) on delete cascade,
  patient_id uuid not null,
  room_id integer not null
);

create table public.mar_authored_case_versions (
  room_id integer not null references public.rooms(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  case_version text not null,
  source_packet_id uuid references public.manual_mar_packets(id) on delete restrict,
  primary key (room_id, case_version)
);

create table public.mar_administration_events (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patients(id) on delete cascade,
  room_id integer references public.rooms(id) on delete cascade,
  assignment_id uuid references public.student_room_assignments(id) on delete cascade,
  order_id uuid references public.medical_orders(id) on delete set null,
  source text not null default 'authored_scenario'
    check (source in ('authored_scenario', 'simulation', 'learner')),
  check (room_id is not null)
);

create table public.mar_save_operations (
  request_id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patients(id) on delete cascade,
  room_id integer not null references public.rooms(id) on delete cascade,
  assignment_id uuid references public.student_room_assignments(id) on delete cascade
);

create table public.case_blueprints (
  id uuid primary key default gen_random_uuid(),
  continues_from_room_id bigint references public.rooms(id) on delete set null
);

create table public.learner_action_events (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.student_room_assignments(id) on delete cascade,
  room_id bigint references public.rooms(id) on delete cascade
);

create table public.mar_history_revisions (
  scope_key text primary key,
  patient_id uuid not null references public.patients(id) on delete cascade,
  room_id integer not null references public.rooms(id) on delete cascade,
  assignment_id uuid references public.student_room_assignments(id) on delete cascade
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

-- Table privileges so the test can act as `authenticated`.
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;

-- Learner/admin RLS on rooms and assignments (student policies copied from the
-- shared project; admin policies simplified to the role check).
alter table public.rooms enable row level security;
alter table public.student_room_assignments enable row level security;
create policy "Admins manage rooms" on public.rooms for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('school_admin', 'super_admin')));
create policy "Students view assigned rooms" on public.rooms for select to authenticated
  using (exists (
    select 1 from public.student_room_assignments assignment
    join public.profiles learner on learner.id = assignment.student_id
    where assignment.room_id = rooms.id
      and assignment.student_id = (select auth.uid())
      and assignment.learner_program = rooms.learner_program
      and learner.learner_program = rooms.learner_program));
create policy "Admins manage assignments" on public.student_room_assignments for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('school_admin', 'super_admin')));
create policy "Students view own assignments" on public.student_room_assignments for select to authenticated
  using (student_id = auth.uid());
create policy "Students update own assignments" on public.student_room_assignments for update to authenticated
  using (student_id = auth.uid());
