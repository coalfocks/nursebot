-- Rollback for 20261215030000_teaching_chart_patient_write_guard.sql (PR 93 item 17). Roll back item 17 BEFORE
-- item 16 (20261215020000) and item 13 (20261214230000). Removes only objects created by item 17; no data changes.
drop trigger if exists zz_guard_teaching_chart_patient on public.patients;
drop function if exists public.guard_teaching_chart_patient();
drop function if exists public.patient_teaching_chart_ids(uuid[]);
drop function if exists public.patient_is_teaching_chart(uuid);
