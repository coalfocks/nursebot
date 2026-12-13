-- p85mon PREVIEW ONLY. Removes the preview stand-ins (standins.sql) that the real MAR functions replace. Re-runnable.
\set ON_ERROR_STOP on
drop function if exists public.get_mar_eligible_case_version(integer);
drop function if exists public.get_manual_mar_readiness();
drop function if exists public.create_test_user_assignment_with_manual_snapshot(uuid, integer, text, timestamptz, timestamptz, timestamptz);
-- Preview blanket policies on student_room_assignments are replaced by the prod-verbatim policies from the fixture.
drop policy if exists assignments_read on public.student_room_assignments;
drop policy if exists assignments_update_own on public.student_room_assignments;
drop policy if exists assignments_delete_own_sandbox on public.student_room_assignments;
-- Prod trigger that 20261211150000 disables/enables during its backfill (mirrors supabase/tests/mar-case-version-provenance.pre.sql).
create or replace function public.update_updated_at_column() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
drop trigger if exists update_assignments_updated_at on public.student_room_assignments;
create trigger update_assignments_updated_at before update on public.student_room_assignments for each row execute function public.update_updated_at_column();
-- The generated base schema typed rooms.available_school_ids as text[] (from database.types.ts); production is uuid[]
-- (fixtures/learning-library-practice-schema.sql). The real MAR functions compare it with uuid school ids.
do $$ begin
  if (select udt_name from information_schema.columns where table_schema='public' and table_name='rooms' and column_name='available_school_ids') = '_text' then
    alter table public.rooms alter column available_school_ids type uuid[] using available_school_ids::uuid[];
  end if;
end $$;
-- 20261019100011 references auth.users(id). The preview has no GoTrue (the gateway does synthetic login), so a minimal
-- auth.users holding the synthetic profile ids stands in for it (FK target only).
create table if not exists auth.users (id uuid primary key);
insert into auth.users (id) select id from public.profiles on conflict do nothing;
-- The generated base schema typed student_room_assignments.effective_date as date; production is timestamptz
-- (fixtures/learning-library-practice-schema.sql). The real retry hardening compares it with the timestamptz argument.
do $$ begin
  if (select data_type from information_schema.columns where table_schema='public' and table_name='student_room_assignments' and column_name='effective_date') = 'date' then
    alter table public.student_room_assignments alter column effective_date type timestamptz using effective_date::timestamptz;
  end if;
end $$;
