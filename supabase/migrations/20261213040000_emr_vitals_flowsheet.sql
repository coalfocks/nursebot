-- EMR Vitals Flowsheet: SpO2 + oxygen device/flow, audited Super Admin corrections, distinct added observations,
-- prospective (attempt-start pinned) effect and exact-room scope.
--
-- Additive only. Existing rows are untouched (new columns default null/false, so legacy rows are always effective and
-- keep today's scope/lineage behaviour).
-- No new range CHECK on existing columns (pain etc.): legacy values and existing write paths are unchanged; the pain-range
-- rule is deferred (production release 2026-12-13). The only new CHECK is on the new oxygen_flow_lpm column.
--
-- Model
--   * vital_signs.timestamp stays the COLLECTION time. Corrections never change it (copied verbatim from the original).
--   * A correction is a NEW row: corrects_vital_id = the row it replaces, room_id = the exact room it was made in,
--     effective_from = server clock, edited_by = actor, version = predecessor version + 1. The original row is never
--     updated or deleted, so the prior value is retained (readback/audit = the chain).
--   * An added observation is a NEW row with effective_from = server clock, corrects_vital_id null.
--   * flowsheet_exact_room = true: the row matches only its own room (never continuing stages through room lineage)
--     and never other rooms that share the patient.
--   * Prospective: an attempt sees a flowsheet row only when effective_from <= the attempt's case_started_at (attempts
--     not yet started use the current clock, i.e. they will pick the edit up). Earlier, in-progress and completed attempts
--     keep what they had at Case Start. The read filter lives in src/features/emr/lib/vitalFlowsheet.ts.
--   * Concurrency: a correction carries the base version it was made against; if the target is no longer the head of its
--     chain for that room (someone corrected it first) or the version moved, it fails with version_conflict (HTTP 409).
--
--   * Chart isolation (server side): every write names the patient AND the room; the patient must be the room's patient
--     (rooms.patient_id, or legacy patients.room_id) and a corrected row must belong to that patient and be visible in
--     that room's chart (baseline of the patient, a room row of the room's lineage, or an exact-room row of that room;
--     never an attempt row, another room, or another stage's exact-room row). Mismatches fail with
--     patient_room_mismatch / row_not_in_chart (22023, HTTP 400).
--   * Idempotency: every write may carry a client-generated request key (client_request_id, uuid). A repeated write with
--     the same key (double-click, retry after a lost response) returns the row the first write created instead of
--     inserting again; the key is unique, checked before the version CAS, and serialised with an advisory lock. Reusing a
--     key for a different actor/patient/room/target/values fails with idempotency_key_reused (22023). Super Admin can look
--     a key up with emr_vitals_flowsheet_by_request(key) (the client confirms by re-reading the chart instead).
--   * Attempt cutoff (server side): emr_vitals_flowsheet_attempt_rows(attempt, patient, room) returns only the caller's
--     own attempt (Super Admin: any) and never a flowsheet row effective after that attempt's case_started_at. Unknown /
--     NULL case start fails closed (no flowsheet-authored rows at all, legacy rows only).
--
-- Access: writes only Super Admin. Functions are SECURITY DEFINER, check profiles.role = 'super_admin' for auth.uid()
-- (attempt reads: the attempt's own learner or Super Admin) and are granted to authenticated only (anon/public revoked).
-- RLS: existing policies on vital_signs are NOT changed. ONE additive RESTRICTIVE policy is added (to authenticated) so a
-- direct table read/write cannot reach flowsheet-authored rows (effective_from is not null) unless the caller is Super
-- Admin; learners read them only through the attempt-scoped function above. Legacy rows (effective_from null) are
-- unaffected. anon is unaffected (the existing permissive policies already return nothing to anon).

alter table public.vital_signs
  add column if not exists oxygen_device text,
  add column if not exists oxygen_flow_lpm numeric,
  add column if not exists corrects_vital_id uuid references public.vital_signs (id) on delete restrict,
  add column if not exists effective_from timestamptz,
  add column if not exists edited_by uuid references public.profiles (id) on delete set null,
  add column if not exists version integer not null default 1,
  add column if not exists flowsheet_exact_room boolean not null default false,
  add column if not exists client_request_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'vital_signs_oxygen_flow_nonneg') then
    alter table public.vital_signs add constraint vital_signs_oxygen_flow_nonneg check (oxygen_flow_lpm is null or oxygen_flow_lpm >= 0);
  end if;
