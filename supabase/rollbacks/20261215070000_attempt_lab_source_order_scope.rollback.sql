-- Rollback for 20261215070000_attempt_lab_source_order_scope.sql (NOT APPLIED to any shared database).
-- Restores the 20261215060000 guard function body and comment EXACTLY (lines 79-176 of that migration, verbatim).
-- Triggers zz_guard_attempt_orders are untouched (same function name), so the 20261215060000 behaviour (lab source
-- order: same patient, same attempt or ANY case-level order) is back. No row, index or column is changed.
-- Rollback order: this file first; then, only if needed, the 20261215060000 rollback, then the 20261215050000 one.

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
