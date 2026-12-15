-- Post phase only: ONE committed school-admin assignment, then visibility + digest checks.
\set ON_ERROR_STOP on
\set QUIET on
select rr.expect('post', 'adminA commits shared-case assignment for own student',
  rr.attempt('aaaaaaaa-0000-4000-8000-0000000000a1', 'insert into public.student_room_assignments(id, student_id, room_id, assigned_by, school_id) values (''eeeeeeee-0000-4000-8000-0000000000c1'', ''aaaaaaaa-0000-4000-8000-0000000000a2'', 9002, ''aaaaaaaa-0000-4000-8000-0000000000a1'', ''cccccccc-0000-4000-8000-00000000000a'')', true), 'ok:1');
select rr.expect('post', 'exactly one row for that student+room',
  (select 'n=' || count(*) from public.student_room_assignments where student_id = 'aaaaaaaa-0000-4000-8000-0000000000a2' and room_id = 9002), 'n=1');
create or replace function rr.visible_to(p_actor text, p_room integer) returns text language plpgsql as $$
declare n bigint;
begin
  perform set_config('request.jwt.claims', rr.claims(p_actor), true);
  set local role authenticated;
  select count(*) into n from public.student_room_assignments where room_id = p_room;
  reset role;
  return 'n=' || n;
end; $$;
select rr.expect('post', 'student A sees the shared case once', rr.visible_to('aaaaaaaa-0000-4000-8000-0000000000a2', 9002), 'n=1');
select rr.expect('post', 'student B does not see it', rr.visible_to('aaaaaaaa-0000-4000-8000-0000000000b2', 9002), 'n=0');
select rr.expect('post', 'existing rows unchanged (rooms/patients/assignments digest)',
  (select case when rr.digest('eeeeeeee-0000-4000-8000-0000000000c1') = (select d from rr.digests where label = 'seed') then 'same' else 'changed' end), 'same');
