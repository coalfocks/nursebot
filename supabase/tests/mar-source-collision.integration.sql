-- Native scratch only; run after the existing Assign Cases suite.
\set ON_ERROR_STOP on
-- Publish already exists on synthetic 206; save a DIFFERENT manual packet at the identical key.
select ach.expect('collision', 'save colliding manual packet', ach.run('b9100000-0000-4000-8000-000000000001', format(
 'select public.save_manual_mar_packet(%L, %L::uuid, 4, ''room-4-mar-v1'', 0, %L::jsonb)::text', ach.uid('collision-packet'), (select patient_id from rooms where id=4),
 '[{"medicationName":"Synthetic distinct manual marker","occurrenceKey":"collision-manual","category":"scheduled","status":"Given","relativeOffsetHours":9}]')), 'ok:%');
select ach.expect('collision', 'old automatic creation', ach.create('b9100000-0000-4000-8000-000000000003','collision-old','b9100000-0000-4000-8000-000000000006',4,'a0000000-0000-4000-8000-00000000000a','automatic:room-4-mar-v1'), 'ok:%');
select ach.expect('collision', 'old collision reproduced: manual wins', ach.reader('b9100000-0000-4000-8000-000000000006','collision-old'),'ok:manual:1');
create table ach.collision_saved as select to_jsonb(s) v from manual_mar_assignment_snapshots s where assignment_id=ach.uid('asg:collision-old') union all select to_jsonb(b) from mar_assignment_baseline_versions b where assignment_id=ach.uid('asg:collision-old');
insert into ach.kv values('collision-original-functions',
 md5(pg_get_functiondef('public.manual_mar_snapshot_new_assignment()'::regprocedure)||pg_get_functiondef('public.create_assignment_with_mar_materialization(uuid,uuid,uuid,integer,uuid,text,timestamptz,timestamptz,timestamptz)'::regprocedure)));
\ir ../migrations/20261215180000_classroom_mar_source_collision.sql
select ach.expect('collision', 'new automatic creation', ach.create('b9100000-0000-4000-8000-000000000003','collision-new','b9100000-0000-4000-8000-000000000006',4,'a0000000-0000-4000-8000-00000000000a','automatic:room-4-mar-v1'), 'ok:%');
select ach.expect('collision', 'automatic reader wins without reader changes', ach.reader('b9100000-0000-4000-8000-000000000006','collision-new'),'ok:automatic:1');
select ach.expect('collision', 'no competing manual snapshot', (select count(*)::text from manual_mar_assignment_snapshots where assignment_id=ach.uid('asg:collision-new')),'0');
select ach.expect('collision', 'retry same request succeeds', ach.create('b9100000-0000-4000-8000-000000000003','collision-new','b9100000-0000-4000-8000-000000000006',4,'a0000000-0000-4000-8000-00000000000a','automatic:room-4-mar-v1'), 'ok:%');
select ach.expect('collision', 'retry has one baseline and one event', (select count(*) from mar_assignment_baseline_versions where assignment_id=ach.uid('asg:collision-new')) || '/' || (select count(*) from mar_administration_events where assignment_id=ach.uid('asg:collision-new')), '1/1');
select ach.expect('collision', 'manual-only creation still works', ach.create('b9100000-0000-4000-8000-000000000003','collision-manual','b9100000-0000-4000-8000-000000000006',3,'a0000000-0000-4000-8000-00000000000a','manual:room-3-mar-v1'), 'ok:%');
select ach.expect('collision', 'manual-only reader unchanged', ach.reader('b9100000-0000-4000-8000-000000000006','collision-manual'),'ok:manual:2');
-- Abort after the CTE; neither assignment nor snapshot may survive.
create function ach.fail_collision_event() returns trigger language plpgsql as $$ begin if new.assignment_id=ach.uid('asg:collision-fail') then raise exception 'SYNTHETIC_EVENT_FAILURE'; end if; return new; end $$;
create trigger collision_fail before insert on mar_administration_events for each row execute function ach.fail_collision_event();
select ach.expect('collision', 'late failure aborts creation', ach.create('b9100000-0000-4000-8000-000000000003','collision-fail','b9100000-0000-4000-8000-000000000006',4,'a0000000-0000-4000-8000-00000000000a','automatic:room-4-mar-v1'), 'err:%SYNTHETIC_EVENT_FAILURE%');
select ach.expect('collision', 'failed creation leaves no assignment/baseline/manual', (select count(*) from student_room_assignments where id=ach.uid('asg:collision-fail')) || '/' || (select count(*) from mar_assignment_baseline_versions where assignment_id=ach.uid('asg:collision-fail')) || '/' || (select count(*) from manual_mar_assignment_snapshots where assignment_id=ach.uid('asg:collision-fail')), '0/0/0');
drop trigger collision_fail on mar_administration_events;
select ach.expect('collision','retry after transaction failure', ach.create('b9100000-0000-4000-8000-000000000003','collision-fail','b9100000-0000-4000-8000-000000000006',4,'a0000000-0000-4000-8000-00000000000a','automatic:room-4-mar-v1'),'ok:%');

