-- Test Rooms: atomic reset of an ACTIVE sandbox session.
--
-- PROBLEM: the client reset ran seven separate calls (delete labs, orders, vitals, notes, imaging, chat, then the
-- assignment row) and created the replacement afterwards. A failure on any step left the original partly cleared (for
-- example labs gone but orders kept), and a failed replacement left no session at all. A completion landing between the
-- client's status check and its deletes could also be raced.
--
-- FIX: one SECURITY DEFINER function does all of it in ONE transaction. Any error rolls everything back, so the original
-- session and its rows are exactly as they were. It never touches a completed session: it locks the assignment row
-- (FOR UPDATE, serializing against completion) and refuses unless the row is the caller's own ACTIVE sandbox session
-- (assigned / in_progress / bedside, completed_at null).
--
-- ASSESSED WORK: an ACTIVE-looking row can already carry assessment (a stale row whose completion/grading landed late or
-- partly). The function refuses (TEST_RESET_ASSESSED_WORK) and deletes nothing when, under the same row lock, any of these
-- is set: grade (including 0), communication_score / mdm_score (including 0), saved feedback text, feedback_generated_at,
-- a non-blank feedback_error, nurse_feedback, feedback_status processing / completed / failed, student_progress_note,
-- completion_token_matched = true, or a communication_breakdown / mdm_breakdown holding any non-zero score, non-zero
-- cau_count or non-empty feedback. Ordinary sessions are unaffected: their real column defaults (checked against
-- production) are feedback_status 'pending', completion_token_matched false and a zero-score template in both breakdowns,
-- and none of those count as assessed. A grading write that commits first is seen here (the row lock is taken first);
-- one that arrives later finds the row gone (0 rows) because the delete holds the lock.
-- SCOPE: test_user only; only own is_sandbox rows; never classroom (is_sandbox = false) rows; never another user's rows.
-- The replacement is created in the same transaction through the existing creation paths (so every existing check still
-- applies): the Learning Library room (Room 101) through start_learning_library_test_room_practice (seven-video gate),
-- every other room through create_test_user_assignment_with_manual_snapshot (published MAR version + snapshot). If the
-- gate or the creation refuses, the whole reset rolls back.
-- REPLAY: if the reset committed but the response was lost, retrying with the same ids returns replayed=true and
-- changes nothing.
-- This function is NOT used for completed sessions (Reset on a completed session starts a fresh attempt and deletes
-- nothing); calling it on one raises TEST_RESET_SESSION_NOT_ACTIVE and changes nothing.
--
-- Rollback: supabase/rollbacks/20261215160000_test_room_atomic_active_reset_rollback.sql.

