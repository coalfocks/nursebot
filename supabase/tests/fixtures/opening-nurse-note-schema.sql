-- Minimal disposable fixture. Use the real assignment pinning migration
-- alongside the new opening-note migration when running the integration test.
create schema auth;
create role anon;
create role authenticated;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;

create table public.profiles (id uuid primary key, role text not null, school_id uuid default '00000000-0000-4000-8000-000000000010');
create table public.patients (id uuid primary key, deleted_at timestamptz);
create table public.rooms (
  id bigint primary key,
  patient_id uuid references public.patients(id),
  continues_from integer references public.rooms(id) on delete set null,
  school_id uuid not null,
  is_active boolean default true
);
create table public.student_room_assignments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.profiles(id),
  room_id integer not null references public.rooms(id),
  school_id uuid not null,
  status text not null default 'assigned',
  is_sandbox boolean not null default false,
  window_start timestamptz,
  grade numeric
);
