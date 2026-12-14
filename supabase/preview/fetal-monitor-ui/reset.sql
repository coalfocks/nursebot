-- ISOLATED p89fm PREVIEW ONLY: wipe synthetic data; then re-run seed.sql.
truncate public.specialties, public.emr_monitoring_attempts, public.emr_monitoring_room_configs, public.vital_signs, public.clinical_notes, public.student_room_assignments, public.rooms, public.patients, public.profiles, public.schools cascade;
