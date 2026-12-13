-- p85mon PREVIEW ONLY: fresh learner state (keeps users, rooms, seeded B/C assignments). Never run on a shared database.
-- case_started_at is set-once, so the preview reset clears it with the timestamp trigger briefly disabled, then re-starts the
-- seeded B/C assignments so their monitoring attempts are captured at Case Start (20261212230000).
delete from public.emr_monitoring_attempts;
delete from public.student_room_assignments where student_id = (select id from public.profiles where email = 'p85mon.testuser.a@example.test');
delete from public.emr_monitoring_room_configs where room_id = 2006;
update public.emr_monitoring_room_configs set config = jsonb_set(config, '{fhr,baselineBpm}', '140'), config_version = 1 where room_id = 2005;
alter table public.student_room_assignments disable trigger student_room_assignments_case_timestamps;
update public.student_room_assignments set status = 'assigned', completed_at = null, case_started_at = null;
alter table public.student_room_assignments enable trigger student_room_assignments_case_timestamps;
update public.student_room_assignments set status = 'in_progress';
-- Real MAR (mar-real/apply.sh): the test_user's snapshots went with their assignments (FK cascade). Drop any extra synthetic
-- packet versions a QA run published for SYN-LD05A/SYN-NOMON; then re-run mar-real/50-seed-mar.sql to restore the 4-event packets:
--   docker exec -i p85mon-db psql -U postgres < supabase/preview/emr-flow/mar-real/50-seed-mar.sql
delete from public.manual_mar_packets p where p.room_id in (2005, 2006)
  and p.id not in ('3a000000-0000-4000-8000-000000002005', '3a000000-0000-4000-8000-000000002006')
  and not exists (select 1 from public.manual_mar_assignment_snapshots s where s.source_packet_id = p.id);