end $$;

-- Feedback manifest: get_assignment_event_manifest renders vital rows with to_jsonb(v) minus bookkeeping keys. Without this,
-- the new non-null columns (version = 1, flowsheet_exact_room = false) would appear in every attempt vital event's content and
-- change the feedback evidence text/fingerprint. Strip the flowsheet bookkeeping keys (and the O2 keys when null) so the
-- manifest stays byte-identical for every existing row. Surgical: edits only that expression in the CURRENT production
-- definition; fails closed if the definition has drifted. Idempotent. Rollback reverses the same replacement.
do $$
declare
  d text;
  old_expr constant text := $e$to_jsonb(v) - 'id' - 'assignment_id' - 'patient_id' - 'room_id' - 'school_id' - 'created_at' - 'updated_at' - 'deleted_at',$e$;
  new_expr constant text := $e$to_jsonb(v) - 'id' - 'assignment_id' - 'patient_id' - 'room_id' - 'school_id' - 'created_at' - 'updated_at' - 'deleted_at' - 'corrects_vital_id' - 'effective_from' - 'edited_by' - 'version' - 'flowsheet_exact_room' - 'client_request_id' - (case when v.oxygen_device is null then 'oxygen_device' else '' end) - (case when v.oxygen_flow_lpm is null then 'oxygen_flow_lpm' else '' end),$e$;
begin
  if to_regprocedure('public.get_assignment_event_manifest(uuid)') is null then
    raise exception 'get_assignment_event_manifest(uuid) not found';
  end if;
  d := pg_get_functiondef('public.get_assignment_event_manifest(uuid)'::regprocedure);
  if position(new_expr in d) > 0 then
    return;  -- already applied
  end if;
  if (length(d) - length(replace(d, old_expr, ''))) / length(old_expr) <> 1 then
    raise exception 'get_assignment_event_manifest definition drifted: expected exactly one vital content expression';
  end if;
  execute replace(d, old_expr, new_expr);
end $$;

-- One head per (corrected row, room): a second correction of the same version is a conflict, not a fork.
create unique index if not exists vital_signs_correction_head_uidx
  on public.vital_signs (corrects_vital_id, room_id)
  where corrects_vital_id is not null and deleted_at is null;

-- Idempotency key of the flowsheet write that created the row: at most one row per key.
create unique index if not exists vital_signs_client_request_uidx
  on public.vital_signs (client_request_id)
  where client_request_id is not null;

comment on column public.vital_signs.client_request_id is 'Flowsheet write idempotency key (client-generated uuid). A repeated write with the same key returns this row instead of inserting again.';
comment on column public.vital_signs.oxygen_device is 'Oxygen delivery device at collection time (e.g. Room air, Nasal cannula). Free text, stored exactly.';
comment on column public.vital_signs.oxygen_flow_lpm is 'Oxygen flow L/min at collection time. 0 is a valid reading, distinct from null (not documented).';
comment on column public.vital_signs.corrects_vital_id is 'Flowsheet correction: the row this one replaces in room_id (prior value retained on that row).';
comment on column public.vital_signs.effective_from is 'Flowsheet edit time (server). Attempts started before this keep the previous value. Null = legacy row, always effective.';
comment on column public.vital_signs.flowsheet_exact_room is 'Flowsheet row: matches only its own room_id, never room lineage or other rooms sharing the patient.';

create or replace function public.emr_vitals_flowsheet_is_super_admin()
returns boolean
language sql stable security definer set search_path = pg_catalog, public
as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'super_admin');
$$;

