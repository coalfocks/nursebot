-- Disposable native/Postgres test only, after the standard MAR fixture chain and teaching seed.
\set ON_ERROR_STOP on
create schema teaching_test;
create table teaching_test.results(name text,ok boolean);
create function teaching_test.read(actor text,patient uuid,room integer) returns jsonb language plpgsql as $$
declare result jsonb; begin
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 set local role authenticated;
 begin result:=public.get_school_teaching_mar(patient,room);
 exception when others then result:=jsonb_build_object('error',sqlstate); end;
 reset role; perform set_config('request.jwt.claims','',true); return result;
end $$;
-- Each stage is exact, not an arbitrary patient room or another sequence.
insert into teaching_test.results
select a||':'||r.room_number, (teaching_test.read(a,r.patient_id,r.id::integer)->>'status'='ready')
 and teaching_test.read(a,r.patient_id,r.id::integer)->'events'->0->>'medicationName'='Synthetic teaching marker '||r.room_number
 and jsonb_array_length(teaching_test.read(a,r.patient_id,r.id::integer)->'events')=1
from rooms r cross join unnest(array['b9100000-0000-4000-8000-000000000003','b9100000-0000-4000-8000-000000000004']) a
where r.room_number in ('201','L&D 04 A','L&D 04 B','L&D 04 C','L&D 05 A','L&D 05 B','L&D 05 C');
-- A helper assertion keeps returned data out of unrelated roles' output.
insert into teaching_test.results
select 'source:'||r.room_number,teaching_test.read('b9100000-0000-4000-8000-000000000003',r.patient_id,r.id::integer)->>'source'=s.expected
from rooms r join (values ('201','published'),('L&D 05 A','manual'),('L&D 05 B','saved-unpublished')) s(label,expected) on s.label=r.room_number;
insert into teaching_test.results select 'wrong patient',teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where room_number='205'),53)->>'error'='42501';
insert into teaching_test.results select 'other school private',teaching_test.read('b9100000-0000-4000-8000-000000000003',patient_id,id::integer)->>'error'='42501' from rooms where room_number='B-PRIV';
insert into teaching_test.results select 'non-school-admin:'||a,teaching_test.read(a,patient_id,53)->>'error'='42501' from rooms cross join unnest(array['b9100000-0000-4000-8000-000000000001','b9100000-0000-4000-8000-000000000006','b9100000-0000-4000-8000-000000000007']) a where room_number='201';
insert into teaching_test.results select 'missing exact room',teaching_test.read('b9100000-0000-4000-8000-000000000003',patient_id,null)->>'error'='42501' from rooms where room_number='201';
-- A real source with zero events is confirmed empty; it must not fall through to the shadow manual packet.
begin;
update mar_authored_case_versions set event_snapshot='[]' where room_id=53;
select case when teaching_test.read('b9100000-0000-4000-8000-000000000003',patient_id,53)->>'status'='empty' then true else null end as confirmed_empty from rooms where id=53 \gset
\if :confirmed_empty
\else
\quit 1
\endif
rollback;
insert into teaching_test.results values ('confirmed empty does not fall through',true);
-- Missing source is not confirmed empty.
insert into teaching_test.results select 'missing source',teaching_test.read('b9100000-0000-4000-8000-000000000003',patient_id,id::integer)->>'status'='missing' from rooms where room_number='202';
begin;
update rooms set is_active=false where id=53;
select (teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=53),53)->>'error'='42501') as inactive_denied \gset
\if :inactive_denied
\else
\quit 1
\endif
rollback;
insert into teaching_test.results values ('inactive room refused',true);
-- Saved-only history must exclude actual attempt events and even mislinked baseline events
-- naming a learner order. The selected teaching marker must remain the sole result.
insert into student_room_assignments(id,student_id,room_id,assigned_by,status,school_id)
values('95170000-0000-4000-8000-000000000001','b9100000-0000-4000-8000-000000000006',60,'b9100000-0000-4000-8000-000000000003','assigned','a0000000-0000-4000-8000-00000000000a');
insert into medical_orders(id,patient_id,room_id,assignment_id,override_scope,order_name)
select '95170000-0000-4000-8000-000000000002',patient_id,60,'95170000-0000-4000-8000-000000000001','assignment','Synthetic learner SECRET' from rooms where id=60;
insert into mar_administration_events(id,patient_id,room_id,assignment_id,case_version,occurrence_key,medication_name,status,source)
select '95170000-0000-4000-8000-000000000003',patient_id,60,'95170000-0000-4000-8000-000000000001','room-60-mar-v1','learner-secret','Synthetic learner SECRET','Given','learner_action' from rooms where id=60;
insert into mar_administration_events(id,patient_id,room_id,assignment_id,order_id,case_version,occurrence_key,medication_name,status,source)
select '95170000-0000-4000-8000-000000000004',patient_id,60,null,'95170000-0000-4000-8000-000000000002','room-60-mar-v1','mislinked-secret','Synthetic learner SECRET','Given','authored_scenario' from rooms where id=60;
insert into teaching_test.results
select 'no attempt data:'||a, jsonb_array_length(teaching_test.read(a,r.patient_id,60)->'events')=1
 and teaching_test.read(a,r.patient_id,60)::text not like '%SECRET%'
from rooms r cross join unnest(array['b9100000-0000-4000-8000-000000000003','b9100000-0000-4000-8000-000000000004']) a where r.id=60;
insert into teaching_test.results select 'existing functions unchanged',not exists(select 1 from teaching_manifest.functions f where pg_get_functiondef(f.oid) is distinct from f.definition);
insert into teaching_test.results select 'existing policies unchanged',(select digest from teaching_manifest.policies)=(select md5(coalesce(string_agg(to_jsonb(p)::text,'|' order by schemaname,tablename,policyname),'')) from pg_policies p);
select count(*) filter(where ok) as passed,count(*) as total from teaching_test.results;
select name from teaching_test.results where ok is distinct from true;
do $$ begin if exists(select 1 from teaching_test.results where ok is distinct from true) then raise exception 'Teaching MAR checks failed'; end if; end $$;
