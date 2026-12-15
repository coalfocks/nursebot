-- ============================================================================================================
-- NOT APPLIED. PENDING POLICY REVIEW (PR 93 item 16). Do not apply to the shared/production project until Cole
-- approves (see the policy-review note). Verified only on a throwaway local Postgres and the isolated p91adm
-- preview database.
--
-- Teaching content is READ-ONLY for everyone except Super Admin, including school admins of the school that
-- owns the case. Extends 20261214230000_rooms_super_admin_only_writes.sql (rooms, patient<->room link) to the
-- remaining case-authoring objects, reusing its actor rule public.rooms_write_actor_allowed():
--   allowed = service_role, sessions without an end-user JWT (migrations/cron/maintenance), profiles.role = 'super_admin'.
--
-- What counts as case content (authoring) vs learner simulation (attempt):
--   * case_blueprints, manual_mar_packets: always case content (no learner rows exist).
--   * chart tables (clinical_notes, lab_results, vital_signs, medical_orders, imaging_studies) and MAR history
--     (mar_administration_events, mar_history_revisions): a row is case content when assignment_id IS NULL
--     (override_scope 'baseline' / 'room', timeline materialization, Case Builder publish, MAR baseline).
--     Rows WITH an assignment_id are a learner attempt (simulation) and are NOT touched by this migration.
--   * imaging_study_versions: case content when the parent study is case content.
--
-- Mechanism: additive BEFORE INSERT/UPDATE/DELETE row triggers (no policy dropped or rewritten, no rows changed).
-- Triggers also fire inside SECURITY DEFINER RPCs (save_manual_mar_packet, publish_manual_mar_packet_from_history,
-- save_mar_history_atomic, materialize_hospital_timeline) because auth.uid() is still the caller, so a school admin
-- cannot bypass them through an RPC. Service-role edge functions and the assignment-creation snapshot paths
-- (attempt rows / manual_mar_assignment_snapshots / mar_authored_case_versions) are unaffected.
--
-- Requires 20261214230000 (public.rooms_write_actor_allowed). Idempotent (create or replace / drop if exists).
-- Rollback: see the policy-review note (drop the triggers below, then the function).
-- ============================================================================================================

do $$
begin
  if to_regprocedure('public.rooms_write_actor_allowed()') is null then
    raise exception 'apply 20261214230000_rooms_super_admin_only_writes.sql first';
  end if;
end $$;

-- One guard function for every authoring table. tg_argv[0]:
--   'all'        every write is case content
--   'case_level' only rows with assignment_id IS NULL (old OR new) are case content
--   'imaging_version' case content when the parent imaging study is case content
create or replace function public.guard_teaching_content_super_admin_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  mode text := coalesce(tg_argv[0], 'all');
  is_case boolean := false;
  study uuid;
begin
  if mode = 'all' then
    is_case := true;
  elsif mode = 'case_level' then
    -- FK "assignment_id ... on delete set null" (medical_orders, lab_results, imaging_studies): deleting an attempt
    -- (e.g. a school admin removing an own-student assignment) nulls assignment_id on its rows. That is not
    -- authoring, so let it through when the old attempt no longer exists and nothing else on the row changed
    -- (bookkeeping columns set by earlier triggers excepted). A direct API update that detaches an attempt row
    -- whose assignment still exists stays refused below.
    if tg_op = 'UPDATE'
       and (to_jsonb(old) ->> 'assignment_id') is not null
       and (to_jsonb(new) ->> 'assignment_id') is null
       and not exists (
         select 1 from public.student_room_assignments a where a.id::text = (to_jsonb(old) ->> 'assignment_id'))
       and (to_jsonb(new) - array['assignment_id', 'updated_at', 'record_version'])
         = (to_jsonb(old) - array['assignment_id', 'updated_at', 'record_version']) then
      return new;
    end if;
    if tg_op in ('UPDATE', 'DELETE') and (to_jsonb(old) ->> 'assignment_id') is null then is_case := true; end if;
    if tg_op in ('INSERT', 'UPDATE') and (to_jsonb(new) ->> 'assignment_id') is null then is_case := true; end if;
  elsif mode = 'imaging_version' then
    study := case when tg_op = 'DELETE' then old.study_id else new.study_id end;
    -- Unknown parent (e.g. already deleted in a cascade) counts as case content only when a write could matter:
    -- cascades run as the deleting actor, who was already checked on imaging_studies.
    is_case := exists (select 1 from public.imaging_studies s where s.id = study and s.assignment_id is null)
      or (tg_op = 'UPDATE' and exists (select 1 from public.imaging_studies s where s.id = old.study_id and s.assignment_id is null));
  else
    raise exception 'guard_teaching_content_super_admin_only: unknown mode %', mode;
  end if;

  if not is_case or public.rooms_write_actor_allowed() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  raise exception using
    errcode = '42501',
    message = format('CASE_READ_ONLY: only a Super Admin can change teaching content (%s).', tg_table_name),
    hint = 'Learner attempt rows (assignment_id set) are not affected.';
