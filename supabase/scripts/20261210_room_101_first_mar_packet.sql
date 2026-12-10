-- NOT RUN. One-time, ONLY with Cole's explicit approval, and only AFTER
-- supabase/migrations/20261210010000_manual_mar_publish_from_saved_history.sql
-- is applied. FALLBACK for the preferred path (an admin clicks
-- "Publish packet from saved history" in the Room 101 MAR editor).
--
-- Publishes the first manual MAR packet of Room 101 (rooms.id 119, ATSU-SOMA)
-- from the MAR history Connor saved on 2026-12-09 (scope
-- cca8db99-5fff-495a-835a-3d06df56e032:119:baseline, revision 1), through
-- publish_manual_mar_packet_from_history() acting as ACTOR_ID. Idempotent: a
-- fixed request ID; a rerun (or a rerun after the UI publish of the same
-- history) returns reused=true and writes nothing new. Refuses (nothing
-- committed) if the room, patient or school differ, if the history revision
-- moved (re-check the content and bump EXPECTED_HISTORY_REVISION), or if any
-- different packet already exists. Reads history; never writes it.
-- Undo (guarded): supabase/scripts/20261210_room_101_first_mar_packet.down.sql
begin;

do $$
declare
  -- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>
  -- PARAMETER: profiles.id of the super_admin (or ATSU-SOMA school_admin) this
  -- publish is attributed to in manual_mar_packet_audit. Connor (author of the
  -- saved history) is 270499f1-d684-4320-9f71-fd8c328fbaad.
  actor_id constant uuid := null /* ACTOR_ID */;
  -- <<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<
  target_room constant integer := 119 /* ROOM_ID */;
  target_patient constant uuid := 'cca8db99-5fff-495a-835a-3d06df56e032' /* PATIENT_ID */;
  expected_history_revision constant integer := 1 /* EXPECTED_HISTORY_REVISION */;
  request_id constant uuid := '6d3f1c2a-0119-4101-9a00-000000000119';
  target public.rooms%rowtype;
  actor_role text;
  result jsonb;
begin
  if actor_id is null then raise exception 'ACTOR_ID parameter is not set; nothing committed'; end if;
  select role into actor_role from public.profiles where id = actor_id;
  if actor_role is distinct from 'super_admin' and actor_role is distinct from 'school_admin' then
    raise exception 'actor % is %, expected super_admin or school_admin', actor_id, coalesce(actor_role, '<none>');
  end if;
  select * into target from public.rooms where id = target_room;
  if not found then raise exception 'room % does not exist', target_room; end if;
  if btrim(target.room_number) <> '101' then raise exception 'room % has room_number %, expected 101', target_room, target.room_number; end if;
  if target.patient_id is distinct from target_patient then raise exception 'room % patient is %, expected %', target_room, target.patient_id, target_patient; end if;
  if (select name from public.schools where id = target.school_id) is distinct from 'ATSU-SOMA' then raise exception 'room % is not an ATSU-SOMA room', target_room; end if;

  perform set_config('request.jwt.claim.sub', actor_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', actor_id, 'role', 'authenticated')::text, true);
  result := public.publish_manual_mar_packet_from_history(request_id, target_room, expected_history_revision, null);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);

  if not exists (select 1 from public.manual_mar_packets where room_id = target_room and patient_id = target_patient
                 and case_version = format('room-%s-mar-v1', target_room) and revision >= 1) then
    raise exception 'packet not present after publish; nothing committed';
  end if;
  raise notice 'room % first MAR packet: %', target_room, result;
end $$;

commit;
