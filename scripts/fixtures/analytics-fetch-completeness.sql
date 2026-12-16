-- LOCAL THROWAWAY fixture for scripts/analytics-fetch-completeness.mjs. Never run against a shared/production database.
-- Minimal Supabase-shaped schema: roles, auth.uid()/auth.role(), and the columns buildAnalyticsSelect reads, with the
-- production "Admins manage assignments" RLS policy (super_admin: all schools; school_admin: own school only).
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then create role authenticator login password 'authenticator' noinherit; end if;
end $$;
grant anon, authenticated, service_role to authenticator;

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claims', true)::json->>'sub', '')::uuid $$;
create or replace function auth.role() returns text language sql stable as
  $$ select coalesce(current_setting('request.jwt.claims', true)::json->>'role', '') $$;
grant usage on schema auth to anon, authenticated, service_role;

create table public.schools (id uuid primary key, name text);
create table public.profiles (id uuid primary key, full_name text, role text not null default 'student', school_id uuid references public.schools(id));
create table public.specialties (id uuid primary key, name text);
create table public.rooms (id serial primary key, room_number text, specialty_id uuid, specialty_ids uuid[]);
create table public.student_room_assignments (
  id uuid primary key default gen_random_uuid(),
  school_id uuid references public.schools(id),
  is_sandbox boolean not null default false,
  student_id uuid not null references public.profiles(id),
  room_id integer not null references public.rooms(id),
  status text, feedback_status text,
  communication_score numeric, mdm_score numeric, grade numeric,
  technical_incomplete boolean not null default false,
  created_at timestamptz default now(),            -- nullable and NOT unique, as in production
  scoring_start_at timestamptz, case_started_at timestamptz, safety_result jsonb,
  completed_at timestamptz, feedback_generated_at timestamptz, case_difficulty text,
  communication_breakdown jsonb, mdm_breakdown jsonb, nurse_feedback jsonb, feedback_debrief jsonb
);
create index on public.student_room_assignments (student_id, created_at desc);
create index on public.student_room_assignments (student_id, room_id, created_at desc);

grant usage on schema public to anon, authenticated, service_role;
grant select on all tables in schema public to authenticated, service_role;
grant insert, delete on public.student_room_assignments to service_role;

alter table public.student_room_assignments enable row level security;
create policy "Students view own assignments" on public.student_room_assignments for select using (student_id = auth.uid());
create policy "Admins manage assignments" on public.student_room_assignments for all using (
  auth.role() = 'service_role'
  or exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and p.role in ('school_admin', 'super_admin')
      and (p.role = 'super_admin' or p.school_id = student_room_assignments.school_id)
  )
);

-- Seed ---------------------------------------------------------------------------------------------------------------
insert into public.schools values
  ('a0000000-0000-4000-8000-00000000000a', 'Synthetic School A'),
  ('b0000000-0000-4000-8000-00000000000b', 'Synthetic School B'),
  ('c0000000-0000-4000-8000-00000000000c', 'Synthetic School C');
insert into public.profiles values
  ('5a000000-0000-4000-8000-000000000001', 'Synthetic Super Admin', 'super_admin', null),
  ('5a000000-0000-4000-8000-000000000002', 'Synthetic School A Admin', 'school_admin', 'a0000000-0000-4000-8000-00000000000a');
insert into public.profiles (id, full_name, role, school_id)
  select gen_random_uuid(), 'Synthetic Learner ' || s || '-' || g, 'student', s::uuid
  from unnest(array['a0000000-0000-4000-8000-00000000000a', 'b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000c']) s,
       generate_series(1, 120) g;
insert into public.specialties values ('5e000000-0000-4000-8000-000000000001', 'Medicine');
insert into public.rooms (room_number, specialty_id, specialty_ids)
  select (200 + g)::text, '5e000000-0000-4000-8000-000000000001', array['5e000000-0000-4000-8000-000000000001']::uuid[] from generate_series(1, 10) g;

-- Attempts per school: position i (0 = newest). `tie` rows starting at `tie_start` share ONE created_at (bulk assignment),
-- so they straddle the 1000-row page boundary. Rows are inserted in random physical order.
create function pg_temp.seed(p_school uuid, p_total int, p_tie int, p_tie_start int, p_sandbox int) returns void language sql as $$
  insert into public.student_room_assignments (school_id, is_sandbox, student_id, room_id, status, feedback_status,
    communication_score, mdm_score, created_at, scoring_start_at, case_started_at, completed_at, feedback_generated_at,
    communication_breakdown, mdm_breakdown, feedback_debrief)
  select p_school, i >= p_total, st.id, 1 + (i % 10),
    case when i % 11 = 0 then 'cancelled' when i % 5 = 0 then 'assigned' when i % 7 = 0 then 'in_progress' else 'completed' end,
    case when i % 5 <> 0 and i % 7 <> 0 and i % 11 <> 0 and i % 3 <> 0 then 'completed' else 'pending' end,
    1 + (i % 5), 1 + ((i * 3) % 5), ts.t, ts.t + interval '50 minutes', ts.t + interval '1 hour', ts.t + interval '1 hour 20 minutes', ts.t + interval '1 hour 21 minutes',
    jsonb_build_object('focused_information_gathering', jsonb_build_object('score', i % 3)),
    jsonb_build_object('orders_monitoring_quality', jsonb_build_object('score', i % 3)),
    jsonb_build_object('strengths', jsonb_build_array(jsonb_build_object('text', 'Synthetic strength', 'evidence_event_ids', jsonb_build_array('e' || i))))
  from generate_series(0, p_total + p_sandbox - 1) i
  cross join lateral (select timestamptz '2026-11-01 00:00:00+00' + make_interval(mins => p_total -
    case when i >= p_tie_start and i < p_tie_start + p_tie then p_tie_start else i end) as t) ts
  cross join lateral (select id from public.profiles where school_id = p_school and role = 'student' order by id offset (i % 120) limit 1) st
  order by random();
$$;
select pg_temp.seed('a0000000-0000-4000-8000-00000000000a', 2350, 400, 800, 50);  -- >2 pages; 400-row tie at offsets 800..1199
select pg_temp.seed('b0000000-0000-4000-8000-00000000000b', 900, 350, 300, 0);
select pg_temp.seed('c0000000-0000-4000-8000-00000000000c', 700, 0, 0, 0);
analyze;
