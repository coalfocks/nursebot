-- ============================================================================================================
-- NOT APPLIED to any shared database. DRAFT, PENDING POLICY REVIEW (PR 95). Do not apply to the shared/production
-- project until it has had a separate live review AND Cole's express approval (this is a policy change). Production
-- policy state and production row shapes (lab_results.source_order_id usage, case-level orders) have NOT been
-- verified. Verified only on a throwaway local Postgres and the isolated p95emr preview DB.
-- Requires 20261215060000_attempt_orders_patient_room_scope.sql (release order: 050000 -> 060000 -> 070000).
-- Tests: supabase/tests/run-attempt-lab-source-order-scope.sh (pre/post/rollback/reapply + role matrix + digests).
--
-- Closes the lab-to-order gap left by 20261215060000: a learner/test_user lab_results row on their own active attempt
-- could name ANY case-level order of the same chart as its source_order_id, including a case-level order authored for
-- a SIBLING stage (assignment_id NULL, room_id = another L&D stage sharing the chart).
--
-- lab_results.source_order_id (real column, 20261103161841: uuid references medical_orders on delete set null, plus
-- unique (source_order_id, test_name) where source_order_id is not null and deleted_at is null) - new rule for the
-- parent order, only for callers that are NOT privileged (service role, no-JWT maintenance, Super Admin unchanged),
-- only when the lab row is an attempt row, and only on INSERT, or on an UPDATE that changes source_order_id:
--   parent.patient_id = row.patient_id (the row itself already = the attempt's chart + room/stage, 20261215060000)
--   AND either parent.assignment_id = row.assignment_id            (the learner's own attempt order; the app path)
--       or parent.assignment_id IS NULL and parent.room_id IS NULL  (chart-wide baseline order of the same chart)
--       or parent.assignment_id IS NULL and parent.room_id = the attempt's room (case-level order of the SAME stage)
--   A case-level parent on any other room (sibling L&D stage) is refused. NULL source_order_id is unchanged
--   (manual lab entries / instant labs write NULL). A source id that does not exist is left to the FK (23503).
-- Refusal: SQLSTATE 42501, message prefix ATTEMPT_ORDER_SCOPE_MISMATCH (same distinct message as 20261215060000).
-- Not re-judged: UPDATEs that keep source_order_id (status/value edits on legacy rows, incl. rows whose attempt room
-- is NULL), DELETEs, SELECT/RLS visibility, history views, all existing rows. No uniqueness rule is added (the real
-- schema already has lab_results_source_order_test_unique; repeat panels are distinct orders).
-- Additive only: replaces the guard function body (create or replace) and its comment; triggers, policies, grants,
-- indexes and rows unchanged. Idempotent.
-- Rollback: supabase/rollbacks/20261215070000_attempt_lab_source_order_scope.rollback.sql (restores the
-- 20261215060000 function body and comment exactly). Rollback order: 070000 -> 060000 -> 050000.
-- ============================================================================================================

do $$
begin
  if to_regprocedure('public.attempt_orders_row_in_scope(uuid, uuid, bigint)') is null
     or to_regprocedure('public.guard_attempt_orders_write_scope()') is null then
    raise exception 'apply 20261215060000_attempt_orders_patient_room_scope.sql first';
  end if;
end $$;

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
    -- lab_results.source_order_id: parent order on the same patient, and either the same attempt, or case-level
    -- for the whole chart (room_id NULL) or for the attempt's OWN stage (20261215070000: never a sibling stage).
    if scope_ok and src is not null and tg_table_name = 'lab_results' then
      scope_ok := not exists (select 1 from public.medical_orders o where o.id::text = src)
        or exists (select 1 from public.medical_orders o
                   join public.student_room_assignments a on a.id::text = new_attempt
                   where o.id::text = src
                     and o.patient_id::text = to_jsonb(new) ->> 'patient_id'
                     and (o.assignment_id = a.id
                          or (o.assignment_id is null and (o.room_id is null or o.room_id = a.room_id))));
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
  'PR 95: learner attempt order rows are writable only by the owning learner on an active attempt (Super Admin, service role, no-JWT sessions exempt), and only for the attempt''s own patient and room/stage, without moves (20261215060000); a lab''s source order must be the same attempt''s order or a case-level order of the same chart (chart-wide or the attempt''s own stage) (20261215070000).';
