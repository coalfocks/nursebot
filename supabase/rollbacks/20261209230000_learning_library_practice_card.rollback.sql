-- Rollback for 20261209230000_learning_library_practice_card.sql. Idempotent.
-- Removes only what that migration added. Practice attempts started from the
-- card (student_room_assignments rows, their manual MAR snapshots, grades,
-- feedback and their marker rows) are deliberately KEPT: they are learner
-- history and keep opening through /practice/:id (learning_library_practice_attempt
-- does not read video_id). video_id is set back to NOT NULL only when no card
-- marker (video_id IS NULL) exists; otherwise it stays nullable and a NOTICE says so.
-- To only switch the card off (keeping the schema), run
-- supabase/scripts/20261209_enable_learning_library_practice_card_room_101.down.sql instead.
-- Frontend note: after this rollback the card RPC is gone and the Learning
-- Library shows the card's "not available yet" state.
begin;
drop function if exists public.start_learning_library_practice_card(uuid);
drop function if exists public.get_learning_library_practice_card();
drop function if exists public.learning_library_practice_card_room(uuid);
drop table if exists public.learning_library_practice_card;
do $$
declare kept integer;
begin
  if to_regclass('public.learning_library_practice_attempts') is null then return; end if;
  select count(*) into kept from public.learning_library_practice_attempts where video_id is null;
  if kept = 0 then
    alter table public.learning_library_practice_attempts alter column video_id set not null;
    comment on column public.learning_library_practice_attempts.video_id is null;
  else
    raise notice 'kept learning_library_practice_attempts.video_id nullable: % card practice attempt marker(s) preserved', kept;
  end if;
end $$;
commit;
