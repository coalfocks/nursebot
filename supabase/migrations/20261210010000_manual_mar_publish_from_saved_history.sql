-- NOT APPLIED. Requires Cole's approval before it is run against any shared DB.
-- Rollback: supabase/rollbacks/20261210010000_manual_mar_publish_from_saved_history.rollback.sql
--
-- Publish the FIRST versioned manual MAR packet of a room from the authored MAR
-- history that the admin editor already saved.
--
-- Why: when a room has no manual packet yet and get_mar_readiness() is ready,
-- the admin MAR editor (MedicationAdministrationRecord) falls back to the
-- automatic path and saves the authored baseline with save_mar_history_atomic()
-- into mar_administration_events / mar_history_revisions. Nothing in the app
-- ever turns that saved history into a manual_mar_packets row, and every
-- learner-facing reader (get_mar_eligible_case_version, Test Room
-- create_test_user_assignment_with_manual_snapshot, the Learning Library card
-- learning_library_practice_card_room) requires a manual packet. So such a room
-- can never become "published" from the editor.
--
-- Smallest additive change: ONE new function. It does not change any existing
-- function, table, policy, trigger or row.
--   publish_manual_mar_packet_from_history(p_request_id, p_room_id,
--     p_expected_history_revision, p_case_version default null)
--     1. Same authorization as save_manual_mar_packet (school_admin of the
--        room's owning school, or super_admin). Never wider: it then calls
--        save_manual_mar_packet itself, which re-checks.
--     2. Reads (never writes) the saved baseline history: live
--        mar_administration_events with assignment_id IS NULL for the room's
--        patient and the room case version (default room-<id>-mar-v1, the same
--        key the editor saves under), pinned to the mar_history_revisions
--        revision the admin saw (FOR SHARE: a concurrent history save waits).
--     3. Validates with manual_mar_validate_events (via an explicit call and
--        again inside save_manual_mar_packet). Any failure aborts everything.
--     4. Creates revision 1 of the packet through the EXISTING
--        save_manual_mar_packet(p_request_id, ..., expected_revision 0, ...):
--        identical revision semantics, request-id idempotency and
--        manual_mar_packet_audit row as an editor save.
--     5. Publishes through the EXISTING
--        publish_mar_case_version_from_manual_packet(p_room_id, null).
--   First-packet only: if the room already has a packet with exactly these
--   events, it returns {reused:true} (retry-safe, no new rows besides an
--   idempotent publish); any other existing packet is refused, untouched.

create or replace function public.publish_manual_mar_packet_from_history(
  p_request_id uuid,
  p_room_id integer,
  p_expected_history_revision integer,
  p_case_version text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  room_patient uuid;
  room_school uuid;
  version_name text;
  scope_key_value text;
  history_revision integer;
  history_events jsonb;
  existing public.manual_mar_packets%rowtype;
  saved jsonb;
  published jsonb;
  reused boolean := false;
begin
  if actor is null then raise exception 'MANUAL_MAR_AUTH_REQUIRED'; end if;
  select role into actor_role from public.profiles where id = actor;
  if actor_role is null or actor_role not in ('school_admin', 'super_admin') then raise exception 'MANUAL_MAR_ADMIN_REQUIRED'; end if;
  if p_request_id is null or p_room_id is null or p_expected_history_revision is null or p_expected_history_revision < 1 then
    raise exception 'MANUAL_MAR_INVALID_REQUEST';
  end if;
  select patient_id, school_id into room_patient, room_school from public.rooms where id = p_room_id;
  if room_patient is null then raise exception 'MANUAL_MAR_ROOM_NOT_FOUND'; end if;
  -- Same scope rule as save_manual_mar_packet (not the wider publish rule).
  if actor_role <> 'super_admin' and not exists (select 1 from public.profiles where id = actor and school_id = room_school) then
    raise exception 'MANUAL_MAR_SCHOOL_SCOPE_MISMATCH';
  end if;
  version_name := coalesce(nullif(btrim(p_case_version), ''), format('room-%s-mar-v1', p_room_id));

  -- Same per-packet lock save_manual_mar_packet takes (re-entrant in this
  -- transaction): concurrent first-publish calls for a room serialize here.
  perform pg_advisory_xact_lock(hashtext('manual-mar:' || room_patient::text || ':' || p_room_id::text || ':' || version_name));

  -- Pin the saved history to the revision the admin reviewed.
  scope_key_value := room_patient::text || ':' || p_room_id::text || ':baseline';
  select revision into history_revision from public.mar_history_revisions where scope_key = scope_key_value for share;
  if not found then raise exception 'MANUAL_MAR_HISTORY_NOT_FOUND'; end if;
  if history_revision <> p_expected_history_revision then raise exception 'MANUAL_MAR_HISTORY_REVISION_CONFLICT'; end if;

  -- Same event envelope the editor sends to save_manual_mar_packet. orderId is
  -- carried through so validation refuses order-linked history instead of
  -- silently dropping the link.
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id::text,
      'occurrenceKey', e.occurrence_key,
      'relativeOffsetHours', e.relative_offset_hours,
      'administeredAt', e.administered_at,
      'medicationName', e.medication_name,
      'orderedDose', e.ordered_dose,
      'administeredDose', e.administered_dose,
      'unit', e.unit,
      'route', e.route,
      'frequency', e.frequency,
      'category', e.category,
      'status', e.status,
      'simulatedClinician', e.simulated_clinician,
      'reason', e.reason,
      'prnIndication', e.prn_indication,
      'response', e.response,
      'infusionDetails', e.infusion_details,
      'source', e.source,
      'actorLabel', e.actor_label,
      'orderId', e.order_id
    ) order by e.relative_offset_hours desc nulls last, e.occurrence_key, e.id), '[]'::jsonb)
    into history_events
    from public.mar_administration_events e
   where e.patient_id = room_patient
     and e.room_id = p_room_id
     and e.assignment_id is null
     and e.case_version = version_name
     and e.deleted_at is null;
  if jsonb_array_length(history_events) = 0 then raise exception 'MANUAL_MAR_HISTORY_EMPTY'; end if;
  perform public.manual_mar_validate_events(history_events);

  -- First packet only. Never overwrite or re-version an existing packet.
  select * into existing from public.manual_mar_packets
   where room_id = p_room_id and patient_id = room_patient
   order by updated_at desc, revision desc limit 1;
  if found then
    if existing.case_version is distinct from version_name or existing.events is distinct from history_events then
      raise exception 'MANUAL_MAR_PACKET_ALREADY_EXISTS';
    end if;
    reused := true;
    saved := jsonb_build_object('packetId', existing.id, 'revision', existing.revision, 'caseVersion', existing.case_version);
  else
    saved := public.save_manual_mar_packet(p_request_id, room_patient, p_room_id, version_name, 0, history_events);
  end if;

  published := public.publish_mar_case_version_from_manual_packet(p_room_id, null);

  return jsonb_build_object(
    'packetId', saved->'packetId',
    'revision', saved->'revision',
    'caseVersion', saved->'caseVersion',
    'eventCount', jsonb_array_length(history_events),
    'sourceHistoryRevision', history_revision,
    'publishedCaseVersion', published->'caseVersion',
    'reused', reused
  );
end;
$$;

revoke all on function public.publish_manual_mar_packet_from_history(uuid, integer, integer, text) from public, anon;
grant execute on function public.publish_manual_mar_packet_from_history(uuid, integer, integer, text) to authenticated;
comment on function public.publish_manual_mar_packet_from_history(uuid, integer, integer, text) is
  'Admin-only: create revision 1 of a room''s manual MAR packet from its saved baseline MAR history (via save_manual_mar_packet) and publish it (via publish_mar_case_version_from_manual_packet). Reads history; never writes it. First packet only; idempotent.';
