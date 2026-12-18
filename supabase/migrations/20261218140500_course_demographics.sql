-- Optional enrollment of reviewed simulation charts. No patient changes at install.
alter table public.patients add column course_profile jsonb;

-- A one-time enrollment, not a general patient editor. Existing table policies still apply.
create function public.enroll_teaching_charts(p_charts jsonb, p_apply boolean default false)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  r record;
  p public.patients%rowtype;
  proposed date;
  plan jsonb := '[]';
  today date := (statement_timestamp() at time zone 'America/Phoenix')::date;
  cut timestamptz := statement_timestamp();
  new_kg numeric;
  md text;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'super_admin') then
    raise exception 'Super Admin required' using errcode='42501';
  end if;
  if jsonb_typeof(p_charts) is distinct from 'array' or jsonb_array_length(p_charts) not between 1 and 200
    or (select count(distinct (x->>'patient')::uuid) from jsonb_array_elements(p_charts) x) <> jsonb_array_length(p_charts)
  then raise exception 'Check patient list'; end if;
  for r in select * from jsonb_to_recordset(p_charts)
    as a(patient uuid, rooms integer[], dob date, age int, months int, kg numeric, expected numeric)
    order by patient
  loop
    select * into strict p from public.patients where id=r.patient and deleted_at is null for update;
    if p.course_profile is not null or p.date_of_birth is distinct from r.dob or r.dob is null
      or r.age is null or r.age not between 0 and 120
      or (r.age=0 and (r.months is null or r.months not between 1 and 11))
      or (r.age>0 and r.months is not null)
      or coalesce(cardinality(r.rooms),0)=0
      or r.rooms is distinct from array(select id::int from public.rooms where patient_id=p.id order by id for share)
      or exists(select 1 from public.rooms where patient_id=p.id and
        (btrim(room_number) in ('00','0101') or room_number ~* '(QA|test|synthetic)'))
    then raise exception 'Chart or room changed. Check room %',r.rooms[1]; end if;
    if (r.kg is null) <> (r.expected is null) or (r.kg is not null and
      (p.weight_kg is distinct from r.expected or r.kg <= 0 or r.kg > 400))
    then raise exception 'Weight changed. Check room %',r.rooms[1]; end if;
    new_kg := coalesce(r.kg,p.weight_kg);
    -- Move spring birthdays into the second half. Preserve birthdays already there.
    md := to_char(r.dob + case when extract(month from r.dob)<7 then interval '6 months' else interval '0' end,'MM-DD');
    proposed := case when r.age=0 then (today - make_interval(months=>r.months))::date
      else ((extract(year from today)::int-r.age-(md>to_char(today,'MM-DD'))::int)::text||'-'||md)::date end;
    plan := plan || jsonb_build_array(jsonb_build_object('patient',p.id,'dob',proposed,'kg',new_kg));
    if p_apply then
      update public.patients set date_of_birth=proposed, weight_kg=new_kg,
        course_profile=jsonb_strip_nulls(jsonb_build_object('at',cut,'age',r.age,'months',r.months))
          || jsonb_build_object('priorDob',p.date_of_birth,'priorKg',p.weight_kg)
      where id=p.id and course_profile is null;
      if not found then raise exception 'Chart not updated'; end if;
    end if;
  end loop;
  if p_apply and exists (
    select 1 from jsonb_to_recordset(plan) a(patient uuid,dob date,kg numeric)
    left join public.patients t on t.id=a.patient
    where t.date_of_birth is distinct from a.dob or t.weight_kg is distinct from a.kg
      or (t.course_profile->>'at')::timestamptz is distinct from cut
  ) then raise exception 'Chart verification failed'; end if;
  return plan;
end $$;
revoke all on function public.enroll_teaching_charts(jsonb,boolean) from public,anon;
grant execute on function public.enroll_teaching_charts(jsonb,boolean) to authenticated;
