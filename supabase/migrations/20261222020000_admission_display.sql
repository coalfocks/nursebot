-- Opt-in projection of an overlapping historical import. No changes to clinical rows.
create table public.emr_admission_display (
  room_id bigint primary key references public.rooms(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  source_ids uuid[] not null,
  enabled_by uuid not null,
  enabled_at timestamptz not null default clock_timestamp()
);
alter table public.emr_admission_display enable row level security;
revoke all on public.emr_admission_display from public, anon, authenticated;

create function public.emr_admission_display_enabled(
  p_patient uuid, p_sources uuid[], p_assignment uuid default null, p_enable boolean default false
) returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  started timestamptz;
  current_ids uuid[];
begin
  if p_assignment is null then
    if not public.emr_vitals_flowsheet_is_super_admin() then raise exception 'forbidden' using errcode='42501'; end if;
  else
    if p_enable is not false then return false; end if;
    select case_started_at into started from public.student_room_assignments
      where id=p_assignment and room_id=34 and student_id=auth.uid();
    if started is null then return false; end if;
  end if;
  if cardinality(p_sources) is distinct from 60 or not exists (
    select 1 from public.rooms where id=34 and room_number::text='401' and patient_id=p_patient
  ) then return false; end if;
  if p_enable then
    perform 1 from public.vital_signs where patient_id=p_patient and assignment_id is null order by id for update;
    select array_agg(v.id order by v.id) into current_ids from public.vital_signs v
      where v.patient_id=p_patient and v.deleted_at is null and v.assignment_id is null
        and public.emr_vitals_flowsheet_row_in_chart(v,p_patient,34)
        and not exists(select 1 from public.vital_signs c where c.corrects_vital_id=v.id
          and c.room_id=34 and c.deleted_at is null);
    if current_ids is distinct from array(select unnest(p_sources) order by 1) then
      raise exception 'history_changed' using errcode='PT409';
    end if;
    insert into public.emr_admission_display(room_id,patient_id,source_ids,enabled_by)
      values(34,p_patient,p_sources,auth.uid()) on conflict(room_id) do nothing;
  end if;
  return exists(select 1 from public.emr_admission_display where room_id=34 and patient_id=p_patient
    and source_ids=p_sources and (p_assignment is null or enabled_at<=started));
end;
$$;
revoke all on function public.emr_admission_display_enabled(uuid,uuid[],uuid,boolean) from public,anon;
grant execute on function public.emr_admission_display_enabled(uuid,uuid[],uuid,boolean) to authenticated;
