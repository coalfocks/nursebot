-- p85mon PREVIEW ONLY (p85mon-db). Never apply to a shared or production database.
--
-- Preview parity for student_room_assignments.created_at, which Test Rooms orders by to pick the room's
-- "Continue session" attempt (src/pages/TestRooms.tsx: .order('created_at', { ascending: false }), first row per room).
--
-- Production (repo migration 20250204050056_restructure_rooms_and_cases.sql) defines
--   created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
-- and 20261015180335 adds student_room_assignments_official_idx (student_id, created_at desc) where is_sandbox = false.
-- The real create_test_user_assignment_with_manual_snapshot (20261029173000) never sets created_at; it relies on that default.
-- The preview's base-schema.generated.sql (generated from TypeScript types) has no defaults, so every preview row had
-- created_at NULL, ORDER BY created_at DESC was a full tie, and Continue opened whichever row came first in heap order
-- (the oldest attempt).
--
-- This script: (1) restores the production defaults + index; (2) backfills ONLY rows whose created_at IS NULL with the
-- earliest timestamp the row already carries (least of effective_date, window_start, case_started_at, updated_at,
-- completed_at). For sandbox attempts that is the client effective_date written at creation; for seed rows it is the
-- seed's own insert-time case_started_at/updated_at. Nothing else on the row changes: the backfill runs with
-- session_replication_role = replica so updated_at, case timestamps, monitoring capture and MAR triggers do not fire.
-- Every repaired row is recorded in preview_parity.created_at_backfill (for the rollback).
-- Idempotent: re-running changes nothing once created_at is populated.
begin;

alter table public.student_room_assignments alter column created_at set default now();
alter table public.student_room_assignments alter column updated_at set default now();

create index if not exists student_room_assignments_official_idx
  on public.student_room_assignments (student_id, created_at desc)
  where is_sandbox = false;

create schema if not exists preview_parity;
revoke all on schema preview_parity from public;
create table if not exists preview_parity.created_at_backfill (
  assignment_id uuid primary key,
  old_created_at timestamptz,
  new_created_at timestamptz not null,
  repaired_at timestamptz not null default clock_timestamp()
);

-- Chronology guard: the derived creation order must agree with the server-side case_started_at order wherever both exist.
do $$
declare bad int;
begin
  select count(*) into bad
  from (
    select a.id, a.student_id, a.room_id, a.case_started_at,
           least(a.effective_date, a.window_start, a.case_started_at, a.updated_at, a.completed_at) as derived
    from public.student_room_assignments a
    where a.created_at is null and a.case_started_at is not null
  ) x
  join (
    select b.id, b.student_id, b.room_id, b.case_started_at,
           coalesce(b.created_at, least(b.effective_date, b.window_start, b.case_started_at, b.updated_at, b.completed_at)) as derived
    from public.student_room_assignments b
    where b.case_started_at is not null
  ) y on y.student_id = x.student_id and y.room_id = x.room_id and y.id <> x.id
  where (x.case_started_at < y.case_started_at) <> (x.derived < y.derived);
  if bad > 0 then
    raise exception 'PREVIEW_PARITY_CHRONOLOGY_MISMATCH: % pair(s) would reorder; not backfilling', bad;
  end if;
end $$;

set local session_replication_role = replica;

with repaired as (
  update public.student_room_assignments a
     set created_at = least(a.effective_date, a.window_start, a.case_started_at, a.updated_at, a.completed_at)
   where a.created_at is null
     and least(a.effective_date, a.window_start, a.case_started_at, a.updated_at, a.completed_at) is not null
  returning a.id, a.created_at
)
insert into preview_parity.created_at_backfill (assignment_id, old_created_at, new_created_at)
select id, null, created_at from repaired
on conflict (assignment_id) do nothing;

set local session_replication_role = origin;

do $$
declare left_null int;
begin
  select count(*) into left_null from public.student_room_assignments where created_at is null;
  if left_null > 0 then
    raise notice 'preview parity: % row(s) still have created_at NULL (no timestamp to derive from); left unchanged', left_null;
  end if;
end $$;

commit;

notify pgrst, 'reload schema';
