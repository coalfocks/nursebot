-- ============================================================================================================
-- NOT APPLIED to any shared database. DRAFT, PENDING POLICY REVIEW (PR 95). Do not apply to the shared/production
-- project until it has had a separate live review AND Cole's express approval (this is a policy change). Production
-- policy state and production row shapes have NOT been verified. Verified only on a throwaway local Postgres and the
-- isolated p95emr preview DB.
-- Requires 20261215050000_attempt_orders_write_scope.sql (which requires 20261215020000 and 20261214230000).
-- Tests: supabase/tests/run-attempt-orders-patient-room-scope.sh (pre/post/rollback/reapply + role matrix + digests).
-- Evidence (2026-12-15): local 1580-case matrix x4 phases, 74 owner gap cases closed, 0 other cases changed; preview
-- REST 352 cases pre/post 0 mismatches; browser QA qa 30/30, delay 11/11, drafts 12/12, orders --writes 36/36.
--
-- Closes the patient/room gap left by 20261215050000: that guard authorizes a learner/test_user write by the ATTEMPT
-- (owner + active) only, so the owning learner could insert an order/lab/imaging row on their own attempt carrying a
-- different patient_id, a different room/stage (incl. a sibling L&D stage that shares the same chart), or no room,
-- and could re-point an existing row to another patient/room/attempt.
--
-- New rule, evaluated AFTER the unchanged 20261215050000 checks, only for callers that are NOT privileged
-- (rooms_write_actor_allowed(): service role, no-JWT maintenance, Super Admin stay unchanged) and only on writes:
--   INSERT (medical_orders, lab_results, imaging_studies) with assignment_id set:
--     room_id  = student_room_assignments.room_id of that attempt (NULL room refused; sibling stage refused even
--                when it shares the chart: L&D 04 B attempt cannot take rows tagged L&D 04 A)
--     patient_id = the attempt room's chart: rooms.patient_id of the assignment room (direct id lookup, so archived
--                rooms keep working), or, only when that room has no forward link, the legacy back-link
--                patients.room_id = room (not deleted) - the same fallback the app uses (getPatientByRoomId).
--     lab_results.source_order_id (when set): parent order has the same patient_id and is either on the same
--                attempt or case-level (assignment_id NULL).
--   UPDATE of an attempt row (either side has assignment_id): assignment_id, patient_id, room_id must not change
--     (no moves); lab_results.source_order_id may be cleared, or changed only to a parent that passes the rule
--     above. Other columns are not re-judged: rows written before this migration are not evaluated retroactively.
--   imaging_study_versions (no patient/room column): INSERT under an attempt study requires the parent study to pass
--     the INSERT rule; UPDATE must not change study_id.
--   DELETE: unchanged (owner on an active attempt, as 20261215050000).
-- Refusal: SQLSTATE 42501, message prefix ATTEMPT_ORDER_SCOPE_MISMATCH (distinct from ATTEMPT_ORDERS_READ_ONLY,
-- which still comes first for non-owners, completed attempts and school admins).
-- Unchanged exemption: FK "assignment_id ... on delete set null" when an assignment is deleted.
--
-- Super Admin attempt rows are NOT validated for patient/room (decision: unchanged; Super Admin repairs/authoring,
-- see policy-review-attempt-orders.md open questions).
-- Additive only: replaces the guard function body (create or replace), adds one helper; triggers, policies,
-- grants and rows unchanged. Idempotent.
-- Rollback: supabase/rollbacks/20261215060000_attempt_orders_patient_room_scope.rollback.sql (restores the
-- 20261215050000 function body exactly and drops the helper).
-- ============================================================================================================

do $$
begin
  if to_regprocedure('public.attempt_orders_write_allowed(uuid)') is null
     or to_regprocedure('public.guard_attempt_orders_write_scope()') is null then
    raise exception 'apply 20261215050000_attempt_orders_write_scope.sql first';
  end if;
end $$;

