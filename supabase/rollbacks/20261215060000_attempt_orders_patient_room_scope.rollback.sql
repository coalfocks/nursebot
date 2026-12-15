-- Rollback for 20261215060000_attempt_orders_patient_room_scope.sql (NOT APPLIED to any shared database).
-- Restores the 20261215050000 guard function body EXACTLY (lines 78-134 of that migration, verbatim) and drops the
-- 20261215060000 helper. Triggers zz_guard_attempt_orders are untouched (same function name), so the
-- 20261215050000 behaviour (owner + active attempt, no patient/room check) is back. No row is changed.
-- Rollback order: this file first; then, only if 20261215050000 itself must go,
-- supabase/rollbacks/20261215050000_attempt_orders_write_scope.rollback.sql.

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

  if (old_attempt is null or public.attempt_orders_write_allowed(old_attempt::uuid))
     and (new_attempt is null or public.attempt_orders_write_allowed(new_attempt::uuid)) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  raise exception using
    errcode = '42501',
    message = format('ATTEMPT_ORDERS_READ_ONLY: only the learner can change orders on their own active attempt (%s).', tg_table_name),
    hint = 'Reviewing, grading and assigning are not affected. Completed attempts are read-only.';
end;
$$;

revoke all on function public.guard_attempt_orders_write_scope() from public, anon, authenticated;

comment on function public.guard_attempt_orders_write_scope() is
  'PR 95: learner attempt order rows are writable only by the owning learner on an active attempt, Super Admin, the service role or sessions without an end-user JWT.';

drop function if exists public.attempt_orders_row_in_scope(uuid, uuid, bigint);
