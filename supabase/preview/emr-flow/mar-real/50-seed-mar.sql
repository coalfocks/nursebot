-- p85mon PREVIEW ONLY. Synthetic PLACEHOLDER MAR packets (4 events, distinct offsets) for SYN-LD05A (2005) and SYN-NOMON (2006),
-- written into the real manual_mar_packets table. No real clinical content. Re-runnable: replaces only these two synthetic packets
-- while no assignment snapshot references them; existing assignment snapshots are never touched.
\set ON_ERROR_STOP on
update public.rooms set school_id = '5c000000-0000-4000-8000-000000000001' where id in (2005, 2006) and school_id is null;
insert into public.manual_mar_packets (id, patient_id, room_id, case_version, revision, events, created_by)
select v.id::uuid, v.patient_id::uuid, v.room_id, 'syn-mar-v1', 1, v.events::jsonb, 'a0000000-0000-4000-8000-0000000000e1'
from (values
 ('3a000000-0000-4000-8000-000000002005', '9a000000-0000-4000-8000-000000002005', 2005, $j$[
  {"occurrenceKey":"syn-ld05a-1","medicationName":"PLACEHOLDER Med A","orderedDose":"PLACEHOLDER dose","administeredDose":"PLACEHOLDER dose","frequency":"PLACEHOLDER","route":"PO","category":"scheduled","status":"Given","relativeOffsetHours":1,"source":"authored_scenario","reason":"PLACEHOLDER synthetic event 1"},
  {"occurrenceKey":"syn-ld05a-2","medicationName":"PLACEHOLDER Med B","orderedDose":"PLACEHOLDER dose","administeredDose":"PLACEHOLDER dose","frequency":"PLACEHOLDER","route":"IV","category":"one_time","status":"Given","relativeOffsetHours":4,"source":"authored_scenario","reason":"PLACEHOLDER synthetic event 2"},
  {"occurrenceKey":"syn-ld05a-3","medicationName":"PLACEHOLDER Med C","orderedDose":"PLACEHOLDER dose","administeredDose":"PLACEHOLDER dose","frequency":"PLACEHOLDER","route":"PO","category":"prn","status":"Held","relativeOffsetHours":8,"source":"authored_scenario","reason":"PLACEHOLDER synthetic event 3"},
  {"occurrenceKey":"syn-ld05a-4","medicationName":"PLACEHOLDER Med D","orderedDose":"PLACEHOLDER dose","administeredDose":"PLACEHOLDER dose","frequency":"PLACEHOLDER","route":"IV","category":"infusion","status":"Started","relativeOffsetHours":12,"source":"authored_scenario","reason":"PLACEHOLDER synthetic event 4"}]$j$),
 ('3a000000-0000-4000-8000-000000002006', '9a000000-0000-4000-8000-000000002006', 2006, $j$[
  {"occurrenceKey":"syn-nomon-1","medicationName":"PLACEHOLDER Control Med A","orderedDose":"PLACEHOLDER dose","administeredDose":"PLACEHOLDER dose","frequency":"PLACEHOLDER","route":"PO","category":"scheduled","status":"Given","relativeOffsetHours":2,"source":"authored_scenario","reason":"PLACEHOLDER control event 1"},
  {"occurrenceKey":"syn-nomon-2","medicationName":"PLACEHOLDER Control Med B","orderedDose":"PLACEHOLDER dose","administeredDose":"PLACEHOLDER dose","frequency":"PLACEHOLDER","route":"IV","category":"one_time","status":"Given","relativeOffsetHours":6,"source":"authored_scenario","reason":"PLACEHOLDER control event 2"},
  {"occurrenceKey":"syn-nomon-3","medicationName":"PLACEHOLDER Control Med C","orderedDose":"PLACEHOLDER dose","administeredDose":"PLACEHOLDER dose","frequency":"PLACEHOLDER","route":"PO","category":"prn","status":"Refused","relativeOffsetHours":10,"source":"authored_scenario","reason":"PLACEHOLDER control event 3"},
  {"occurrenceKey":"syn-nomon-4","medicationName":"PLACEHOLDER Control Med D","orderedDose":"PLACEHOLDER dose","administeredDose":"PLACEHOLDER dose","frequency":"PLACEHOLDER","route":"IV","category":"infusion","status":"Started","relativeOffsetHours":16,"source":"authored_scenario","reason":"PLACEHOLDER control event 4"}]$j$)
) v(id, patient_id, room_id, events)
on conflict (id) do update set revision = excluded.revision, events = excluded.events, case_version = excluded.case_version, updated_at = now()
  where not exists (select 1 from public.manual_mar_assignment_snapshots s where s.source_packet_id = excluded.id);
select public.manual_mar_validate_events(events) from public.manual_mar_packets where room_id in (2005, 2006);
