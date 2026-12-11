-- Rolls back 20261211150000_mar_case_version_provenance.sql. Non-destructive:
-- removes the guard trigger and function only. The assessment_case_key_version
-- column and the repair log are kept (they hold provenance and audit data); drop
-- them by hand only if you accept losing it. Values restored by the repair
-- script are reverted by its .down.sql, which must run BEFORE this file.
drop trigger if exists preserve_assignment_mar_case_version on public.student_room_assignments;
drop function if exists public.preserve_assignment_mar_case_version();
