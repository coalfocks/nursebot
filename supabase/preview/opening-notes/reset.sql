-- ISOLATED p88notes PREVIEW ONLY: wipe synthetic data; then re-run seed.sql (and demo.sql unless BARE=1).
truncate public.emr_opening_note_attempts, public.emr_opening_note_revisions, public.emr_opening_note_sets, public.clinical_notes, public.vital_signs, public.student_room_assignments, public.rooms, public.patients, public.profiles, public.schools cascade;