create or replace function public.reset_test_user_active_session(p_old_assignment_id uuid, p_new_assignment_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  old_row public.student_room_assignments%rowtype;
  new_row public.student_room_assignments%rowtype;
  is_library boolean;
  case_version text;
  created jsonb;
begin
  if actor is null then
    raise exception using errcode = '42501', message = 'TEST_RESET_AUTH_REQUIRED';
  end if;
  select role into actor_role from public.profiles where id = actor;
  if actor_role is distinct from 'test_user' then
    raise exception using errcode = '42501', message = 'TEST_RESET_TEST_USER_REQUIRED';
  end if;
  if p_old_assignment_id is null or p_new_assignment_id is null or p_old_assignment_id = p_new_assignment_id then
    raise exception using errcode = '22023', message = 'TEST_RESET_REQUEST_INVALID';
  end if;

  -- Same first lock the Library start takes (one start/reset per learner at a time); taken before any row lock.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('llpc:' || actor::text, 0));

  select * into old_row from public.student_room_assignments where id = p_old_assignment_id for update;
  if not found then
    -- Replay of a reset that already committed: the replacement exists and is this user's sandbox row. Nothing changes.
    select * into new_row from public.student_room_assignments where id = p_new_assignment_id;
    if found and new_row.student_id = actor and new_row.is_sandbox is true then
      return jsonb_build_object('assignmentId', new_row.id, 'roomId', new_row.room_id, 'replayed', true);
    end if;
    raise exception using errcode = '42501', message = 'TEST_RESET_SESSION_NOT_FOUND';
  end if;
  if old_row.student_id is distinct from actor or old_row.is_sandbox is not true then
    raise exception using errcode = '42501', message = 'TEST_RESET_SESSION_NOT_FOUND';
  end if;
  if old_row.status not in ('assigned', 'in_progress', 'bedside') or old_row.completed_at is not null then
    raise exception using errcode = '42501', message = 'TEST_RESET_SESSION_NOT_ACTIVE';
  end if;
  if old_row.grade is not null
     or old_row.communication_score is not null
     or old_row.mdm_score is not null
     or nullif(btrim(coalesce(old_row.feedback, '')), '') is not null
     or old_row.feedback_generated_at is not null
     or nullif(btrim(coalesce(old_row.feedback_error, '')), '') is not null
     or (old_row.nurse_feedback is not null and old_row.nurse_feedback <> 'null'::jsonb)
     or old_row.feedback_status::text in ('processing', 'completed', 'failed')
     or nullif(btrim(coalesce(old_row.student_progress_note, '')), '') is not null
     or old_row.completion_token_matched is true
     or (old_row.communication_breakdown is not null and jsonb_path_exists(old_row.communication_breakdown,
           '$.** ? (@.type() == "object" && (@.score != 0 || @.cau_count != 0 || @.feedback != ""))', '{}', true))
     or (old_row.mdm_breakdown is not null and jsonb_path_exists(old_row.mdm_breakdown,
           '$.** ? (@.type() == "object" && (@.score != 0 || @.cau_count != 0 || @.feedback != ""))', '{}', true))
  then
    raise exception using errcode = '42501', message = 'TEST_RESET_ASSESSED_WORK';
  end if;
  if exists (select 1 from public.student_room_assignments where id = p_new_assignment_id) then
    raise exception using errcode = '22023', message = 'TEST_RESET_REPLACEMENT_ID_IN_USE';
  end if;

  is_library := exists (
    select 1 from public.learning_library_test_room_attempts where assignment_id = p_old_assignment_id);

  -- Attempt rows of THIS session only (case-level rows have a null assignment_id and are never matched).
  delete from public.lab_results where assignment_id = p_old_assignment_id;
  delete from public.medical_orders where assignment_id = p_old_assignment_id;
  delete from public.vital_signs where assignment_id = p_old_assignment_id;
  delete from public.clinical_notes where assignment_id = p_old_assignment_id;
  delete from public.imaging_studies where assignment_id = p_old_assignment_id;
  delete from public.chat_messages where assignment_id = p_old_assignment_id;
  delete from public.student_room_assignments
   where id = p_old_assignment_id and student_id = actor and is_sandbox is true
     and status in ('assigned', 'in_progress', 'bedside') and completed_at is null;
  if not found then
    raise exception using errcode = '42501', message = 'TEST_RESET_SESSION_NOT_ACTIVE';
  end if;

  -- Replacement through the existing creation paths. Any refusal raises and rolls the whole reset back.
  if is_library then
    created := public.start_learning_library_test_room_practice(p_new_assignment_id);
    if created->>'assignmentId' is distinct from p_new_assignment_id::text then
      raise exception using errcode = 'P0001', message = 'TEST_RESET_REPLACEMENT_NOT_CREATED';
    end if;
  else
    case_version := public.get_mar_eligible_case_version(old_row.room_id::integer)->>'caseVersion';
    if nullif(btrim(case_version), '') is null then
      raise exception using errcode = '42501', message = 'TEST_RESET_NO_PUBLISHED_VERSION';
    end if;
    created := public.create_test_user_assignment_with_manual_snapshot(
      p_new_assignment_id, old_row.room_id::integer, case_version, now(), now(), null);
    if created->>'assignmentId' is distinct from p_new_assignment_id::text or (created->>'replayed')::boolean then
      raise exception using errcode = 'P0001', message = 'TEST_RESET_REPLACEMENT_NOT_CREATED';
    end if;
  end if;

  return jsonb_build_object('assignmentId', p_new_assignment_id, 'roomId', old_row.room_id, 'replayed', false,
    'library', is_library);
end;
$$;
revoke all on function public.reset_test_user_active_session(uuid, uuid) from public, anon;
grant execute on function public.reset_test_user_active_session(uuid, uuid) to authenticated;
comment on function public.reset_test_user_active_session(uuid, uuid) is
  'Test Rooms: atomically clears one ACTIVE own sandbox session and creates its replacement (one transaction; refuses completed sessions).';
