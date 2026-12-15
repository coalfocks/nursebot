-- SYNTHETIC schema mirrors for the PR 93 item 18 MAR publish suite (run-mar-publish-super-admin.sh). Scratch Postgres ONLY.
-- Loaded after the item 17 chain and BEFORE the verbatim MAR function ranges listed in the runner
-- (publish RPCs, get_mar_published_case_version, create_assignment_with_mar_materialization, manual MAR snapshot trigger).
-- Mirrors (real columns that the item 16 fixture stubs out):
--   medical_orders.category / deleted_at (read by publish_mar_case_version);
--   mar_assignment_materialization_operations (20261019100014 + 20261019100015 columns; auth.users FKs omitted);
--   case_feedback (grades/feedback; base table not in repo migrations, minimal synthetic shape);
--   SELECT grant + scoped read policy on mar_authored_case_versions (20261019100014 verbatim);
--   service_role table privileges (Supabase default privileges).
\set ON_ERROR_STOP on

alter table public.medical_orders add column if not exists category text, add column if not exists deleted_at timestamptz;

create table if not exists public.mar_assignment_materialization_operations (
  request_id uuid primary key,
  assignment_id uuid not null unique references public.student_room_assignments(id) on delete cascade,
  room_id integer not null references public.rooms(id) on delete cascade,
  case_version text not null,
  actor_id uuid not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  student_id uuid, patient_id uuid, school_id uuid, effective_date timestamptz, window_start timestamptz,
  window_end timestamptz, published_content_hash text, envelope_hash text
);
alter table public.mar_assignment_materialization_operations enable row level security;

create table if not exists public.case_feedback (
  id uuid primary key,
  assignment_id uuid not null references public.student_room_assignments(id) on delete cascade,
  student_id uuid not null,
  overall_score numeric,
  feedback jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

revoke all on public.mar_authored_case_versions, public.mar_assignment_materialization_operations from authenticated;
grant select on public.mar_authored_case_versions, public.mar_assignment_materialization_operations to authenticated;
grant all on public.mar_authored_case_versions, public.mar_assignment_materialization_operations, public.case_feedback,
  public.manual_mar_assignment_snapshots, public.mar_administration_events to service_role;
drop policy if exists "MAR authored version scoped read" on public.mar_authored_case_versions;
create policy "MAR authored version scoped read" on public.mar_authored_case_versions
for select to authenticated using (
  exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and (
      p.role = 'super_admin' or (p.role = 'school_admin' and p.school_id = mar_authored_case_versions.school_id)
    )
  )
);

