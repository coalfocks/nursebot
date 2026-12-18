-- After the school patient directory and the prospective note migrations.
-- Reuse the directory's patient rules AND check this exact room. A shared
-- sibling stage does not confer access to a restricted one. Only the two
-- security-definer read functions below may call this internal helper.
create function public.visible_teaching_opening_notes(p_room_id bigint, p_patient_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.profiles actor
    join public.rooms r on r.id = p_room_id and r.patient_id = p_patient_id
    join public.schools school on school.id = actor.school_id
    left join public.schools owner_school on owner_school.id = r.school_id
    where actor.id = auth.uid() and actor.role = 'school_admin'
      and r.is_active is true
      and not public.case_room_is_reserved_or_qa(r.id, r.room_number, owner_school.name)
      and public.admin_patients_room_visible_to_school(r.school_id, r.available_school_ids, actor.school_id)
      and exists (select 1 from public.admin_list_school_patients(actor.school_id) d
                  where d.id = r.patient_id)
  );
$$;

revoke all on function public.visible_teaching_opening_notes(bigint, uuid) from public, anon, authenticated;

create or replace function public.get_room_opening_nurse_note(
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
  elsif is_super_admin or public.visible_teaching_opening_notes(p_room_id, p_patient_id) then
    select n.note into result
    from public.room_opening_nurse_notes n
    join public.rooms r on r.id = n.room_id and r.patient_id = n.patient_id
    where n.room_id = p_room_id and n.patient_id = p_patient_id;
  end if;
  return result;
end;
$$;

create or replace function public.get_room_opening_history_and_physical(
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
  elsif is_super_admin or public.visible_teaching_opening_notes(p_room_id, p_patient_id) then
    select h.note into result
      from public.room_opening_histories_and_physicals h
      join public.rooms r on r.id = h.room_id and r.patient_id = h.patient_id
      where h.room_id = p_room_id and h.patient_id = p_patient_id;
  end if;
  return result;
end;
$$;
