-- Requires the prospective notes directory helper. Use its current-school,
-- exact room and active linked patient test for shared lab history, too.
-- Assignment reads always take precedence and retain their frozen permissions.
create or replace function public.get_room_opening_lab_history(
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
  elsif is_super_admin or public.visible_teaching_opening_notes(p_room_id,p_patient_id) then
    select h.history into result
    from public.room_opening_lab_histories h
    join public.rooms r on r.id = h.room_id and r.patient_id = h.patient_id
    where h.room_id = p_room_id and h.patient_id = p_patient_id;
  end if;
  return result;
end;
$$;
revoke all on function public.get_room_opening_lab_history(bigint, uuid, uuid) from public, anon;
grant execute on function public.get_room_opening_lab_history(bigint, uuid, uuid) to authenticated;
