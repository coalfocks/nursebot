-- Independent synthetic stage preview: existing repo read contracts only.
-- MAR follow-up for environments that already applied 100009 and 100010.
-- This is additive and must be applied only after those migrations have been
-- reviewed. It closes the upgrade-path read-policy gap and records immutable
-- authored snapshots without changing existing attempts or pins.

drop policy if exists "MAR authenticated read" on public.mar_administration_events;
create policy "MAR authenticated read" on public.mar_administration_events
for select to authenticated using (
  exists (
    select 1
    from public.student_room_assignments a
    join public.rooms r on r.id = a.room_id
    where a.id = mar_administration_events.assignment_id
      and a.student_id = auth.uid()
      and r.id = mar_administration_events.room_id
      and r.patient_id = mar_administration_events.patient_id
      and coalesce(a.case_key_version, a.scenario_baseline_version::text) = mar_administration_events.case_version
  )
  or exists (
    select 1
    from public.profiles p
    join public.rooms r on r.id = mar_administration_events.room_id
    where p.id = auth.uid()
      and r.patient_id = mar_administration_events.patient_id
      and (
        p.role = 'super_admin'
        or (p.role = 'school_admin' and p.school_id = r.school_id)
      )
  )
);

drop policy if exists "MAR revisions authenticated read" on public.mar_history_revisions;
create policy "MAR revisions authenticated read" on public.mar_history_revisions
for select to authenticated using (
  exists (
    select 1 from public.student_room_assignments a
    where a.id = mar_history_revisions.assignment_id
      and a.student_id = auth.uid()
      and a.room_id = mar_history_revisions.room_id
  )
  or exists (
    select 1 from public.profiles p
    join public.rooms r on r.id = mar_history_revisions.room_id
    where p.id = auth.uid()
      and (p.role = 'super_admin' or (p.role = 'school_admin' and p.school_id = r.school_id))
  )
);

alter table public.mar_assignment_baseline_versions enable row level security;
revoke all on public.mar_assignment_baseline_versions from authenticated;
grant select on public.mar_assignment_baseline_versions to authenticated;
create policy "MAR immutable baseline version scoped read" on public.mar_assignment_baseline_versions
for select to authenticated using (
  exists (
    select 1 from public.student_room_assignments a
    where a.id = assignment_id and a.student_id = auth.uid()
  )
  or exists (
    select 1 from public.profiles p
    join public.rooms r on r.id = mar_assignment_baseline_versions.room_id
    where p.id = auth.uid()
      and (p.role = 'super_admin' or (p.role = 'school_admin' and p.school_id = r.school_id))
  )
);


alter table public.mar_administration_events enable row level security;
alter table public.mar_history_revisions enable row level security;
grant select on public.mar_administration_events,public.mar_history_revisions to authenticated;
create or replace function public.get_mar_assignment_reader(p_assignment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  assignment public.student_room_assignments%rowtype;
  room public.rooms%rowtype;
  available_schools uuid[];
  manual_snapshot public.manual_mar_assignment_snapshots%rowtype;
  automatic_snapshot public.mar_assignment_baseline_versions%rowtype;
begin
  if actor is null then raise exception 'MAR_AUTH_REQUIRED'; end if;
  select role into actor_role from public.profiles where id = actor;
  select * into assignment from public.student_room_assignments where id = p_assignment_id;
  if not found then raise exception 'MAR_ASSIGNMENT_NOT_FOUND'; end if;
  select * into room from public.rooms where id = assignment.room_id;
  available_schools := room.available_school_ids;
  if actor_role in ('student', 'test_user') and assignment.student_id <> actor then raise exception 'MAR_ASSIGNMENT_SCOPE_MISMATCH'; end if;
  if actor_role = 'school_admin' and not public.mar_effective_school_allowed(room.school_id, available_schools, (select school_id from public.profiles where id = actor)) then raise exception 'MAR_SCHOOL_SCOPE_MISMATCH'; end if;
  if actor_role not in ('student', 'test_user', 'school_admin', 'super_admin') then raise exception 'MAR_ASSIGNMENT_SCOPE_MISMATCH'; end if;

  select * into manual_snapshot from public.manual_mar_assignment_snapshots where assignment_id = p_assignment_id;
  if found then
    return jsonb_build_object('reader', 'manual', 'caseVersion', manual_snapshot.case_version, 'packetRevision', manual_snapshot.packet_revision, 'eventCount', jsonb_array_length(manual_snapshot.events), 'contentHash', manual_snapshot.content_hash);
  end if;
  select * into automatic_snapshot from public.mar_assignment_baseline_versions where assignment_id = p_assignment_id;
  if found then
    return jsonb_build_object('reader', 'automatic', 'caseVersion', automatic_snapshot.case_version, 'eventCount', jsonb_array_length(automatic_snapshot.event_snapshot), 'contentHash', automatic_snapshot.content_hash);
  end if;
  return jsonb_build_object('reader', 'unavailable');
end;
$$;
create or replace function public.get_mar_history_revision(p_patient_id uuid, p_room_id integer, p_assignment_id uuid)
returns integer
language sql
security invoker
set search_path = public
as $$
  select coalesce((select revision from public.mar_history_revisions where scope_key = p_patient_id::text || ':' || p_room_id::text || ':' || coalesce(p_assignment_id::text, 'baseline')), 0);
$$;
revoke all on function public.get_mar_assignment_reader(uuid) from public,anon;
grant execute on function public.get_mar_assignment_reader(uuid) to authenticated;
revoke all on function public.get_mar_history_revision(uuid,integer,uuid) from public,anon;
grant execute on function public.get_mar_history_revision(uuid,integer,uuid) to authenticated;
notify pgrst,'reload schema';
