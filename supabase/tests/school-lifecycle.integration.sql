-- Run after the school lifecycle fixture and migrations in a disposable database.
begin;

insert into auth.users values
  ('00000000-0000-4000-8000-00000000aaaa'),
  ('00000000-0000-4000-8000-00000000bbbb');
insert into public.profiles (id, role) values
  ('00000000-0000-4000-8000-00000000aaaa', 'super_admin'),
  ('00000000-0000-4000-8000-00000000bbbb', 'school_admin');

insert into public.schools (id, name, slug) values
  ('00000000-0000-4000-8000-000000000001', 'Empty School', 'empty'),
  ('00000000-0000-4000-8000-000000000002', 'Assignments School', 'assignments'),
  ('00000000-0000-4000-8000-000000000003', 'Available School', 'available'),
  ('00000000-0000-4000-8000-000000000004', 'Audit School', 'audit'),
  ('00000000-0000-4000-8000-000000000005', 'Patients School', 'patients'),
  ('00000000-0000-4000-8000-000000000006', 'Default School', 'default'),
  ('00000000-0000-4000-8000-000000000007', 'Rollback School', 'rollback');

insert into public.schools values
  ('00000000-0000-4000-8000-000000000008', 'Monitoring School', 'monitor'),
  ('00000000-0000-4000-8000-000000000009', 'Profile School', 'profile'),
  ('00000000-0000-4000-8000-000000000010', 'Room School', 'room');
insert into public.emr_monitoring_attempts values
  (gen_random_uuid(), '00000000-0000-4000-8000-000000000008', '{"version":1}');
update public.profiles set school_id='00000000-0000-4000-8000-000000000009' where role='school_admin';
insert into public.rooms values (2, '00000000-0000-4000-8000-000000000010', '{}');
insert into public.rooms values (1, null, array['00000000-0000-4000-8000-000000000003']::uuid[]);
insert into public.student_room_assignments values (1, '00000000-0000-4000-8000-000000000002', 95.50);
insert into public.patients values (1, '00000000-0000-4000-8000-000000000005');
insert into public.admin_user_audit (actor_user_id, email, action, school_id, after_state) values
  ('00000000-0000-4000-8000-00000000aaaa', 'Empty School', 'create_school', '00000000-0000-4000-8000-000000000001', '{"id":"00000000-0000-4000-8000-000000000001"}'),
  ('00000000-0000-4000-8000-00000000aaaa', 'ever-invited@example.test', 'invite', '00000000-0000-4000-8000-000000000004', null);

do $$
declare
  admin_id uuid := '00000000-0000-4000-8000-00000000aaaa';
  school_id uuid;
  before_schools jsonb;
  target public.schools%rowtype;
begin
  if has_function_privilege('authenticated', 'public.delete_unused_school(uuid,uuid,text,text)', 'EXECUTE')
    or has_function_privilege('anon', 'public.delete_unused_school(uuid,uuid,text,text)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.delete_unused_school(uuid,uuid,text,text)', 'EXECUTE')
    or has_table_privilege('authenticated', 'public.schools', 'DELETE')
    or has_table_privilege('anon', 'public.schools', 'DELETE') then
    raise exception 'School lifecycle permissions are incorrect.';
  end if;

  begin
    perform public.delete_unused_school('00000000-0000-4000-8000-00000000bbbb', '00000000-0000-4000-8000-000000000001', 'Empty School', 'empty');
    raise exception 'School admin was unexpectedly permitted.';
  exception when insufficient_privilege then
    null;
  end;

  select jsonb_agg(to_jsonb(s) order by s.id) into before_schools from public.schools s;
  foreach school_id in array array[
    '00000000-0000-4000-8000-000000000002'::uuid,
    '00000000-0000-4000-8000-000000000003'::uuid,
    '00000000-0000-4000-8000-000000000004'::uuid,
    '00000000-0000-4000-8000-000000000005'::uuid,
    '00000000-0000-4000-8000-000000000006'::uuid,
    '00000000-0000-4000-8000-000000000009'::uuid,
    '00000000-0000-4000-8000-000000000010'::uuid,
    '00000000-0000-4000-8000-000000000008'::uuid
  ] loop
    select * into strict target from public.schools s where s.id = school_id;
    if public.delete_unused_school(admin_id, school_id, target.name, target.slug) is distinct from 'in_use' then
      raise exception 'A school with a protected reference was not refused. %', school_id;
    end if;
  end loop;
  if (select jsonb_agg(to_jsonb(s) order by s.id) from public.schools s) is distinct from before_schools
    or (select grade from public.student_room_assignments where id = 1) is distinct from 95.50
    or (select p.school_id from public.patients p where id = 1) is distinct from '00000000-0000-4000-8000-000000000005'::uuid then
    raise exception 'A refusal modified a school, grade or patient link.';
  end if;

  if public.delete_unused_school(admin_id, '00000000-0000-4000-8000-000000000001','Old Name','empty') is distinct from 'changed'
    or public.delete_unused_school(admin_id, '00000000-0000-4000-8000-000000000001','Empty School','old') is distinct from 'changed'
    or (select count(*) from public.emr_monitoring_attempts where frozen_config='{"version":1}'::jsonb) <> 1 then
    raise exception 'A changed school was removed or frozen records changed.';
  end if;
  if public.delete_unused_school(admin_id, '00000000-0000-4000-8000-000000000001', 'Empty School', 'empty') <> 'deleted'
    or public.delete_unused_school(admin_id, '00000000-0000-4000-8000-000000000001', 'Empty School', 'empty') <> 'not_found' then
    raise exception 'Unused school deletion or retry did not return the expected result.';
  end if;
  if exists (select 1 from public.schools where slug = 'empty') then
    raise exception 'Unused school was not removed.';
  end if;
  begin
    update public.rooms
      set available_school_ids = available_school_ids || '00000000-0000-4000-8000-000000000001'::uuid
      where id = 1;
    raise exception 'A stale room edit restored the deleted school in its availability list.';
  exception when foreign_key_violation then
    null;
  end;
  begin
    insert into public.rooms values (3, null, array['00000000-0000-4000-8000-000000000001']::uuid[]);
    raise exception 'A new room was able to reference a deleted school.';
  exception when foreign_key_violation then
    null;
  end;
  if (select available_school_ids from public.rooms where id = 1)
    is distinct from array['00000000-0000-4000-8000-000000000003']::uuid[] then
    raise exception 'A rejected edit changed the existing availability.';
  end if;
  if (select count(*) from public.admin_user_audit where action = 'delete_school' and before_state->>'id' = '00000000-0000-4000-8000-000000000001') <> 1
    or (select count(*) from public.admin_user_audit where action = 'create_school' and after_state->>'id' = '00000000-0000-4000-8000-000000000001') <> 1 then
    raise exception 'School creation or deletion audit history is missing.';
  end if;
