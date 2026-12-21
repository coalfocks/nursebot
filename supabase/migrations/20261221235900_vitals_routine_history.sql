-- Optional Super Admin action. No patient rows are changed by this migration.
-- Re-space one reviewed routine history. All prior and in-progress attempts retain
-- their original timestamps. No values, event time, assignment rows or other stages change.
create or replace function public.emr_vitals_routine_history(
  p_patient_id uuid, p_room_id bigint, p_snapshot jsonb
) returns integer
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  event_time timestamptz;
  originals public.vital_signs[];
  orig public.vital_signs;
  nxt public.vital_signs;
  changed integer := 0;
  effective timestamptz;
  target timestamptz;
  i integer := 0;
begin
  if not public.emr_vitals_flowsheet_is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if jsonb_typeof(p_snapshot) is distinct from 'array' or jsonb_array_length(p_snapshot) not between 3 and 96 then
    raise exception 'invalid_history' using errcode = '22023';
  end if;
  perform 1 from public.rooms where id = p_room_id for update;
  if not found or not public.emr_vitals_flowsheet_patient_in_room(p_patient_id,p_room_id) then
    raise exception 'patient_room_mismatch' using errcode = '22023';
  end if;
  -- Serialize this short, infrequent operation against additions and corrections.
  -- The caller can only identify readings. Source values and times come from the database.
  perform 1 from public.vital_signs v where v.patient_id = p_patient_id
    and v.deleted_at is null and v.assignment_id is null order by v.id for update;
  with heads as (
    select v.* from public.vital_signs v
    where v.patient_id = p_patient_id and v.deleted_at is null and v.assignment_id is null
      and public.emr_vitals_flowsheet_row_in_chart(v,p_patient_id,p_room_id)
      and not exists (select 1 from public.vital_signs c where c.corrects_vital_id = v.id
        and c.room_id = p_room_id and c.deleted_at is null)
  )
  select array_agg(h::public.vital_signs order by h.timestamp desc, h.created_at desc nulls last, h.id desc)
    into originals from heads h
    where h.timestamp >= (select max(timestamp) from heads) - interval '744 hours';
  if cardinality(originals) is distinct from jsonb_array_length(p_snapshot) then
    raise exception 'history_changed' using errcode = 'PT409';
  end if;
  event_time := originals[1].timestamp;
  effective := clock_timestamp();
  foreach orig in array originals loop
    i := i + 1;
    if (p_snapshot->(i-1)->>'id')::uuid is distinct from orig.id
       or (p_snapshot->(i-1)->>'version')::integer is distinct from orig.version
       or (p_snapshot->(i-1)->>'timestamp')::timestamptz is distinct from orig.timestamp
       or (i > 1 and orig.timestamp >= originals[i-1].timestamp) then
      raise exception 'history_changed' using errcode = 'PT409';
    end if;
    if i = 1 then continue; end if;
    target := event_time - case when i = 2 then interval '30 minutes' else (i-2) * interval '4 hours' end;
    if orig.timestamp = target then continue; end if;
    nxt := orig;
    nxt.id := gen_random_uuid();
    nxt.room_id := p_room_id;
    nxt.override_scope := 'room';
    nxt.timeline_entry_id := null;
    nxt.corrects_vital_id := orig.id;
    nxt.timestamp := target;
    nxt.effective_from := effective;
    nxt.edited_by := auth.uid();
    nxt.version := orig.version + 1;
    nxt.flowsheet_exact_room := true;
    nxt.client_request_id := null;
    nxt.created_at := effective;
    nxt.updated_at := effective;
    insert into public.vital_signs select nxt.*;
    changed := changed + 1;
  end loop;
  return changed;
exception when unique_violation then
  raise exception 'history_changed' using errcode = 'PT409';
end;
$$;
revoke all on function public.emr_vitals_routine_history(uuid,bigint,jsonb) from public, anon;
grant execute on function public.emr_vitals_routine_history(uuid,bigint,jsonb) to authenticated;
