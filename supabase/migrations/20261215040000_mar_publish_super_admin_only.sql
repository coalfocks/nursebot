-- ============================================================================================================
-- NOT APPLIED. PENDING POLICY REVIEW (PR 93 item 18). Do not apply to the shared/production project until Cole
-- approves (see the policy-review note). Verified only on a throwaway local Postgres and the isolated p91adm
-- preview database. Apply AFTER 20261214230000, 20261215010000, 20261215020000, 20261215030000.
--
-- Publishing a NEW authored MAR case version is Super Admin only, including for the school that owns the room.
-- Before this migration both SECURITY DEFINER publish RPCs accepted school_admin (own / available school) and
-- super_admin, and their shared write target public.mar_authored_case_versions had no write guard (RLS + grants
-- already refuse direct API writes; definer functions bypass both).
--
-- Changes (no rows changed, no policy/grant changed, publish semantics/versioning/content hashing unchanged):
--   1. publish_mar_case_version(integer, text) and publish_mar_case_version_from_manual_packet(integer, text):
--      identical bodies plus one guard block right after the existing MAR_AUTH_REQUIRED check. Trusted =
--      public.rooms_write_actor_allowed() from 20261214230000: service_role JWT, sessions without an end-user JWT
--      (migrations/maintenance/cron), or profiles.role = 'super_admin'. Both RPCs still require an end-user
--      (auth.uid()), exactly as before, so in practice the RPCs are Super Admin only; anon has no EXECUTE.
--   2. BEFORE INSERT/UPDATE/DELETE row trigger zz_guard_mar_authored_case_versions on
--      public.mar_authored_case_versions: refuses unless rooms_write_actor_allowed(). The helper reads the JWT
--      claims (not current_user), so it holds inside SECURITY DEFINER functions and FK cascades: any present or
--      future definer publisher is covered, and trusted callers (Super Admin RPC calls, manage_room_lifecycle
--      room delete, room/school cascades by a trusted actor, service role, psql maintenance) keep working.
--
-- Unaffected: reading versions (get_mar_published_case_version, get_mar_eligible_case_version, RLS select),
-- assigning an existing version (create_assignment_with_mar_materialization only READS versions), learner launch
-- and the frozen MAR snapshot (manual_mar_assignment_snapshots, attempt rows), history, grades, feedback.
--
-- Requires 20261214230000 (public.rooms_write_actor_allowed). Idempotent (create or replace / drop if exists).
-- Rollback: supabase/rollbacks/20261215040000_mar_publish_super_admin_only.rollback.sql (roll back item 18 first).
-- ============================================================================================================

do $$
begin
  if to_regprocedure('public.rooms_write_actor_allowed()') is null then
    raise exception 'apply 20261214230000_rooms_super_admin_only_writes.sql first';
  end if;
end $$;

-- 1. publish_mar_case_version: body of 20261019100015 unchanged except the guard block.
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
  -- PR 93 item 18: publishing a new authored MAR version is Super Admin only (fail closed).
  if not public.rooms_write_actor_allowed() then
    raise exception using errcode = '42501',
      message = 'MAR_PUBLISH_SUPER_ADMIN_ONLY: only a Super Admin can publish MAR case versions.',
      hint = 'Existing published versions stay viewable and assignable.';
  end if;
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

-- 2. publish_mar_case_version_from_manual_packet: body of 20261029170000 unchanged except the guard block.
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
  -- PR 93 item 18: publishing a new authored MAR version is Super Admin only (fail closed).
  if not public.rooms_write_actor_allowed() then
    raise exception using errcode = '42501',
      message = 'MAR_PUBLISH_SUPER_ADMIN_ONLY: only a Super Admin can publish MAR case versions.',
      hint = 'Existing published versions stay viewable and assignable.';
  end if;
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

-- 3. Shared version write: every insert/update/delete of an authored MAR version needs a trusted actor.
create or replace function public.guard_mar_authored_case_versions_super_admin_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.rooms_write_actor_allowed() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  raise exception using
    errcode = '42501',
    message = format('MAR_PUBLISH_SUPER_ADMIN_ONLY: only a Super Admin can publish or change MAR case versions (%s).', lower(tg_op)),
    hint = 'Existing published versions stay viewable and assignable.';
end;
$$;

revoke all on function public.guard_mar_authored_case_versions_super_admin_only() from public, anon, authenticated;

comment on function public.guard_mar_authored_case_versions_super_admin_only() is
  'PR 93 item 18: authored MAR case versions are written only by Super Admin, the service role or sessions without an end-user JWT.';

drop trigger if exists zz_guard_mar_authored_case_versions on public.mar_authored_case_versions;
create trigger zz_guard_mar_authored_case_versions
  before insert or update or delete on public.mar_authored_case_versions
  for each row execute function public.guard_mar_authored_case_versions_super_admin_only();
