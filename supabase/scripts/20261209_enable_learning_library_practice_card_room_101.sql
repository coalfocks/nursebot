-- DATA SCRIPT (not a migration). NOT RUN. Requires Cole's approval AND the
-- verified Room 101 id from Connor.
-- Run only AFTER 20261209230000_learning_library_practice_card.sql is applied.
-- Rollback: supabase/scripts/20261209_enable_learning_library_practice_card_room_101.down.sql
--
-- Points the single Learning Library practice card at Room 101 (fictional
-- beginner case, school ATSU-SOMA). Idempotent: re-running converges to one
-- enabled library-level row for that room.
--
-- Refuses (nothing committed): parameter not set, room missing, Room 00
-- (id 113 / room_number '00'), archived room (is_active = false), room number
-- not '101', room not owned by ATSU-SOMA.
-- A room WITHOUT a published manual MAR packet is accepted (NOTICE): the card
-- stays "not available yet" server-side until Connor publishes the packet.
--
-- NOTE: production already has an unrelated room_number '0101' (rooms.id = 30).
-- It is NOT Room 101 and is refused by the room_number check below.
begin;

do $$
declare
  -- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>
  -- PARAMETER: set to the verified Room 101 rooms.id Connor shares.
  room_101_id constant bigint := null /* ROOM_101_ID */;
  -- <<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<
  target public.rooms%rowtype;
  school_name text;
  n integer;
begin
  if room_101_id is null then
    raise exception 'ROOM_101_ID parameter is not set; nothing committed';
  end if;
  if room_101_id = 113 then
    raise exception 'Room 00 (id 113) must never be the practice card room';
  end if;
  select * into target from public.rooms where id = room_101_id;
  if not found then
    raise exception 'room % does not exist', room_101_id;
  end if;
  if btrim(target.room_number) = '00' then
    raise exception 'Room 00 must never be the practice card room';
  end if;
  if target.is_active is false then
    raise exception 'room % is archived (is_active = false)', room_101_id;
  end if;
  if btrim(target.room_number) <> '101' then
    raise exception 'room % has room_number %, expected 101', room_101_id, target.room_number;
  end if;
  select name into school_name from public.schools where id = target.school_id;
  if school_name is distinct from 'ATSU-SOMA' then
    raise exception 'room % belongs to school %, expected ATSU-SOMA', room_101_id, coalesce(school_name, '<none>');
  end if;
  if target.patient_id is null or not exists (
       select 1 from public.manual_mar_packets p where p.room_id = target.id and p.patient_id = target.patient_id) then
    raise notice 'room % has no published manual MAR packet yet: the card stays unavailable until it is published', room_101_id;
  end if;
  if target.available_school_ids is null then
    raise notice 'room % has available_school_ids NULL: only ATSU-SOMA learners in program % are eligible', room_101_id, target.learner_program;
  end if;

  insert into public.learning_library_practice_card(card_key, room_id, audience, enabled, approved_by, note)
  values ('library', room_101_id, 'student', true, 'Cole', 'Learning Library beginner practice card: Room 101')
  on conflict (card_key) do update
    set room_id = excluded.room_id, audience = excluded.audience, enabled = true,
        approved_by = excluded.approved_by, note = excluded.note, updated_at = now();

  select count(*) into n from public.learning_library_practice_card where enabled;
  if n <> 1 or not exists (select 1 from public.learning_library_practice_card
                           where card_key = 'library' and enabled and room_id = room_101_id) then
    raise exception 'expected exactly one enabled library-level card row for room %, got %', room_101_id, n;
  end if;
end $$;

commit;
