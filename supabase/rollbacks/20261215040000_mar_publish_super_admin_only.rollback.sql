-- Rollback for 20261215040000_mar_publish_super_admin_only.sql (PR 93 item 18). Roll back item 18 FIRST (before
-- items 17, 16, 15, 13). Removes the version-table trigger and restores both publish RPC bodies exactly as defined
-- by 20261019100015 and 20261029170000 (school admins of the owning/available school can publish again).
-- No data changes.
drop trigger if exists zz_guard_mar_authored_case_versions on public.mar_authored_case_versions;
drop function if exists public.guard_mar_authored_case_versions_super_admin_only();

-- Restore the previous bodies verbatim (20261019100015 / 20261029170000).
create or replace function public.publish_mar_case_version(
  p_room_id integer,
  p_case_version text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  actor_school uuid;
  room_patient uuid;
  room_school uuid;
  available_schools uuid[];
  version_name text;
  order_snapshot jsonb;
  event_snapshot jsonb;
  content_hash text;
  prior public.mar_authored_case_versions%rowtype;
begin
  if actor is null then raise exception 'MAR_AUTH_REQUIRED'; end if;
  select p.role, p.school_id into actor_role, actor_school from public.profiles p where p.id = actor;
  if actor_role is null or actor_role not in ('school_admin', 'super_admin') then raise exception 'MAR_ADMIN_REQUIRED'; end if;
  select r.patient_id, r.school_id, r.available_school_ids
    into room_patient, room_school, available_schools
    from public.rooms r where r.id = p_room_id for share;
  if room_patient is null then raise exception 'MAR_ROOM_NOT_FOUND'; end if;
  if actor_role <> 'super_admin' and not public.mar_effective_school_allowed(room_school, available_schools, actor_school) then
    raise exception 'MAR_SCHOOL_SCOPE_MISMATCH';
  end if;
  version_name := nullif(btrim(p_case_version), '');
  if version_name is null then
    select format('room-%s-mar-v%s', p_room_id, coalesce(max((substring(case_version from '-v([0-9]+)$'))::integer) filter (where case_version ~ '-v[0-9]+$'), 0) + 1)
      into version_name
      from public.mar_authored_case_versions where room_id = p_room_id;
  end if;
  select coalesce(jsonb_agg(to_jsonb(o) order by o.id), '[]'::jsonb)
    into order_snapshot
    from public.medical_orders o
    where o.patient_id = room_patient and o.deleted_at is null and o.category = 'Medication'
      and (o.room_id = p_room_id or o.room_id is null) and o.assignment_id is null;
  select coalesce(jsonb_agg(to_jsonb(e) order by e.relative_offset_hours desc nulls last, e.occurrence_key), '[]'::jsonb)
    into event_snapshot
    from public.mar_administration_events e
    where e.patient_id = room_patient and e.deleted_at is null and e.room_id = p_room_id and e.assignment_id is null;
  content_hash := encode(extensions.digest(convert_to(order_snapshot::text || ':' || event_snapshot::text, 'utf8'), 'sha256'), 'hex');
  select * into prior from public.mar_authored_case_versions where room_id = p_room_id and case_version = version_name for share;
  if found then
    if prior.content_hash is distinct from content_hash then raise exception 'MAR_AUTHORED_VERSION_IMMUTABLE'; end if;
    return jsonb_build_object('caseVersion', version_name, 'contentHash', content_hash, 'orderCount', jsonb_array_length(prior.order_snapshot), 'eventCount', jsonb_array_length(prior.event_snapshot), 'reused', true);
  end if;
  insert into public.mar_authored_case_versions(room_id, patient_id, school_id, case_version, order_snapshot, event_snapshot, content_hash, created_by)
  values (p_room_id, room_patient, room_school, version_name, order_snapshot, event_snapshot, content_hash, actor);
  return jsonb_build_object('caseVersion', version_name, 'contentHash', content_hash, 'orderCount', jsonb_array_length(order_snapshot), 'eventCount', jsonb_array_length(event_snapshot), 'reused', false);
end;
$$;

revoke all on function public.publish_mar_case_version(integer, text) from public, anon;
grant execute on function public.publish_mar_case_version(integer, text) to authenticated;

create or replace function public.publish_mar_case_version_from_manual_packet(
  p_room_id integer,
  p_case_version text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  actor_school uuid;
  room_patient uuid;
  room_school uuid;
  available_schools uuid[];
  packet public.manual_mar_packets%rowtype;
  version_name text;
  event_snapshot jsonb;
  order_snapshot jsonb := '[]'::jsonb;
  content_hash text;
  prior public.mar_authored_case_versions%rowtype;
begin
  if actor is null then raise exception 'MAR_AUTH_REQUIRED'; end if;
  select role, school_id into actor_role, actor_school from public.profiles where id = actor;
  if actor_role not in ('school_admin', 'super_admin') then raise exception 'MAR_ADMIN_REQUIRED'; end if;
  select patient_id, school_id, available_school_ids into room_patient, room_school, available_schools from public.rooms where id = p_room_id;
  if room_patient is null then raise exception 'MAR_ROOM_NOT_FOUND'; end if;
  if actor_role <> 'super_admin' and not public.mar_effective_school_allowed(room_school, available_schools, actor_school) then raise exception 'MAR_SCHOOL_SCOPE_MISMATCH'; end if;
  select * into packet from public.manual_mar_packets
   where patient_id = room_patient and room_id = p_room_id
   order by updated_at desc, revision desc limit 1;
  if not found then raise exception 'MAR_MANUAL_PACKET_NOT_PUBLISHED'; end if;
  version_name := coalesce(nullif(btrim(p_case_version), ''), format('room-%s-manual-r%s', p_room_id, packet.revision));
  select coalesce(jsonb_agg(jsonb_build_object(
    'occurrence_key', value->>'occurrenceKey',
    'relative_offset_hours', value->'relativeOffsetHours',
    'administered_at', value->'administeredAt',
    'medication_name', value->>'medicationName',
    'ordered_dose', value->>'orderedDose',
    'administered_dose', value->>'administeredDose',
    'unit', value->>'unit', 'route', value->>'route',
    'frequency', value->>'frequency', 'category', value->>'category',
    'status', value->>'status', 'simulated_clinician', value->>'simulatedClinician',
    'reason', value->>'reason', 'prn_indication', value->>'prnIndication',
    'response', value->>'response', 'infusion_details', value->'infusionDetails',
    'source', coalesce(value->>'source', 'authored_scenario'),
    'actor_label', value->>'actorLabel'
  ) order by value->>'occurrenceKey'), '[]'::jsonb)
    into event_snapshot from jsonb_array_elements(packet.events) value;
  content_hash := encode(extensions.digest(convert_to(order_snapshot::text || ':' || event_snapshot::text, 'utf8'), 'sha256'), 'hex');
  select * into prior from public.mar_authored_case_versions where room_id = p_room_id and case_version = version_name;
  if found then
    if prior.content_hash is distinct from content_hash or prior.source_packet_id is distinct from packet.id or prior.source_packet_revision is distinct from packet.revision then raise exception 'MAR_AUTHORED_VERSION_IMMUTABLE'; end if;
    return jsonb_build_object('caseVersion', version_name, 'sourcePacketId', packet.id, 'sourcePacketRevision', packet.revision, 'eventCount', jsonb_array_length(event_snapshot), 'contentHash', content_hash, 'reused', true);
  end if;
  insert into public.mar_authored_case_versions(room_id, patient_id, school_id, case_version, order_snapshot, event_snapshot, content_hash, created_by, source_packet_id, source_packet_revision)
  values (p_room_id, room_patient, room_school, version_name, order_snapshot, event_snapshot, content_hash, actor, packet.id, packet.revision);
  return jsonb_build_object('caseVersion', version_name, 'sourcePacketId', packet.id, 'sourcePacketRevision', packet.revision, 'eventCount', jsonb_array_length(event_snapshot), 'contentHash', content_hash, 'reused', false);
end;
$$;
revoke all on function public.publish_mar_case_version_from_manual_packet(integer, text) from public, anon;
grant execute on function public.publish_mar_case_version_from_manual_packet(integer, text) to authenticated;
