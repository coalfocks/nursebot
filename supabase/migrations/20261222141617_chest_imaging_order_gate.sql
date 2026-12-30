-- Function-only gate correction. No chart, attempt, or history row changes.
create or replace function public.emr_opening_history_for_case(
  p_room bigint, p_patient uuid, p_assignment uuid default null,
  p_revision integer default null, p_content jsonb default null, p_visible uuid[] default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  actor uuid := auth.uid();
  sa boolean := public.emr_vitals_flowsheet_is_super_admin();
  cutoff timestamptz;
  school uuid;
  current_revision integer;
  item jsonb;
  result jsonb;
begin
  if actor is null or (p_content is not null and (sa is not true or p_assignment is not null)) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if p_assignment is not null then
    select a.case_started_at into cutoff from public.student_room_assignments a
      where a.id=p_assignment and a.room_id=p_room and (a.student_id=actor or sa);
    if not found then raise exception 'forbidden' using errcode='42501'; end if;
    if cutoff is null then return jsonb_build_object('revision',0); end if;
  elsif sa is not true then
    select school_id into school from public.profiles where id=actor and role='school_admin';
    if school is null or not exists(select 1 from public.admin_list_school_patients(school) d where d.id=p_patient)
      or not exists(select 1 from public.rooms r left join public.schools s on s.id=r.school_id
        where r.id=p_room and r.patient_id=p_patient and r.is_active is not false
          and public.admin_patients_room_visible_to_school(r.school_id,r.available_school_ids,school)
          and not public.case_room_is_reserved_or_qa(r.id,r.room_number,s.name)) then
      raise exception 'forbidden' using errcode='42501';
    end if;
  end if;
  if p_content is not null then
    perform 1 from public.rooms where id=p_room and patient_id=p_patient for update;
    if not found then raise exception 'chart_changed' using errcode='PT409'; end if;
  end if;
  if not exists(select 1 from public.rooms where id=p_room and patient_id=p_patient) then
    return jsonb_build_object('revision',0);
  end if;
  select revision,payload into current_revision,result from public.emr_opening_history
    where room_id=p_room and patient_id=p_patient and (cutoff is null or published_at<=cutoff)
    order by revision desc limit 1;
  current_revision:=coalesce(current_revision,0);
  if p_content is not null then
    if p_revision is distinct from current_revision then raise exception 'reload_history' using errcode='PT409'; end if;
    if jsonb_typeof(p_content) <> 'object' or p_content - 'reports' - 'timing' - 'stop' <> '{}'::jsonb
      or pg_column_size(p_content)>40000 then raise exception 'invalid_content'; end if;
    if p_room=41 then
      if p_content - 'stop' <> '{}'::jsonb or not exists (
        select 1 from public.medical_orders o join public.rooms r on r.id=p_room
        where o.id=(p_content->>'stop')::uuid and o.patient_id=p_patient and o.assignment_id is null
        and (o.room_id is null or o.room_id in (39,40,41)) and o.deleted_at is null
        and o.priority='Routine' and o.instructions like '%IV oxytocin infusion per institution-approved labor induction protocol%'
        and o.category='General' and o.status='Active' and o.order_name='General - Oxytocin infusion for induction of labor'
        and upper(regexp_replace(r.room_number::text,'[[:space:]]','','g'))='L&D05C'
      ) then raise exception 'invalid_stop'; end if;
    else
      if p_content ? 'stop' or jsonb_typeof(p_content->'reports') is distinct from 'array'
        or jsonb_typeof(p_content->'timing') is distinct from 'object'
        or jsonb_array_length(p_content->'reports')>8 then raise exception 'invalid_history'; end if;
      for item in select value from jsonb_array_elements(p_content->'reports') loop
        if jsonb_typeof(item)<>'object' or item - 'title' - 'report' - 'minutes' - 'modality' <> '{}'::jsonb
          or coalesce(item->>'modality','') not in ('X-ray','CT','MRI','Ultrasound','EKG')
          or coalesce(length(trim(item->>'title')),0) not between 2 and 120
          or coalesce(length(trim(item->>'report')),0) not between 5 and 3000
          or jsonb_typeof(item->'title') <> 'string' or jsonb_typeof(item->'report') <> 'string'
          or jsonb_typeof(item->'minutes') is distinct from 'number'
          or coalesce((item->>'minutes')::integer,0) not between 1 and 44640 then raise exception 'invalid_report'; end if;
      end loop;
      for item in select jsonb_build_object('id',key,'minutes',value) from jsonb_each(p_content->'timing') loop
        if jsonb_typeof(item->'minutes') <> 'number' or (item->>'minutes')::integer not between 1 and 44640
          or not exists(select 1 from public.imaging_studies i where i.id=(item->>'id')::uuid
            and i.patient_id=p_patient and (i.room_id is null or i.room_id=p_room)
            and i.assignment_id is null and i.deleted_at is null and coalesce(i.override_scope,'baseline')<>'assignment'
            and length(trim(i.report))>0 and lower(i.status::text)='completed')
          then raise exception 'invalid_timing'; end if;
      end loop;
    end if;
    current_revision:=current_revision+1;
    insert into public.emr_opening_history(room_id,patient_id,revision,published_by,payload)
      values(p_room,p_patient,current_revision,actor,p_content);
    result:=p_content;
  end if;
  -- Recheck the live study and the order gate here, independently of the UI.
  -- p_visible can only narrow the server-derived intersection.
  if p_assignment is not null and result ? 'timing' then
    result := jsonb_set(result,'{timing}',coalesce((
      with recursive lineage(id) as (
        select p_room
        union
        select r.continues_from::bigint from public.rooms r join lineage l on r.id=l.id
          where r.continues_from is not null and r.continues_from>0 and r.patient_id=p_patient
      ), ordered(name,instructions) as (
        select lower(btrim(o.order_name)),coalesce(o.instructions,'') from public.medical_orders o
        where o.patient_id=p_patient and o.category='Imaging' and o.deleted_at is null
          and (
            (o.override_scope='assignment' and o.assignment_id=p_assignment and (o.room_id is null or o.room_id=p_room))
            or (o.assignment_id is null and o.override_scope='room' and o.room_id in (select id from lineage))
            or (o.assignment_id is null and o.override_scope='baseline' and (o.room_id is null or o.room_id in (select id from lineage)))
          )
      ), studies as (
        select i.id,lower(btrim(coalesce(i.order_name,i.study_type))) as name
        from public.imaging_studies i
        where i.patient_id=p_patient and i.assignment_id is null and i.deleted_at is null
          and i.override_scope in ('room','baseline') and (i.room_id=p_room or (i.room_id is null and i.override_scope='baseline'))
          and lower(i.status::text)='completed' and length(trim(i.report))>0
      )
      select jsonb_object_agg(t.key,t.value)
      from jsonb_each(result->'timing') t join studies s on s.id=t.key::uuid
      where s.id=any(p_visible) and s.name<>'' and exists (
        select 1 from ordered o where o.name<>'' and (
          case when s.name ~ '\m(chest|cxr)\M' and s.name !~ '\m(ct|mri|ultrasound)\M' then
            (o.name ~ '\m(chest|cxr)\M' or
              (o.name ~ '^(?:(?:stat|routine|timed|portable|ap) )*(?:x[ -]?ray|radiograph)$'
                and lower(o.instructions) ~ '^[\s:,-]*(?:(?:stat|routine|timed|urgent|location|site|please|obtain|a|an|get|order|perform|repeat|bedside|portable|ap|pa|and|lateral|single|one|two|1|2|views?|x[ -]?ray|xr|radiograph|of|the|now)[\s:,-]+)*(?:chest|cxr)\M'))
            and o.name ~ '\m(x[ -]?ray|radiograph|cxr|chest)\M'
            and o.name !~ '\m(ct|mri|ultrasound)\M'
          else
            strpos(o.name,s.name)>0 or strpos(s.name,o.name)>0
            or exists (select 1 from unnest(array['mri','ct','ultrasound','echocardiogram','echo','x-ray','xray']) as m(term)
              where strpos(o.name,m.term)>0 and strpos(s.name,m.term)>0)
          end
        )
      )
    ),'{}'::jsonb));
  end if;
  return coalesce(result,'{}'::jsonb)||jsonb_build_object('revision',current_revision);
end;
$$;
revoke all on function public.emr_opening_history_for_case(bigint,uuid,uuid,integer,jsonb,uuid[]) from public,anon;
grant execute on function public.emr_opening_history_for_case(bigint,uuid,uuid,integer,jsonb,uuid[]) to authenticated;
