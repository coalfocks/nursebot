-- NOT RUN. Undo of the Room 101 (rooms.id 119) first manual MAR packet, ONLY
-- with Cole's explicit approval. Guarded: refuses (nothing committed) once the
-- packet was edited (revision > 1) or once any assignment (Test Room, Learning
-- Library practice, formal) was created on its case version, because those
-- learners hold an immutable snapshot of it. Deletes only the packet (its
-- manual_mar_packet_audit rows cascade) and the authored case version(s)
-- published from it. The saved MAR history (mar_administration_events,
-- mar_history_revisions, mar_save_operations) is never touched, so the editor
-- reopens it and "Publish packet from saved history" is available again.
-- Afterwards the Learning Library card for Room 101 is "not available" again.
begin;

do $$
declare
  target_room constant integer := 119 /* ROOM_ID */;
  target_patient constant uuid := 'cca8db99-5fff-495a-835a-3d06df56e032' /* PATIENT_ID */;
  packet public.manual_mar_packets%rowtype;
begin
  select * into packet from public.manual_mar_packets
   where room_id = target_room and patient_id = target_patient and case_version = format('room-%s-mar-v1', target_room);
  if not found then raise notice 'room % has no first MAR packet; nothing to undo', target_room; return; end if;
  if (select count(*) from public.manual_mar_packets where room_id = target_room) <> 1 then
    raise exception 'room % has more than one packet; refusing', target_room;
  end if;
  if packet.revision <> 1 then raise exception 'packet % was edited (revision %); refusing', packet.id, packet.revision; end if;
  if exists (select 1 from public.manual_mar_assignment_snapshots where source_packet_id = packet.id)
     or exists (select 1 from public.student_room_assignments where room_id = target_room and case_key_version = packet.case_version) then
    raise exception 'assignments already use packet %; refusing', packet.id;
  end if;
  delete from public.mar_authored_case_versions where room_id = target_room and source_packet_id = packet.id;
  delete from public.manual_mar_packets where id = packet.id;
  raise notice 'room % first MAR packet % removed; saved history untouched', target_room, packet.id;
end $$;

commit;
