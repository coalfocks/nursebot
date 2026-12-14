-- ISOLATED p90hdr PREVIEW ONLY: wipe synthetic data; then re-run seed.sql + seed-new-attempts.sql + seed-casebuilder.sql.
truncate public.clinical_notes, public.vital_signs, public.medical_orders, public.student_room_assignments, public.rooms, public.patients, public.case_blueprints, public.profiles, public.schools cascade;
