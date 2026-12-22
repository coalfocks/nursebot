-- Candidate only. Exercise against disposable data until the full retention review passes.
begin;
create schema private_study;
revoke all on schema private_study from public, anon, authenticated, service_role;
create table private_study.decisions (
 learner uuid not null references public.profiles(id),
 revision integer not null,
 protocol text not null,
 enabled boolean not null,
 signature text,
 study_code uuid not null default gen_random_uuid(),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key (learner,revision),
 check ((enabled and signature is not null and length(btrim(signature)) between 1 and 160)
        or (not enabled and signature is null))
);
create table private_study.attempts (
 assignment uuid primary key references public.student_room_assignments(id) on delete cascade,
 learner uuid not null,
 revision integer,
 receipt_only boolean not null default false,
 foreign key(learner,revision) references private_study.decisions(learner,revision)
);
alter table private_study.decisions enable row level security;
alter table private_study.attempts enable row level security;
revoke all on all tables in schema private_study from public, anon, authenticated, service_role;

create function public.my_study_choice() returns jsonb language plpgsql security definer
set search_path=pg_catalog as $$
declare who uuid:=auth.uid(); d private_study.decisions%rowtype;
begin
 if not exists(select 1 from public.profiles where id=who and role='student') then
   raise exception 'Not a student' using errcode='42501';
 end if;
 select * into d from private_study.decisions where learner=who order by revision desc limit 1;
 return jsonb_build_object('version','cu-2026-03-25','revision',coalesce(d.revision,0),
   'reviewed',coalesce(d.protocol='cu-2026-03-25',false),
   'enabled',coalesce(d.protocol='cu-2026-03-25' and d.enabled,false));
