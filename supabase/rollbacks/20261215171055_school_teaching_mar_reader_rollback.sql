-- Roll back the teaching-view frontend first. No existing reader or policy changed.
drop function if exists public.get_school_teaching_mar(uuid,integer);
