\set ON_ERROR_STOP on
begin;
create schema if not exists clear_test;
create function clear_test.assert(ok boolean, label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'FAIL %',label; end if; raise notice 'PASS %',label; end $$;
create function clear_test.fail_delete() returns trigger language plpgsql as $$ begin raise exception 'synthetic_delete_failure'; end $$;
select set_config('request.jwt.claims','{"sub":"c9600000-0000-4000-8000-000000000001","role":"authenticated"}',true);
-- Ownership, room and classroom checks reject before any delete.
DO $$ declare item record; before_rows text; begin
 select md5(string_agg(row_to_json(a)::text,',' order by id)) into before_rows from public.student_room_assignments a;
 for item in select * from (values
 ('c9620000-0000-4000-8000-00000000000f'::uuid,9601),
 ('c9620000-0000-4000-8000-00000000000d'::uuid,9604),
 ('c9620000-0000-4000-8000-00000000000a'::uuid,9602)) v(id,room) loop
  begin
   perform public.clear_test_user_sandbox_session(item.id,item.room);
   raise exception 'expected refusal';
  exception when insufficient_privilege then perform clear_test.assert(true,'owner/classroom/room refused'); end;
 end loop;
 perform clear_test.assert(before_rows=(select md5(string_agg(row_to_json(a)::text,',' order by id)) from public.student_room_assignments a),'protected assignments identical');
end $$;
-- Force failure at every explicit deletion; nested statement rollback must preserve all prior rows.
DO $$ declare tbl text; before_digest text; after_digest text; begin
 foreach tbl in array array['lab_results','medical_orders','vital_signs','clinical_notes','imaging_studies','chat_messages','student_room_assignments'] loop
  -- Existing seeded completed attempt has rows at every deletion step.
  execute format('create trigger fail_selected_clear before delete on public.%I for each statement execute function clear_test.fail_delete()',tbl);
  select md5(string_agg(x,',' order by x)) into before_digest from (
   select row_to_json(a)::text x from public.student_room_assignments a union all
   select row_to_json(a)::text from public.lab_results a union all select row_to_json(a)::text from public.medical_orders a union all
   select row_to_json(a)::text from public.vital_signs a union all select row_to_json(a)::text from public.clinical_notes a union all
   select row_to_json(a)::text from public.imaging_studies a union all select row_to_json(a)::text from public.chat_messages a) q;
  begin
   perform public.clear_test_user_sandbox_session('c9620000-0000-4000-8000-00000000000a',9601);
   raise exception 'expected failure';
  exception when others then if sqlerrm <> 'synthetic_delete_failure' then raise; end if; end;
  select md5(string_agg(x,',' order by x)) into after_digest from (
   select row_to_json(a)::text x from public.student_room_assignments a union all
   select row_to_json(a)::text from public.lab_results a union all select row_to_json(a)::text from public.medical_orders a union all
   select row_to_json(a)::text from public.vital_signs a union all select row_to_json(a)::text from public.clinical_notes a union all
   select row_to_json(a)::text from public.imaging_studies a union all select row_to_json(a)::text from public.chat_messages a) q;
  perform clear_test.assert(before_digest=after_digest,'rollback at '||tbl);
  perform clear_test.assert(not exists(select 1 from test_room_private.clear_scope),'no leaked capability');
  execute format('drop trigger fail_selected_clear on public.%I',tbl);
 end loop;
end $$;
-- A caller cannot mint a capability, and completed writes still fail outside Clear.
grant usage on schema clear_test to authenticated;
set local role authenticated;
DO $$ begin
 begin insert into test_room_private.clear_scope values(pg_backend_pid(),txid_current(),auth.uid(),'c9620000-0000-4000-8000-00000000000a'); raise exception 'expected refusal';
 exception when insufficient_privilege then raise notice 'PASS capability cannot be forged'; end;
 raise notice 'PASS authenticated role cannot access private state';
end $$;
select clear_test.assert((public.clear_test_user_sandbox_session('c9620000-0000-4000-8000-00000000000a',9601)->>'cleared')::boolean,'completed Clear');
select clear_test.assert((public.clear_test_user_sandbox_session('c9620000-0000-4000-8000-00000000000a',9601)->>'alreadyAbsent')::boolean,'lost reply replay');
select clear_test.assert((public.clear_test_user_sandbox_session('c9620000-0000-4000-8000-00000000000c',9603)->>'cleared')::boolean,'active Clear');
reset role;
DO $$ declare t record; n integer; begin
 for t in select table_name from information_schema.columns where table_schema='public' and column_name='assignment_id' loop
 execute format('select count(*) from public.%I where assignment_id in (%L::uuid,%L::uuid)',t.table_name,'c9620000-0000-4000-8000-00000000000a','c9620000-0000-4000-8000-00000000000c') into n;
 perform clear_test.assert(n=0,'selected history removed: '||t.table_name);
 end loop;
 perform clear_test.assert(not exists(select 1 from test_room_private.clear_scope),'capability removed');
 perform clear_test.assert(exists(select 1 from student_room_assignments where id='c9620000-0000-4000-8000-00000000000d'),'classroom kept');
 perform clear_test.assert(exists(select 1 from student_room_assignments where id='c9620000-0000-4000-8000-00000000000f'),'other tester kept');
end $$;
rollback;