create or replace function public.emr_vitals_flowsheet_apply_values(p_row public.vital_signs, p_values jsonb)
returns public.vital_signs
language plpgsql immutable set search_path = pg_catalog, public
as $$
declare k text;
begin
  if p_values is null or jsonb_typeof(p_values) <> 'object' then raise exception 'invalid_values' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(p_values) loop
    if k not in ('temperature','blood_pressure_systolic','blood_pressure_diastolic','heart_rate','respiratory_rate',
                 'oxygen_saturation','oxygen_device','oxygen_flow_lpm','pain','weight','height') then
      raise exception 'invalid_field:%', k using errcode = '22023';
    end if;
  end loop;
  -- jsonb numbers -> numeric keeps the exact decimal as entered (98.6 stays 98.6, 0 stays 0); json null clears.
  if p_values ? 'temperature' then p_row.temperature := (p_values->>'temperature')::numeric; end if;
  if p_values ? 'blood_pressure_systolic' then p_row.blood_pressure_systolic := (p_values->>'blood_pressure_systolic')::numeric; end if;
  if p_values ? 'blood_pressure_diastolic' then p_row.blood_pressure_diastolic := (p_values->>'blood_pressure_diastolic')::numeric; end if;
  if p_values ? 'heart_rate' then p_row.heart_rate := (p_values->>'heart_rate')::numeric; end if;
  if p_values ? 'respiratory_rate' then p_row.respiratory_rate := (p_values->>'respiratory_rate')::numeric; end if;
  if p_values ? 'oxygen_saturation' then p_row.oxygen_saturation := (p_values->>'oxygen_saturation')::numeric; end if;
  if p_values ? 'oxygen_flow_lpm' then p_row.oxygen_flow_lpm := (p_values->>'oxygen_flow_lpm')::numeric; end if;
  if p_values ? 'pain' then p_row.pain := (p_values->>'pain')::numeric; end if;
  if p_values ? 'weight' then p_row.weight := (p_values->>'weight')::numeric; end if;
  if p_values ? 'height' then p_row.height := (p_values->>'height')::numeric; end if;
  if p_values ? 'oxygen_device' then p_row.oxygen_device := nullif(btrim(p_values->>'oxygen_device'), ''); end if;
  return p_row;
end;
$$;

-- The room's patient (rooms.patient_id; legacy rooms without one resolve through patients.room_id, as the client does).
create or replace function public.emr_vitals_flowsheet_patient_in_room(p_patient_id uuid, p_room_id bigint)
returns boolean
language sql stable security definer set search_path = pg_catalog, public
as $$
  select p_patient_id is not null and p_room_id is not null and exists (
    select 1 from public.rooms r
    where r.id = p_room_id
      and (r.patient_id = p_patient_id
           or (r.patient_id is null and exists (select 1 from public.patients pt where pt.id = p_patient_id and pt.room_id = p_room_id)))
  );
$$;

-- The room and the stages it continues from (rooms.continues_from chain), same as the client's getRoomLineage.
create or replace function public.emr_vitals_flowsheet_room_lineage(p_room_id bigint)
returns setof bigint
language sql stable security definer set search_path = pg_catalog, public
as $$
  with recursive chain(id, continues_from, depth) as (
    select r.id, r.continues_from, 0 from public.rooms r where r.id = p_room_id
    union all
    select r.id, r.continues_from, c.depth + 1 from public.rooms r join chain c on r.id = c.continues_from where c.depth < 50
  )
  select distinct id from chain;
$$;

-- Is this (non-attempt) row part of the given patient's chart in the given room? Mirrors scopeMatchesContext + exact room.
create or replace function public.emr_vitals_flowsheet_row_in_chart(p_row public.vital_signs, p_patient_id uuid, p_room_id bigint)
returns boolean
language sql stable security definer set search_path = pg_catalog, public
as $$
  select p_row.patient_id is not distinct from p_patient_id
     and p_row.assignment_id is null
     and case
           when p_row.flowsheet_exact_room then p_row.room_id is not distinct from p_room_id
           when coalesce(p_row.override_scope, case when p_row.room_id is not null then 'room' else 'baseline' end) = 'baseline' then true
           when coalesce(p_row.override_scope, 'room') = 'room' then p_row.room_id in (select public.emr_vitals_flowsheet_room_lineage(p_room_id))
           else false
         end;
