-- EMR Vitals Flowsheet: SpO2 + oxygen device/flow, audited Super Admin corrections, distinct added observations,
-- prospective (attempt-start pinned) effect and exact-room scope.
--
-- Additive only. Existing rows are untouched (new columns default null/false, so legacy rows are always effective and
-- keep today's scope/lineage behaviour).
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
-- Access: only Super Admin. Functions are SECURITY DEFINER, check profiles.role = 'super_admin' for auth.uid() and are
-- granted to authenticated only (anon/public revoked). No RLS policy on vital_signs is changed.

alter table public.vital_signs
  add column if not exists oxygen_device text,
  add column if not exists oxygen_flow_lpm numeric,
  add column if not exists corrects_vital_id uuid references public.vital_signs (id) on delete restrict,
  add column if not exists effective_from timestamptz,
  add column if not exists edited_by uuid references public.profiles (id) on delete set null,
  add column if not exists version integer not null default 1,
  add column if not exists flowsheet_exact_room boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'vital_signs_oxygen_flow_nonneg') then
    alter table public.vital_signs add constraint vital_signs_oxygen_flow_nonneg check (oxygen_flow_lpm is null or oxygen_flow_lpm >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'vital_signs_pain_range') then
    alter table public.vital_signs add constraint vital_signs_pain_range check (pain is null or (pain >= 0 and pain <= 10)) not valid;
  end if;
end $$;

-- One head per (corrected row, room): a second correction of the same version is a conflict, not a fork.
create unique index if not exists vital_signs_correction_head_uidx
  on public.vital_signs (corrects_vital_id, room_id)
  where corrects_vital_id is not null and deleted_at is null;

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

-- Correct an existing reading in one exact room. Returns the new (head) row.
create or replace function public.emr_vitals_flowsheet_correct(p_vital_id uuid, p_room_id bigint, p_base_version integer, p_values jsonb)
returns public.vital_signs
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
  orig public.vital_signs;
  nxt public.vital_signs;
  actor uuid := auth.uid();
begin
  if not public.emr_vitals_flowsheet_is_super_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.rooms where id = p_room_id) then raise exception 'room_not_found' using errcode = 'P0002'; end if;
  select * into orig from public.vital_signs where id = p_vital_id and deleted_at is null for update;
  if not found then raise exception 'vital_not_found' using errcode = 'P0002'; end if;
  if orig.assignment_id is not null then raise exception 'attempt_rows_are_read_only' using errcode = '42501'; end if;
  if orig.flowsheet_exact_room and orig.room_id is distinct from p_room_id then raise exception 'other_room_row' using errcode = '42501'; end if;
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
create or replace function public.emr_vitals_flowsheet_add(p_room_id bigint, p_patient_id uuid, p_collected_at timestamptz, p_values jsonb)
returns public.vital_signs
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
  nxt public.vital_signs;
  room_school uuid;
begin
  if not public.emr_vitals_flowsheet_is_super_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_collected_at is null then raise exception 'collected_at_required' using errcode = '22023'; end if;
  select school_id into room_school from public.rooms where id = p_room_id;
  if not found then raise exception 'room_not_found' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.patients where id = p_patient_id) then raise exception 'patient_not_found' using errcode = 'P0002'; end if;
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
  nxt.created_at := clock_timestamp();
  nxt.updated_at := nxt.created_at;
  insert into public.vital_signs select nxt.*;
  return nxt;
end;
$$;

revoke all on function public.emr_vitals_flowsheet_is_super_admin() from public, anon;
revoke all on function public.emr_vitals_flowsheet_apply_values(public.vital_signs, jsonb) from public, anon, authenticated;
revoke all on function public.emr_vitals_flowsheet_correct(uuid, bigint, integer, jsonb) from public, anon;
revoke all on function public.emr_vitals_flowsheet_add(bigint, uuid, timestamptz, jsonb) from public, anon;
grant execute on function public.emr_vitals_flowsheet_is_super_admin() to authenticated;
grant execute on function public.emr_vitals_flowsheet_correct(uuid, bigint, integer, jsonb) to authenticated;
grant execute on function public.emr_vitals_flowsheet_add(bigint, uuid, timestamptz, jsonb) to authenticated;
