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

-- Explicit links created from the three actual ids in one confirmed classroom
-- assignment request. No backfill, student action or lookup by recent activity.
create table public.ld05_vital_sequences (
  stage_a uuid primary key references public.student_room_assignments(id) on delete cascade,
  stage_b uuid not null unique references public.student_room_assignments(id) on delete cascade,
  stage_c uuid not null unique references public.student_room_assignments(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  student_id uuid not null, school_id uuid not null, linked_by uuid not null,
  linked_at timestamptz not null default clock_timestamp()
);
alter table public.ld05_vital_sequences enable row level security;
revoke all on public.ld05_vital_sequences from public,anon,authenticated;

create function public.ld05_link_vital_sequences(p_groups jsonb)
returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  g record;
  row_count integer := 0;
  actor uuid := auth.uid();
  assigned_student uuid;
  assigned_school uuid;
  chart uuid;
begin
  if not exists(select 1 from public.profiles where id=actor and role in ('super_admin','school_admin')) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if jsonb_typeof(p_groups) is distinct from 'array' or jsonb_array_length(p_groups) not between 1 and 100 then
    raise exception 'invalid_groups' using errcode='22023';
  end if;
  for g in select * from jsonb_to_recordset(p_groups) as t(a uuid,b uuid,c uuid) order by a loop
    -- The only replay allowed is the exact triple from the same staff user.
    if exists(select 1 from public.ld05_vital_sequences v where v.linked_by=actor and
      (v.stage_a,v.stage_b,v.stage_c)=(g.a,g.b,g.c) and exists(select 1 from public.profiles p
        where p.id=actor and (p.role='super_admin' or (p.role='school_admin' and p.school_id=v.school_id)))) then
      row_count := row_count + 1; continue;
    end if;
    select a.student_id,a.school_id,ra.patient_id into assigned_student,assigned_school,chart
    from public.student_room_assignments a
    join public.student_room_assignments b on b.id=g.b and b.student_id=a.student_id and b.school_id=a.school_id
    join public.student_room_assignments c on c.id=g.c and c.student_id=a.student_id and c.school_id=a.school_id
    join public.rooms ra on ra.id=a.room_id
    join public.rooms rb on rb.id=b.room_id and rb.patient_id=ra.patient_id
    join public.rooms rc on rc.id=c.room_id and rc.patient_id=ra.patient_id
    join public.profiles learner on learner.id=a.student_id and learner.school_id=a.school_id
    join public.profiles staff on staff.id=actor and (staff.role='super_admin' or (staff.role='school_admin' and staff.school_id=a.school_id))
    where a.id=g.a and (a.room_id,b.room_id,c.room_id)=(39,40,41)
      and (ra.room_number::text,rb.room_number::text,rc.room_number::text)=('L&D 05 A','L&D 05 B','L&D 05 C')
      and a.assigned_by=actor and b.assigned_by=actor and c.assigned_by=actor
      and a.is_sandbox is false and b.is_sandbox is false and c.is_sandbox is false
      and a.status='assigned' and b.status='assigned' and c.status='assigned'
      and a.case_started_at is null and b.case_started_at is null and c.case_started_at is null
      and a.window_start=b.window_start and a.window_start=c.window_start
      and a.window_end=b.window_end and a.window_end=c.window_end
      and a.effective_date<b.effective_date and b.effective_date<c.effective_date
    for share of a,b,c,ra,rb,rc;
    if not found then raise exception 'unconfirmed_stage_group' using errcode='22023'; end if;
    insert into public.ld05_vital_sequences(stage_a,stage_b,stage_c,student_id,school_id,patient_id,linked_by)
      values(g.a,g.b,g.c,assigned_student,assigned_school,chart,actor);
    row_count := row_count+1;
  end loop;
  return row_count;
end;
$$;
revoke all on function public.ld05_link_vital_sequences(jsonb) from public,anon;
grant execute on function public.ld05_link_vital_sequences(jsonb) to authenticated;

-- Only exact earlier members of the confirmed same-learner sequence qualify.
-- The browser supplies no clock, stage order, predecessor ids, viewer id or cutoff.
create function public.ld05_reached_vitals(p_assignment uuid,p_room bigint,p_patient uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog,public as $$
declare
  a record;
  result jsonb;
begin
  select s.student_id,s.school_id,s.case_started_at,s.status,s.completed_at,
    right(upper(regexp_replace(r.room_number::text,'[[:space:]]','','g')),1) as stage
  into a from public.student_room_assignments s join public.rooms r on r.id=s.room_id
  where s.id=p_assignment and s.student_id=auth.uid() and s.room_id=p_room and r.patient_id=p_patient
    and upper(regexp_replace(r.room_number::text,'[[:space:]]','','g')) ~ '^L&D05[ABC]$'
    and s.case_started_at is not null and s.status::text in ('in_progress','bedside','completed') for share of s;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  -- Refuse ambiguous history. Standalone cases, test rooms and older assignments
  -- still see their own scheduled readings. Never infer a sequence by patient.
  with linked as (
    select v.* from public.ld05_vital_sequences v
    where v.patient_id=p_patient and v.student_id=a.student_id and v.school_id=a.school_id
      and v.linked_at<=a.case_started_at
      and ((p_assignment=v.stage_b and p_room=40) or (p_assignment=v.stage_c and p_room=41))
  ), prior as (
    select case when s.room_id=39 then 'A' else 'B' end as stage,
      s.room_id, s.case_started_at as started, s.completed_at as stopped, s.id
    from linked l join public.student_room_assignments s
      on (s.id=l.stage_a and s.room_id=39) or (s.id=l.stage_b and s.room_id=40 and p_room=41)
    join public.rooms r on r.id=s.room_id and r.patient_id=p_patient
    where s.student_id=l.student_id and s.school_id=l.school_id and s.is_sandbox is false
      and s.status='completed' and s.case_started_at>=l.linked_at
      and s.completed_at between s.case_started_at and a.case_started_at
  ), stages as (
    select p_assignment as id,a.stage as stage,p_room as room_id,a.case_started_at as started,
      case when a.status='completed' then coalesce(a.completed_at,a.case_started_at) else clock_timestamp() end as stopped
    union all
    select p.id,p.stage,p.room_id,p.started,p.stopped from prior p
    where (p_room=40 and p.stage='A') or (p_room=41 and exists(
      select 1 from prior pa join prior pb on pa.stage='A' and pb.stage='B' and pa.stopped<=pb.started))
  ), seen as (
    select st.stage, v.value as reading
    from stages st
    cross join lateral (select pl.readings from public.ld05_vital_plans pl
      where pl.patient_id=p_patient and pl.room_id=st.room_id and pl.published_at <= st.started
      order by pl.revision desc limit 1) chosen
    cross join lateral jsonb_array_elements(chosen.readings) v
    where st.started + (v.value->>'minute')::integer * interval '1 minute' <= least(st.stopped,clock_timestamp())
    union all
    -- Include the previous stage's actual opening reading even if no extra checks
    -- were scheduled. Respect room membership, the original start and correction heads.
    select st.stage, jsonb_build_object('minute',0,'hr',v.heart_rate,'sys',v.blood_pressure_systolic,
      'dia',v.blood_pressure_diastolic,'rr',v.respiratory_rate,'sat',v.oxygen_saturation,
      'temp',case when v.temperature<50 then round((v.temperature*1.8+32)::numeric,1) else v.temperature end,
      'device',v.oxygen_device,'flow',v.oxygen_flow_lpm,'pain',v.pain)
    from (select * from stages where id<>p_assignment) st
    cross join lateral (
      with chart as (
        select r.* from public.emr_vitals_flowsheet_attempt_rows(st.id,p_patient,st.room_id) r
        where public.emr_vitals_flowsheet_row_in_chart(r,p_patient,st.room_id)
      )
      select h.* from chart h where not exists(select 1 from chart z where z.corrects_vital_id=h.id)
      order by h.timestamp desc nulls last,h.created_at desc nulls last,h.id desc limit 1
    ) v
  )
  select coalesce(jsonb_agg(reading || jsonb_build_object('stage',stage) order by stage,(reading->>'minute')::int),'[]'::jsonb)
    into result from seen;
  return jsonb_build_object('stage',a.stage,'ended',a.status='completed','readings',result);
end;
$$;
revoke all on function public.ld05_reached_vitals(uuid,bigint,uuid) from public,anon;
grant execute on function public.ld05_reached_vitals(uuid,bigint,uuid) to authenticated;