$$;

-- Idempotent replay: the row an earlier write with this request key created (null = key unused). Takes a transaction
-- advisory lock on the key so two concurrent writes with the same key cannot both insert. The earlier row must have been
-- made by the same actor for the same patient/room/target/collection time and values, else idempotency_key_reused.
create or replace function public.emr_vitals_flowsheet_replay(p_client_request_id uuid, p_patient_id uuid, p_room_id bigint,
  p_corrects_vital_id uuid, p_collected_at timestamptz, p_values jsonb)
returns public.vital_signs
language plpgsql volatile security definer set search_path = pg_catalog, public
as $$
declare prior public.vital_signs;
begin
  if p_client_request_id is null then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('emr_vitals_flowsheet:' || p_client_request_id::text, 0));
  select * into prior from public.vital_signs where client_request_id = p_client_request_id;
  if not found then return null; end if;
  if prior.edited_by is distinct from auth.uid()
     or prior.patient_id is distinct from p_patient_id
     or prior.room_id is distinct from p_room_id
     or prior.corrects_vital_id is distinct from p_corrects_vital_id
     or (p_collected_at is not null and prior.timestamp is distinct from p_collected_at)
     or public.emr_vitals_flowsheet_apply_values(prior, p_values) is distinct from prior then
    raise exception 'idempotency_key_reused' using errcode = '22023', detail = 'This request key was already used for a different write.';
  end if;
  return prior;
end;
$$;

-- Correct an existing reading in one exact room. Returns the new (head) row.
drop function if exists public.emr_vitals_flowsheet_correct(uuid, bigint, integer, jsonb);  -- pre-isolation signature (preview only)
drop function if exists public.emr_vitals_flowsheet_correct(uuid, uuid, bigint, integer, jsonb);  -- pre-idempotency signature (preview only)
create or replace function public.emr_vitals_flowsheet_correct(p_vital_id uuid, p_patient_id uuid, p_room_id bigint, p_base_version integer, p_values jsonb,
  p_client_request_id uuid default null)
returns public.vital_signs
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
  orig public.vital_signs;
  nxt public.vital_signs;
  prior public.vital_signs;
  actor uuid := auth.uid();
begin
  if not public.emr_vitals_flowsheet_is_super_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.rooms where id = p_room_id) then raise exception 'room_not_found' using errcode = 'P0002'; end if;
  if not public.emr_vitals_flowsheet_patient_in_room(p_patient_id, p_room_id) then
    raise exception 'patient_room_mismatch' using errcode = '22023', detail = 'The patient is not the patient of this room.';
  end if;
  -- A repeat of an earlier write (same key) returns that row; checked before the version CAS (the base version has moved).
  prior := public.emr_vitals_flowsheet_replay(p_client_request_id, p_patient_id, p_room_id, p_vital_id, null, p_values);
  if prior.id is not null then return prior; end if;
  select * into orig from public.vital_signs where id = p_vital_id and deleted_at is null for update;
  if not found then raise exception 'vital_not_found' using errcode = 'P0002'; end if;
  if orig.assignment_id is not null then raise exception 'attempt_rows_are_read_only' using errcode = '42501'; end if;
  if not public.emr_vitals_flowsheet_row_in_chart(orig, p_patient_id, p_room_id) then
    raise exception 'row_not_in_chart' using errcode = '22023', detail = 'The reading does not belong to this patient/room/stage.';
  end if;
  if orig.version <> coalesce(p_base_version, -1)
     or exists (select 1 from public.vital_signs c where c.corrects_vital_id = orig.id and c.room_id = p_room_id and c.deleted_at is null) then
    raise exception 'version_conflict' using errcode = 'PT409';
  end if;
  nxt := public.emr_vitals_flowsheet_apply_values(orig, p_values);
  nxt.id := gen_random_uuid();
  nxt.room_id := p_room_id;
  nxt.override_scope := 'room';
  nxt.assignment_id := null;
  nxt.timeline_entry_id := null;            -- provenance stays on the original row
  nxt.corrects_vital_id := orig.id;
  nxt.effective_from := clock_timestamp();
  nxt.edited_by := actor;
  nxt.version := orig.version + 1;
  nxt.flowsheet_exact_room := true;
  nxt.client_request_id := p_client_request_id;  -- never the original's key
  nxt.created_at := clock_timestamp();
  nxt.updated_at := nxt.created_at;
  -- nxt.timestamp is the original collection time, copied verbatim.
  insert into public.vital_signs select nxt.*;
  return nxt;
