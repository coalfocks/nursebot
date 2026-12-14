-- ISOLATED p90hdr PREVIEW ONLY. Production columns the full RoomEditor save and the Case Builder publish write, which the
-- generated base schema predates, plus the partial unique indexes the timeline materializer upserts on. After this file,
-- up.sh applies the real supabase/migrations/20261015193000_relative_hour_baseline_timeline.sql (materialize_hospital_timeline)
-- so the preview exercises the same RPC (it writes rooms.nurse_context) as production. Never run on a shared database.
\set ON_ERROR_STOP on
alter table public.rooms add column if not exists patient_conversation_enabled boolean not null default false;
alter table public.rooms add column if not exists encounter_type text not null default 'inpatient';
alter table public.rooms add column if not exists hospital_stay_days integer not null default 1;
alter table public.rooms add column if not exists patient_participation_reason text;
alter table public.rooms add column if not exists patient_speaker_type text;
alter table public.case_blueprints add column if not exists continues_from_room_id bigint;
alter table public.case_blueprints add column if not exists source_patient_id uuid;
alter table public.case_blueprints add column if not exists encounter_type text not null default 'inpatient';
alter table public.case_blueprints add column if not exists hospital_stay_days integer not null default 1;
alter table public.case_blueprints add column if not exists hospital_timeline jsonb;
alter table public.case_blueprints add column if not exists patient_conversation_prompt text;
alter table public.case_blueprints add column if not exists consultant_response_prompt text;
alter table public.clinical_notes add column if not exists case_blueprint_id uuid;
alter table public.clinical_notes add column if not exists case_publish_key text;
alter table public.clinical_notes add column if not exists timeline_entry_id text;
alter table public.lab_results add column if not exists case_blueprint_id uuid;
alter table public.lab_results add column if not exists timeline_entry_id text;
alter table public.imaging_studies add column if not exists case_blueprint_id uuid;
create unique index if not exists clinical_notes_room_timeline_entry_uidx on public.clinical_notes (room_id, timeline_entry_id)
  where timeline_entry_id is not null and deleted_at is null;
create unique index if not exists lab_results_room_timeline_entry_uidx on public.lab_results (room_id, timeline_entry_id)
  where timeline_entry_id is not null and deleted_at is null;
create unique index if not exists vital_signs_room_timeline_entry_uidx on public.vital_signs (room_id, timeline_entry_id)
  where timeline_entry_id is not null and deleted_at is null;
