-- ISOLATED PREVIEW ONLY. Wipes every linked run, attempt, ledger row and the stage assignments they created, so the demo can be replayed.
-- Runs as the function owner with triggers disabled (the ledger is immutable for everyone else). Never install this on a shared database.
create or replace function public.linked_preview_reset() returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  set local session_replication_role = replica;
  delete from public.student_room_assignments where id in (select assignment_id from public.linked_case_stage_attempts);
  delete from public.linked_case_ledger;
  delete from public.linked_case_stage_attempts;
  delete from public.linked_case_runs;
end $$;
revoke all on function public.linked_preview_reset() from public, anon, authenticated;
grant execute on function public.linked_preview_reset() to service_role;
