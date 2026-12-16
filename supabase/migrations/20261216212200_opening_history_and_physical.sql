-- Published H&Ps are room-scoped. Only new attempts receive this snapshot.
create table public.room_opening_histories_and_physicals (
  room_id bigint primary key references public.rooms(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  note jsonb not null
);
alter table public.room_opening_histories_and_physicals enable row level security;
revoke all on public.room_opening_histories_and_physicals from public, anon, authenticated;

create function public.capture_assignment_opening_history_and_physical()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.assignment_opening_entries
    (assignment_id, entry_type, room_id, patient_id, student_id, school_id, payload)
  select new.id, 'history_and_physical', h.room_id, h.patient_id, new.student_id, new.school_id, h.note
    from public.room_opening_histories_and_physicals h
    join public.rooms r on r.id = h.room_id and r.patient_id = h.patient_id
    where h.room_id = new.room_id;
  return new;
end;
$$;
revoke all on function public.capture_assignment_opening_history_and_physical() from public, anon, authenticated;
create trigger capture_assignment_opening_history_and_physical
  after insert on public.student_room_assignments
  for each row execute function public.capture_assignment_opening_history_and_physical();

create function public.get_room_opening_history_and_physical(
  p_room_id bigint, p_patient_id uuid, p_assignment_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  result jsonb;
  actor uuid := auth.uid();
  is_super_admin boolean := exists (select 1 from public.profiles where id = actor and role = 'super_admin');
begin
  if p_assignment_id is not null then
    return public.read_assignment_opening_entry(p_assignment_id, p_room_id, p_patient_id, 'history_and_physical');
  elsif is_super_admin then
    select h.note into result
      from public.room_opening_histories_and_physicals h
      join public.rooms r on r.id = h.room_id and r.patient_id = h.patient_id
      where h.room_id = p_room_id and h.patient_id = p_patient_id;
  end if;
  return result;
end;
$$;

create function public.publish_room_opening_history_and_physical(
  p_room_id bigint, p_patient_id uuid, p_expected_revision uuid default null,
  p_title text default null, p_content text default null,
  p_source_note_id uuid default null, p_source_record_version integer default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  current_note jsonb;
  saved_note jsonb;
  source public.clinical_notes%rowtype;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'super_admin') then
    raise exception 'Super Admin access is required.' using errcode = '42501';
  end if;
  perform 1 from public.rooms r join public.patients p on p.id = r.patient_id
    where r.id = p_room_id and p.id = p_patient_id and p.deleted_at is null
      and r.is_active is true for update of r;
  if not found then
    raise exception 'The active room and patient no longer match.' using errcode = 'P0002';
  end if;

  -- Another editor may have added the chart's admission after this form opened.
  -- Never replace it, publish a second copy or treat a different stage as this room.
  if exists (
    select 1 from public.clinical_notes n
      where n.patient_id = p_patient_id and n.assignment_id is null and n.deleted_at is null
        and n.note_type = 'H&P'
        and (n.room_id is null or n.room_id = p_room_id)
        and n.override_scope is distinct from 'assignment'
  ) then
    raise exception 'An admission H&P already exists. Reopen this chart.' using errcode = '40001';
  end if;

  select h.note into current_note from public.room_opening_histories_and_physicals h
    where h.room_id = p_room_id and h.patient_id = p_patient_id;
  if p_source_note_id is not null then
    if p_title is not null or p_content is not null or p_source_record_version is null then
      raise exception 'Select one verified source note.' using errcode = '22023';
    end if;
    -- Read the exact existing evaluation. No title, body, authorship, metadata or
    -- category is written back to the source shared by earlier assignments.
    select n.* into source from public.clinical_notes n
      where n.id = p_source_note_id and n.patient_id = p_patient_id and n.assignment_id is null
        and n.deleted_at is null and n.signed is not true and n.note_type = 'Progress'
        and ((n.override_scope = 'baseline' and n.room_id is null)
          or (n.override_scope = 'room' and n.room_id = p_room_id))
      for share;
    if not found or source.record_version is distinct from p_source_record_version then
      raise exception 'The source evaluation changed or no longer belongs to this chart.' using errcode = '40001';
    end if;
    saved_note := jsonb_build_object(
      'id', source.id, 'patientId', p_patient_id, 'title', source.title,
      'content', source.content, 'author', source.author, 'timestamp', source.timestamp,
      'signed', source.signed, 'sourceNoteId', source.id, 'sourceRecordVersion', source.record_version
    );
  else
    p_title := btrim(p_title);
    p_content := btrim(p_content);
    if p_source_record_version is not null or p_title is null or char_length(p_title) not between 1 and 160
       or p_content is null or char_length(p_content) not between 1 and 16000 then
      raise exception 'Enter an H&P title and content within the field limits.' using errcode = '22023';
    end if;
    saved_note := jsonb_build_object(
      'id', coalesce(case when current_note->>'sourceNoteId' is null then (current_note->>'id')::uuid end, gen_random_uuid()),
      'patientId', p_patient_id, 'title', p_title, 'content', p_content, 'author', 'Case chart', 'signed', false
    );
  end if;
  if current_note - 'revision' = saved_note then return current_note; end if;
  if (current_note->>'revision')::uuid is distinct from p_expected_revision then
    raise exception 'The opening H&P changed while you were editing.' using errcode = '40001';
  end if;
  saved_note := saved_note || jsonb_build_object('revision', gen_random_uuid());
  insert into public.room_opening_histories_and_physicals (room_id, patient_id, note)
    values (p_room_id, p_patient_id, saved_note)
    on conflict (room_id) do update set patient_id = excluded.patient_id, note = excluded.note;
  return saved_note;
end;
$$;

revoke all on function public.get_room_opening_history_and_physical(bigint, uuid, uuid) from public, anon;
revoke all on function public.publish_room_opening_history_and_physical(bigint, uuid, uuid, text, text, uuid, integer) from public, anon;
grant execute on function public.get_room_opening_history_and_physical(bigint, uuid, uuid) to authenticated;
grant execute on function public.publish_room_opening_history_and_physical(bigint, uuid, uuid, text, text, uuid, integer) to authenticated;
