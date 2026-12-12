-- p85mon PREVIEW ONLY: fresh learner state (keeps users, rooms, seeded B/C assignments). Never run on a shared database.
delete from public.emr_monitoring_attempts;
delete from public.student_room_assignments where student_id = (select id from public.profiles where email = 'p85mon.testuser.a@example.test');
update public.student_room_assignments set status = 'assigned', completed_at = null;
update public.emr_monitoring_room_configs set config = jsonb_set(config, '{fhr,baselineBpm}', '140'), config_version = 1 where room_id = 2005;
