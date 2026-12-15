-- New synthetic stage preview ONLY: fields needed by unchanged production vitals readers.
alter table public.vital_signs
 add column if not exists temperature numeric,
 add column if not exists blood_pressure_systolic numeric,
 add column if not exists blood_pressure_diastolic numeric,
 add column if not exists respiratory_rate numeric,
 add column if not exists oxygen_saturation numeric,
 add column if not exists pain numeric,
 add column if not exists weight numeric,
 add column if not exists height numeric,
 add column if not exists deleted_at timestamptz,
 add column if not exists oxygen_device text,
 add column if not exists oxygen_flow_lpm numeric,
 add column if not exists corrects_vital_id uuid,
 add column if not exists effective_from timestamptz,
 add column if not exists edited_by uuid,
 add column if not exists version integer not null default 1,
 add column if not exists flowsheet_exact_room boolean not null default false;

-- Verbatim existing read helpers; no production edits or write APIs.
create or replace function public.emr_vitals_flowsheet_is_super_admin()
returns boolean
language sql stable security definer set search_path = pg_catalog, public
as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'super_admin');
$$;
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
revoke all on function public.emr_vitals_flowsheet_patient_in_room(uuid,bigint) from public,anon,authenticated;
revoke all on function public.emr_vitals_flowsheet_is_super_admin() from public,anon;
grant execute on function public.emr_vitals_flowsheet_is_super_admin() to authenticated;
revoke all on function public.emr_vitals_flowsheet_attempt_rows(uuid,uuid,bigint) from public,anon;
grant execute on function public.emr_vitals_flowsheet_attempt_rows(uuid,uuid,bigint) to authenticated;