end;
$$;

revoke all on function public.guard_teaching_content_super_admin_only() from public, anon, authenticated;

comment on function public.guard_teaching_content_super_admin_only() is
  'PR 93 item 16: case-level teaching content (case blueprints, manual MAR packets, assignment-less chart/MAR rows) is writable only by Super Admin, the service role or sessions without an end-user JWT.';

-- Always case content.
drop trigger if exists zz_guard_teaching_content on public.case_blueprints;
create trigger zz_guard_teaching_content
  before insert or update or delete on public.case_blueprints
  for each row execute function public.guard_teaching_content_super_admin_only('all');

drop trigger if exists zz_guard_teaching_content on public.manual_mar_packets;
create trigger zz_guard_teaching_content
  before insert or update or delete on public.manual_mar_packets
  for each row execute function public.guard_teaching_content_super_admin_only('all');

-- Case-level rows only (assignment_id IS NULL); learner attempt rows untouched.
drop trigger if exists zz_guard_teaching_content on public.clinical_notes;
create trigger zz_guard_teaching_content
  before insert or update or delete on public.clinical_notes
  for each row execute function public.guard_teaching_content_super_admin_only('case_level');

drop trigger if exists zz_guard_teaching_content on public.lab_results;
create trigger zz_guard_teaching_content
  before insert or update or delete on public.lab_results
  for each row execute function public.guard_teaching_content_super_admin_only('case_level');

drop trigger if exists zz_guard_teaching_content on public.vital_signs;
create trigger zz_guard_teaching_content
  before insert or update or delete on public.vital_signs
  for each row execute function public.guard_teaching_content_super_admin_only('case_level');

drop trigger if exists zz_guard_teaching_content on public.medical_orders;
create trigger zz_guard_teaching_content
  before insert or update or delete on public.medical_orders
  for each row execute function public.guard_teaching_content_super_admin_only('case_level');

drop trigger if exists zz_guard_teaching_content on public.imaging_studies;
create trigger zz_guard_teaching_content
  before insert or update or delete on public.imaging_studies
  for each row execute function public.guard_teaching_content_super_admin_only('case_level');

drop trigger if exists zz_guard_teaching_content on public.mar_administration_events;
create trigger zz_guard_teaching_content
  before insert or update or delete on public.mar_administration_events
  for each row execute function public.guard_teaching_content_super_admin_only('case_level');

drop trigger if exists zz_guard_teaching_content on public.mar_history_revisions;
create trigger zz_guard_teaching_content
  before insert or update or delete on public.mar_history_revisions
  for each row execute function public.guard_teaching_content_super_admin_only('case_level');

drop trigger if exists zz_guard_teaching_content on public.imaging_study_versions;
create trigger zz_guard_teaching_content
  before insert or update or delete on public.imaging_study_versions
  for each row execute function public.guard_teaching_content_super_admin_only('imaging_version');