exception when unique_violation then
  raise exception 'version_conflict' using errcode = 'PT409';
end;
$$;

-- Add a new observation (new collection time) to one exact room. Returns the new row.
drop function if exists public.emr_vitals_flowsheet_add(bigint, uuid, timestamptz, jsonb);  -- pre-idempotency signature (preview only)
create or replace function public.emr_vitals_flowsheet_add(p_room_id bigint, p_patient_id uuid, p_collected_at timestamptz, p_values jsonb,
  p_client_request_id uuid default null)
returns public.vital_signs
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
  nxt public.vital_signs;
  prior public.vital_signs;
  room_school uuid;
begin
  if not public.emr_vitals_flowsheet_is_super_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_collected_at is null then raise exception 'collected_at_required' using errcode = '22023'; end if;
  select school_id into room_school from public.rooms where id = p_room_id;
  if not found then raise exception 'room_not_found' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.patients where id = p_patient_id) then raise exception 'patient_not_found' using errcode = 'P0002'; end if;
  if not public.emr_vitals_flowsheet_patient_in_room(p_patient_id, p_room_id) then
    raise exception 'patient_room_mismatch' using errcode = '22023', detail = 'The patient is not the patient of this room.';
  end if;
  prior := public.emr_vitals_flowsheet_replay(p_client_request_id, p_patient_id, p_room_id, null, p_collected_at, p_values);
  if prior.id is not null then return prior; end if;
  nxt.id := gen_random_uuid();
  nxt.patient_id := p_patient_id;
  nxt.school_id := room_school;
  nxt.room_id := p_room_id;
  nxt.override_scope := 'room';
  nxt.timestamp := p_collected_at;
  nxt := public.emr_vitals_flowsheet_apply_values(nxt, p_values);
  nxt.effective_from := clock_timestamp();
  nxt.edited_by := auth.uid();
  nxt.version := 1;
  nxt.flowsheet_exact_room := true;
  nxt.client_request_id := p_client_request_id;
  nxt.created_at := clock_timestamp();
  nxt.updated_at := nxt.created_at;
  insert into public.vital_signs select nxt.*;
  return nxt;
end;
$$;

-- Super Admin lookup of the row a write key created (empty = not recorded). Read-only; no write is ever re-sent.
create or replace function public.emr_vitals_flowsheet_by_request(p_client_request_id uuid)
returns setof public.vital_signs
language plpgsql stable security definer set search_path = pg_catalog, public
as $$
begin
  if not public.emr_vitals_flowsheet_is_super_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return query select v.* from public.vital_signs v where v.client_request_id = p_client_request_id;
end;
$$;

-- Attempt-scoped read: the caller's own attempt (Super Admin: any), cutoff-filtered at the attempt's Case Start.
create or replace function public.emr_vitals_flowsheet_attempt_rows(p_assignment_id uuid, p_patient_id uuid, p_room_id bigint default null)
returns setof public.vital_signs
language plpgsql stable security definer set search_path = pg_catalog, public
as $$
declare
  att record;
  is_sa boolean := public.emr_vitals_flowsheet_is_super_admin();
