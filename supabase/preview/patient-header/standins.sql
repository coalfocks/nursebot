-- ISOLATED p90hdr PREVIEW ONLY. Brings the generated base schema closer to production for what the patient header, the
-- Vitals tab and the EMR page touch. Never run on a shared database.
\set ON_ERROR_STOP on
alter table public.rooms add column if not exists continues_from bigint;
alter table public.rooms alter column available_school_ids type uuid[] using available_school_ids::uuid[];
alter table public.rooms alter column school_id set not null;
alter table public.profiles add column if not exists learner_program text;
alter table public.rooms add column if not exists learner_program text;
alter table public.student_room_assignments add column if not exists learner_program text;
alter table public.student_room_assignments add column if not exists is_sandbox boolean default false;
alter table public.patients add column if not exists weight_kg numeric;
alter table public.patients add column if not exists code_status text;
alter table public.patients add column if not exists service text;
alter table public.patients add column if not exists attending_physician text;
alter table public.patients add column if not exists admission_date date;
alter table public.patients add column if not exists room_id bigint;
-- vital_signs as in production (the EMR page reads it; the vitals flowsheet migration on main is applied after this)
alter table public.vital_signs alter column timestamp type timestamptz using timestamp::timestamptz;
alter table public.vital_signs alter column timestamp set not null;
alter table public.vital_signs alter column created_at set default now();
alter table public.vital_signs alter column updated_at set default now();
alter table public.vital_signs add column if not exists timeline_entry_id text;
alter table public.vital_signs add column if not exists relative_offset_hours integer;
alter table public.clinical_notes alter column created_at set default now();
alter table public.clinical_notes alter column updated_at set default now();
-- Minimal stand-in so 20261213040000_emr_vitals_flowsheet.sql (on main) applies: it surgically edits this function's vital
-- content expression. The real function builds the feedback evidence manifest; the preview never calls it.
create or replace function public.get_assignment_event_manifest(p_assignment_id uuid) returns jsonb language sql stable as $fn$
  select jsonb_agg(jsonb_build_array(to_jsonb(v) - 'id' - 'assignment_id' - 'patient_id' - 'room_id' - 'school_id' - 'created_at' - 'updated_at' - 'deleted_at', 1))
  from public.vital_signs v where v.assignment_id = p_assignment_id
$fn$;
-- schools columns newer than the generated types (useSchools selects them)
alter table public.schools add column if not exists display_name text;
alter table public.schools add column if not exists enabled_programs text[];
-- patients.updated_at trigger as in production (patients_set_updated_at), so the backfill's updated_at bump is realistic.
create or replace function public.set_updated_at() returns trigger language plpgsql as $fn$
begin new.updated_at := now(); return new; end $fn$;
drop trigger if exists patients_set_updated_at on public.patients;
create trigger patients_set_updated_at before update on public.patients for each row execute function public.set_updated_at();
-- rooms columns that production has but the generated types predate (the backfill plan scans them).
alter table public.rooms add column if not exists patient_conversation_prompt text;
alter table public.rooms add column if not exists consultant_response_prompt text;
alter table public.rooms add column if not exists hospital_timeline jsonb;
alter table public.rooms add column if not exists case_blueprint_id uuid references public.case_blueprints(id);
-- Learning gate (StudentLearningGate) reads the mandatory course; EMPTY stand-in = no mandatory course = learners allowed.
create table if not exists public.walkthrough_courses (id uuid primary key default gen_random_uuid(), version integer not null default 1,
  status text not null default 'draft', is_mandatory boolean not null default false, audience text not null default 'student', updated_at timestamptz not null default now());
create table if not exists public.walkthrough_enrollments (user_id uuid not null, course_id uuid not null, course_version integer not null, completed_at timestamptz);
grant select on public.walkthrough_courses, public.walkthrough_enrollments to anon, authenticated;
-- Room Management embeds patients via the production FK name (patients!patients_room_id_fkey).
do $$ begin
  if exists (select 1 from pg_constraint where conname = 'patients_room_id_fk0' and conrelid = 'public.patients'::regclass) then
    alter table public.patients rename constraint patients_room_id_fk0 to patients_room_id_fkey;
  end if;
end $$;
