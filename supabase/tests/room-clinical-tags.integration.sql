-- psql -X -v ON_ERROR_STOP=1 -d <fresh disposable database> -f <this file>
-- Only for a new, isolated test cluster. Never run against an existing application.
\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$select current_setting('test.uid')::uuid$$;
grant usage on schema auth to authenticated;
create table profiles(id uuid primary key, role text, school_id uuid);
create table rooms(id bigint primary key, school_id uuid, available_school_ids uuid[]);
create table student_room_assignments(
  id uuid primary key, student_id uuid, room_id bigint, status text, school_id uuid,
  communication_score numeric, mdm_score numeric, feedback_status text,
  technical_incomplete boolean, feedback_debrief jsonb
);
grant select on rooms, profiles to authenticated;
\ir ../migrations/20261216004000_room_clinical_tags.sql

begin;
insert into profiles values
  (md5('global')::uuid,'super_admin',null),
  (md5('staff')::uuid,'school_admin',md5('campus')::uuid),
  (md5('owner')::uuid,'student',md5('campus')::uuid),
  (md5('other')::uuid,'student',md5('campus')::uuid);
insert into rooms values (1,md5('campus')::uuid,'{}');
insert into student_room_assignments
select md5(scenario)::uuid, md5('owner')::uuid, 1, state, md5('campus')::uuid, score, null,
       feedback, incomplete, detail::jsonb
from (values
  ('active','in_progress',0,'completed',false,'{}'),
  ('zero','completed',0,'completed',false,'{}'),
  ('error','completed',null,'failed',false,'{"error":true}'),
  ('blank','completed',null,'completed',false,'{}'),
  ('ungraded','completed',null,'completed',true,'{"reason":"no_learner_activity"}'),
  ('review','completed',null,'completed',false,'{"review":true}')
) as cases(scenario,state,score,feedback,incomplete,detail);
create temporary table original as select * from student_room_assignments;

set local role authenticated;
do $$
declare
  scenario text;
  labels text[] := array['Cardiology'];
begin
  perform set_config('test.uid',md5('global'),true);
  perform save_room_clinical_tags(1,labels,'{}');
  perform save_room_clinical_tags(1,labels,'{}');
  begin
    perform save_room_clinical_tags(1,array['New'],'{}');
    raise exception 'stale write succeeded';
  exception when serialization_failure then null;
  end;
  perform set_config('test.uid',md5('staff'),true);
  if (select count(*) from room_clinical_tags) <> 1 then raise exception 'missing staff tags'; end if;
  begin
    perform save_room_clinical_tags(1,'{}',labels);
    raise exception 'school admin cleared tags';
  exception when insufficient_privilege then null;
  end;
  perform set_config('test.uid',md5('owner'),true);
  if exists(select 1 from room_clinical_tags) then raise exception 'direct learner read'; end if;
  foreach scenario in array array['active','error','blank','ungraded','zero','review'] loop
    if get_completed_assignment_clinical_tags(md5(scenario)::uuid)
        is distinct from (case when scenario in ('zero','review') then labels else '{}'::text[] end)
    then raise exception 'incorrect review eligibility for %', scenario; end if;
  end loop;
  perform set_config('test.uid',md5('other'),true);
  if get_completed_assignment_clinical_tags(md5('zero')::uuid) is distinct from '{}'::text[]
  then raise exception 'another learner saw tags'; end if;
end;
$$;
reset role;
do $$
begin
  if exists ((table original except table student_room_assignments)
    union all (table student_room_assignments except table original))
  then raise exception 'assignment changed'; end if;
end;
$$;
rollback;
