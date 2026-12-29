-- Run only in a newly created disposable PostgreSQL cluster with no app roles.
-- psql -X -v ON_ERROR_STOP=1 -f supabase/tests/assigned_teaching.integration.sql
-- The migrations commit. Dispose of the entire scratch cluster after this test.
-- Real room pinning and school helpers, synthetic identities and MAR snapshots.
\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('fixture.uid',true),'')::uuid
$$;
create table public.profiles(id uuid primary key, school_id uuid, role text);
create table public.schools(id uuid primary key, name text);
create table public.patients(id uuid primary key, school_id uuid, deleted_at timestamptz);
create table public.rooms(
  id bigint primary key, room_number text, school_id uuid, available_school_ids uuid[],
  patient_id uuid, is_active boolean, case_goals text, emr_context text,
  created_at timestamptz default now(), updated_at timestamptz default now()
);
create table public.student_room_assignments(
  id uuid primary key, student_id uuid, room_id bigint, school_id uuid, status text,
  completed_at timestamptz, case_key_version text, is_sandbox boolean,
  communication_score numeric, mdm_score numeric, clinical_reasoning_score numeric,
  feedback_status text, feedback_debrief jsonb, technical_incomplete boolean, grade numeric
);
create table public.manual_mar_assignment_snapshots(
  assignment_id uuid primary key, patient_id uuid, room_id bigint, case_version text, content_hash text
);
create table public.mar_assignment_baseline_versions (like public.manual_mar_assignment_snapshots including all);
commit;
\ir ../migrations/20261002220423_assignment_scenario_baselines.sql
\ir ../migrations/20261214213000_admin_list_school_patients.sql

-- Model only the snapshot rows visible before the teaching AFTER INSERT trigger.
-- The automatic path below uses the classroom data-modifying CTE ordering.
create function public.fixture_manual_snapshot() returns trigger language plpgsql as $$
declare mode text := current_setting('fixture.mar');
begin
  if mode in ('automatic','missing') then return new; end if;
  insert into public.manual_mar_assignment_snapshots
  select new.id, case when mode='different-chart' then md5('other chart')::uuid else patient_id end,
         new.room_id, new.case_key_version, md5(case when mode='changed' then 'revision' else 'manual' end)
    from public.rooms where id=new.room_id;
  return new;
end;
$$;
create trigger manual_mar_snapshot_assignment_insert after insert on public.student_room_assignments
  for each row execute function public.fixture_manual_snapshot();

create function public.fixture_start(
  label text, mode text default 'manual', actor text default 'learner', room bigint default 98001,
  version text default 'fixture-v1', initial_status text default 'assigned'
) returns void language plpgsql as $$
begin
  perform set_config('fixture.mar', mode, true);
  with created as (
    insert into public.student_room_assignments
      (id,student_id,room_id,school_id,case_key_version,status,is_sandbox)
    select md5(label)::uuid, p.id, room, p.school_id, version, initial_status,
           p.role='test_user' or room=98002
      from public.profiles p where p.id=md5(actor)::uuid
    returning id,room_id,case_key_version
  )
  insert into public.mar_assignment_baseline_versions
  select a.id, r.patient_id, a.room_id, a.case_key_version, repeat('a',64)
    from created a join public.rooms r on r.id=a.room_id
    where mode in ('automatic','ambiguous');
end;
$$;

insert into public.schools values
  (md5('home')::uuid,'Campus'),(md5('shared')::uuid,'Partner'),(md5('qa')::uuid,'QA Campus');
insert into public.profiles
select md5(actor)::uuid,md5(school)::uuid,role from (values
  ('learner','home','student'),('other','home','student'),('sandbox','home','test_user'),
  ('partner','shared','student'),('staff','home','school_admin')
) as identities(actor,school,role);
insert into public.patients values (md5('chart')::uuid,md5('home')::uuid,null);
insert into public.rooms(id,room_number,school_id,patient_id,is_active,case_goals,emr_context)
select id,label,md5('home')::uuid,md5('chart')::uuid,true,'Original criterion','{}'
  from (values (98001,'98001'),(98002,'101'),(98003,'00'),(98004,'0101'),
    (98005,'QA fixture'),(113,'Renamed fixture')) as fixtures(id,label);
select public.fixture_start('before');
select public.fixture_start('saved');
update public.student_room_assignments set status='completed', completed_at=now(),
  grade=0,communication_score=0,feedback_debrief='{"marker":"saved"}' where id=md5('saved')::uuid;
create temporary table original as table public.student_room_assignments;
create temporary table original_rooms as table public.rooms;

\ir ../migrations/20261229163500_assigned_teaching.sql

