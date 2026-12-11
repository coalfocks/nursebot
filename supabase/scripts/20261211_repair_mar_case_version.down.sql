-- Undo for 20261211_repair_mar_case_version.sql: puts back the exact prior
-- case_key_version recorded in mar_case_version_repair_log for rows that still
-- hold the restored value, then removes those log rows. Run BEFORE the schema
-- rollback. Re-runnable.
begin;
do $$
declare v_n integer;
begin
  if to_regclass('public.mar_case_version_repair_log') is null then raise notice 'nothing to undo'; return; end if;
  alter table public.student_room_assignments disable trigger preserve_assignment_mar_case_version;
  alter table public.student_room_assignments disable trigger update_assignments_updated_at;
  update public.student_room_assignments a
     set case_key_version = l.prior_case_key_version
    from public.mar_case_version_repair_log l
   where l.assignment_id = a.id and a.case_key_version = l.restored_case_key_version;
  get diagnostics v_n = row_count;
  delete from public.mar_case_version_repair_log;
  alter table public.student_room_assignments enable trigger update_assignments_updated_at;
  alter table public.student_room_assignments enable trigger preserve_assignment_mar_case_version;
  raise notice 'restored % assignment(s)', v_n;
end $$;
commit;
