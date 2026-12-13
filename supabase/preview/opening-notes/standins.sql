-- ISOLATED p88notes PREVIEW ONLY. Brings the generated base schema closer to production for what the opening notes and the
-- EMR page touch. Never run on a shared database.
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