end $$;
create function public.choose_study_feedback(p_learner uuid,p_version text,p_revision integer,p_enabled boolean,p_signature text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare who uuid:=p_learner; current_choice jsonb; typed text:=regexp_replace(p_signature,'^[[:space:]]+|[[:space:]]+$','','g');
begin
 perform 1 from public.profiles where id=who and role='student' for update;
 if not found then raise exception 'Not a student' using errcode='42501'; end if;
 current_choice:=jsonb_build_object('version','cu-2026-03-25','revision',
    coalesce((select max(revision) from private_study.decisions where learner=who),0));
 if p_version is distinct from current_choice->>'version' or
    p_revision is distinct from (current_choice->>'revision')::integer then
   raise exception 'Reload the current choice';
 end if;
 if exists (select from private_study.decisions where learner=who and revision=p_revision and enabled=p_enabled and protocol=p_version)
 then raise exception 'Choice unchanged'; end if;
 if p_enabled is null or (p_enabled and (typed is null or length(typed) not between 1 and 160)) then
   raise exception 'Signature required to opt in';
 end if;
 insert into private_study.decisions(learner,revision,protocol,enabled,signature)
 values(who,p_revision+1,p_version,p_enabled,case when p_enabled then typed end);
 return jsonb_build_object('version',p_version,'revision',p_revision+1,'reviewed',true,'enabled',p_enabled);
end $$;
revoke all on function public.my_study_choice(), public.choose_study_feedback(uuid,text,integer,boolean,text)
 from public,anon,authenticated;
grant execute on function public.my_study_choice() to authenticated;
grant execute on function public.choose_study_feedback(uuid,text,integer,boolean,text) to service_role;

-- Pin a decision once, when play starts. A later signature cannot authorize an earlier attempt.
create function private_study.pin() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare d private_study.decisions%rowtype;
begin
 if new.is_sandbox or (new.case_started_at is null and coalesce(new.status,'') not in ('in_progress','bedside','completed')) then return new; end if;
 if tg_op='UPDATE' and (old.case_started_at is not null or old.status in ('in_progress','bedside','completed')) then return new; end if;
 perform 1 from public.profiles where id=new.student_id and role='student' for share;
 if not found then return new; end if;
 if tg_op='INSERT' and new.status='completed' then raise exception 'Start this case before completion'; end if;
 select * into d from private_study.decisions where learner=new.student_id order by revision desc limit 1;
 insert into private_study.attempts(assignment,learner,revision)
 values(new.id,new.student_id,case when d.enabled and d.protocol='cu-2026-03-25' then d.revision end)
 on conflict do nothing;
 return new;
end $$;
create trigger capture_study_choice after insert on public.student_room_assignments
 for each row execute function private_study.pin();
create trigger capture_study_start before update of status,case_started_at on public.student_room_assignments
 for each row execute function private_study.pin();

create function public.case_use_allowed(p_assignment uuid,p_research boolean)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare a public.student_room_assignments%rowtype;
begin
 select * into a from public.student_room_assignments where id=p_assignment;
 if not found or a.status is distinct from 'completed' then return false; end if;
 if a.is_sandbox then return p_research is false and exists(select from public.profiles where id=a.student_id and role='test_user'); end if;
 perform 1 from public.profiles where id=a.student_id and role='student' for share;
 if not found then return false; end if;
 return exists(select 1 from private_study.attempts c
   join private_study.decisions d on d.learner=c.learner and d.revision=c.revision
   where c.assignment=a.id and c.learner=a.student_id and d.enabled and d.protocol='cu-2026-03-25'
   and not exists(select 1 from private_study.decisions newer
     where newer.learner=c.learner and newer.revision>d.revision));
end $$;
revoke all on function public.case_use_allowed(uuid,boolean) from public, anon, authenticated;
grant execute on function public.case_use_allowed(uuid,boolean) to service_role;
-- Only records first opened under this policy are eligible for cleanup.
-- No automatic cleanup of legacy assessments, unscoped rows or test sessions.
create function private_study.opted_in(aid uuid,uid uuid) returns boolean
language sql security definer set search_path=pg_catalog as $$
 select exists(
   select 1 from private_study.attempts c join private_study.decisions d
     on d.learner=c.learner and d.revision=c.revision
   where c.assignment=aid and c.learner=uid and d.enabled and d.protocol='cu-2026-03-25'
     and not exists(select 1 from private_study.decisions n where n.learner=uid and n.revision>d.revision));
$$;
alter table private_study.attempts add column pending_cleanup boolean not null default false;
create function private_study.clear_activity(aid uuid) returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare rel text; remains boolean;
begin
 if not exists(select from private_study.attempts t where t.assignment=aid
   and not private_study.opted_in(t.assignment,t.learner)) then raise exception 'Invalid cleanup target';end if;
 begin
 for rel in select unnest(array['learner_action_events','emr_monitoring_attempts','patient_chat_requests','mar_assignment_materialization_operations',
   'feedback_assessment_runs','mar_save_operations','mar_administration_events',
   'mar_history_revisions','consultant_chat_messages','consultant_requests','patient_chat_messages',
   'chat_messages','clinical_notes','lab_results','imaging_studies','vital_signs','medical_orders'])
 loop
   execute format('delete from public.%I where assignment_id=$1',rel) using aid;
   execute format('select exists(select 1 from public.%I where assignment_id=$1)',rel) into remains using aid;
   if remains then raise exception 'Cleanup incomplete';end if;
 end loop;

   update private_study.attempts set pending_cleanup=false where assignment=aid;
 exception when others then
   -- All child deletions roll back together. No raw errors or learner content in the queue.
   update private_study.attempts set pending_cleanup=true where assignment=aid;
 end;
end $$;
create function private_study.retain_completion() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not exists(select from private_study.attempts where assignment=old.id) then return new; end if;
 if (new.id,new.student_id,new.is_sandbox) is distinct from (old.id,old.student_id,old.is_sandbox) then
   raise exception 'Attempt identity cannot change';
 end if;
 if new.status is distinct from 'completed' and old.status is distinct from 'completed' then return new; end if;
 perform 1 from public.profiles where id=old.student_id for share;
 if private_study.opted_in(old.id,old.student_id) then return new; end if;
 if old.status='completed' then
   if (to_jsonb(new)-'updated_at') is distinct from (to_jsonb(old)-'updated_at') then raise exception 'Completion only'; end if;
   if exists(select 1 from private_study.attempts where assignment=old.id and receipt_only) then return new; end if;
 end if;
 -- Scrub the receipt even if a child-record lock requires another cleanup pass.
 perform private_study.clear_activity(old.id);
 update private_study.attempts set receipt_only=true where assignment=old.id;
 new:=jsonb_populate_record(new,'{
   "student_progress_note":null,"feedback_status":null,"feedback":null,"feedback_error":null,
   "nurse_feedback":null,"grade":null,"communication_score":null,"mdm_score":null,
   "communication_breakdown":null,"mdm_breakdown":null,"feedback_generated_at":null,
   "diagnosis":null,"treatment_plan":null,"feedback_debrief":null,"completion_hint_views":{},
   "case_started_at":null,"completion_token_matched":null,
   "assessment_version":null,"assessment_case_key_version":null,"scoring_start_at":null,"safety_result":null,"source_event_ids":[],"technical_incomplete":false
 }'::jsonb);
 return new;
end $$;
create trigger zzzz_study_completion before update on public.student_room_assignments
for each row execute function private_study.retain_completion();

-- Prevent delayed writes after the receipt has been recorded.
create function private_study.guard_result() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare a public.student_room_assignments%rowtype;
begin
 if tg_op='UPDATE' and old.assignment_id is distinct from new.assignment_id and
   exists(select 1 from private_study.attempts where assignment=old.assignment_id or assignment=new.assignment_id)
   then raise exception 'Cannot move private case activity'; end if;
 if new.assignment_id is null then return new; end if;
 select * into a from public.student_room_assignments where id=new.assignment_id for share;
 if not exists(select from private_study.attempts where assignment=new.assignment_id) then return new; end if;
 if (a.status='completed' or tg_table_name='feedback_assessment_runs') and not private_study.opted_in(a.id,a.student_id)
   then raise exception 'Completion only'; end if;
 return new;
end $$;
do $$
declare rel text;
begin
 for rel in select unnest(array['learner_action_events','emr_monitoring_attempts','patient_chat_requests','mar_assignment_materialization_operations',
   'feedback_assessment_runs','mar_save_operations','mar_administration_events',
   'mar_history_revisions','consultant_chat_messages','consultant_requests','patient_chat_messages',
   'chat_messages','clinical_notes','lab_results','imaging_studies','vital_signs','medical_orders'])
 loop
   execute format('create trigger study_result_guard before insert or update on public.%I for each row execute function private_study.guard_result()',rel);
 end loop;
end $$;
-- Withdraw only cases captured under this policy. In-flight cases retain their
-- working state until completion. A fresh signature cannot recapture them.
create function private_study.withdraw() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
 if new.enabled=false then
   begin
     update public.student_room_assignments a set status=a.status
       from private_study.attempts c
       where a.id=c.assignment and a.student_id=new.learner and c.learner=new.learner
         and a.status='completed' and not a.is_sandbox and not c.receipt_only;
   exception when others then
     update private_study.attempts c set pending_cleanup=true from public.student_room_assignments a
       where c.assignment=a.id and c.learner=new.learner and a.student_id=c.learner
       and a.status='completed' and not a.is_sandbox and not c.receipt_only;
   end;
 end if;
 return new;
end $$;
create trigger apply_study_withdrawal after insert on private_study.decisions
for each row execute function private_study.withdraw();
-- Owner-run maintenance. Only pending records, with eligibility and identity rechecked under lock.
create function private_study.retry_cleanup() returns integer language plpgsql security definer set search_path=pg_catalog as $$
declare item record;
begin
 for item in select t.assignment,t.receipt_only from private_study.attempts t
   join public.student_room_assignments a on a.id=t.assignment and a.student_id=t.learner
   where t.pending_cleanup and a.status='completed' and not a.is_sandbox
     and not private_study.opted_in(t.assignment,t.learner)
   order by t.assignment limit 100 for update of a,t skip locked
 loop
   begin
     if item.receipt_only then
       perform private_study.clear_activity(item.assignment);
     else
       update public.student_room_assignments set status=status where id=item.assignment;
     end if;
   exception when others then continue;
   end;
 end loop;
 return (select count(*)::integer from private_study.attempts where pending_cleanup);
end $$;
revoke all on all functions in schema private_study from public, anon, authenticated, service_role;
-- Research exports include only a current and matching opt-in. Keep signatures private.
create function public.study_score_export(p_start timestamptz,p_end timestamptz,p_school uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not exists(select from public.profiles where id=auth.uid() and role='super_admin')
   then raise exception 'Not authorized' using errcode='42501'; end if;
 if p_start is null or p_end is null or p_end<p_start then raise exception 'Invalid range'; end if;
 return (
   select coalesce(jsonb_agg(jsonb_build_object(
     'study_code',d.study_code,'school',coalesce(s.display_name,s.name),
     'room_number',r.room_number,'specialty',sp.name,
     'communication_score',a.communication_score,'mdm_score',a.mdm_score,
     'overall_score',a.grade,'case_difficulty',a.case_difficulty,
     'completed_at',a.completed_at,'feedback_status',a.feedback_status
   ) order by a.completed_at,a.id),'[]'::jsonb)
   from public.student_room_assignments a
   join public.profiles p on p.id=a.student_id and p.role='student' and p.school_id=a.school_id
   join public.schools s on s.id=a.school_id
   join public.rooms r on r.id=a.room_id
   left join public.specialties sp on sp.id=r.specialty_id
   join private_study.attempts c on c.assignment=a.id and c.learner=a.student_id
   join private_study.decisions d on d.learner=c.learner and d.revision=c.revision
   where a.status='completed' and a.feedback_status='completed' and a.is_sandbox=false
     and (p_school is null or p_school=a.school_id)
     and a.completed_at between p_start and p_end
     and private_study.opted_in(a.id,a.student_id)
 );
end $$;
revoke all on function public.study_score_export(timestamptz,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.study_score_export(timestamptz,timestamptz,uuid) to authenticated;
-- This restriction can narrow existing access only. Staff do not need active
-- case content to track completion. Preserve teaching material and saved history.
create function private_study.can_read_activity(aid uuid)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select aid is null or not exists(select from private_study.attempts t where t.assignment=aid)
   or exists(select from private_study.attempts t
     join public.student_room_assignments a on a.id=t.assignment and a.student_id=t.learner
     join public.profiles p on p.id=auth.uid()
     where t.assignment=aid and not t.receipt_only and (
       (p.id=t.learner and (a.status<>'completed' or private_study.opted_in(aid,t.learner))) or
       (a.status='completed' and private_study.opted_in(aid,t.learner) and
        (p.role='super_admin' or (p.role='school_admin' and p.school_id=a.school_id)))
     ));
$$;
revoke all on function private_study.can_read_activity(uuid) from public,anon;
grant execute on function private_study.can_read_activity(uuid) to authenticated;
do $$
declare rel text;
begin
 for rel in select unnest(array['learner_action_events','emr_monitoring_attempts','patient_chat_requests','mar_assignment_materialization_operations',
   'feedback_assessment_runs','mar_save_operations','mar_administration_events',
   'mar_history_revisions','consultant_chat_messages','consultant_requests','patient_chat_messages',
   'chat_messages','clinical_notes','lab_results','imaging_studies','vital_signs','medical_orders'])
 loop
   if not exists(select from pg_catalog.pg_class where oid=format('public.%I',rel)::regclass and relrowsecurity) then
     raise exception 'Row protections must be enabled for %',rel;
   end if;
   execute format('create policy study_visibility on public.%I as restrictive for select to authenticated using (private_study.can_read_activity(assignment_id))',rel);
 end loop;
end $$;
-- Unfinished notes and in-progress timers are not school records.
-- The original assignment policy still limits completed receipts to their authorized viewers.
create function private_study.assignment_visible(aid uuid)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select not exists(select from private_study.attempts where assignment=aid)
 or exists(select from private_study.attempts t
   join public.student_room_assignments a on a.id=t.assignment
   join public.profiles p on p.id=auth.uid()
   where t.assignment=aid and a.student_id=t.learner and (not t.pending_cleanup or t.receipt_only) and (
     t.learner=p.id or (a.status='completed' and
       (p.role='super_admin' or (p.role='school_admin' and p.school_id=a.school_id)))
   ));
$$;
revoke all on function private_study.assignment_visible(uuid) from public, anon;
grant execute on function private_study.assignment_visible(uuid) to authenticated;
do $$
begin
 if not exists(select from pg_catalog.pg_class where oid='public.student_room_assignments'::regclass and relrowsecurity)
 then raise exception 'Missing assignment protections'; end if;
end $$;
create policy study_assignment_visibility on public.student_room_assignments as restrictive for select to authenticated
using (private_study.assignment_visible(id));
-- A historical report may only be read through a visible parent study.
do $$
begin
 if not exists(select from pg_catalog.pg_class where oid='public.imaging_study_versions'::regclass and relrowsecurity)
 then raise exception 'Missing version protections'; end if;
end $$;
create policy study_version_visibility on public.imaging_study_versions as restrictive for select to authenticated
using (exists(select 1 from public.imaging_studies i where i.id=imaging_study_versions.study_id));
-- Service paths bypass ordinary row policies and must check again before returning data.
create function public.study_report_ids(p_ids uuid[]) returns uuid[]
language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(array_agg(a.id order by a.id),'{}'::uuid[])
 from public.student_room_assignments a
 where a.id=any(p_ids) and a.status='completed'
   and ((a.is_sandbox and exists(select from public.profiles where id=a.student_id and role='test_user'))
     or (not a.is_sandbox and private_study.opted_in(a.id,a.student_id)));
$$;
revoke all on function public.study_report_ids(uuid[]) from public, anon, authenticated;
grant execute on function public.study_report_ids(uuid[]) to service_role;
commit;
