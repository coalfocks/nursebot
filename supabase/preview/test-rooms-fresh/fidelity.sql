-- p96tr PREVIEW ONLY. Brings the generated preview schema closer to production for the Test Rooms reset path:
-- attempt-row FKs as in the repo migrations (lab_results / medical_orders / imaging_studies: ON DELETE SET NULL,
-- 20251201000001 / 20251201000006; chat_messages: ON DELETE CASCADE) and the *_assignment_scope_check constraints
-- (20251201000003 / 20251201000006: override_scope 'assignment' requires assignment_id). No data rows are touched.
alter table public.lab_results drop constraint if exists lab_results_assignment_id_fk0,
  add constraint lab_results_assignment_id_fkey foreign key (assignment_id) references public.student_room_assignments(id) on delete set null;
alter table public.medical_orders drop constraint if exists medical_orders_assignment_id_fk0,
  add constraint medical_orders_assignment_id_fkey foreign key (assignment_id) references public.student_room_assignments(id) on delete set null;
alter table public.imaging_studies drop constraint if exists imaging_studies_assignment_id_fk0,
  add constraint imaging_studies_assignment_id_fkey foreign key (assignment_id) references public.student_room_assignments(id) on delete set null;
alter table public.chat_messages drop constraint if exists chat_messages_assignment_id_fk0,
  add constraint chat_messages_assignment_id_fkey foreign key (assignment_id) references public.student_room_assignments(id) on delete cascade;
do $$
declare t text;
begin
  foreach t in array array['clinical_notes', 'lab_results', 'vital_signs', 'medical_orders', 'imaging_studies'] loop
    execute format('alter table public.%I add constraint %I check (override_scope <> %L or assignment_id is not null)',
      t, t || '_assignment_scope_check', 'assignment');
  end loop;
end $$;
-- imaging_study_versions (shape as supabase/tests/fixtures/teaching-content-schema.sql; needed by 20261215020000 / PR 95).
create table if not exists public.imaging_study_versions (
  id uuid primary key default gen_random_uuid(),
  study_id uuid not null references public.imaging_studies(id) on delete cascade,
  version integer not null,
  author_id uuid,
  report text,
  created_at timestamptz not null default now(),
  unique(study_id, version)
);
grant select, insert, update, delete on public.imaging_study_versions to authenticated, service_role;
-- Production Learning Library columns missing from the generated schema (as supabase/tests/learning-library-playback-gate.pre.sql).
alter table public.walkthrough_videos add column if not exists duration_seconds integer;
alter table public.walkthrough_courses add column if not exists updated_at timestamptz not null default now();
alter table public.walkthrough_course_items add column if not exists required boolean not null default true;
create table if not exists public.walkthrough_progress (
  id uuid primary key default gen_random_uuid(), enrollment_id uuid, user_id uuid not null,
  video_id uuid not null, video_version integer not null, position_seconds numeric,
  watched_intervals jsonb, completion_method text, completed_at timestamptz, last_activity_at timestamptz);
-- The generated preview recreated medical_orders without client grants. Production (Supabase default privileges) grants
-- table privileges to authenticated; RLS policies and the guards decide. Restore that so the PR 95 guard is what refuses.
grant select, insert, update, delete on public.medical_orders to authenticated, service_role;
-- Real column defaults of public.student_room_assignments (read from production, read-only): the zero-score breakdown
-- templates, completion_token_matched false and feedback_status 'pending'. The generated preview schema had none of them,
-- which would have made "ordinary session" tests meaningless for the assessed-work check.
alter table public.student_room_assignments
  alter column communication_breakdown set default '{"information_sharing": {"score": 0, "feedback": ""}, "efficiency_deduction": {"score": 0, "feedback": "", "cau_count": 0, "case_difficulty": "intermediate"}, "responsive_communication": {"score": 0, "feedback": ""}}'::jsonb,
  alter column mdm_breakdown set default '{"safety_deduction": {"score": 0, "feedback": ""}, "labs_orders_quality": {"score": 0, "feedback": ""}, "note_thought_process": {"score": 0, "feedback": ""}}'::jsonb,
  alter column completion_token_matched set default false,
  alter column feedback_status set default 'pending';
-- Existing synthetic rows get the same values production rows have (NULL -> default). Preview/synthetic data only.
update public.student_room_assignments set
  communication_breakdown = coalesce(communication_breakdown, '{"information_sharing": {"score": 0, "feedback": ""}, "efficiency_deduction": {"score": 0, "feedback": "", "cau_count": 0, "case_difficulty": "intermediate"}, "responsive_communication": {"score": 0, "feedback": ""}}'::jsonb),
  mdm_breakdown = coalesce(mdm_breakdown, '{"safety_deduction": {"score": 0, "feedback": ""}, "labs_orders_quality": {"score": 0, "feedback": ""}, "note_thought_process": {"score": 0, "feedback": ""}}'::jsonb),
  completion_token_matched = coalesce(completion_token_matched, false),
  feedback_status = coalesce(feedback_status::text, 'pending')
where communication_breakdown is null or mdm_breakdown is null or completion_token_matched is null or feedback_status is null;
