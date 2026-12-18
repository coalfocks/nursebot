-- Exact-room historical lab sets for newly created attempts. Keep the legacy
-- patient-wide baseline and live order results available to their existing readers.
create table public.room_opening_lab_histories (
  room_id bigint primary key references public.rooms(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  history jsonb not null
);
alter table public.room_opening_lab_histories enable row level security;
revoke all on public.room_opening_lab_histories from public, anon, authenticated;

create function public.capture_assignment_opening_lab_history()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.assignment_opening_entries
    (assignment_id, entry_type, room_id, patient_id, student_id, school_id, payload)
  select new.id, 'lab_history', h.room_id, h.patient_id, new.student_id, new.school_id, h.history
    from public.room_opening_lab_histories h
    join public.rooms r on r.id = h.room_id and r.patient_id = h.patient_id
    join public.patients p on p.id=h.patient_id and p.deleted_at is null
    where h.room_id = new.room_id and r.is_active is true;
  return new;
end;
$$;
revoke all on function public.capture_assignment_opening_lab_history() from public, anon, authenticated;
create trigger capture_assignment_opening_lab_history
  after insert on public.student_room_assignments
  for each row execute function public.capture_assignment_opening_lab_history();

create function public.get_room_opening_lab_history(
  p_room_id bigint, p_patient_id uuid, p_assignment_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  result jsonb;
  actor_id uuid := auth.uid();
  is_super_admin boolean := exists (
    select 1 from public.profiles p where p.id = actor_id and p.role = 'super_admin'
  );
begin
  if p_assignment_id is not null then
    return public.read_assignment_opening_entry(p_assignment_id, p_room_id, p_patient_id, 'lab_history');
  elsif is_super_admin then
    select h.history into result
    from public.room_opening_lab_histories h
    join public.rooms r on r.id = h.room_id and r.patient_id = h.patient_id
    where h.room_id = p_room_id and h.patient_id = p_patient_id;
  end if;
  return result;
end;
$$;

create function public.save_room_opening_lab_history(
  p_room_id bigint, p_patient_id uuid, p_sets jsonb, p_expected_revision uuid default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  sample jsonb;
  current_history jsonb;
  saved_history jsonb;
begin
  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'super_admin') then
    raise exception 'Super Admin access is required.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_sets) is distinct from 'array' then
    raise exception 'Enter an array of lab sets.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_sets) = 0 or pg_column_size(p_sets) > 500000 then
    raise exception 'Enter at least one lab set and keep the lab history under 500 KB.' using errcode = '22023';
  end if;
  for sample in select value from jsonb_array_elements(p_sets) loop
    if jsonb_typeof(sample->'id') is distinct from 'string'
      or nullif(btrim(sample->>'id'), '') is null
      or jsonb_typeof(sample->'results') is distinct from 'array'
      or (sample->>'timeLabel' is not null and jsonb_typeof(sample->'timeLabel') <> 'string')
      or char_length(coalesce(sample->>'timeLabel', '')) > 100
      or (sample->>'hoursPrior' is not null and (
        jsonb_typeof(sample->'hoursPrior') <> 'number'
        or (sample->>'hoursPrior') !~ '^[0-9]{1,3}$'
      )) then
      raise exception 'A lab set is incomplete or its timing is invalid.' using errcode = '22023';
    end if;
    if (sample->>'hoursPrior')::integer > 720 or jsonb_array_length(sample->'results') = 0
      or exists (
        select 1 from jsonb_array_elements(sample->'results') as result
        where jsonb_typeof(result->'id') is distinct from 'string'
          or nullif(btrim(result->>'id'), '') is null
          or jsonb_typeof(result->'testName') is distinct from 'string'
          or nullif(btrim(result->>'testName'), '') is null
          or jsonb_typeof(result->'value') is distinct from 'string'
          or (result->>'unit' is not null and jsonb_typeof(result->'unit') <> 'string')
          or (result->>'referenceRange' is not null and jsonb_typeof(result->'referenceRange') <> 'string')
          or nullif(btrim(result->>'value'), '') is null
          or coalesce(result->>'status', '') not in ('', 'Normal', 'Abnormal', 'Critical')
      ) then
      raise exception 'Check the lab values and use a time between 0 and 720 hours prior.' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_array_elements(sample->'results') as result
      group by regexp_replace(lower(btrim(result->>'testName')), '\s+', ' ', 'g') having count(*) > 1
    ) or exists (
      select 1 from jsonb_array_elements(sample->'results') as result group by result->>'id' having count(*) > 1
    ) then
      raise exception 'Each test should occur once in the same lab set.' using errcode = '22023';
    end if;
  end loop;
  if exists (select 1 from jsonb_array_elements(p_sets) as item group by item->>'id' having count(*) > 1) then
    raise exception 'Each lab set must have a different identity.' using errcode = '22023';
  end if;

  perform 1 from public.rooms r join public.patients p on p.id = r.patient_id
    where r.id = p_room_id and p.id = p_patient_id and r.is_active is true and p.deleted_at is null for update of r;
  if not found then
    raise exception 'The case room and patient no longer match.' using errcode = 'P0002';
  end if;
  select h.history into current_history from public.room_opening_lab_histories h
  where h.room_id = p_room_id and h.patient_id = p_patient_id;
  if current_history->'sets' = p_sets then return current_history; end if;
  if (current_history->>'revision')::uuid is distinct from p_expected_revision then
    raise exception 'This opening lab history changed during editing.' using errcode = '40001';
  end if;
  saved_history := jsonb_build_object(
    'revision', gen_random_uuid(), 'patientId', p_patient_id, 'sets', p_sets
  );
  insert into public.room_opening_lab_histories (room_id, patient_id, history)
  values (p_room_id, p_patient_id, saved_history)
  on conflict (room_id) do update set patient_id = excluded.patient_id, history = excluded.history;
  return saved_history;
end;
$$;

revoke all on function public.get_room_opening_lab_history(bigint, uuid, uuid) from public, anon;
revoke all on function public.save_room_opening_lab_history(bigint, uuid, jsonb, uuid) from public, anon;
grant execute on function public.get_room_opening_lab_history(bigint, uuid, uuid) to authenticated;
grant execute on function public.save_room_opening_lab_history(bigint, uuid, jsonb, uuid) to authenticated;
