-- Isolated schema for the school lifecycle regression. Apply the two existing
-- admin_user_audit migrations and then the school deletion migration after this file.
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
create table public.schools (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique
);
create table public.profiles (
  id uuid primary key,
  role text not null,
  school_id uuid references public.schools(id) on delete set null
);
create table public.rooms (
  id bigint primary key,
  school_id uuid references public.schools(id) on delete cascade,
  available_school_ids uuid[]
);
create table public.student_room_assignments (
  id bigint primary key,
  school_id uuid not null references public.schools(id) on delete cascade,
  grade numeric not null
);
create table public.patients (
  id bigint primary key,
  school_id uuid references public.schools(id) on delete set null
);
create table public.legacy_intakes (
  id bigint primary key,
  school_id uuid references public.schools(id) default '00000000-0000-4000-8000-000000000006'
);
grant delete on public.schools to anon, authenticated;
-- The monitor keeps its own frozen school ID, without a direct FK to schools.
create table public.emr_monitoring_attempts (
  assignment_id uuid primary key,
  school_id uuid not null,
  frozen_config jsonb not null
);