begin
  if auth.uid() is null then raise exception 'forbidden' using errcode = '42501'; end if;
  select a.id, a.student_id, a.room_id, a.case_started_at into att from public.student_room_assignments a where a.id = p_assignment_id;
  if not found and is_sa then raise exception 'attempt_not_found' using errcode = 'P0002'; end if;
  if not found or (att.student_id is distinct from auth.uid() and not is_sa) then
    raise exception 'forbidden' using errcode = '42501'; -- someone else's attempt (or unknown id) looks the same
  end if;
  if p_room_id is not null and p_room_id is distinct from att.room_id then
    raise exception 'attempt_room_mismatch' using errcode = '22023';
  end if;
  if not public.emr_vitals_flowsheet_patient_in_room(p_patient_id, att.room_id) then
    raise exception 'patient_room_mismatch' using errcode = '22023';
  end if;
  return query
    select v.* from public.vital_signs v
    where v.patient_id = p_patient_id
      and v.deleted_at is null
      and (v.assignment_id is null or v.assignment_id = att.id)            -- never another attempt's rows
      and (not v.flowsheet_exact_room or v.room_id = att.room_id)          -- exact-room rows only in their room
      -- prospective cutoff; unknown/NULL case start fails closed (legacy rows only)
      and (v.effective_from is null or (att.case_started_at is not null and v.effective_from <= att.case_started_at))
    order by v.timestamp desc, v.created_at desc, v.id desc;
end;
$$;

-- Direct table access cannot reach flowsheet-authored rows unless Super Admin (restrictive: ANDed with existing policies).
drop policy if exists emr_vitals_flowsheet_rows_super_admin_only on public.vital_signs;
create policy emr_vitals_flowsheet_rows_super_admin_only on public.vital_signs
  as restrictive for all to authenticated
  using (effective_from is null or (select public.emr_vitals_flowsheet_is_super_admin()))
  with check (
    (effective_from is null and corrects_vital_id is null and not flowsheet_exact_room and edited_by is null and client_request_id is null)
    or (select public.emr_vitals_flowsheet_is_super_admin())
  );

revoke all on function public.emr_vitals_flowsheet_patient_in_room(uuid, bigint) from public, anon, authenticated;
revoke all on function public.emr_vitals_flowsheet_room_lineage(bigint) from public, anon, authenticated;
revoke all on function public.emr_vitals_flowsheet_row_in_chart(public.vital_signs, uuid, bigint) from public, anon, authenticated;
revoke all on function public.emr_vitals_flowsheet_attempt_rows(uuid, uuid, bigint) from public, anon;
grant execute on function public.emr_vitals_flowsheet_attempt_rows(uuid, uuid, bigint) to authenticated;
revoke all on function public.emr_vitals_flowsheet_is_super_admin() from public, anon;
revoke all on function public.emr_vitals_flowsheet_apply_values(public.vital_signs, jsonb) from public, anon, authenticated;
revoke all on function public.emr_vitals_flowsheet_replay(uuid, uuid, bigint, uuid, timestamptz, jsonb) from public, anon, authenticated;
revoke all on function public.emr_vitals_flowsheet_correct(uuid, uuid, bigint, integer, jsonb, uuid) from public, anon;
revoke all on function public.emr_vitals_flowsheet_add(bigint, uuid, timestamptz, jsonb, uuid) from public, anon;
revoke all on function public.emr_vitals_flowsheet_by_request(uuid) from public, anon;
grant execute on function public.emr_vitals_flowsheet_is_super_admin() to authenticated;
grant execute on function public.emr_vitals_flowsheet_correct(uuid, uuid, bigint, integer, jsonb, uuid) to authenticated;
grant execute on function public.emr_vitals_flowsheet_add(bigint, uuid, timestamptz, jsonb, uuid) to authenticated;
grant execute on function public.emr_vitals_flowsheet_by_request(uuid) to authenticated;
