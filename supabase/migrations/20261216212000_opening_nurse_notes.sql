-- Each case stage has its own opening note. New assignments capture the
-- authored note when they are created, just like the room scenario.
create table public.room_opening_nurse_notes (
  room_id bigint primary key references public.rooms(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  note jsonb not null
);
alter table public.room_opening_nurse_notes enable row level security;
revoke all on public.room_opening_nurse_notes from public, anon, authenticated;

-- Keep chart content out of general assignment lists and analytics responses.
-- Owner, school and stage at creation must still match when the chart is read.
create table public.assignment_opening_entries (
  assignment_id uuid not null references public.student_room_assignments(id) on delete cascade,
  entry_type text not null,
  room_id bigint not null,
  patient_id uuid not null,
  student_id uuid not null,
  school_id uuid not null,
  payload jsonb not null,
  primary key (assignment_id, entry_type),
  check ((payload->>'patientId') is not distinct from patient_id::text)
);
alter table public.assignment_opening_entries enable row level security;
revoke all on table public.assignment_opening_entries from public, anon, authenticated;

create function public.prevent_assignment_opening_entry_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'The assignment opening entry is immutable.' using errcode = '23514';
end;
$$;
revoke all on function public.prevent_assignment_opening_entry_change() from public, anon, authenticated;
create trigger prevent_assignment_opening_entry_change
  before update on public.assignment_opening_entries
  for each row execute function public.prevent_assignment_opening_entry_change();

-- Only the room-specific readers below call this private helper. The room's
-- primary school may differ from the learner's school for shared cases.
create function public.read_assignment_opening_entry(
  p_assignment_id uuid, p_room_id bigint, p_patient_id uuid, p_entry_type text
)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select e.payload
  from public.assignment_opening_entries e
  join public.student_room_assignments a on a.id = e.assignment_id
    and a.room_id = e.room_id and a.student_id = e.student_id and a.school_id = e.school_id
  join public.profiles p on p.id = auth.uid()
  where e.assignment_id = p_assignment_id and e.entry_type = p_entry_type
    and e.room_id = p_room_id and e.patient_id = p_patient_id
    and (p.role = 'super_admin' or (
      p.role in ('student', 'test_user') and p.id = e.student_id and p.school_id = e.school_id
      and (
        a.status = 'completed'
        or (a.is_sandbox is true and a.status = 'assigned')
        or (a.status in ('in_progress', 'bedside')
          and (a.is_sandbox is true or a.window_start is null or a.window_start <= now()))
      )
    ));
$$;
revoke all on function public.read_assignment_opening_entry(uuid, bigint, uuid, text) from public, anon, authenticated;

-- Compare exact versions and bodies. A single extra standalone weight line
-- on the H&P is allowed. No free-text exclusions or partial matching.
create function public.matches_duplicate_assessment(
  p_room_id bigint, p_patient_id uuid, pair jsonb
) returns boolean language plpgsql security invoker set search_path='' as $$
declare
  nursing text;
  physician text;
  candidate text;
begin
  if jsonb_typeof(pair) is distinct from 'object' or
     pair - array['nurseId','nurseVersion','hpId','hpVersion'] <> '{}'::jsonb or
     jsonb_typeof(pair->'nurseVersion') is distinct from 'number' or
     jsonb_typeof(pair->'hpVersion') is distinct from 'number' or
     (pair->>'nurseVersion') !~ '^[1-9][0-9]*$' or (pair->>'hpVersion') !~ '^[1-9][0-9]*$'
     then return false; end if;
  select replace(n.content, E'\r\n', E'\n'), replace(h.content, E'\r\n', E'\n') into nursing, physician
    from public.clinical_notes n join public.clinical_notes h on h.patient_id=n.patient_id
    where n.patient_id=p_patient_id and n.id=(pair->>'nurseId')::uuid and h.id=(pair->>'hpId')::uuid
      and n.record_version=(pair->>'nurseVersion')::integer and h.record_version=(pair->>'hpVersion')::integer
      and n.note_type='Nurse' and h.note_type='H&P'
      and n.assignment_id is null and h.assignment_id is null and n.deleted_at is null and h.deleted_at is null
      and ((n.override_scope='baseline' and n.room_id is null) or (n.override_scope='room' and n.room_id=p_room_id))
      and ((h.override_scope='baseline' and h.room_id is null) or (h.override_scope='room' and h.room_id=p_room_id))
    for share of n,h;
  if not found or char_length(nursing)<500 then return false; end if;
  candidate := regexp_replace(physician, E'^Weight: [0-9]+([.][0-9]+)? kg[.]?\n', '', 'n');
  if not coalesce(nursing=physician or nursing=candidate,false) then return false; end if;

  -- Another matching pair would make the review ambiguous, even after save.
  return not exists (
    with eligible as (
      select id,note_type,replace(content,E'\r\n',E'\n') as body from public.clinical_notes
      where patient_id=p_patient_id and assignment_id is null and deleted_at is null
        and record_version>0 and note_type in ('Nurse','H&P')
        and ((override_scope='baseline' and room_id is null) or (override_scope='room' and room_id=p_room_id))
    )
    select 1 from eligible n cross join eligible h
    where n.note_type='Nurse' and h.note_type='H&P' and char_length(n.body)>=500
      and (n.id<>(pair->>'nurseId')::uuid or h.id<>(pair->>'hpId')::uuid)
      and (n.body=h.body or n.body=regexp_replace(h.body,E'^Weight: [0-9]+([.][0-9]+)? kg[.]?\n','','n'))
  );
end;
$$;
revoke all on function public.matches_duplicate_assessment(bigint,uuid,jsonb) from public,anon,authenticated;

create function public.capture_assignment_opening_nurse_note()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  snapshot jsonb;
  chart uuid;
begin
  select h.note, h.patient_id into snapshot, chart
    from public.room_opening_nurse_notes h
    join public.rooms r on r.id = h.room_id and r.patient_id = h.patient_id
    where h.room_id = new.room_id;
  if snapshot is null then return new; end if;
  if snapshot ? 'duplicatePair' and not public.matches_duplicate_assessment(
       new.room_id,chart,snapshot->'duplicatePair') then return new; end if;
  if snapshot ? 'sourceNurseId' then
    -- Do not carry supplemental observations onto a changed, relinked or
    -- removed assessment. Leave existing attempts and the draft untouched.
    perform 1 from public.clinical_notes n
      where n.id = (snapshot->>'sourceNurseId')::uuid
        and n.record_version = (snapshot->>'sourceNurseVersion')::integer
        and n.patient_id = chart and n.assignment_id is null and n.deleted_at is null
        and n.note_type = 'Nurse'
        and ((n.override_scope='baseline' and n.room_id is null)
          or (n.override_scope='room' and n.room_id=new.room_id))
      for share;
    if not found or coalesce(snapshot->'history','[]'::jsonb)='[]'::jsonb then return new; end if;
  end if;
  insert into public.assignment_opening_entries
    (assignment_id, entry_type, room_id, patient_id, student_id, school_id, payload)
  values (new.id, 'nurse_note', new.room_id, chart, new.student_id, new.school_id, snapshot);
  return new;
end;
$$;
revoke all on function public.capture_assignment_opening_nurse_note() from public, anon, authenticated;
create trigger capture_assignment_opening_nurse_note
  after insert on public.student_room_assignments
  for each row execute function public.capture_assignment_opening_nurse_note();

create function public.get_room_opening_nurse_note(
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
    return public.read_assignment_opening_entry(p_assignment_id, p_room_id, p_patient_id, 'nurse_note');
  elsif is_super_admin then
    select n.note into result
    from public.room_opening_nurse_notes n
    join public.rooms r on r.id = n.room_id and r.patient_id = n.patient_id
    where n.room_id = p_room_id and n.patient_id = p_patient_id;
  end if;
  return result;
end;
$$;

create function public.save_room_opening_chart_notes(
  p_room_id bigint, p_patient_id uuid, p_title text, p_content text, p_expected_note_id uuid, p_history jsonb,
  p_nurse_note_id uuid default null, p_nurse_version integer default null, p_duplicate_pair jsonb default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  current_note jsonb;
  saved_note jsonb;
  entry jsonb;
  history jsonb := '[]'::jsonb;
begin
  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'super_admin') then
    raise exception 'Super Admin access is required.' using errcode = '42501';
  end if;
  -- A chart that already has a nursing assessment only needs its supplemental
  -- history. Bind to its version without copying it or changing a signed record.
  if p_nurse_note_id is not null then
    if p_nurse_version is null or p_nurse_version < 1 or p_history is null
       or btrim(p_title) is distinct from '' or btrim(p_content) is distinct from '' then
      raise exception 'Choose one existing nursing assessment and supply only chart entries.' using errcode='22023';
    end if;
    p_title := '';
    p_content := '';
  elsif p_nurse_version is not null then
    raise exception 'The existing assessment is required.' using errcode='22023';
  else
    p_title := btrim(p_title);
    p_content := btrim(p_content);
    if p_title is null or char_length(p_title) not between 1 and 160 or p_title !~ '[^[:space:]]'
       or p_content is null or char_length(p_content) not between 1 and 16000 or p_content !~ '[^[:space:]]' then
      raise exception 'Enter an opening note title and content within the field limits.' using errcode = '22023';
    end if;
  end if;
  perform 1 from public.rooms r join public.patients p on p.id = r.patient_id
    where r.id = p_room_id and p.id = p_patient_id and r.is_active is true and p.deleted_at is null for update of r;
  if not found then
    raise exception 'The case room and patient no longer match.' using errcode = 'P0002';
  end if;
  select n.note into current_note
  from public.room_opening_nurse_notes n
  where n.room_id = p_room_id and n.patient_id = p_patient_id;

  if current_note ? 'duplicatePair' and p_duplicate_pair is null then
    raise exception 'Reopen the chart and review the corrected assessment.' using errcode='40001';
  end if;
  if p_duplicate_pair is not null then
    if p_nurse_note_id is not null or not public.matches_duplicate_assessment(p_room_id,p_patient_id,p_duplicate_pair) then
      raise exception 'The nursing note or H&P changed. Review both notes.' using errcode='40001';
    end if;
    if current_note is not null and (current_note->'duplicatePair'->>'nurseId' is distinct from p_duplicate_pair->>'nurseId'
       or current_note->'duplicatePair'->>'hpId' is distinct from p_duplicate_pair->>'hpId') then
      raise exception 'The source notes changed. Reopen this chart.' using errcode='40001';
    end if;
  end if;
  if current_note is not null and (current_note->>'sourceNurseId')::uuid is distinct from p_nurse_note_id then
    raise exception 'The opening assessment changed. Reopen the chart.' using errcode='40001';
  end if;
  if p_nurse_note_id is not null then
    perform 1 from public.clinical_notes n
      where n.id=p_nurse_note_id and n.record_version=p_nurse_version
        and n.patient_id=p_patient_id and n.assignment_id is null and n.deleted_at is null
        and n.note_type='Nurse' and n.content ~ '[^[:space:]]'
        and ((n.override_scope='baseline' and n.room_id is null)
          or (n.override_scope='room' and n.room_id=p_room_id))
      for share;
    if not found then
      raise exception 'Nursing assessment changed. Reopen this chart.' using errcode='40001';
    end if;
    if current_note is null and p_history='[]'::jsonb then
      raise exception 'Add at least one chart entry.' using errcode='22023';
    end if;
  end if;

  -- Some isolated fixtures do not install the note table. Check every actual chart.
  if p_nurse_note_id is null and pg_catalog.to_regclass('public.clinical_notes') is not null then
    if exists (select 1 from public.clinical_notes n
      where n.patient_id = p_patient_id and n.assignment_id is null and n.deleted_at is null
        and (n.room_id is null or n.room_id = p_room_id)
        and lower(btrim(regexp_replace(n.content,'[[:space:]]+',' ','g')))
          = lower(btrim(regexp_replace(p_content,'[[:space:]]+',' ','g')))) then
      raise exception 'An existing chart entry already contains this text.' using errcode='22023';
    end if;
  end if;

  -- Legacy clients edit only the primary entry. Omitted history preserves all siblings.
  p_history := coalesce(p_history, current_note->'history', '[]'::jsonb);
  if jsonb_typeof(p_history) <> 'array' then
    raise exception 'Expected a note list.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_history)>60 or octet_length(p_history::text)>524288 then
    raise exception 'The chart history is too large.' using errcode = '22023';
  end if;
  for entry in select value from jsonb_array_elements(p_history) loop
    if jsonb_typeof(entry) is distinct from 'object'
       or jsonb_typeof(entry->'discipline') is distinct from 'string'
       or entry->>'discipline' not in ('Nursing','Physical therapy','Occupational therapy','Respiratory therapy','Social work','Case management','Speech therapy','Nutrition','Lactation')
       or jsonb_typeof(entry->'planned') is distinct from 'boolean'
       or jsonb_typeof(entry->'phase') is distinct from 'string'
       or jsonb_typeof(entry->'title') is distinct from 'string'
       or jsonb_typeof(entry->'content') is distinct from 'string'
       or length(btrim(entry->>'phase')) not between 1 and 100
       or length(btrim(entry->>'title')) not between 1 and 160
       or length(btrim(entry->>'content')) not between 1 and 16000
       or (entry->>'phase') !~ '[^[:space:]]' or (entry->>'title') !~ '[^[:space:]]'
       or (entry->>'content') !~ '[^[:space:]]' then
      raise exception 'Incomplete chart entry.' using errcode='22023';
    end if;
    if entry ? 'afterSource' and (p_nurse_note_id is null or entry->'afterSource' is distinct from 'true'::jsonb) then
      raise exception 'A later entry requires a linked nursing assessment.' using errcode='22023';
    end if;
    if entry - array['discipline','phase','title','content','planned','afterSource'] <> '{}'::jsonb then
      raise exception 'Unexpected field in chart entry.' using errcode='22023';
    end if;
    if pg_catalog.to_regclass('public.clinical_notes') is not null then
      if exists (
        select 1 from public.clinical_notes n
         where n.patient_id=p_patient_id and n.assignment_id is null and n.deleted_at is null
           and (n.room_id is null or n.room_id=p_room_id)
           and lower(btrim(regexp_replace(n.content,'[[:space:]]+',' ','g')))
             = lower(btrim(regexp_replace(entry->>'content','[[:space:]]+',' ','g')))
      ) then
        raise exception 'The chart already contains this entry.' using errcode='22023';
      end if;
    end if;
    if btrim(entry->>'content')=p_content or exists(select 1 from jsonb_array_elements(history) h
      where lower(btrim(regexp_replace(h->>'content','[[:space:]]+',' ','g')))
         = lower(btrim(regexp_replace(entry->>'content','[[:space:]]+',' ','g')))) then
      raise exception 'Duplicate chart entry.' using errcode='22023';
    end if;
    history := history || jsonb_build_array(entry);
  end loop;
  if current_note->>'title' = p_title and current_note->>'content' = p_content
     and current_note->'duplicatePair' is not distinct from p_duplicate_pair
     and (current_note->>'sourceNurseVersion')::integer is not distinct from p_nurse_version
     and coalesce(current_note->'history','[]'::jsonb)=history then
    return current_note;
  end if;
  if (current_note->>'id')::uuid is distinct from p_expected_note_id then
    raise exception 'The opening nurse note changed while you were editing it.' using errcode = '40001';
  end if;

  saved_note := jsonb_build_object(
    'id', gen_random_uuid(), 'patientId', p_patient_id,
    'title', p_title, 'content', p_content
  ) || case when history='[]'::jsonb then '{}'::jsonb else jsonb_build_object('history',history) end;
  if p_nurse_note_id is not null then
    saved_note := saved_note || jsonb_build_object('sourceNurseId',p_nurse_note_id,'sourceNurseVersion',p_nurse_version);
  end if;
  if p_duplicate_pair is not null then
    saved_note := saved_note || jsonb_build_object('duplicatePair',p_duplicate_pair);
  end if;
  insert into public.room_opening_nurse_notes (room_id, patient_id, note)
  values (p_room_id, p_patient_id, saved_note)
  on conflict (room_id) do update set patient_id = excluded.patient_id, note = excluded.note;
  return saved_note;
end;
$$;

revoke all on function public.save_room_opening_chart_notes(bigint, uuid, text, text, uuid, jsonb, uuid, integer, jsonb) from public, anon;
grant execute on function public.save_room_opening_chart_notes(bigint, uuid, text, text, uuid, jsonb, uuid, integer, jsonb) to authenticated;

create function public.save_room_opening_nurse_note(
  p_room_id bigint, p_patient_id uuid, p_title text, p_content text, p_expected_note_id uuid default null
) returns jsonb language sql security invoker set search_path='' as $$
  select public.save_room_opening_chart_notes(p_room_id,p_patient_id,p_title,p_content,p_expected_note_id,null)
$$;

revoke all on function public.get_room_opening_nurse_note(bigint, uuid, uuid) from public, anon;
revoke all on function public.save_room_opening_nurse_note(bigint, uuid, text, text, uuid) from public, anon;
grant execute on function public.get_room_opening_nurse_note(bigint, uuid, uuid) to authenticated;
grant execute on function public.save_room_opening_nurse_note(bigint, uuid, text, text, uuid) to authenticated;