end $$;

do $$
declare
  actor uuid := '00000000-0000-4000-8000-00000000aaaa';
  created jsonb;
begin
  if has_function_privilege('authenticated','public.admin_create_school_with_audit(uuid,text,text)','EXECUTE')
    or has_function_privilege('anon','public.admin_create_school_with_audit(uuid,text,text)','EXECUTE')
    or not has_function_privilege('service_role','public.admin_create_school_with_audit(uuid,text,text)','EXECUTE') then
    raise exception 'School creation permissions are incorrect.';
  end if;
  begin
    perform public.admin_create_school_with_audit('00000000-0000-4000-8000-00000000bbbb','Forbidden','forbidden');
    raise exception 'School admin should not create a school.';
  exception when insufficient_privilege then null;
  end;
  created := public.admin_create_school_with_audit(actor,'Example College','example-college');
  if (select count(*) from public.schools where id=(created->>'id')::uuid and name='Example College') <> 1
    or (select count(*) from public.admin_user_audit where after_state=created and action='create_school') <> 1 then
    raise exception 'New school could not be verified independently.';
  end if;
  begin
    perform public.admin_create_school_with_audit(actor,'EXAMPLE COLLEGE','other-slug');
    raise exception 'Duplicate name was accepted.';
  exception when unique_violation then null;
  end;
  begin
    perform public.admin_create_school_with_audit(actor,'Another College','example-college');
    raise exception 'Duplicate slug was accepted.';
  exception when unique_violation then null;
  end;
  if public.delete_unused_school(actor,(created->>'id')::uuid,'Example College','example-college') is distinct from 'deleted' then
    raise exception 'New school delete did not return deleted.';
  end if;
  if exists(select 1 from public.schools where id=(created->>'id')::uuid) then
    raise exception 'New school could not be deleted.';
  end if;
end $$;

create function public.qa_reject_school_audit() returns trigger language plpgsql as $$
begin
  if new.action in ('delete_school','create_school') then
    raise exception 'Forced test failure' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger qa_reject_school_audit before insert on public.admin_user_audit
for each row execute function public.qa_reject_school_audit();

do $$
begin
  begin
    perform public.delete_unused_school('00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-000000000007', 'Rollback School', 'rollback');
    raise exception 'A forced audit failure was not raised.';
  exception when check_violation then
    null;
  end;
  if not exists (select 1 from public.schools where slug = 'rollback') then
    raise exception 'Audit failure left the school deleted.';
  end if;
end $$;

do $$
begin
  begin
    perform public.admin_create_school_with_audit('00000000-0000-4000-8000-00000000aaaa','Audit Failure','audit-failure');
    raise exception 'Missing audit failure.';
  exception when check_violation then null;
  end;
  if exists (select 1 from public.schools where slug='audit-failure') then
    raise exception 'Audit failure left a school created.';
  end if;
end $$;

-- A BEFORE trigger returning NULL silently skips the operation without raising an error.
drop trigger qa_reject_school_audit on public.admin_user_audit;
create function public.qa_skip_school_write() returns trigger language plpgsql as $$
begin
  return null;
end $$;
create trigger qa_skip_school_audit before insert on public.admin_user_audit
for each row execute function public.qa_skip_school_write();
do $$
declare
  actor uuid := '00000000-0000-4000-8000-00000000aaaa';
begin
  begin
    perform public.admin_create_school_with_audit(actor,'Skipped Audit','skipped-audit');
    raise exception 'Creation succeeded without its audit row.';
  exception when check_violation then null;
  end;
  begin
    perform public.delete_unused_school(actor,'00000000-0000-4000-8000-000000000007','Rollback School','rollback');
    raise exception 'Deletion succeeded without its audit row.';
  exception when check_violation then null;
  end;
  if exists(select 1 from public.schools where slug='skipped-audit')
    or not exists(select 1 from public.schools where slug='rollback') then
    raise exception 'Unverified school mutation was not rolled back.';
  end if;
end $$;
drop trigger qa_skip_school_audit on public.admin_user_audit;
create trigger qa_skip_school_delete before delete on public.schools
for each row execute function public.qa_skip_school_write();
do $$
begin
  begin
    perform public.delete_unused_school('00000000-0000-4000-8000-00000000aaaa','00000000-0000-4000-8000-000000000007','Rollback School','rollback');
    raise exception 'Silent delete skip returned a success.';
  exception when check_violation then null;
  end;
end $$;

rollback;
select 'school lifecycle integration: ok' as result;
