-- ISOLATED PREVIEW ONLY (synthetic). Extends a throwaway clone of the p85 synthetic schema so the learner UI and the
-- real generate-feedback function can run. Never run this against a shared database.
\set ON_ERROR_STOP on
do $$ begin create type public.feedback_status as enum ('pending', 'processing', 'completed', 'failed'); exception when duplicate_object then null; end $$;
alter table public.student_room_assignments alter column feedback_status drop default;
alter table public.student_room_assignments alter column feedback_status type public.feedback_status using feedback_status::public.feedback_status;
alter table public.student_room_assignments alter column feedback_status set default 'pending';
alter table public.student_room_assignments
  add column if not exists technical_incomplete boolean not null default false,
  add column if not exists feedback_debrief jsonb,
  add column if not exists safety_result jsonb,
  add column if not exists source_event_ids jsonb not null default '[]'::jsonb,
  add column if not exists scoring_start_at timestamptz,
  add column if not exists rubric_version text;

create table if not exists public.feedback_assessment_runs (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.student_room_assignments(id) on delete cascade,
  attempt_id uuid not null, rubric_version text not null, case_key_version text not null, assessment_version text not null,
  scoring_start_at timestamptz, source_event_ids jsonb not null default '[]'::jsonb, technical_incomplete boolean not null default false,
  result jsonb, created_at timestamptz not null default clock_timestamp(), input_fingerprint text
);
alter table public.feedback_assessment_runs enable row level security;

-- Stand-in for the manifest RPC: returns the stored synthetic manifest for the assignment.
create table if not exists public.fixture_manifest (assignment_id uuid primary key, manifest jsonb not null, delay_s numeric not null default 0);
revoke all on public.fixture_manifest from anon, authenticated;
create or replace function public.get_assignment_event_manifest(p_assignment_id uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select manifest from public.fixture_manifest where assignment_id = p_assignment_id
$$;
revoke all on function public.get_assignment_event_manifest(uuid) from public, anon, authenticated;
grant execute on function public.get_assignment_event_manifest(uuid) to service_role;

-- Scenario catalogue for the harness page. `initial` is the row state "Reset" restores; `chaos` is armed again on reset.
create table if not exists public.preview_ui_scenarios (
  assignment_id uuid primary key references public.student_room_assignments(id) on delete cascade,
  position int not null, label text not null, description text not null, initial jsonb not null, chaos text
);
revoke all on public.preview_ui_scenarios from anon, authenticated;
alter role service_role bypassrls; -- the preview DB's service_role must bypass RLS like Supabase's
