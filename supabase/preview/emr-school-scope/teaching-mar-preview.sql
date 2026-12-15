-- Isolated synthetic p95emr ONLY. Add markers; never edit clinical source content.
begin;
-- Published markers and a colliding manual marker on 201 prove published precedence.
insert into public.mar_authored_case_versions(room_id,patient_id,school_id,case_version,order_snapshot,event_snapshot,content_hash,created_by)
select r.id,r.patient_id,r.school_id,'room-'||r.id||'-mar-v1','[]'::jsonb,
 jsonb_build_array(jsonb_build_object('occurrence_key','teaching-qa-published:'||r.id,'category','scheduled','medication_name','Synthetic teaching marker '||r.room_number,'status','Given','source','authored_scenario','relative_offset_hours',1)),
 'synthetic-teaching-qa','b9100000-0000-4000-8000-000000000001'
from public.rooms r where r.room_number in ('201','L&D 04 A','L&D 04 B','L&D 04 C','L&D 05 C')
on conflict(room_id,case_version) do nothing;
insert into public.manual_mar_packets(id,patient_id,room_id,case_version,revision,events,created_by)
select md5('teaching-qa-manual:'||r.id)::uuid,r.patient_id,r.id,'room-'||r.id||'-mar-v1',1,
 jsonb_build_array(jsonb_build_object('occurrenceKey','teaching-qa-manual:'||r.id,'category','scheduled','medicationName',case when r.room_number='201' then 'Synthetic shadow manual NOT selected' else 'Synthetic teaching marker '||r.room_number end,'status','Given','source','authored_scenario','relativeOffsetHours',2)),
 'b9100000-0000-4000-8000-000000000001'
from public.rooms r where r.room_number in ('201','L&D 05 A') on conflict(patient_id,room_id,case_version) do nothing;
insert into public.mar_administration_events(id,patient_id,room_id,assignment_id,case_version,occurrence_key,medication_name,status,relative_offset_hours,source)
select md5('teaching-qa-saved:'||r.id)::uuid,r.patient_id,r.id,null,'room-'||r.id||'-mar-v1','teaching-qa-saved',
 'Synthetic teaching marker '||r.room_number,'Given',3,'authored_scenario'
from public.rooms r where r.room_number='L&D 05 B' on conflict(id) do nothing;
notify pgrst,'reload schema';
commit;
