-- ISOLATED p87vit PREVIEW ONLY. Brings the generated base schema closer to production for the columns the vitals
-- flowsheet touches (base-schema.generated.sql types vital_signs.timestamp as text; production is timestamptz).
\set ON_ERROR_STOP on
alter table public.vital_signs alter column timestamp type timestamptz using timestamp::timestamptz;
alter table public.vital_signs alter column timestamp set not null;
alter table public.vital_signs alter column created_at set default now();
alter table public.vital_signs alter column updated_at set default now();
alter table public.vital_signs add column if not exists timeline_entry_id text;
alter table public.vital_signs add column if not exists relative_offset_hours integer;
alter table public.rooms add column if not exists continues_from bigint;
-- columns newer than the generated types used by the seed
alter table public.profiles add column if not exists learner_program text;
alter table public.rooms add column if not exists learner_program text;
alter table public.student_room_assignments add column if not exists learner_program text;
alter table public.student_room_assignments add column if not exists is_sandbox boolean default false;
alter table public.patients add column if not exists weight_kg numeric;
alter table public.patients add column if not exists code_status text;
alter table public.patients add column if not exists service text;
alter table public.patients add column if not exists attending_physician text;
alter table public.patients add column if not exists admission_date date;
alter table public.patients add column if not exists room_id bigint;
alter table public.rooms add column if not exists available_school_ids uuid[];
-- production's updated_at trigger (20251119220436_create_emr_tables.sql) — required to reproduce the Overview bug
create or replace function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end; $$;
drop trigger if exists vital_signs_set_updated_at on public.vital_signs;
create trigger vital_signs_set_updated_at before update on public.vital_signs for each row execute function public.set_updated_at();
-- production RLS on vital_signs (verbatim from 20251119220436_create_emr_tables.sql) so the flowsheet migration's
-- additive restrictive policy is exercised against the same permissive policies as production
alter table public.vital_signs enable row level security;
drop policy if exists "allow authenticated read" on public.vital_signs;
drop policy if exists "allow authenticated write" on public.vital_signs;
create policy "allow authenticated read" on public.vital_signs for select using (auth.role() = 'authenticated');
create policy "allow authenticated write" on public.vital_signs for all using (auth.role() = 'authenticated');
