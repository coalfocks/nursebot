-- Independent p95stage synthetic DB only; never run against shared/production data.
begin;
update public.profiles set learner_program='medical' where id='16160000-0000-4000-8000-0000000000f1' and learner_program is null;
insert into public.emr_monitoring_room_configs(room_id,config,updated_by)
select r.id,jsonb_build_object('version',1,'enabled',true,'fetalChannelsEnabled',true,'seed',r.id,'stageDurationSec',1800,
 'fhr',jsonb_build_object('baselineBpm',case r.room_number when 'L&D 05 A' then 130 when 'L&D 05 B' then 140 else 150 end,'variability','moderate'),
 'maternal',jsonb_build_object('baselineBpm',84,'variabilityBpm',6),
 'contractions',jsonb_build_object('firstStartSec',90,'intervalSec',240,'durationSec',90,'peakActivity',60,'restingActivity',10,'count',null),
 'oximetry',null,'events','[]'::jsonb,'gaps','[]'::jsonb),'b9100000-0000-4000-8000-000000000001'
from rooms r where r.room_number in ('L&D 05 A','L&D 05 B','L&D 05 C');
create schema stage_qa;
create table stage_qa.attempts(n integer primary key,id uuid,room_id integer,is_sandbox boolean,finished boolean,future boolean);
insert into stage_qa.attempts
select n,('95a50000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
 case n when 1 then 59 when 2 then 60 when 3 then 60 when 4 then 61 when 5 then 59 when 6 then 60 when 7 then 60 else 61 end,
 n>=5,n in (2,6),n=4 from generate_series(1,8) n;
insert into public.student_room_assignments(id,student_id,room_id,assigned_by,status,school_id,is_sandbox,created_at,effective_date,window_start,case_key_version)
select q.id,case when q.is_sandbox then '16160000-0000-4000-8000-0000000000f1'::uuid else 'b9100000-0000-4000-8000-000000000006'::uuid end,q.room_id,
 'b9100000-0000-4000-8000-000000000001',case when q.future then 'assigned' else 'in_progress' end,
 'a0000000-0000-4000-8000-00000000000a',q.is_sandbox,now()-(10-q.n)*interval '1 hour',
 case when q.future then now()+interval '1 day' else now()-interval '1 day' end,
 case when q.future then now()+interval '1 day' else now()-interval '1 day' end,'room-'||q.room_id||'-mar-v1'
from stage_qa.attempts q;
insert into public.medical_orders(id,patient_id,room_id,assignment_id,override_scope,category,order_name,status,priority,ordered_by)
select md5('stage-order:'||q.id)::uuid,r.patient_id,q.room_id,q.id,'assignment','Medication',
 'Synthetic stage '||r.room_number||' attempt '||q.n,'Active','Routine','Synthetic QA'
from stage_qa.attempts q join rooms r on r.id=q.room_id;
insert into public.vital_signs(id,patient_id,room_id,assignment_id,override_scope,heart_rate,timestamp,oxygen_saturation)
select md5('stage-vitals:'||q.id)::uuid,r.patient_id,q.room_id,q.id,'assignment',100+q.n,now(),98
from stage_qa.attempts q join rooms r on r.id=q.room_id;
select set_config('request.jwt.claims','{"sub":"b9100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $$ declare q record; begin
 for q in select a.*,r.patient_id from stage_qa.attempts a join rooms r on r.id=a.room_id
 where not exists(select 1 from manual_mar_assignment_snapshots m where m.assignment_id=a.id) loop
  perform public.save_mar_history_atomic(gen_random_uuid(),q.patient_id,q.room_id,q.id,'room-'||q.room_id||'-mar-v1',0,
   jsonb_build_array(jsonb_build_object('occurrenceKey','synthetic-stage-attempt-'||q.n,
    'medicationName','Synthetic MAR attempt '||q.n,'category','scheduled','status','Given','source','authored_scenario','relativeOffsetHours',2)));
 end loop;
end $$;
select set_config('request.jwt.claims','',true);
commit;
-- Completion is a separate server-timestamped transition, retaining snapshots and feedback.
update public.student_room_assignments a set status='completed',grade=88,student_progress_note='Synthetic completed retry; preserve history.'
from stage_qa.attempts q where a.id=q.id and q.finished;
notify pgrst,'reload schema';
