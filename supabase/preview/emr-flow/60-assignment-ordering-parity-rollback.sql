-- p85mon PREVIEW ONLY. Reverts 60-assignment-ordering-parity.sql on p85mon-db.
-- Restores created_at to its recorded pre-repair value (NULL) for exactly the rows the forward script backfilled,
-- without firing row triggers, then drops the defaults/index the forward script added. Re-runnable.
begin;

set local session_replication_role = replica;
do $$
begin
  if to_regclass('preview_parity.created_at_backfill') is not null then
    update public.student_room_assignments a
       set created_at = b.old_created_at
      from preview_parity.created_at_backfill b
     where b.assignment_id = a.id and a.created_at is not distinct from b.new_created_at;
  end if;
end $$;
set local session_replication_role = origin;

alter table public.student_room_assignments alter column created_at drop default;
alter table public.student_room_assignments alter column updated_at drop default;
drop index if exists public.student_room_assignments_official_idx;
drop table if exists preview_parity.created_at_backfill;
drop schema if exists preview_parity;

commit;

notify pgrst, 'reload schema';
