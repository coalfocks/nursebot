-- Restore the previous teaching reader only; no data changes.
-- Review-only: applied to isolated p95emr only. No policy or existing reader changes.
-- Separate, narrowly authorized read API for school staff teaching-chart review.
begin;
create or replace function public.get_school_teaching_mar(p_patient_id uuid, p_room_id integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
 actor_school uuid; actor_role text; selected_source text; selected_version text;
 raw_events jsonb; safe_events jsonb; saved_exists boolean;
begin
 if auth.uid() is null then raise exception using errcode='42501',message='TEACHING_MAR_FORBIDDEN'; end if;
 select p.school_id,p.role into actor_school,actor_role from public.profiles p where p.id=auth.uid();
 if actor_role is distinct from 'school_admin' or actor_school is null then
  raise exception using errcode='42501',message='TEACHING_MAR_FORBIDDEN';
 end if;
 -- Both directory membership AND the exact eligible forward room link are required.
 if not exists(select 1 from public.admin_list_school_patients(actor_school) d where d.id=p_patient_id)
 or not exists(select 1 from public.rooms r left join public.schools s on s.id=r.school_id
   where r.id=p_room_id and r.patient_id=p_patient_id and r.is_active is not false
   and public.admin_patients_room_visible_to_school(r.school_id,r.available_school_ids,actor_school)
   and not public.case_room_is_reserved_or_qa(r.id,r.room_number,s.name)) then
  raise exception using errcode='42501',message='TEACHING_MAR_NOT_AVAILABLE';
 end if;
 -- Match future classroom source precedence; a confirmed empty published source
 -- is still authoritative and must not fall through to a different manual packet.
 select v.event_snapshot,v.case_version into raw_events,selected_version
 from public.mar_authored_case_versions v where v.patient_id=p_patient_id and v.room_id=p_room_id
 order by v.created_at desc,v.case_version desc limit 1;
 if found then selected_source:='published'; else
  select p.events,p.case_version into raw_events,selected_version from public.manual_mar_packets p
  where p.patient_id=p_patient_id and p.room_id=p_room_id
    and p.case_version='room-'||p_room_id||'-mar-v1' and p.revision>0;
  if found then selected_source:='manual'; else
   selected_source:='saved-unpublished';
   select exists(select 1 from public.mar_history_revisions h where h.patient_id=p_patient_id
     and h.room_id=p_room_id and h.assignment_id is null) into saved_exists;
   select coalesce(jsonb_agg(to_jsonb(e) order by e.relative_offset_hours,e.id),'[]'::jsonb)
   into raw_events from public.mar_administration_events e
   where e.patient_id=p_patient_id and e.room_id=p_room_id and e.assignment_id is null and e.deleted_at is null;
   if not saved_exists and raw_events='[]'::jsonb then
    return jsonb_build_object('status','missing','source',null,'events','[]'::jsonb);
   end if;
  end if;
 end if;
 if raw_events is null or jsonb_typeof(raw_events)<>'array' then
  raise exception 'TEACHING_MAR_INVALID_HISTORY';
 end if;
 -- Return display fields only. Never return attempt rows, learner order details,
 -- actor IDs or assignment IDs, including a mislinked saved teaching event.
 select coalesce(jsonb_agg(jsonb_build_object(
  'medicationName',coalesce(e->>'medication_name',e->>'medicationName'),
  'dose',coalesce(e->>'administered_dose',e->>'administeredDose',e->>'ordered_dose',e->>'orderedDose'),
  'unit',e->>'unit','route',e->>'route','status',e->>'status',
  'relativeOffsetHours',coalesce(e->'relative_offset_hours',e->'relativeOffsetHours')
 ) order by n),'[]'::jsonb) into safe_events
 from jsonb_array_elements(raw_events) with ordinality item(e,n)
 where nullif(coalesce(e->>'assignment_id',e->>'assignmentId'),'') is null
 and not exists(select 1 from public.medical_orders o
   where o.id::text=coalesce(e->>'order_id',e->>'orderId')
   and (o.assignment_id is not null or o.patient_id is distinct from p_patient_id or o.room_id is distinct from p_room_id));
 return jsonb_build_object('status',case when safe_events='[]'::jsonb then 'empty' else 'ready' end,
  'source',selected_source,'caseVersion',selected_version,'events',safe_events);
end $$;
revoke all on function public.get_school_teaching_mar(uuid,integer) from public,anon;
grant execute on function public.get_school_teaching_mar(uuid,integer) to authenticated;
commit;
