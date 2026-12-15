-- Rollback for 20261215050000_attempt_orders_write_scope.sql (PR 95, attempt orders write scope).
-- No data to restore: the migration changed no rows. Drops only the objects it created; restores the earlier
-- behaviour (attempt order rows guarded by RLS "allow authenticated write" + guard_completed_assignment_emr_write).
-- Roll this back BEFORE 20261215020000 / 20261214230000 if those are also being rolled back.
drop trigger if exists zz_guard_attempt_orders on public.medical_orders;
drop trigger if exists zz_guard_attempt_orders on public.lab_results;
drop trigger if exists zz_guard_attempt_orders on public.imaging_studies;
drop trigger if exists zz_guard_attempt_orders on public.imaging_study_versions;
drop function if exists public.guard_attempt_orders_write_scope();
drop function if exists public.attempt_orders_write_allowed(uuid);
