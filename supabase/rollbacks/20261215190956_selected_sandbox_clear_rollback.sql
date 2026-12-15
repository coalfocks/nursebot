-- Stop frontend Clear before rollback. Historical deleted data cannot be reconstructed by DDL rollback.
DROP FUNCTION IF EXISTS public.clear_test_user_sandbox_session(uuid,bigint);
CREATE OR REPLACE FUNCTION public.attempt_orders_write_allowed(p_assignment uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM public.student_room_assignments a JOIN public.profiles p ON p.id=a.student_id
 WHERE a.id=p_assignment AND a.student_id=auth.uid() AND p.role IN ('student','test_user') AND a.status IN ('assigned','in_progress','bedside'));
$$;
-- Completed student attempts are read-only at the database boundary. Educator
-- roles retain audit/edit access; UI hiding is only a usability layer.
create or replace function public.guard_completed_assignment_emr_write()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  target_assignment uuid;
  assignment_status text;
  actor_role text;
begin
  if tg_op = 'DELETE' then
    target_assignment := nullif(to_jsonb(old)->>'assignment_id', '')::uuid;
  else
    target_assignment := nullif(to_jsonb(new)->>'assignment_id', '')::uuid;
  end if;

  if target_assignment is null or auth.uid() is null then
    if tg_op = 'DELETE' then return old; else return new; end if;
  end if;

  select status into assignment_status
  from public.student_room_assignments
  where id = target_assignment;

  if assignment_status <> 'completed' then
    if tg_op = 'DELETE' then return old; else return new; end if;
  end if;

  select role into actor_role from public.profiles where id = auth.uid();
  if actor_role in ('super_admin', 'school_admin') then
    if tg_op = 'DELETE' then return old; else return new; end if;
  end if;

  raise exception 'COMPLETED_ASSIGNMENT_READ_ONLY'
    using errcode = '42501',
          detail = 'Student EMR writes are disabled after assignment completion.';
end;
$$;


DROP FUNCTION public.test_room_clear_in_progress(uuid);
DROP TABLE test_room_private.clear_scope;
