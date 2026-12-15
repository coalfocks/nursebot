-- Disposable fixture for the item 16 teaching-content read-only suite (scratch Postgres ONLY; never shared/prod).
-- Loaded AFTER the class-assignment-eligibility chain (admin-patients-schema, rooms-readonly-schema, PR 93 migrations
-- 20261214213000 / 20261214230000 / 20261215010000). Adds the case-authoring objects the new migration guards, with
-- their write policies copied VERBATIM from the repo migrations:
--   chart tables   20251119220436 / 20251201000006 ("allow authenticated read/write" FOR ALL), scope columns from
--                  20251201000003, case_blueprint_id from 20261014180612
--   imaging_study_versions 20261012190000 ("imaging versions admin write": profiles.is_admin)
--   manual_mar_packets (learning-library-practice fixture shape, read from the shared project 2026-12-09)
-- The runner then loads, unchanged: mar-first-packet-schema.sql (MAR history/packet tables + RPC bodies verbatim
-- from the shared project), and the REAL migrations 20250314000000 (case_blueprints + RLS), 20260806190000
-- (test-user orders/labs), 20261019100000 (completed-attempt guard), 20261210010000 (Publish packet from saved history).
\set ON_ERROR_STOP on

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;
-- admin-patients-schema already installed pgcrypto in public; the MAR RPC bodies call extensions.digest (Supabase layout).
do $$ begin
  if to_regprocedure('extensions.digest(bytea,text)') is null then
    execute 'create function extensions.digest(bytea, text) returns bytea language sql immutable strict as ''select public.digest($1, $2)''';
    execute 'create function extensions.digest(text, text) returns bytea language sql immutable strict as ''select public.digest($1, $2)''';
  end if;
end $$;
grant execute on all functions in schema extensions to anon, authenticated, service_role;

create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create or replace function public.update_updated_at_column() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- Attempt columns the MAR RPC bodies read (present in production; see learning-library-practice-schema.sql).
alter table public.student_room_assignments add column if not exists case_key_version text;
alter table public.student_room_assignments add column if not exists scenario_baseline_version integer;

