-- Run only in an isolated scratch database with the minimal fixtures below.
create schema auth;
create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
create table public.profiles(id uuid primary key, role text);
create table public.rooms(id bigint primary key, difficulty_level text, emr_context text, updated_at timestamptz, nurse_context text, progress_note text);
\ir ../migrations/20261229013219_room_grading_settings_save.sql
insert into profiles values ('00000000-0000-0000-0000-000000000001','super_admin'), ('00000000-0000-0000-0000-000000000002','school_admin');
insert into rooms values (1,'advanced','{"context":"chart","evaluation":{"must":["keep"],"other":{"nested":true}},"admission":{"labs":["keep"]}}','2026-12-01','prompt unchanged','chart note unchanged');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
select save_room_grading_settings(1,'beginner',1.5,'["criterion"]','2026-12-01');
do $$ declare r rooms; begin
 select * into r from rooms where id=1;
 assert r.difficulty_level='beginner';
 assert r.emr_context::jsonb #>> '{evaluation,leniencyMultiplier}' = '1.50';
 assert r.emr_context::jsonb #> '{evaluation,noteElements}' = '["criterion"]'::jsonb;
 assert r.emr_context::jsonb #> '{evaluation,must}' = '["keep"]'::jsonb;
 assert r.emr_context::jsonb #> '{evaluation,other,nested}' = 'true'::jsonb;
 assert r.emr_context::jsonb #> '{admission,labs}' = '["keep"]'::jsonb;
 assert r.nurse_context='prompt unchanged' and r.progress_note='chart note unchanged';
 begin perform save_room_grading_settings(1,'beginner',1.5,'[]','2026-12-01'); raise exception 'Conflict was accepted'; exception when others then assert sqlerrm like 'Save conflict:%'; end;
 begin perform save_room_grading_settings(1,'invalid',1.5,'[]',r.updated_at); raise exception 'Invalid difficulty accepted'; exception when others then assert sqlerrm = 'Invalid difficulty'; end;
 begin perform save_room_grading_settings(1,'beginner',1.6,'[]',r.updated_at); raise exception 'Invalid multiplier accepted'; exception when others then assert sqlerrm like 'Multiplier must%'; end;
 begin perform save_room_grading_settings(1,'beginner',1.4,'[12]',r.updated_at); raise exception 'Invalid criteria accepted'; exception when others then assert sqlerrm like 'Note criteria must%'; end;
 perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
 begin perform save_room_grading_settings(1,'intermediate',1.4,'[]',r.updated_at); raise exception 'Unauthorized accepted'; exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub','',false);
 begin perform save_room_grading_settings(1,'advanced',1.2,'[]',r.updated_at); raise exception 'Anonymous accepted'; exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
insert into rooms values (2,'advanced','Legacy chart text','2026-12-01','other prompt','other note');
select save_room_grading_settings(2,'intermediate',1.4,'[]','2026-12-01');
do $$ begin assert (select emr_context::jsonb ->> 'context' from rooms where id=2)='Legacy chart text'; end $$;
