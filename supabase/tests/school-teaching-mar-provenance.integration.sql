-- Disposable native Postgres only. Save through the real public APIs, never patch reader inputs.
\set ON_ERROR_STOP on
create function teaching_test.save_history(room integer,version text,events jsonb) returns jsonb language plpgsql as $$
declare result jsonb; patient uuid; rev integer; begin
 select patient_id into patient from rooms where id=room;
 select coalesce(max(revision),0) into rev from mar_history_revisions where patient_id=patient and room_id=room and assignment_id is null;
 perform set_config('request.jwt.claims','{"sub":"b9100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
 set local role authenticated;
 result:=public.save_mar_history_atomic(gen_random_uuid(),patient,room,null,version,rev,events);
 reset role;perform set_config('request.jwt.claims','',true); return result;
end $$;
create function teaching_test.save_packet(room integer,events jsonb) returns jsonb language plpgsql as $$
declare result jsonb; patient uuid; rev integer; begin
 select patient_id into patient from rooms where id=room;
 select coalesce(max(revision),0) into rev from manual_mar_packets where patient_id=patient and room_id=room and case_version='room-'||room||'-mar-v1';
 perform set_config('request.jwt.claims','{"sub":"b9100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
 set local role authenticated;
 result:=public.save_manual_mar_packet(gen_random_uuid(),patient,room,'room-'||room||'-mar-v1',rev,events);
 reset role;perform set_config('request.jwt.claims','',true); return result;
end $$;
create table teaching_test.provenance_results(name text,ok boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v1','[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->>'status'='ready' and teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->'events'->0->>'relativeOffsetHours'='4') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->>'status'='ready' and teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->'events'->0->>'relativeOffsetHours'='4')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('positive hours prior accepted', :'ok'::boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v0','[{"medicationName": "Synthetic old v0", "occurrenceKey": "provenance:Synthetic old v0", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario"}]'::jsonb);
select teaching_test.save_history(54,'room-54-mar-v1','[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario"}]'::jsonb);
select coalesce(((jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->'events')=1 and teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->'events'->0->>'medicationName'='Synthetic exact v1') and (jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->'events')=1 and teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->'events'->0->>'medicationName'='Synthetic exact v1')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('saved v1 excludes old v0', :'ok'::boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v0','[{"medicationName": "Synthetic old v0", "occurrenceKey": "provenance:Synthetic old v0", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->>'status'='missing') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->>'status'='missing')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('old version alone is not empty canonical history', :'ok'::boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v1','[]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->>'status'='empty') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->>'status'='empty')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('genuine saved empty canonical source', :'ok'::boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v1','[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "learner"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->>'status'='unavailable') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->>'status'='unavailable')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('saved source learner', :'ok'::boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v1','[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "manual_packet"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->>'status'='unavailable') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->>'status'='unavailable')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('saved source manual_packet', :'ok'::boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v1','[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "unrecognized"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->>'status'='unavailable') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->>'status'='unavailable')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('saved source unrecognized', :'ok'::boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v1','[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": null}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->>'status'='ready') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->>'status'='ready')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('null source normalized by normal save', :'ok'::boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v0','[{"medicationName": "Synthetic old v0", "occurrenceKey": "provenance:Synthetic old v0", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario"}]'::jsonb);
select teaching_test.save_history(54,'room-54-mar-v1','[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario"}]'::jsonb);
select set_config('request.jwt.claims','{"sub":"b9100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.publish_mar_case_version(54,'room-54-mar-v1');
select set_config('request.jwt.claims','',true);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->>'status'='unavailable') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->>'status'='unavailable')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('published mixed versions unavailable', :'ok'::boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v1','[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "learner"}]'::jsonb);
select set_config('request.jwt.claims','{"sub":"b9100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.publish_mar_case_version(54,'room-54-mar-v1');
select set_config('request.jwt.claims','',true);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->>'status'='unavailable') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->>'status'='unavailable')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('published learner source unavailable', :'ok'::boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v1','[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario"}]'::jsonb);
select set_config('request.jwt.claims','{"sub":"b9100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.publish_mar_case_version(54,'room-54-mar-v1');
select set_config('request.jwt.claims','',true);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->>'status'='ready') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->>'status'='ready')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('valid normal publication remains readable', :'ok'::boolean);
begin;
select teaching_test.save_history(54,'room-54-mar-v1','[]'::jsonb);
select set_config('request.jwt.claims','{"sub":"b9100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.publish_mar_case_version(54,'room-54-mar-v1');
select set_config('request.jwt.claims','',true);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=54),54)->>'status'='empty') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=54),54)->>'status'='empty')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('published genuine empty remains empty', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario", "roomId": 60}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->'events')=0) and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->'events')=0)),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted manual invalid roomId 60', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario", "room_id": 60}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->'events')=0) and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->'events')=0)),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted manual invalid room_id 60', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario", "patientId": "00000000-0000-4000-8000-000000000000"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->'events')=0) and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->'events')=0)),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted manual invalid patientId 00000000-0000-4000-8000-000000000000', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario", "patient_id": null}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->'events')=0) and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->'events')=0)),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted manual invalid patient_id None', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario", "caseVersion": "room-59-mar-v0"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->'events')=0) and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->'events')=0)),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted manual invalid caseVersion room-59-mar-v0', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario", "case_version": "room-59-mar-v0"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->'events')=0) and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->'events')=0)),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted manual invalid case_version room-59-mar-v0', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario", "assignmentId": "95170000-0000-4000-8000-000000000001"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->'events')=0) and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->'events')=0)),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted manual invalid assignmentId 95170000-0000-4000-8000-000000000001', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario", "assignment_id": "95170000-0000-4000-8000-000000000001"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->'events')=0) and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->'events')=0)),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted manual invalid assignment_id 95170000-0000-4000-8000-000000000001', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario", "order_id": "95170000-0000-4000-8000-000000000002"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->'events')=0) and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->'events')=0)),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted manual invalid order_id 95170000-0000-4000-8000-000000000002', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario", "order_id": "00000000-0000-4000-8000-000000000000"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->'events')=0) and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->'events')=0)),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted manual invalid order_id 00000000-0000-4000-8000-000000000000', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "simulation"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='ready') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='ready')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted teaching source simulation', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario"}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='ready') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='ready')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('accepted teaching source authored_scenario', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='ready') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='ready')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('manual omitted source uses acceptance contract default', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic exact v1", "occurrenceKey": "provenance:Synthetic exact v1", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario"}, {"medicationName": "Synthetic exact v1", "occurrenceKey": "bad", "category": "scheduled", "status": "Given", "relativeOffsetHours": 4, "source": "authored_scenario", "roomId": 60}]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->'events')=0) and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and jsonb_array_length(teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->'events')=0)),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('one invalid event makes whole source unavailable', :'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[]'::jsonb);
select coalesce(((teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='empty') and (teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='empty')),false) as ok \gset
rollback;
insert into teaching_test.provenance_results values ('empty accepted manual stays confirmed empty', :'ok'::boolean);
-- Synthetic case/attempt order fixtures; all event payloads still use normal save APIs.
insert into student_room_assignments(id,student_id,room_id,assigned_by,status,school_id)
values('95280000-0000-4000-8000-000000000001','b9100000-0000-4000-8000-000000000006',59,'b9100000-0000-4000-8000-000000000003','assigned','a0000000-0000-4000-8000-00000000000a');
insert into medical_orders(id,patient_id,room_id,assignment_id,override_scope,order_name)
select ('95280000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
 case when n=4 then (select patient_id from rooms where id=53) else r.patient_id end,
 case when n=3 then 60 else 59 end,
 case when n=5 then '95280000-0000-4000-8000-000000000001'::uuid else null end,
 case when n=5 then 'assignment' else 'room' end,'Synthetic provenance case order'
from rooms r cross join generate_series(2,5) n where r.id=59;
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic linked marker", "occurrenceKey": "provenance-order", "category": "scheduled", "status": "Given", "relativeOffsetHours": 5, "source": "authored_scenario", "order_id": "95280000-0000-4000-8000-000000000002"}]'::jsonb);
select (teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='ready' and teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='ready') as ok \gset
rollback;
insert into teaching_test.provenance_results values ('exact teaching order',:'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic linked marker", "occurrenceKey": "provenance-order", "category": "scheduled", "status": "Given", "relativeOffsetHours": 5, "source": "authored_scenario", "order_id": "95280000-0000-4000-8000-000000000003"}]'::jsonb);
select (teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable') as ok \gset
rollback;
insert into teaching_test.provenance_results values ('sibling stage order',:'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic linked marker", "occurrenceKey": "provenance-order", "category": "scheduled", "status": "Given", "relativeOffsetHours": 5, "source": "authored_scenario", "order_id": "95280000-0000-4000-8000-000000000004"}]'::jsonb);
select (teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable') as ok \gset
rollback;
insert into teaching_test.provenance_results values ('wrong patient order',:'ok'::boolean);
begin;
select teaching_test.save_packet(59,'[{"medicationName": "Synthetic linked marker", "occurrenceKey": "provenance-order", "category": "scheduled", "status": "Given", "relativeOffsetHours": 5, "source": "authored_scenario", "order_id": "95280000-0000-4000-8000-000000000005"}]'::jsonb);
select (teaching_test.read('b9100000-0000-4000-8000-000000000003',(select patient_id from rooms where id=59),59)->>'status'='unavailable' and teaching_test.read('b9100000-0000-4000-8000-000000000004',(select patient_id from rooms where id=59),59)->>'status'='unavailable') as ok \gset
rollback;
insert into teaching_test.provenance_results values ('learner attempt order',:'ok'::boolean);
insert into teaching_test.provenance_results select 'author and assignment functions unchanged',not exists(select 1 from teaching_manifest.functions f where pg_get_functiondef(f.oid) is distinct from f.definition);
insert into teaching_test.provenance_results select 'policies unchanged',(select digest from teaching_manifest.policies)=(select md5(coalesce(string_agg(to_jsonb(p)::text,'|' order by schemaname,tablename,policyname),'')) from pg_policies p);
select count(*) filter(where ok) as passed,count(*) as total from teaching_test.provenance_results;
select name from teaching_test.provenance_results where not ok;
do $$ begin if exists(select 1 from teaching_test.provenance_results where not ok) then raise exception 'Teaching provenance regression failed'; end if; end $$;
