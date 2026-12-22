-- A presentation cutoff, enabled explicitly after UI release. Originals and chart times are never modified.
create table public.emr_day_one_display (
  room_id bigint primary key references public.rooms(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  enabled_at timestamptz not null default clock_timestamp(),
  enabled_by uuid not null
);
alter table public.emr_day_one_display enable row level security;
revoke all on table public.emr_day_one_display from public,anon,authenticated;

create function public.emr_day_one_display_enabled(p_patient uuid,p_assignment uuid default null,p_enable boolean default false)
returns boolean language plpgsql security definer set search_path = pg_catalog,public as $$
declare cutoff timestamptz;
begin
  if p_enable or p_assignment is null then
    if not public.emr_vitals_flowsheet_is_super_admin() then raise exception 'forbidden' using errcode='42501'; end if;
  end if;
  if not exists(select 1 from public.rooms where id=57 and room_number::text='402' and patient_id=p_patient) then return false; end if;
  if p_assignment is not null then
    select case_started_at into cutoff from public.student_room_assignments
      where id=p_assignment and student_id=auth.uid() and room_id=57;
    if cutoff is null or p_enable then return false; end if;
  end if;
  if p_enable then
    insert into public.emr_day_one_display(room_id,patient_id,enabled_by) values(57,p_patient,auth.uid())
      on conflict(room_id) do nothing;
  end if;
  return exists(select 1 from public.emr_day_one_display where room_id=57 and patient_id=p_patient
    and (p_assignment is null or enabled_at <= cutoff));
end;
$$;
revoke all on function public.emr_day_one_display_enabled(uuid,uuid,boolean) from public,anon;
grant execute on function public.emr_day_one_display_enabled(uuid,uuid,boolean) to authenticated;
