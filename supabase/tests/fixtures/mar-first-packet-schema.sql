-- Disposable fixture for 20261210010000_manual_mar_publish_from_saved_history.sql.
-- Loaded AFTER fixtures/learning-library-practice-schema.sql (which already
-- mirrors student_room_assignments, manual_mar_packets, manual_mar_assignment_snapshots,
-- the manual MAR snapshot trigger, get_mar_eligible_case_version and
-- create_test_user_assignment_with_manual_snapshot verbatim from production).
-- Adds the authored-history and packet-audit side of the MAR contract, as read
-- read-only (Management API, pg_get_functiondef / information_schema) from the
-- shared project on 2026-12-09:
--   tables  manual_mar_packet_audit, mar_history_revisions, mar_administration_events,
--           mar_save_operations, mar_authored_case_versions, schools, medical_orders (stub)
--   funcs   manual_mar_validate_events, save_manual_mar_packet, get_manual_mar_packet,
--           publish_mar_case_version_from_manual_packet, save_mar_history_atomic,
--           get_manual_mar_readiness (bodies verbatim)
-- Deviation: FKs to auth.users are omitted (no auth.users in the fixture).
-- Never run this against a shared or production database.
\set ON_ERROR_STOP on

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;

create table if not exists public.schools (id uuid primary key, name text not null);
create table public.medical_orders (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patients(id) on delete cascade,
  room_id integer references public.rooms(id) on delete cascade,
  assignment_id uuid
);
create table public.manual_mar_packet_audit (
  id uuid primary key default gen_random_uuid(),
  packet_id uuid not null references public.manual_mar_packets(id) on delete cascade,
  request_id uuid not null unique,
  prior_revision integer not null,
  next_revision integer not null,
  events jsonb not null check (jsonb_typeof(events) = 'array'),
  actor_id uuid not null,
  created_at timestamptz not null default now(),
  patient_id uuid not null,
  room_id integer not null,
  case_version text not null,
  expected_revision integer not null,
  payload_hash text not null
);
alter table public.manual_mar_packets add constraint manual_mar_packets_patient_id_room_id_case_version_key unique (patient_id, room_id, case_version);
alter table public.manual_mar_packets add constraint manual_mar_packets_revision_check check (revision >= 0);
alter table public.manual_mar_packets add constraint manual_mar_packets_events_check check (jsonb_typeof(events) = 'array');
create table public.mar_history_revisions (
  patient_id uuid not null references public.patients(id) on delete cascade,
  room_id integer not null references public.rooms(id) on delete cascade,
  assignment_id uuid references public.student_room_assignments(id) on delete cascade,
  scope_key text primary key,
  revision integer not null default 0,
  updated_at timestamptz not null default now()
);
create table public.mar_administration_events (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null,
  room_id integer,
  assignment_id uuid,
  order_id uuid,
  case_version text not null,
  occurrence_key text not null,
  relative_offset_hours numeric,
  administered_at timestamptz,
  medication_name text not null,
  ordered_dose text, administered_dose text, unit text, route text, frequency text,
  category text not null default 'scheduled',
  status text not null default 'Not documented',
  simulated_clinician text, reason text, prn_indication text, response text,
  infusion_details jsonb,
  source text not null default 'authored_scenario',
  actor_id uuid, actor_label text,
  record_version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create unique index mar_event_occurrence_identity on public.mar_administration_events (patient_id, coalesce(room_id, 0), coalesce(assignment_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(order_id, '00000000-0000-0000-0000-000000000000'::uuid), case_version, occurrence_key) where deleted_at is null;
create table public.mar_save_operations (
  request_id uuid primary key,
  patient_id uuid not null references public.patients(id) on delete cascade,
  room_id integer not null references public.rooms(id) on delete cascade,
  assignment_id uuid references public.student_room_assignments(id) on delete cascade,
  case_version text not null,
  content_hash text not null,
  expected_revision integer not null,
  actor_id uuid not null,
  result jsonb not null,
  created_by uuid,
  created_at timestamptz not null default now()
);
create table public.mar_authored_case_versions (
  room_id integer not null references public.rooms(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  school_id uuid not null references public.schools(id) on delete cascade,
  case_version text not null,
  order_snapshot jsonb not null,
  event_snapshot jsonb not null,
  content_hash text not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  source_packet_id uuid references public.manual_mar_packets(id) on delete restrict,
  source_packet_revision integer,
  primary key (room_id, case_version),
  check (jsonb_typeof(order_snapshot) = 'array' and jsonb_typeof(event_snapshot) = 'array')
);
alter table public.manual_mar_packet_audit enable row level security;
alter table public.mar_history_revisions enable row level security;
alter table public.mar_administration_events enable row level security;
alter table public.mar_save_operations enable row level security;
alter table public.mar_authored_case_versions enable row level security;
revoke all on public.manual_mar_packet_audit, public.mar_history_revisions, public.mar_administration_events,
  public.mar_save_operations, public.mar_authored_case_versions, public.medical_orders from anon, authenticated;

-- Function bodies copied verbatim from the shared project (pg_get_functiondef).
CREATE OR REPLACE FUNCTION public.manual_mar_validate_events(p_events jsonb)
 RETURNS void
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare
  event jsonb;
  hours numeric;
begin
  if jsonb_typeof(p_events) <> 'array' then raise exception 'MANUAL_MAR_EVENTS_ARRAY_REQUIRED'; end if;
  for event in select value from jsonb_array_elements(p_events) loop
    if jsonb_typeof(event) <> 'object' then raise exception 'MANUAL_MAR_EVENT_OBJECT_REQUIRED'; end if;
    if coalesce(nullif(btrim(event->>'medicationName'), ''), '') = '' then raise exception 'MANUAL_MAR_MEDICATION_REQUIRED'; end if;
    if coalesce(nullif(btrim(event->>'occurrenceKey'), ''), '') = '' then raise exception 'MANUAL_MAR_OCCURRENCE_REQUIRED'; end if;
    if event->>'category' not in ('scheduled', 'prn', 'one_time', 'infusion') then raise exception 'MANUAL_MAR_CATEGORY_INVALID'; end if;
    if event->>'status' not in ('Given', 'Held', 'Refused', 'Not given', 'Started', 'Rate changed', 'Stopped', 'Not documented') then raise exception 'MANUAL_MAR_STATUS_INVALID'; end if;
    if event ? 'source' and event->>'source' = 'learner' then raise exception 'MANUAL_MAR_LEARNER_SOURCE_REJECTED'; end if;
    if event ? 'source' and event->>'source' not in ('authored_scenario', 'simulation') then raise exception 'MANUAL_MAR_SOURCE_INVALID'; end if;
    if event ? 'orderId' and nullif(event->>'orderId', '') is not null then raise exception 'MANUAL_MAR_ORDER_ID_NOT_ALLOWED'; end if;
    if event ? 'relativeOffsetHours' and event->'relativeOffsetHours' <> 'null' and jsonb_typeof(event->'relativeOffsetHours') <> 'number' then raise exception 'MANUAL_MAR_RELATIVE_HOURS_INVALID'; end if;
    if event ? 'relativeOffsetHours' and event->'relativeOffsetHours' <> 'null' then
      hours := (event->>'relativeOffsetHours')::numeric;
      if hours < 0 or hours > 72 then raise exception 'MANUAL_MAR_RELATIVE_HOURS_INVALID'; end if;
    end if;
  end loop;
end;
$function$;


CREATE OR REPLACE FUNCTION public.save_manual_mar_packet(p_request_id uuid, p_patient_id uuid, p_room_id integer, p_case_version text, p_expected_revision integer, p_events jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  actor uuid := auth.uid();
  actor_role text;
  room_patient uuid;
  room_school uuid;
  packet public.manual_mar_packets%rowtype;
  prior_audit public.manual_mar_packet_audit%rowtype;
  next_revision integer;
  request_hash text;
begin
  if actor is null then raise exception 'MANUAL_MAR_AUTH_REQUIRED'; end if;
  select role into actor_role from public.profiles where id = actor;
  if actor_role is null or actor_role not in ('school_admin', 'super_admin') then raise exception 'MANUAL_MAR_ADMIN_REQUIRED'; end if;
  if p_request_id is null or p_patient_id is null or p_room_id is null or nullif(btrim(p_case_version), '') is null or p_expected_revision is null or p_expected_revision < 0 then raise exception 'MANUAL_MAR_INVALID_REQUEST'; end if;
  perform public.manual_mar_validate_events(p_events);
  request_hash := md5(p_patient_id::text || '|' || p_room_id::text || '|' || p_case_version || '|' || p_expected_revision::text || '|' || p_events::text);
  select patient_id, school_id into room_patient, room_school from public.rooms where id = p_room_id;
  if room_patient is distinct from p_patient_id then raise exception 'MANUAL_MAR_ROOM_PATIENT_MISMATCH'; end if;
  if actor_role <> 'super_admin' and not exists (select 1 from public.profiles where id = actor and school_id = room_school) then raise exception 'MANUAL_MAR_SCHOOL_SCOPE_MISMATCH'; end if;
  perform pg_advisory_xact_lock(hashtext('manual-mar-request:' || p_request_id::text));
  select * into prior_audit from public.manual_mar_packet_audit where request_id = p_request_id for update;
  if found then
    if prior_audit.actor_id is distinct from actor or prior_audit.patient_id is distinct from p_patient_id or prior_audit.room_id is distinct from p_room_id or prior_audit.case_version is distinct from p_case_version or prior_audit.expected_revision is distinct from p_expected_revision or prior_audit.payload_hash is distinct from request_hash or prior_audit.events is distinct from p_events then
      raise exception 'MANUAL_MAR_RETRY_PAYLOAD_MISMATCH';
    end if;
    return jsonb_build_object('packetId', prior_audit.packet_id, 'revision', prior_audit.next_revision, 'caseVersion', prior_audit.case_version);
  end if;
  perform pg_advisory_xact_lock(hashtext('manual-mar:' || p_patient_id::text || ':' || p_room_id::text || ':' || p_case_version));
  select * into packet from public.manual_mar_packets where patient_id = p_patient_id and room_id = p_room_id and case_version = p_case_version for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'MANUAL_MAR_REVISION_CONFLICT'; end if;
    insert into public.manual_mar_packets(patient_id, room_id, case_version, revision, events, created_by) values (p_patient_id, p_room_id, p_case_version, 1, p_events, actor) returning * into packet;
  else
    if packet.revision <> p_expected_revision then raise exception 'MANUAL_MAR_REVISION_CONFLICT'; end if;
    next_revision := packet.revision + 1;
    update public.manual_mar_packets set revision = next_revision, events = p_events, updated_at = now(), created_by = actor where id = packet.id returning * into packet;
  end if;
  insert into public.manual_mar_packet_audit(packet_id, request_id, prior_revision, next_revision, events, actor_id, patient_id, room_id, case_version, expected_revision, payload_hash)
    values (packet.id, p_request_id, packet.revision - 1, packet.revision, p_events, actor, p_patient_id, p_room_id, p_case_version, p_expected_revision, request_hash);
  return jsonb_build_object('packetId', packet.id, 'revision', packet.revision, 'caseVersion', packet.case_version);
end;
$function$;


CREATE OR REPLACE FUNCTION public.get_manual_mar_packet(p_patient_id uuid, p_room_id integer, p_assignment_id uuid, p_case_version text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  actor uuid := auth.uid();
  actor_role text;
  room_patient uuid;
  room_school uuid;
  packet public.manual_mar_packets%rowtype;
  snapshot public.manual_mar_assignment_snapshots%rowtype;
begin
  if actor is null then raise exception 'MANUAL_MAR_AUTH_REQUIRED'; end if;
  select role into actor_role from public.profiles where id = actor;
  if actor_role is null then raise exception 'MANUAL_MAR_ACTOR_NOT_FOUND'; end if;
  select patient_id, school_id into room_patient, room_school from public.rooms where id = p_room_id;
  if room_patient is distinct from p_patient_id then raise exception 'MANUAL_MAR_ROOM_PATIENT_MISMATCH'; end if;
  if p_assignment_id is null then
    if actor_role not in ('school_admin', 'super_admin') then raise exception 'MANUAL_MAR_ADMIN_REQUIRED'; end if;
    if actor_role <> 'super_admin' and not exists (select 1 from public.profiles where id = actor and school_id = room_school) then raise exception 'MANUAL_MAR_SCHOOL_SCOPE_MISMATCH'; end if;
    select * into packet from public.manual_mar_packets where patient_id = p_patient_id and room_id = p_room_id and case_version = p_case_version;
    if not found then return null; end if;
    return jsonb_build_object('id', packet.id, 'patientId', packet.patient_id, 'roomId', packet.room_id, 'caseVersion', packet.case_version, 'revision', packet.revision, 'events', packet.events, 'updatedAt', packet.updated_at);
  end if;
  if not exists (select 1 from public.student_room_assignments a where a.id = p_assignment_id and a.student_id = actor and a.room_id = p_room_id and a.case_key_version = p_case_version and exists (select 1 from public.rooms r where r.id = a.room_id and r.patient_id = p_patient_id)) then
    raise exception 'MANUAL_MAR_ASSIGNMENT_SCOPE_MISMATCH';
  end if;
  select * into snapshot from public.manual_mar_assignment_snapshots where assignment_id = p_assignment_id;
  if not found then return null; end if;
  if snapshot.patient_id is distinct from p_patient_id or snapshot.room_id is distinct from p_room_id or snapshot.case_version is distinct from p_case_version then raise exception 'MANUAL_MAR_SNAPSHOT_SCOPE_MISMATCH'; end if;
  return jsonb_build_object('id', snapshot.id, 'patientId', snapshot.patient_id, 'roomId', snapshot.room_id, 'caseVersion', snapshot.case_version, 'revision', snapshot.packet_revision, 'events', snapshot.events, 'updatedAt', snapshot.created_at);
end;
$function$;


CREATE OR REPLACE FUNCTION public.publish_mar_case_version_from_manual_packet(p_room_id integer, p_case_version text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;


CREATE OR REPLACE FUNCTION public.save_mar_history_atomic(p_request_id uuid, p_patient_id uuid, p_room_id integer, p_assignment_id uuid, p_case_version text, p_expected_revision integer, p_events jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  actor_id_value uuid := auth.uid();
  actor_role text;
  scope_key_value text := p_patient_id::text || ':' || p_room_id::text || ':' || coalesce(p_assignment_id::text, 'baseline');
  current_revision integer;
  next_revision integer;
  v_content_hash text;
  prior public.mar_save_operations%rowtype;
  result jsonb;
begin
  if actor_id_value is null then raise exception 'MAR_AUTH_REQUIRED'; end if;
  select role into actor_role from public.profiles where id = actor_id_value;
  if actor_role is null then raise exception 'MAR_ACTOR_NOT_FOUND'; end if;
  if actor_role not in ('school_admin', 'super_admin') then raise exception 'MAR_ADMIN_REQUIRED'; end if;
  if p_request_id is null or p_room_id is null or p_case_version is null or btrim(p_case_version) = '' or p_expected_revision is null or p_expected_revision < 0 or jsonb_typeof(p_events) <> 'array' then
    raise exception 'MAR_INVALID_BATCH';
  end if;
  v_content_hash := encode(extensions.digest(convert_to(p_events::text || ':' || p_case_version, 'utf8'), 'sha256'), 'hex');
  if not exists (select 1 from public.rooms r where r.id = p_room_id and r.patient_id = p_patient_id
    and (actor_role = 'super_admin' or exists (select 1 from public.profiles p where p.id = actor_id_value and p.school_id = r.school_id))) then
    raise exception 'MAR_ROOM_PATIENT_MISMATCH';
  end if;
  if p_assignment_id is not null and not exists (
    select 1 from public.student_room_assignments a join public.rooms r on r.id = a.room_id
    where a.id = p_assignment_id and a.room_id = p_room_id and r.patient_id = p_patient_id
      and coalesce(a.case_key_version, a.scenario_baseline_version::text) = p_case_version
  ) then raise exception 'MAR_ASSIGNMENT_ROOM_MISMATCH'; end if;
  if exists (select 1 from jsonb_array_elements(p_events) value where
    coalesce(value->>'caseVersion', p_case_version) <> p_case_version
    or nullif(value->>'relativeOffsetHours','') is not null and ((value->>'relativeOffsetHours')::numeric <= 0 or (value->>'relativeOffsetHours')::numeric > 72)
    or nullif(value->>'orderId','') is not null and not exists (select 1 from public.medical_orders o where o.id = (value->>'orderId')::uuid and o.patient_id = p_patient_id and o.room_id = p_room_id and (o.assignment_id is null or o.assignment_id = p_assignment_id))) then
    raise exception 'MAR_LINEAGE_MISMATCH';
  end if;

  -- A request ID is the idempotency claim. Lock it before the first lookup so
  -- two simultaneous first calls cannot both pass the absent-row check.
  perform pg_advisory_xact_lock(hashtext(p_request_id::text));
  select * into prior from public.mar_save_operations where request_id = p_request_id for update;
  if found then
    if prior.content_hash is distinct from v_content_hash
      or prior.patient_id is distinct from p_patient_id
      or prior.room_id is distinct from p_room_id
      or prior.assignment_id is distinct from p_assignment_id
      or prior.case_version is distinct from p_case_version
      or prior.expected_revision is distinct from p_expected_revision
      or prior.actor_id is distinct from actor_id_value then
      raise exception 'MAR_RETRY_PAYLOAD_MISMATCH';
    end if;
    return prior.result;
  end if;

  -- The snapshot and its materialized rows are created before the operation is
  -- recorded, all inside this transaction. Any later exception rolls back all.
  if p_assignment_id is not null then
    insert into public.mar_assignment_baseline_versions(assignment_id, case_version, patient_id, room_id, event_snapshot, content_hash, created_by)
    values (p_assignment_id, p_case_version, p_patient_id, p_room_id, p_events, v_content_hash, actor_id_value)
    on conflict (assignment_id, case_version) do nothing;
    if exists (select 1 from public.mar_assignment_baseline_versions b where b.assignment_id = p_assignment_id and b.case_version = p_case_version and b.content_hash <> v_content_hash) then
      raise exception 'MAR_BASELINE_VERSION_IMMUTABLE';
    end if;
  end if;
  insert into public.mar_history_revisions(patient_id, room_id, assignment_id, scope_key)
  values (p_patient_id, p_room_id, p_assignment_id, scope_key_value) on conflict (scope_key) do nothing;
  select revision into current_revision from public.mar_history_revisions where scope_key = scope_key_value for update;
  if current_revision is distinct from coalesce(p_expected_revision, current_revision) then raise exception 'MAR_REVISION_CONFLICT'; end if;
  next_revision := current_revision + 1;
  insert into public.mar_administration_events (
    id, patient_id, room_id, assignment_id, order_id, case_version, occurrence_key, relative_offset_hours, administered_at,
    medication_name, ordered_dose, administered_dose, unit, route, frequency, category, status, simulated_clinician, reason,
    prn_indication, response, infusion_details, source, actor_id, actor_label, record_version)
  select coalesce(nullif(value->>'id','')::uuid, gen_random_uuid()), p_patient_id, p_room_id, p_assignment_id,
    nullif(value->>'orderId','')::uuid, p_case_version, value->>'occurrenceKey', nullif(value->>'relativeOffsetHours','')::numeric,
    nullif(value->>'administeredAt','')::timestamptz, value->>'medicationName', value->>'orderedDose', value->>'administeredDose',
    value->>'unit', value->>'route', value->>'frequency', coalesce(value->>'category','scheduled'), coalesce(value->>'status','Not documented'),
    value->>'simulatedClinician', value->>'reason', value->>'prnIndication', value->>'response', value->'infusionDetails',
    coalesce(value->>'source','authored_scenario'), actor_id_value, value->>'actorLabel', next_revision
  from jsonb_array_elements(p_events) value
  on conflict (patient_id, coalesce(room_id, 0), coalesce(assignment_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(order_id, '00000000-0000-0000-0000-000000000000'::uuid), case_version, occurrence_key) where deleted_at is null
  do update set relative_offset_hours = excluded.relative_offset_hours, administered_at = excluded.administered_at, ordered_dose = excluded.ordered_dose,
    administered_dose = excluded.administered_dose, unit = excluded.unit, route = excluded.route, frequency = excluded.frequency,
    category = excluded.category, status = excluded.status, simulated_clinician = excluded.simulated_clinician, reason = excluded.reason,
    prn_indication = excluded.prn_indication, response = excluded.response, infusion_details = excluded.infusion_details,
    actor_id = excluded.actor_id, actor_label = excluded.actor_label, record_version = next_revision, updated_at = now();
  update public.mar_history_revisions set revision = next_revision, updated_at = now() where scope_key = scope_key_value;
  result := jsonb_build_object('scopeKey', scope_key_value, 'revision', next_revision, 'caseVersion', p_case_version, 'contentHash', v_content_hash);
  insert into public.mar_save_operations(request_id, patient_id, room_id, assignment_id, case_version, content_hash, expected_revision, actor_id, result, created_by)
  values (p_request_id, p_patient_id, p_room_id, p_assignment_id, p_case_version, v_content_hash, p_expected_revision, actor_id_value, result, actor_id_value);
  return result;
end;
$function$;


CREATE OR REPLACE FUNCTION public.get_manual_mar_readiness()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  ready boolean;
begin
  ready := to_regclass('public.manual_mar_packets') is not null
    and to_regclass('public.manual_mar_assignment_snapshots') is not null
    and to_regprocedure('public.manual_mar_snapshot_new_assignment()') is not null
    and to_regprocedure('public.get_manual_mar_packet(uuid,integer,uuid,text)') is not null;
  return jsonb_build_object('available', ready, 'ready', ready, 'schemaVersion', case when ready then 2 else 0 end, 'automaticGeneration', false, 'immutableAssignmentSnapshots', ready);
end;
$function$;


-- Grants as on the shared project.
revoke all on function public.manual_mar_validate_events(jsonb) from public, anon, authenticated;
revoke all on function public.save_manual_mar_packet(uuid, uuid, integer, text, integer, jsonb) from public, anon;
grant execute on function public.save_manual_mar_packet(uuid, uuid, integer, text, integer, jsonb) to authenticated;
revoke all on function public.get_manual_mar_packet(uuid, integer, uuid, text) from public, anon;
grant execute on function public.get_manual_mar_packet(uuid, integer, uuid, text) to authenticated;
revoke all on function public.publish_mar_case_version_from_manual_packet(integer, text) from public, anon;
grant execute on function public.publish_mar_case_version_from_manual_packet(integer, text) to authenticated;
revoke all on function public.save_mar_history_atomic(uuid, uuid, integer, uuid, text, integer, jsonb) from public, anon;
grant execute on function public.save_mar_history_atomic(uuid, uuid, integer, uuid, text, integer, jsonb) to authenticated;
revoke all on function public.get_manual_mar_readiness() from public, anon;
grant execute on function public.get_manual_mar_readiness() to authenticated;