do $$
declare actor text;
begin
  if exists (select 1 from case_review.assigned) then raise exception 'backfill'; end if;
  if (select count(*) from pg_class where oid in
       ('case_review.assigned'::regclass,'case_review.releases'::regclass) and relrowsecurity) <> 2
    then raise exception 'missing row security'; end if;
  if exists ((table original except table public.student_room_assignments)
    union all (table public.student_room_assignments except table original))
    then raise exception 'migration changed an earlier assignment'; end if;
  foreach actor in array array['anon','authenticated'] loop
    if has_schema_privilege(actor,'case_review','USAGE')
       or has_table_privilege(actor,'case_review.assigned','SELECT,INSERT,UPDATE,DELETE')
       or has_table_privilege(actor,'case_review.releases','SELECT,INSERT,UPDATE,DELETE')
       or has_function_privilege(actor,'case_review.pin_on_assignment()','EXECUTE')
       or has_function_privilege(actor,'public.get_completed_assignment_teaching(uuid)','EXECUTE')
          is distinct from (actor='authenticated')
    then raise exception 'unexpected grants for %', actor; end if;
  end loop;
end;
$$;

insert into case_review.releases
  (room_id,room_number,patient_id,assignment_version,primary_school,scenario_sha256,
   mar_source,mar_content_hash,release_id,title,paragraphs)
select r.id,r.room_number,r.patient_id,'fixture-v1',r.school_id,
  encode(sha256(convert_to((to_jsonb(r)-'updated_at')::text,'UTF8')),'hex'),
  m.kind,m.digest,md5(r.id::text||m.kind)::uuid,m.kind||' title',array['First marker','Last marker']
from public.rooms r cross join (values ('manual',md5('manual')),('automatic',repeat('a',64))) m(kind,digest)
where r.id=98001 or m.kind='manual';

-- No pin may enter an older assignment when its first review arrives.
update public.student_room_assignments set status='completed', completed_at=now(),
  feedback_status='completed', feedback_debrief='{"marker":"first"}' where id=md5('before')::uuid;
select public.fixture_start('zero');
select public.fixture_start('classroom','automatic');
select public.fixture_start('practice','manual','learner',98002);
select public.fixture_start('test practice','manual','sandbox',98002);
select public.fixture_start(label) from unnest(array[
  'active','pending','grade only','incomplete','no activity','missing time','empty','failed'
]) as f(label);
select public.fixture_start('wrong key','manual','learner',98001,'another-v1');
select public.fixture_start('wrong phase','manual','learner',98001,'fixture-v1','in_progress');
select public.fixture_start('private','manual','partner');
select public.fixture_start('excluded '||id,'manual','learner',id) from public.rooms
  where id in (113,98003,98004,98005);
select public.fixture_start(mode,mode) from unnest(array[
  'changed','missing','different-chart','ambiguous'
]) as f(mode);
update public.rooms set case_goals='Drift' where id=98001;
select public.fixture_start('scenario drift');
update public.rooms set case_goals='Original criterion' where id=98001;
update public.schools set name='QA Campus' where id=md5('home')::uuid;
select public.fixture_start('qa school');
update public.schools set name='Campus' where id=md5('home')::uuid;
update public.patients set school_id=md5('qa')::uuid;
select public.fixture_start('qa chart');
update public.patients set school_id=md5('home')::uuid,deleted_at=now();
select public.fixture_start('deleted chart');
update public.patients set deleted_at=null;

-- Recompute each fixture fingerprint so that the visibility check is exercised independently.
do $$
declare visibility record;
begin
  for visibility in select * from (values
    ('archived',false,null::uuid[]),('all schools',true,'{}'::uuid[]),
    ('explicit',true,array[md5('shared')::uuid]),('unlisted',true,array[md5('home')::uuid]),
    ('home',true,null::uuid[])
  ) as scopes(label,active,schools) loop
    update public.rooms set is_active=visibility.active,available_school_ids=visibility.schools where id=98001;
    update case_review.releases z set scenario_sha256=
      encode(sha256(convert_to((to_jsonb(r)-'updated_at')::text,'UTF8')),'hex')
      from public.rooms r where r.id=z.room_id and r.id=98001;
    if visibility.label <> 'home' then
      perform public.fixture_start(visibility.label,'manual',
        case when visibility.active then 'partner' else 'learner' end);
    end if;
  end loop;
end;
$$;
-- Negative review checks below must have genuine private copies to withhold.
-- Every excluded room and mismatched assignment must have no such copy.
do $$
declare expected uuid[];
begin
  select array_agg(md5(label)::uuid order by md5(label)::uuid) into expected
  from unnest(array['zero','classroom','practice','test practice','active','pending',
    'grade only','incomplete','no activity','missing time','empty','failed','all schools','explicit']) f(label);
  if (select array_agg(assignment_id order by assignment_id) from case_review.assigned)
       is distinct from expected then raise exception 'unexpected set of pinned assignments'; end if;
