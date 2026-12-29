-- Reviewed display copy only. Install empty. No room, grade, attempt or backfill writes.
begin;

create schema case_review;
revoke all on schema case_review from public, anon, authenticated;

-- Only the database owner manages this catalogue. No client upload or read policy.
-- A manual and an automatic medication record can have the same version label.
create table case_review.releases (
  room_id bigint not null,
  room_number text not null check (btrim(room_number) <> ''),
  primary_school uuid not null,
  patient_id uuid not null,
  assignment_version text not null check (btrim(assignment_version) <> ''),
  mar_source text not null check (mar_source in ('manual', 'automatic')),
  mar_content_hash text not null check (btrim(mar_content_hash) <> ''),
  scenario_sha256 text not null check (scenario_sha256 ~ '^[a-f0-9]{64}$'),
  release_id uuid not null unique,
  title text not null check (title ~ '[^[:space:]]'),
  paragraphs text[] not null check (
    cardinality(paragraphs) between 1 and 4
    and array_ndims(paragraphs) = 1
    and array_position(paragraphs, null) is null
    and array_position(paragraphs, '') is null
  ),
  primary key (room_id, mar_source)
);

-- A new release never changes what was pinned to an earlier assignment.
create table case_review.assigned (
  assignment_id uuid primary key references public.student_room_assignments(id) on delete cascade,
  student_id uuid not null,
  school_id uuid not null,
  room_id bigint not null,
  release_id uuid not null,
  title text not null,
  paragraphs text[] not null
);
alter table case_review.releases enable row level security;
alter table case_review.assigned enable row level security;
revoke all on case_review.releases, case_review.assigned from public, anon, authenticated;

create function case_review.pin_on_assignment()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from 'assigned' or new.completed_at is not null
     or new.student_id is null or new.school_id is null
     or new.scenario_baseline is null or new.case_key_version is null
     or not exists (select 1 from case_review.releases where room_id = new.room_id) then
    return new;
  end if;

  -- The manual snapshot trigger precedes this one alphabetically. Classroom
  -- materialization inserts the automatic baseline within its assignment statement.
  -- Missing, ambiguous or stale provenance always leaves the original review intact.
  with sources as (
    select 'manual'::text kind, patient_id, room_id, case_version, content_hash
      from public.manual_mar_assignment_snapshots where assignment_id = new.id
    union all
    select 'automatic', patient_id, room_id, case_version, content_hash
      from public.mar_assignment_baseline_versions where assignment_id = new.id
  )
  insert into case_review.assigned (assignment_id, student_id, school_id, room_id, release_id, title, paragraphs)
  select new.id, new.student_id, new.school_id, new.room_id, r.release_id, r.title, r.paragraphs
    from sources m
    join case_review.releases r on r.room_id = m.room_id and r.patient_id = m.patient_id
     and r.mar_source = m.kind and r.mar_content_hash = m.content_hash
     and r.assignment_version = m.case_version
    join public.rooms room on room.id = r.room_id and room.school_id = r.primary_school
     and room.patient_id = r.patient_id and room.room_number = r.room_number
    join public.schools owner_school on owner_school.id = room.school_id
    join public.patients chart on chart.id = r.patient_id and chart.deleted_at is null
    left join public.schools chart_school on chart_school.id = chart.school_id
    join public.profiles learner on learner.id = new.student_id and learner.school_id = new.school_id
   where (select count(*) from sources) = 1
     and r.room_id = new.room_id and r.assignment_version = new.case_key_version
     and learner.role in ('student', 'test_user')
     and room.is_active is not false
     and not public.case_room_is_reserved_or_qa(room.id, room.room_number, owner_school.name)
     and not public.admin_patients_is_qa_school_name(chart_school.name)
     and public.admin_patients_room_visible_to_school(room.school_id, room.available_school_ids, new.school_id)
     and new.scenario_baseline = (to_jsonb(room) - 'updated_at')
     and r.scenario_sha256 = pg_catalog.encode(pg_catalog.sha256(
          pg_catalog.convert_to(new.scenario_baseline::text, 'UTF8')), 'hex')
     and not exists (select from unnest(r.paragraphs) p where p !~ '[^[:space:]]');
  return new;
end;
$$;
revoke all on function case_review.pin_on_assignment() from public, anon, authenticated;
create trigger pin_post_case_review after insert on public.student_room_assignments
  for each row execute function case_review.pin_on_assignment();

-- Additional teaching text requires a completed, owned attempt and a saved
-- review. A grade alone is insufficient. A numeric component score of zero counts.
create function public.get_completed_assignment_teaching(p_assignment_id uuid)
returns table (assignment_id uuid, title text, paragraphs text[])
language sql stable security definer set search_path = '' as $$
  select pin.assignment_id, pin.title, pin.paragraphs
    from case_review.assigned pin
    join public.student_room_assignments a
      on a.id = pin.assignment_id and a.student_id = pin.student_id
     and a.room_id = pin.room_id and a.school_id = pin.school_id
    join public.profiles learner on learner.id = a.student_id and learner.school_id = a.school_id
   where a.id = p_assignment_id and a.student_id = auth.uid()
     and learner.role in ('student','test_user')
     and a.status = 'completed' and a.completed_at is not null
     and (to_jsonb(a)->'technical_incomplete') is distinct from 'true'::jsonb
     and (to_jsonb(a)->'feedback_debrief'->>'reason') is distinct from 'no_learner_activity'
     and (
       a.communication_score is not null or a.mdm_score is not null
       or jsonb_typeof(to_jsonb(a)->'clinical_reasoning_score') = 'number'
       or (a.feedback_status = 'completed'
           and jsonb_typeof(to_jsonb(a)->'feedback_debrief') = 'object'
           and to_jsonb(a)->'feedback_debrief' <> '{}'::jsonb)
     );
$$;
revoke all on function public.get_completed_assignment_teaching(uuid) from public, anon;
grant execute on function public.get_completed_assignment_teaching(uuid) to authenticated;

commit;