\ir ../rollbacks/20261215180000_classroom_mar_source_collision_rollback.sql
select ach.expect('collision','rollback restores exact function bodies',md5(pg_get_functiondef('public.manual_mar_snapshot_new_assignment()'::regprocedure)||pg_get_functiondef('public.create_assignment_with_mar_materialization(uuid,uuid,uuid,integer,uuid,text,timestamptz,timestamptz,timestamptz)'::regprocedure)),(select v from ach.kv where k='collision-original-functions'));

select ach.expect('collision', 'rollback restores prior dual behavior', ach.create('b9100000-0000-4000-8000-000000000003','collision-rollback','b9100000-0000-4000-8000-000000000006',4,'a0000000-0000-4000-8000-00000000000a','automatic:room-4-mar-v1'), 'ok:%');
select ach.expect('collision', 'rollback reader is manual', ach.reader('b9100000-0000-4000-8000-000000000006','collision-rollback'),'ok:manual:1');
\ir ../migrations/20261215180000_classroom_mar_source_collision.sql
select ach.expect('collision', 'older dual snapshots byte-identical',
 (select md5(string_agg(v::text,'|' order by v::text)) from ach.collision_saved),
 (select md5(string_agg(v::text,'|' order by v::text)) from (
 select to_jsonb(s) v from manual_mar_assignment_snapshots s where assignment_id=ach.uid('asg:collision-old')
 union all select to_jsonb(b) from mar_assignment_baseline_versions b where assignment_id=ach.uid('asg:collision-old')) q));
select ach.expect('collision', 'older reader still manual', ach.reader('b9100000-0000-4000-8000-000000000006','collision-old'),'ok:manual:1');

-- Exactness: an unrelated baseline must NEVER suppress a manual capture.
create function ach.inject_baseline() returns trigger language plpgsql security definer as $$
begin
 insert into mar_assignment_baseline_versions(assignment_id,patient_id,room_id,case_version,event_snapshot,content_hash,created_by)
 select case when TG_ARGV[0]='assignment' then ach.uid('asg:collision-unrelated') else new.id end,
 case when TG_ARGV[0]='patient' then (select patient_id from rooms where id=3) else r.patient_id end,
 case when TG_ARGV[0]='room' then 3 else new.room_id end,
 case when TG_ARGV[0]='version' then 'unrelated-version' else new.case_key_version end,
 '[]'::jsonb,'synthetic',new.assigned_by from rooms r where id=new.room_id;
 return new;
end $$;
-- An unrelated assignment with no baseline is available for the assignment-id mismatch.
select ach.create('b9100000-0000-4000-8000-000000000003','collision-unrelated','b9100000-0000-4000-8000-000000000006',4,'a0000000-0000-4000-8000-00000000000a','manual:room-4-mar-v1');
do $$ declare dimension text; k text; begin
 foreach dimension in array array['patient','room','version','assignment'] loop
  k:='collision-exact-'||dimension;
  execute format('create trigger aaa_collision_inject after insert on student_room_assignments for each row execute function ach.inject_baseline(%L)',dimension);
  perform ach.expect('exact-match',dimension||' mismatch creation',ach.create('b9100000-0000-4000-8000-000000000003',k,'b9100000-0000-4000-8000-000000000006',4,'a0000000-0000-4000-8000-00000000000a','manual:room-4-mar-v1'),'ok:%');
  perform ach.expect('exact-match',dimension||' mismatch keeps manual',(select count(*)::text from manual_mar_assignment_snapshots where assignment_id=ach.uid('asg:'||k)),'1');
  drop trigger aaa_collision_inject on student_room_assignments;
 end loop;
end $$;
-- Sandbox trigger behavior is intentionally unchanged, even with an exact baseline.
alter table student_room_assignments add column if not exists is_sandbox boolean not null default false;
create trigger aaa_collision_inject after insert on student_room_assignments for each row execute function ach.inject_baseline('exact');
insert into student_room_assignments(id,student_id,room_id,assigned_by,status,school_id,case_key_version,is_sandbox)
values(ach.uid('asg:collision-sandbox'),'b9100000-0000-4000-8000-000000000006',4,'b9100000-0000-4000-8000-000000000003','assigned','a0000000-0000-4000-8000-00000000000a','room-4-mar-v1',true);
select ach.expect('sandbox','manual capture unchanged',(select count(*)::text from manual_mar_assignment_snapshots where assignment_id=ach.uid('asg:collision-sandbox')),'1');
drop trigger aaa_collision_inject on student_room_assignments;
select phase,count(*) filter(where ok) as passed,count(*) as total from ach.results group by phase order by phase;
select name,got from ach.results where not ok;
do $$ begin if exists(select 1 from ach.results where not ok) then raise exception 'MAR collision regression failed'; end if; end $$;