end;
$$;
update public.student_room_assignments set status='completed',completed_at=now(),
  feedback_status='completed',feedback_debrief='{"marker":"ready"}'
  where id not in (md5('active')::uuid,md5('before')::uuid,md5('saved')::uuid);
update public.student_room_assignments set communication_score=0,feedback_status='failed',
  feedback_debrief=null where id=md5('zero')::uuid;
update public.student_room_assignments set communication_score=1 where id=md5('active')::uuid;
update public.student_room_assignments set completed_at=null where id=md5('missing time')::uuid;
update public.student_room_assignments set feedback_status='pending',feedback_debrief=null
  where id=md5('pending')::uuid;
update public.student_room_assignments set grade=0,feedback_debrief=null where id=md5('grade only')::uuid;
update public.student_room_assignments set technical_incomplete=true where id=md5('incomplete')::uuid;
update public.student_room_assignments set feedback_debrief='{"reason":"no_learner_activity"}'
  where id=md5('no activity')::uuid;
update public.student_room_assignments set feedback_debrief='{}' where id=md5('empty')::uuid;
update public.student_room_assignments set feedback_status='failed' where id=md5('failed')::uuid;
update case_review.releases set title='Later revision',release_id=md5(release_id::text)::uuid;
create temporary table saved_rows as table public.student_room_assignments;

set role authenticated;
do $$
declare
  pair record;
  label text;
  result record;
begin
  for pair in select * from (values
    ('learner','zero','manual'),('learner','classroom','automatic'),('learner','practice','manual'),
    ('sandbox','test practice','manual'),('partner','all schools','manual'),('partner','explicit','manual')
  ) as expected(actor,attempt,kind) loop
    perform set_config('fixture.uid',md5(pair.actor),true);
    select * into strict result from public.get_completed_assignment_teaching(md5(pair.attempt)::uuid);
    if result.assignment_id is distinct from md5(pair.attempt)::uuid
       or result.title is distinct from pair.kind||' title'
       or result.paragraphs is distinct from array['First marker','Last marker']
    then raise exception 'wrong teaching copy for %',pair.attempt; end if;
  end loop;
  perform set_config('fixture.uid',md5('learner'),true);
  foreach label in array array['before','saved','active','pending','grade only','incomplete',
    'no activity','missing time','empty','failed','wrong key','wrong phase','changed','missing',
    'different-chart','ambiguous','scenario drift','qa school','qa chart','deleted chart','archived'] loop
    if exists (select from public.get_completed_assignment_teaching(md5(label)::uuid))
    then raise exception 'unexpected detail for %',label; end if;
  end loop;
  perform set_config('fixture.uid',md5('partner'),true);
  if exists (select from public.get_completed_assignment_teaching(md5('private')::uuid))
     or exists (select from public.get_completed_assignment_teaching(md5('unlisted')::uuid))
  then raise exception 'unexpected school visibility'; end if;
  foreach label in array array['other','staff','partner'] loop
    perform set_config('fixture.uid',md5(label),true);
    if exists (select from public.get_completed_assignment_teaching(md5('zero')::uuid))
    then raise exception 'ownership mismatch for %',label; end if;
  end loop;
end;
$$;
reset role;

do $$
begin
  perform set_config('fixture.uid',md5('learner'),true);
  update public.profiles set role='school_admin' where id=md5('learner')::uuid;
  if exists (select from public.get_completed_assignment_teaching(md5('zero')::uuid))
  then raise exception 'unexpected role after assignment'; end if;
  update public.profiles set school_id=md5('shared')::uuid,role='student' where id=md5('learner')::uuid;
  if exists (select from public.get_completed_assignment_teaching(md5('zero')::uuid))
  then raise exception 'unexpected school after assignment'; end if;
  update public.profiles set school_id=md5('home')::uuid where id=md5('learner')::uuid;
  if exists (table original_rooms except table public.rooms)
     or exists (select * from original where id=md5('saved')::uuid except table public.student_room_assignments)
  then raise exception 'previous score or original room changed'; end if;
  if exists (
    select from public.student_room_assignments a
    where a.scenario_baseline::text like '%First marker%'
  ) then raise exception 'teaching entered the scenario'; end if;
end;
$$;
create temporary table retained_copies as table case_review.assigned;
\ir ../rollbacks/20261229163500_assigned_teaching_rollback.sql

do $$
begin
  if to_regprocedure('public.get_completed_assignment_teaching(uuid)') is not null
    or exists ((table saved_rows except table public.student_room_assignments)
      union all (table public.student_room_assignments except table saved_rows))
    or exists ((table retained_copies except table case_review.assigned)
      union all (table case_review.assigned except table retained_copies))
  then raise exception 'rollback changed history or left the read function installed'; end if;
  perform public.fixture_start('after rollback');
  if exists (select from case_review.assigned where assignment_id=md5('after rollback')::uuid)
  then raise exception 'rollback still pins'; end if;
end;
$$;
