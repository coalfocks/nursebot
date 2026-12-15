-- Isolated p95emr synthetic markers ONLY. Normalize the old QA fixtures to
-- positive hours prior and explicit teaching provenance, never real histories.
begin;
select set_config('request.jwt.claims','{"sub":"b9100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
with corrected as (
 select v.room_id,v.case_version,jsonb_build_array(jsonb_build_object(
  'medication_name','Synthetic teaching marker '||r.room_number,'status','Given',
  'source','authored_scenario','relative_offset_hours',1,
  'occurrence_key','teaching-qa-published:'||r.id,'category','scheduled')) events
 from public.mar_authored_case_versions v join public.rooms r on r.id=v.room_id and r.patient_id=v.patient_id
 where v.content_hash='synthetic-teaching-qa'
 and r.room_number in ('201','L&D 04 A','L&D 04 B','L&D 04 C','L&D 05 C')
 and v.case_version='room-'||r.id||'-mar-v1'
 and v.event_snapshot->0->>'medication_name'='Synthetic teaching marker '||r.room_number
)
update public.mar_authored_case_versions v set event_snapshot=c.events,
 content_hash=encode(extensions.digest(convert_to(v.order_snapshot::text||':'||c.events::text,'utf8'),'sha256'),'hex')
from corrected c where v.room_id=c.room_id and v.case_version=c.case_version;
-- Existing manual/saved QA markers are refreshed through their normal save APIs.
do $$ declare r record; packet record; rev integer; begin
 for r in select id,patient_id,room_number from public.rooms where room_number in ('201','L&D 05 A') loop
  select * into packet from public.manual_mar_packets p where p.id=md5('teaching-qa-manual:'||r.id)::uuid
    and p.room_id=r.id and p.patient_id=r.patient_id and p.case_version='room-'||r.id||'-mar-v1';
  if found and packet.events->0->>'medicationName' in ('Synthetic shadow manual NOT selected','Synthetic teaching marker L&D 05 A') then
   perform public.save_manual_mar_packet(gen_random_uuid(),r.patient_id,r.id::integer,packet.case_version,packet.revision,
    jsonb_build_array(jsonb_build_object('medicationName',packet.events->0->>'medicationName',
     'occurrenceKey','teaching-qa-manual:'||r.id,'category','scheduled','status','Given','source','authored_scenario','relativeOffsetHours',2)));
  end if;
 end loop;
 for r in select id,patient_id from public.rooms where room_number='L&D 05 B' loop
  if exists(select 1 from public.mar_administration_events e where e.id=md5('teaching-qa-saved:'||r.id)::uuid
    and e.patient_id=r.patient_id and e.room_id=r.id and e.assignment_id is null
    and e.medication_name='Synthetic teaching marker L&D 05 B') then
   select coalesce(max(revision),0) into rev from public.mar_history_revisions h where h.patient_id=r.patient_id and h.room_id=r.id and h.assignment_id is null;
   perform public.save_mar_history_atomic(gen_random_uuid(),r.patient_id,r.id::integer,null,'room-'||r.id||'-mar-v1',rev,
    '[{"occurrenceKey":"teaching-qa-saved","medicationName":"Synthetic teaching marker L&D 05 B","category":"scheduled","status":"Given","source":"authored_scenario","relativeOffsetHours":3}]'::jsonb);
  end if;
 end loop;
end $$;
select set_config('request.jwt.claims','',true);
notify pgrst,'reload schema';
commit;
