-- Review-only: teaching-reader provenance follow-up; isolated preview only.
-- No author/assignment reader, save function, policy or data changes.
-- Separate, narrowly authorized read API for school staff teaching-chart review.
begin;
create or replace function public.get_school_teaching_mar(p_patient_id uuid, p_room_id integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
 actor_school uuid; actor_role text; selected_source text; selected_version text;
 raw_events jsonb; safe_events jsonb; saved_exists boolean; event jsonb; field text; order_link text; hours numeric;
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
   selected_version:='room-'||p_room_id||'-mar-v1';
   select exists(select 1 from public.mar_save_operations h where h.patient_id=p_patient_id
     and h.room_id=p_room_id and h.assignment_id is null and h.case_version=selected_version) into saved_exists;
   select coalesce(jsonb_agg(to_jsonb(e) order by e.relative_offset_hours,e.id),'[]'::jsonb)
   into raw_events from public.mar_administration_events e
   where e.patient_id=p_patient_id and e.room_id=p_room_id and e.assignment_id is null
     and e.case_version=selected_version and e.deleted_at is null;
   if not saved_exists and raw_events='[]'::jsonb then
    return jsonb_build_object('status','missing','source',null,'events','[]'::jsonb);
   end if;
  end if;
 end if;
 -- Validate the entire selected source. Never filter a corrupt source down to
 -- an empty claim or silently mix saved versions. Missing metadata is permitted
 -- only when the immutable published/accepted packet envelope supplies its scope.
 if raw_events is null or jsonb_typeof(raw_events)<>'array' then
  return jsonb_build_object('status','unavailable','source',selected_source,'events','[]'::jsonb);
 end if;
 for event in select value from jsonb_array_elements(raw_events) loop
  begin
   if jsonb_typeof(event)<>'object'
    or nullif(btrim(coalesce(event->>'medication_name',event->>'medicationName')),'') is null
    or coalesce(event->>'source',case when selected_source='manual' and not event ? 'source' then 'authored_scenario' end,'') not in ('authored_scenario','simulation')
    or event->>'assignment_id' is not null or event->>'assignmentId' is not null
    or event->>'deleted_at' is not null or event->>'deletedAt' is not null then
     raise exception 'invalid teaching event';
   end if;
   foreach field in array array['patient_id','patientId'] loop
    if event ? field and event->>field is distinct from p_patient_id::text then raise exception 'patient mismatch'; end if;
   end loop;
   foreach field in array array['room_id','roomId'] loop
    if event ? field and event->>field is distinct from p_room_id::text then raise exception 'stage mismatch'; end if;
   end loop;
   foreach field in array array['case_version','caseVersion'] loop
    if event ? field and event->>field is distinct from selected_version then raise exception 'version mismatch'; end if;
   end loop;
   foreach field in array array['order_id','orderId'] loop
    order_link:=event->>field;
    if order_link is not null and not exists(select 1 from public.medical_orders o
      where o.id::text=lower(order_link) and o.assignment_id is null
      and o.patient_id=p_patient_id and o.room_id=p_room_id) then raise exception 'order mismatch'; end if;
   end loop;
   if event->>'order_id' is not null and event->>'orderId' is not null
     and lower(event->>'order_id')<>lower(event->>'orderId') then raise exception 'ambiguous order'; end if;
   foreach field in array array['relative_offset_hours','relativeOffsetHours'] loop
    if event->>field is not null then
     if jsonb_typeof(event->field)<>'number' then raise exception 'invalid prior hours'; end if;
     hours:=(event->>field)::numeric;
     if hours<0 or hours>72 then raise exception 'invalid prior hours'; end if;
    end if;
   end loop;
  exception when others then
   return jsonb_build_object('status','unavailable','source',selected_source,'events','[]'::jsonb);
  end;
 end loop;
 -- Return display fields only after all event provenance and links are verified.
 select coalesce(jsonb_agg(jsonb_build_object(
  'medicationName',coalesce(e->>'medication_name',e->>'medicationName'),
  'dose',coalesce(e->>'administered_dose',e->>'administeredDose',e->>'ordered_dose',e->>'orderedDose'),
  'unit',e->>'unit','route',e->>'route','status',e->>'status',
  'relativeOffsetHours',coalesce(e->'relative_offset_hours',e->'relativeOffsetHours')
 ) order by n),'[]'::jsonb) into safe_events
 from jsonb_array_elements(raw_events) with ordinality item(e,n);
 return jsonb_build_object('status',case when safe_events='[]'::jsonb then 'empty' else 'ready' end,
  'source',selected_source,'caseVersion',selected_version,'events',safe_events);
end $$;
revoke all on function public.get_school_teaching_mar(uuid,integer) from public,anon;
grant execute on function public.get_school_teaching_mar(uuid,integer) to authenticated;
commit;
