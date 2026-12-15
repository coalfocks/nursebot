-- Approved single-attempt Clear. Requires PR95 attempt-order guards (050000–070000).
-- No reset/create, bulk operation, policy change or existing-row rewrite.
DO $$ BEGIN
  IF to_regprocedure('public.attempt_orders_write_allowed(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Apply reviewed PR95 attempt-order guards before selected Clear';
  END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS test_room_private;
REVOKE ALL ON SCHEMA test_room_private FROM PUBLIC, anon, authenticated;
CREATE TABLE test_room_private.clear_scope (
  backend integer NOT NULL, transaction_id bigint NOT NULL, actor uuid NOT NULL, assignment_id uuid NOT NULL,
  PRIMARY KEY (backend, transaction_id, actor, assignment_id)
);
REVOKE ALL ON test_room_private.clear_scope FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.test_room_clear_in_progress(p_assignment uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
 SELECT EXISTS (SELECT 1 FROM test_room_private.clear_scope c
 WHERE c.backend = pg_backend_pid() AND c.transaction_id = txid_current()
 AND c.actor = auth.uid() AND c.assignment_id = p_assignment);
$$;
REVOKE ALL ON FUNCTION public.test_room_clear_in_progress(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.test_room_clear_in_progress(uuid) TO authenticated;
-- Capability exists only inside the locked, owner-checked RPC and is removed before it returns.
CREATE OR REPLACE FUNCTION public.attempt_orders_write_allowed(p_assignment uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
 SELECT public.test_room_clear_in_progress(p_assignment) OR
 (auth.uid() IS NOT NULL AND EXISTS (
 SELECT 1 FROM public.student_room_assignments a JOIN public.profiles p ON p.id=a.student_id
 WHERE a.id=p_assignment AND a.student_id=auth.uid() AND p.role IN ('student','test_user')
 AND a.status IN ('assigned','in_progress','bedside')));
$$;
CREATE FUNCTION public.clear_test_user_sandbox_session(p_assignment_id uuid, p_room_id bigint) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid := auth.uid(); selected public.student_room_assignments%rowtype;
BEGIN
 IF actor IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=actor AND role='test_user') THEN
   RAISE EXCEPTION USING errcode='42501', message='TEST_CLEAR_TEST_USER_REQUIRED';
 END IF;
 IF p_assignment_id IS NULL OR p_room_id IS NULL THEN
   RAISE EXCEPTION USING errcode='22023', message='TEST_CLEAR_INVALID_REQUEST';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('llpc:' || actor::text,0));
 SELECT * INTO selected FROM public.student_room_assignments WHERE id=p_assignment_id FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('assignmentId',p_assignment_id,'roomId',p_room_id,'cleared',true,'alreadyAbsent',true); END IF;
 IF selected.student_id IS DISTINCT FROM actor OR selected.is_sandbox IS NOT TRUE OR selected.room_id IS DISTINCT FROM p_room_id THEN
   RAISE EXCEPTION USING errcode='42501', message='TEST_CLEAR_SESSION_NOT_FOUND';
 END IF;
 INSERT INTO test_room_private.clear_scope VALUES (pg_backend_pid(),txid_current(),actor,p_assignment_id);
 -- Delete SET NULL/non-FK children explicitly so no historical rows are orphaned or promoted to case-level.
 -- FK CASCADE removes frozen MAR, monitoring, feedback provenance and admin history for ONLY this assignment.
 DELETE FROM public.lab_results WHERE assignment_id=p_assignment_id;
 DELETE FROM public.medical_orders WHERE assignment_id=p_assignment_id;
 DELETE FROM public.vital_signs WHERE assignment_id=p_assignment_id;
 DELETE FROM public.clinical_notes WHERE assignment_id=p_assignment_id;
 DELETE FROM public.imaging_studies WHERE assignment_id=p_assignment_id;
 DELETE FROM public.chat_messages WHERE assignment_id=p_assignment_id;
 DELETE FROM public.student_room_assignments WHERE id=p_assignment_id AND student_id=actor AND is_sandbox IS TRUE AND room_id=p_room_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'TEST_CLEAR_NOT_CONFIRMED'; END IF;
 DELETE FROM test_room_private.clear_scope c WHERE c.backend=pg_backend_pid() AND c.transaction_id=txid_current() AND c.actor=auth.uid() AND c.assignment_id=p_assignment_id;
 RETURN jsonb_build_object('assignmentId',p_assignment_id,'roomId',p_room_id,'cleared',true,'alreadyAbsent',false);
END;
$$;
REVOKE ALL ON FUNCTION public.clear_test_user_sandbox_session(uuid,bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clear_test_user_sandbox_session(uuid,bigint) TO authenticated;
-- Room 101: Clear never starts or replaces an attempt and does not touch playback coverage.
-- The existing gated Library create RPC remains the only subsequent start path.

-- Retain the older completed guard if installed; no triggers or policies are added.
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
  if tg_op = 'DELETE' and public.test_room_clear_in_progress(nullif(to_jsonb(old)->>'assignment_id', '')::uuid) then return old; end if;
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

