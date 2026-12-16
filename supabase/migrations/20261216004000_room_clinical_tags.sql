begin;

create table public.room_clinical_tags (
  room_id bigint primary key references public.rooms(id) on delete cascade,
  labels text[] not null check (cardinality(labels) between 1 and 20)
);

alter table public.room_clinical_tags enable row level security;
revoke all on public.room_clinical_tags from public, anon, authenticated;
grant select on public.room_clinical_tags to authenticated;

-- Use the same scope as the admin Rooms workflow. Learners can read rooms
-- assigned to them, so the staff role check is required in addition to room RLS.
create policy "room administrators read clinical tags"
on public.room_clinical_tags
for select to authenticated
using (
  exists (
    select 1 from public.profiles actor
    join public.rooms room on room.id = room_clinical_tags.room_id
    where actor.id = (select auth.uid())
      and (
        actor.role = 'super_admin'
        or (
          actor.role = 'school_admin' and actor.school_id is not null
          and (room.school_id = actor.school_id or room.available_school_ids = '{}'
            or actor.school_id = any(room.available_school_ids))
        )
      )
  )
);

create function public.save_room_clinical_tags(
  p_room_id bigint, p_labels text[], p_expected_labels text[]
)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_labels text[];
  edited_labels text[];
begin
  perform 1
  from public.rooms room join public.profiles actor on actor.id = auth.uid()
  where room.id = p_room_id
    and actor.role = 'super_admin'
  for update of room for share of actor;
  if not found then
    raise exception 'This room is outside your administration scope.' using errcode = '42501';
  end if;

  if p_labels is null or cardinality(p_labels) > 20 or exists (
    select 1 from unnest(p_labels) as input(label)
    where label is null or char_length(label) > 80 or label !~ '[^[:space:]]'
  ) then
    raise exception 'Enter up to 20 tags, each between 1 and 80 characters.' using errcode = '22023';
  end if;

  select coalesce(array_agg(chosen.label order by chosen.position), '{}') into edited_labels
  from (
    select distinct on (lower(normalized.label)) normalized.label, normalized.position
    from (
      select btrim(regexp_replace(label, '[[:space:]]+', ' ', 'g')) as label, position
      from unnest(p_labels) with ordinality as input(label, position)
    ) normalized
    order by lower(normalized.label), normalized.position
  ) chosen;

  select tags.labels into current_labels
  from public.room_clinical_tags tags where tags.room_id = p_room_id;
  current_labels := coalesce(current_labels, '{}');
  if current_labels = edited_labels then return current_labels; end if;
  if current_labels is distinct from p_expected_labels then
    raise exception 'The clinical tags changed while you were editing.' using errcode = '40001';
  end if;

  if cardinality(edited_labels) = 0 then
    delete from public.room_clinical_tags where room_id = p_room_id;
  else
    insert into public.room_clinical_tags(room_id, labels) values (p_room_id, edited_labels)
    on conflict (room_id) do update set labels = excluded.labels;
  end if;
  if not found or coalesce((
    select tags.labels from public.room_clinical_tags tags where tags.room_id = p_room_id
  ), '{}') is distinct from edited_labels then
    raise exception 'Clinical tag save was not confirmed.' using errcode = '23514';
  end if;
  return edited_labels;
end;
$$;

create function public.get_completed_assignment_clinical_tags(p_assignment_id uuid)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select tags.labels
    from public.student_room_assignments assignment
    join public.room_clinical_tags tags on tags.room_id = assignment.room_id
    join public.profiles learner on learner.id = assignment.student_id
    where assignment.id = p_assignment_id and assignment.student_id = auth.uid()
      and assignment.status = 'completed'
      -- Match savedFeedbackState. An actual zero is graded. A completed
      -- attempt without a review must not reveal the case topic.
      and (
        assignment.communication_score is not null or assignment.mdm_score is not null
        or jsonb_typeof(to_jsonb(assignment)->'clinical_reasoning_score') = 'number'
        or (
          assignment.feedback_status = 'completed'
          and (to_jsonb(assignment)->'technical_incomplete') is distinct from 'true'::jsonb
          and jsonb_typeof(to_jsonb(assignment)->'feedback_debrief') = 'object'
          and to_jsonb(assignment)->'feedback_debrief' <> '{}'::jsonb
        )
      )
      and learner.role in ('student', 'test_user')
      and (learner.school_id = assignment.school_id or assignment.school_id is null)
  ), '{}');
$$;

revoke all on function public.save_room_clinical_tags(bigint, text[], text[]) from public, anon;
revoke all on function public.get_completed_assignment_clinical_tags(uuid) from public, anon;
grant execute on function public.save_room_clinical_tags(bigint, text[], text[]) to authenticated;
grant execute on function public.get_completed_assignment_clinical_tags(uuid) to authenticated;

commit;