-- True when (patient, room) is the attempt's own chart and room/stage. SECURITY DEFINER so rooms/patients RLS
-- cannot hide the link from the learner.
create or replace function public.attempt_orders_row_in_scope(p_assignment uuid, p_patient uuid, p_room bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_assignment is not null and p_patient is not null and p_room is not null and exists (
    select 1
    from public.student_room_assignments a
    join public.rooms r on r.id = a.room_id
    where a.id = p_assignment
      and a.room_id = p_room
      and (r.patient_id = p_patient
           or (r.patient_id is null
               and exists (select 1 from public.patients p
                           where p.id = p_patient and p.room_id = r.id and p.deleted_at is null)))
  );
$$;

revoke all on function public.attempt_orders_row_in_scope(uuid, uuid, bigint) from public, anon, authenticated;

comment on function public.attempt_orders_row_in_scope(uuid, uuid, bigint) is
  'PR 95: the row''s room_id is the attempt''s room (stage) and patient_id is that room''s chart (rooms.patient_id, or legacy patients.room_id when the room has no forward link).';

create or replace function public.guard_attempt_orders_write_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  mode text := coalesce(tg_argv[0], 'attempt');
  old_attempt text;
  new_attempt text;
  scope_ok boolean := true;
  src text;
  st record;
begin
  if public.rooms_write_actor_allowed() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if mode = 'attempt' then
    if tg_op <> 'INSERT' then old_attempt := to_jsonb(old) ->> 'assignment_id'; end if;
    if tg_op <> 'DELETE' then new_attempt := to_jsonb(new) ->> 'assignment_id'; end if;
    -- FK "on delete set null" after the assignment was deleted (authorized on student_room_assignments itself).
    if tg_op = 'UPDATE'
       and old_attempt is not null
       and new_attempt is null
       and not exists (select 1 from public.student_room_assignments a where a.id::text = old_attempt)
       and (to_jsonb(new) - array['assignment_id', 'updated_at', 'record_version'])
         = (to_jsonb(old) - array['assignment_id', 'updated_at', 'record_version']) then
      return new;
    end if;
  elsif mode = 'imaging_version' then
    -- A missing parent (cascade from an already-checked imaging_studies delete) is not an attempt write here.
    if tg_op <> 'INSERT' then
      select s.assignment_id::text into old_attempt from public.imaging_studies s where s.id = old.study_id;
    end if;
    if tg_op <> 'DELETE' then
      select s.assignment_id::text into new_attempt from public.imaging_studies s where s.id = new.study_id;
    end if;
  else
    raise exception 'guard_attempt_orders_write_scope: unknown mode %', mode;
  end if;

  if not ((old_attempt is null or public.attempt_orders_write_allowed(old_attempt::uuid))
          and (new_attempt is null or public.attempt_orders_write_allowed(new_attempt::uuid))) then
    raise exception using
      errcode = '42501',
      message = format('ATTEMPT_ORDERS_READ_ONLY: only the learner can change orders on their own active attempt (%s).', tg_table_name),
      hint = 'Reviewing, grading and assigning are not affected. Completed attempts are read-only.';
  end if;

  -- 20261215060000: the owning learner may only write rows for the attempt's own patient and room/stage.
  if mode = 'attempt' then
    if tg_op = 'INSERT' and new_attempt is not null then
      scope_ok := public.attempt_orders_row_in_scope(new_attempt::uuid,
        (to_jsonb(new) ->> 'patient_id')::uuid, (to_jsonb(new) ->> 'room_id')::bigint);
      src := to_jsonb(new) ->> 'source_order_id';
    elsif tg_op = 'UPDATE' and (old_attempt is not null or new_attempt is not null) then
      scope_ok := (to_jsonb(new) -> 'assignment_id') is not distinct from (to_jsonb(old) -> 'assignment_id')
              and (to_jsonb(new) -> 'patient_id') is not distinct from (to_jsonb(old) -> 'patient_id')
              and (to_jsonb(new) -> 'room_id') is not distinct from (to_jsonb(old) -> 'room_id');
      if (to_jsonb(new) -> 'source_order_id') is distinct from (to_jsonb(old) -> 'source_order_id') then
        src := to_jsonb(new) ->> 'source_order_id';
      end if;
    end if;
    -- lab_results.source_order_id: parent order on the same patient, same attempt or case-level.
    if scope_ok and src is not null and tg_table_name = 'lab_results' then
      scope_ok := not exists (select 1 from public.medical_orders o where o.id::text = src)
        or exists (select 1 from public.medical_orders o
                   where o.id::text = src
                     and o.patient_id::text = to_jsonb(new) ->> 'patient_id'
                     and (o.assignment_id is null or o.assignment_id::text = new_attempt));
    end if;
  elsif mode = 'imaging_version' then
    if tg_op = 'INSERT' and new_attempt is not null then
      select s.assignment_id, s.patient_id, s.room_id into st from public.imaging_studies s where s.id = new.study_id;
      scope_ok := public.attempt_orders_row_in_scope(st.assignment_id, st.patient_id, st.room_id::bigint);
    elsif tg_op = 'UPDATE' and (old_attempt is not null or new_attempt is not null) then
      scope_ok := new.study_id is not distinct from old.study_id;
    end if;
  end if;

  if scope_ok then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  raise exception using
    errcode = '42501',
    message = format('ATTEMPT_ORDER_SCOPE_MISMATCH: attempt rows must use the attempt''s own patient and room/stage and cannot be moved (%s).', tg_table_name),
    hint = 'Use the patient and room of the assignment being worked on. Existing rows cannot be re-pointed to another patient, room or attempt.';
end;
$$;

revoke all on function public.guard_attempt_orders_write_scope() from public, anon, authenticated;

comment on function public.guard_attempt_orders_write_scope() is
  'PR 95: learner attempt order rows are writable only by the owning learner on an active attempt (Super Admin, service role, no-JWT sessions exempt), and only for the attempt''s own patient and room/stage, without moves (20261215060000).';
