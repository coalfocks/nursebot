-- Minimal disposable fixture for 20261212200000_linked_case_runs_carry_forward.sql. Not a production schema.
-- It mirrors only the shapes the migration touches: schools, profiles, patients, rooms (patient_id, continues_from,
-- school_id), student_room_assignments, plus auth.uid() and is_super_admin() as Supabase defines them.
-- Never run this against a shared or production database.
\set ON_ERROR_STOP on
create schema if not exists auth;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(current_setting('request.jwt.claim.sub', true), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')), '')::uuid
$$;
grant usage on schema auth, public to anon, authenticated, service_role;

create table public.schools (id uuid primary key default gen_random_uuid(), name text not null);
create table public.profiles (id uuid primary key, email text, role text not null default 'student', school_id uuid references public.schools(id));
create table public.patients (id uuid primary key default gen_random_uuid(), school_id uuid, first_name text, last_name text, room_id bigint);
create table public.rooms (
  id bigint primary key, room_number text, school_id uuid, patient_id uuid references public.patients(id), continues_from bigint references public.rooms(id) on delete set null,
  case_goals text, available_school_ids uuid[] default '{}', is_active boolean default true
);
create table public.student_room_assignments (
  id uuid primary key default gen_random_uuid(), student_id uuid not null references public.profiles(id), room_id integer references public.rooms(id), school_id uuid not null,
  assigned_by uuid references public.profiles(id), status text not null default 'assigned', is_sandbox boolean not null default false,
  case_started_at timestamptz, completed_at timestamptz, learner_program text, created_at timestamptz default now()
);
create or replace function public.is_super_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'super_admin')
$$;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant execute on all functions in schema public to anon, authenticated, service_role;