create table public.clinical_notes (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references public.patients (id) on delete cascade,
  school_id uuid references public.schools (id) on delete set null,
  room_id bigint references public.rooms (id) on delete set null,
  assignment_id uuid references public.student_room_assignments (id) on delete cascade,
  override_scope text not null default 'baseline',
  case_blueprint_id uuid,
  case_publish_key text,
  note_type text,
  title text,
  content text,
  author text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint clinical_notes_override_scope_check check (override_scope in ('baseline', 'room', 'assignment')),
  constraint clinical_notes_assignment_scope_check check (override_scope <> 'assignment' or assignment_id is not null),
  constraint clinical_notes_room_scope_check check (override_scope <> 'room' or room_id is not null)
);
create table public.lab_results (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references public.patients (id) on delete cascade,
  school_id uuid references public.schools (id) on delete set null,
  room_id bigint references public.rooms (id) on delete set null,
  assignment_id uuid references public.student_room_assignments (id) on delete cascade,
  override_scope text not null default 'baseline',
  case_blueprint_id uuid,
  test_name text,
  value text,
  unit text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint lab_results_override_scope_check check (override_scope in ('baseline', 'room', 'assignment')),
  constraint lab_results_assignment_scope_check check (override_scope <> 'assignment' or assignment_id is not null)
);
create table public.vital_signs (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references public.patients (id) on delete cascade,
  school_id uuid references public.schools (id) on delete set null,
  room_id bigint references public.rooms (id) on delete set null,
  assignment_id uuid references public.student_room_assignments (id) on delete cascade,
  override_scope text not null default 'baseline',
  heart_rate integer,
  timestamp timestamptz default now(),
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint vital_signs_override_scope_check check (override_scope in ('baseline', 'room', 'assignment'))
);
create table public.medical_orders (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patients (id) on delete cascade,
  school_id uuid references public.schools (id) on delete set null,
  room_id bigint references public.rooms (id) on delete cascade,
  assignment_id uuid references public.student_room_assignments (id) on delete cascade,
  override_scope text not null default 'baseline',
  order_name text,
  status text default 'Active',
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint medical_orders_override_scope_check check (override_scope in ('baseline', 'room', 'assignment'))
);
create table public.imaging_studies (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references public.patients (id) on delete cascade,
  assignment_id uuid references public.student_room_assignments (id) on delete set null,
  room_id bigint references public.rooms (id) on delete set null,
  override_scope text not null default 'baseline',
  school_id uuid references public.schools (id) on delete set null,
  case_blueprint_id uuid,
  order_name text,
  study_type text not null,
  status text default 'Completed',
  report text,
  images jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  deleted_at timestamptz,
  constraint imaging_studies_override_scope_check check (override_scope in ('baseline', 'room', 'assignment')),
  constraint imaging_studies_assignment_scope_check check (override_scope <> 'assignment' or assignment_id is not null),
  constraint imaging_studies_room_scope_check check (override_scope <> 'room' or room_id is not null)
);
create table public.imaging_study_versions (
  id uuid primary key default gen_random_uuid(),
  study_id uuid not null references public.imaging_studies(id) on delete cascade,
  version integer not null,
  author_id uuid,
  report text,
  created_at timestamptz not null default now(),
  unique(study_id, version)
);
-- manual_mar_packets / manual_mar_assignment_snapshots: shape as in fixtures/learning-library-practice-schema.sql (shared project, 2026-12-09).
create table public.manual_mar_packets (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patients(id) on delete cascade,
  room_id integer not null references public.rooms(id) on delete cascade,
  case_version text not null,
  revision integer not null,
  events jsonb not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.manual_mar_assignment_snapshots (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null unique references public.student_room_assignments(id) on delete cascade,
  source_packet_id uuid,
  patient_id uuid not null references public.patients(id) on delete cascade,
  room_id integer not null references public.rooms(id) on delete cascade,
  case_version text not null,
  packet_revision integer not null check (packet_revision >= 1),
  events jsonb not null check (jsonb_typeof(events) = 'array'),
  content_hash text not null,
  created_by uuid not null,
  created_at timestamptz not null default now()
);
alter table public.manual_mar_assignment_snapshots enable row level security;
revoke all on public.manual_mar_assignment_snapshots from anon, authenticated;
alter table public.manual_mar_packets enable row level security;
revoke all on public.manual_mar_packets from anon, authenticated;

-- Supabase default privileges: table grants to API roles; RLS decides.
grant select, insert, update, delete on public.clinical_notes, public.lab_results, public.vital_signs,
  public.medical_orders, public.imaging_studies, public.imaging_study_versions to authenticated, service_role;

-- Policies VERBATIM from 20251119220436_create_emr_tables.sql / 20251201000006_add_imaging_studies.sql.
alter table public.clinical_notes enable row level security;
alter table public.lab_results enable row level security;
alter table public.vital_signs enable row level security;
alter table public.medical_orders enable row level security;
alter table public.imaging_studies enable row level security;
create policy "allow authenticated read" on public.clinical_notes for select using (auth.role() = 'authenticated');
create policy "allow authenticated write" on public.clinical_notes for all using (auth.role() = 'authenticated');
create policy "allow authenticated read" on public.lab_results for select using (auth.role() = 'authenticated');
create policy "allow authenticated write" on public.lab_results for all using (auth.role() = 'authenticated');
create policy "allow authenticated read" on public.vital_signs for select using (auth.role() = 'authenticated');
create policy "allow authenticated write" on public.vital_signs for all using (auth.role() = 'authenticated');
create policy "allow authenticated read" on public.medical_orders for select using (auth.role() = 'authenticated');
create policy "allow authenticated write" on public.medical_orders for all using (auth.role() = 'authenticated');
create policy "allow authenticated read" on public.imaging_studies for select using (auth.role() = 'authenticated');
create policy "allow authenticated write" on public.imaging_studies for all using (auth.role() = 'authenticated');
-- VERBATIM from 20261012190000_patient_chat_and_imaging_versions.sql.
alter table public.imaging_study_versions enable row level security;
create policy "imaging versions authenticated read" on public.imaging_study_versions for select
using (auth.role() = 'authenticated');
create policy "imaging versions admin write" on public.imaging_study_versions for insert
with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));
