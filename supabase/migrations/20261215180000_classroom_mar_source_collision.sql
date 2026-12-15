-- Future classroom assignment source selection only. Readers, permissions,
-- sandbox RPCs and existing snapshot rows are unchanged.
begin;
create or replace function public.create_assignment_with_mar_materialization(
  p_request_id uuid, p_assignment_id uuid, p_student_id uuid, p_room_id integer, p_school_id uuid,
  p_case_version text, p_effective_date timestamptz, p_window_start timestamptz, p_window_end timestamptz
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid(); actor_role text; actor_school uuid; room_patient uuid; room_school uuid; available_schools uuid[]; student_school uuid;
  snapshot public.mar_authored_case_versions%rowtype; prior public.mar_assignment_materialization_operations%rowtype; existing public.student_room_assignments%rowtype;
  envelope jsonb; envelope_hash text; result jsonb;
begin
  if actor is null then raise exception 'MAR_AUTH_REQUIRED'; end if;
  select p.role, p.school_id into actor_role, actor_school from public.profiles p where p.id = actor;
  if actor_role is null or actor_role not in ('school_admin','super_admin') then raise exception 'MAR_ADMIN_REQUIRED'; end if;
  if p_request_id is null or p_assignment_id is null or p_student_id is null or p_room_id is null or p_school_id is null or nullif(btrim(p_case_version),'') is null then raise exception 'MAR_MATERIALIZATION_INVALID'; end if;
  select r.patient_id, r.school_id, r.available_school_ids into room_patient, room_school, available_schools from public.rooms r where r.id = p_room_id for share;
  if room_patient is null then raise exception 'MAR_ROOM_NOT_FOUND'; end if;
  select p.school_id into student_school from public.profiles p where p.id = p_student_id;
  if student_school is null then raise exception 'MAR_STUDENT_PROFILE_NOT_FOUND'; end if;
  if p_school_id is distinct from student_school then raise exception 'MAR_ASSIGNMENT_SCHOOL_MISMATCH'; end if;
  if not public.mar_effective_school_allowed(room_school, available_schools, student_school) then raise exception 'MAR_STUDENT_ROOM_UNAVAILABLE'; end if;
  if actor_role <> 'super_admin' and not public.mar_effective_school_allowed(room_school, available_schools, actor_school) then raise exception 'MAR_SCHOOL_SCOPE_MISMATCH'; end if;
  select * into snapshot from public.mar_authored_case_versions where room_id = p_room_id and patient_id = room_patient and case_version = p_case_version for share;
  if not found then raise exception 'MAR_AUTHORED_VERSION_NOT_PUBLISHED'; end if;
  envelope := jsonb_build_object('requestId',p_request_id,'assignmentId',p_assignment_id,'studentId',p_student_id,'patientId',room_patient,'roomId',p_room_id,'schoolId',p_school_id,'caseVersion',p_case_version,'publishedContentHash',snapshot.content_hash,'effectiveDate',p_effective_date,'windowStart',p_window_start,'windowEnd',p_window_end,'actorId',actor);
  envelope_hash := encode(extensions.digest(convert_to(envelope::text,'utf8'),'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtext('mar-materialize:' || p_request_id::text));
  select * into prior from public.mar_assignment_materialization_operations where request_id = p_request_id for update;
  if found then
    if prior.envelope_hash is null or prior.envelope_hash is distinct from envelope_hash then raise exception 'MAR_MATERIALIZATION_RETRY_MISMATCH'; end if;
    return prior.result;
  end if;
  select * into existing from public.student_room_assignments where id = p_assignment_id for update;
  if found then raise exception 'MAR_ASSIGNMENT_ALREADY_EXISTS'; end if;
  -- One statement: the AFTER INSERT trigger runs after the exact automatic
  -- baseline has been inserted. Do not remove or reinterpret older snapshots.
  with inserted_assignment as (
    insert into public.student_room_assignments(id,student_id,room_id,assigned_by,status,effective_date,window_start,window_end,school_id,case_key_version)
    values (p_assignment_id,p_student_id,p_room_id,actor,'assigned',p_effective_date,p_window_start,p_window_end,p_school_id,p_case_version)
    returning id
  )
  insert into public.mar_assignment_baseline_versions(assignment_id,case_version,patient_id,room_id,event_snapshot,content_hash,created_by)
  select id,p_case_version,room_patient,p_room_id,snapshot.event_snapshot,encode(extensions.digest(convert_to(snapshot.event_snapshot::text || ':' || p_case_version,'utf8'),'sha256'),'hex'),actor
  from inserted_assignment;
  insert into public.mar_administration_events(id,patient_id,room_id,assignment_id,order_id,case_version,occurrence_key,relative_offset_hours,administered_at,medication_name,ordered_dose,administered_dose,unit,route,frequency,category,status,simulated_clinician,reason,prn_indication,response,infusion_details,source,actor_id,actor_label,record_version)
  select gen_random_uuid(),room_patient,p_room_id,p_assignment_id,nullif(value->>'order_id','')::uuid,p_case_version,value->>'occurrence_key',nullif(value->>'relative_offset_hours','')::numeric,nullif(value->>'administered_at','')::timestamptz,value->>'medication_name',value->>'ordered_dose',value->>'administered_dose',value->>'unit',value->>'route',value->>'frequency',coalesce(value->>'category','scheduled'),coalesce(value->>'status','Not documented'),value->>'simulated_clinician',value->>'reason',value->>'prn_indication',value->>'response',value->'infusion_details',coalesce(value->>'source','authored_scenario'),actor,value->>'actor_label',1
  from jsonb_array_elements(snapshot.event_snapshot) value;
  result := jsonb_build_object('assignmentId',p_assignment_id,'caseVersion',p_case_version,'contentHash',snapshot.content_hash,'orderCount',jsonb_array_length(snapshot.order_snapshot),'eventCount',jsonb_array_length(snapshot.event_snapshot));
  insert into public.mar_assignment_materialization_operations(request_id,assignment_id,room_id,case_version,actor_id,result,student_id,patient_id,school_id,effective_date,window_start,window_end,published_content_hash,envelope_hash)
  values(p_request_id,p_assignment_id,p_room_id,p_case_version,actor,result,p_student_id,room_patient,p_school_id,p_effective_date,p_window_start,p_window_end,snapshot.content_hash,envelope_hash);
  return result;
end;
$$;
create or replace function public.manual_mar_snapshot_new_assignment()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  packet public.manual_mar_packets%rowtype;
  assignment_case_version text := new.case_key_version;
  room_patient uuid;
begin
  -- Never reinterpret scenario_baseline_version as a manual MAR case key.
  if assignment_case_version is null or btrim(assignment_case_version) = '' then
    return new;
  end if;
  select patient_id into room_patient from public.rooms where id = new.room_id;
  if room_patient is null then return new; end if;
  -- Skip manual capture ONLY for an exact automatic baseline already saved
  -- for this newly inserted assignment. Version names alone are not provenance.
  if coalesce((to_jsonb(new)->>'is_sandbox')::boolean, false) = false and exists (
    select 1 from public.mar_assignment_baseline_versions b
    where b.assignment_id = new.id and b.patient_id = room_patient
      and b.room_id = new.room_id and b.case_version = assignment_case_version
  ) then return new; end if;
  select * into packet
    from public.manual_mar_packets
   where patient_id = room_patient
     and room_id = new.room_id
     and case_version = assignment_case_version;
  if not found then return new; end if;
  insert into public.manual_mar_assignment_snapshots(
    assignment_id, source_packet_id, patient_id, room_id, case_version,
    packet_revision, events, content_hash, created_by
  ) values (
    new.id, packet.id, room_patient, new.room_id, assignment_case_version,
    packet.revision, packet.events,
    md5(packet.patient_id::text || '|' || packet.room_id::text || '|' || packet.case_version || '|' || packet.revision::text || '|' || packet.events::text),
    packet.created_by
  ) on conflict (assignment_id) do nothing;
  return new;
end;
$$;

commit;
