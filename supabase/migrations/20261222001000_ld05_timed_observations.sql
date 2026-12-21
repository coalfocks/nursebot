-- Published schedules are immutable. Each actual Case Start selects the last version
-- published by then. No schedule is installed by this migration.
create table public.ld05_vital_plans (
  room_id bigint not null references public.rooms(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  revision integer not null,
  published_at timestamptz not null default clock_timestamp(),
  author_id uuid not null,
  readings jsonb not null,
  primary key(room_id,patient_id,revision)
);
alter table public.ld05_vital_plans enable row level security;
revoke all on public.ld05_vital_plans from public, anon, authenticated;

-- A read returns the current draft base. Writes require that exact revision.
create function public.ld05_vital_plan(p_room bigint,p_patient uuid,p_revision integer default null,p_readings jsonb default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog,public as $$
declare
  plan public.ld05_vital_plans;
  r jsonb;
  last_min integer := 0;
  minute_no integer;
  item record;
begin
  if not public.emr_vitals_flowsheet_is_super_admin() then raise exception 'forbidden' using errcode='42501'; end if;
  perform 1 from public.rooms where id=p_room and patient_id=p_patient
    and upper(regexp_replace(room_number::text,'[[:space:]]','','g')) ~ '^L&D05[ABC]$' for update;
  if not found then raise exception 'wrong_stage' using errcode='22023'; end if;
  select * into plan from public.ld05_vital_plans where room_id=p_room and patient_id=p_patient order by revision desc limit 1;
  if p_readings is not null then
    if p_revision is distinct from coalesce(plan.revision,0) then raise exception 'reload_schedule' using errcode='PT409'; end if;
    if jsonb_typeof(p_readings) <> 'array' or jsonb_array_length(p_readings)>48 then raise exception 'invalid_schedule'; end if;
    for r in select value from jsonb_array_elements(p_readings) loop
      if jsonb_typeof(r) <> 'object' or not (r ?& array['minute','hr','sys','dia','rr','temp','sat']) then
        raise exception 'incomplete_observation';
      end if;
      for item in select * from jsonb_each(r) loop
        if item.key not in ('minute','hr','sys','dia','rr','temp','sat','pain','device','flow') then raise exception 'unknown_field'; end if;
        if item.key='device' then
          if jsonb_typeof(item.value)<>'string' or length(r->>'device') not between 1 and 48 then raise exception 'invalid_device'; end if;
        elsif jsonb_typeof(item.value)<>'number' then raise exception 'invalid_number'; end if;
      end loop;
      minute_no := (r->>'minute')::integer;
      if minute_no <= last_min or minute_no>1440 or (r->>'hr')::numeric not between 20 and 250
         or (r->>'sys')::numeric not between 40 and 300 or (r->>'dia')::numeric not between 20 and 200
         or (r->>'sys')::numeric <= (r->>'dia')::numeric or (r->>'rr')::numeric not between 2 and 80
         or (r->>'temp')::numeric not between 80 and 115 or (r->>'sat')::numeric not between 50 and 100
         or (r->>'flow')::numeric not between 0 and 80 or (r->>'pain')::numeric not between 0 and 10
      then raise exception 'check_values_and_times'; end if;
      last_min := minute_no;
    end loop;
    insert into public.ld05_vital_plans(room_id,patient_id,revision,author_id,readings)
      values(p_room,p_patient,p_revision+1,auth.uid(),p_readings) returning * into plan;
  end if;
  return jsonb_build_object('revision',coalesce(plan.revision,0),'readings',coalesce(plan.readings,'[]'::jsonb));
end;
$$;
revoke all on function public.ld05_vital_plan(bigint,uuid,integer,jsonb) from public,anon;
grant execute on function public.ld05_vital_plan(bigint,uuid,integer,jsonb) to authenticated;

-- Source assignment ids are resolved by the existing authorized chain reader only.
-- The browser supplies no clock, stage order, predecessor ids, viewer id or cutoff.
create function public.ld05_reached_vitals(p_assignment uuid,p_room bigint,p_patient uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog,public as $$
declare
  a record;
  prior jsonb := '[]';
  result jsonb;
begin
  select s.student_id,s.school_id,s.case_started_at,s.status,s.completed_at,
    right(upper(regexp_replace(r.room_number::text,'[[:space:]]','','g')),1) as stage
  into a from public.student_room_assignments s join public.rooms r on r.id=s.room_id
  where s.id=p_assignment and s.student_id=auth.uid() and s.room_id=p_room and r.patient_id=p_patient
    and upper(regexp_replace(r.room_number::text,'[[:space:]]','','g')) ~ '^L&D05[ABC]$'
    and s.case_started_at is not null and s.status::text in ('in_progress','bedside','completed') for share of s;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  -- The existing chain reader authorizes active targets only. A standalone
  -- sandbox stage has no chain. Never guess a predecessor by patient or student.
  if a.stage <> 'A' and a.status <> 'completed' then
    begin
      select public.get_assignment_chain_prior_stage_context_for_assignment(p_assignment) into prior;
      if jsonb_typeof(prior) is distinct from 'array' then raise exception 'invalid_chain'; end if;
    exception when raise_exception then
      if sqlerrm <> 'ASSIGNMENT_CHAIN_NOT_VISIBLE' then raise; end if;
      prior := '[]'::jsonb;
    end;
  end if;
  with stages as (
    select a.stage as stage,p_room as room_id,a.case_started_at as started,
      case when a.status='completed' then coalesce(a.completed_at,a.case_started_at) else clock_timestamp() end as stopped
    union
    select distinct right(upper(regexp_replace(r.room_number::text,'[[:space:]]','','g')),1),s.room_id,s.case_started_at,s.completed_at
    from jsonb_array_elements(prior) x
    join public.student_room_assignments s on s.id::text=x->>'sourceAssignmentId'
    join public.rooms r on r.id=s.room_id
    where s.student_id=a.student_id and s.school_id is not distinct from a.school_id and r.patient_id=p_patient
      and s.status='completed' and s.case_started_at is not null and s.completed_at between s.case_started_at and a.case_started_at
      and upper(regexp_replace(r.room_number::text,'[[:space:]]','','g')) ~ '^L&D05[AB]$'
      and right(upper(regexp_replace(r.room_number::text,'[[:space:]]','','g')),1)<a.stage
  )
  select coalesce(jsonb_agg(v.value || jsonb_build_object('stage',st.stage) order by st.stage,(v.value->>'minute')::int),'[]'::jsonb)
  into result from stages st
  cross join lateral (select pl.readings from public.ld05_vital_plans pl
    where pl.patient_id=p_patient and pl.room_id=st.room_id and pl.published_at <= st.started
    order by pl.revision desc limit 1) chosen
  cross join lateral jsonb_array_elements(chosen.readings) v
  where st.started + (v.value->>'minute')::integer * interval '1 minute' <= least(st.stopped,clock_timestamp());
  return jsonb_build_object('stage',a.stage,'ended',a.status='completed','readings',result);
end;
$$;
revoke all on function public.ld05_reached_vitals(uuid,bigint,uuid) from public,anon;
grant execute on function public.ld05_reached_vitals(uuid,bigint,uuid) to authenticated;
