-- EMR Opening Notes: Super Admin-authored opening notes per (school, room = stage, patient), frozen per attempt at Case Start.
--
-- Additive only: three new tables, new SECURITY DEFINER functions and one new AFTER trigger on student_room_assignments.
-- No existing table, column, policy or function is changed. clinical_notes (existing notes, learner-written notes) is not
-- touched; opening notes live in their own tables. No backfill: attempts that started before a set existed (including every
-- attempt that started before this migration) have no snapshot and show no opening notes, so they never change.
--
-- Model
--   * emr_opening_note_sets       one current set per (school_id, room_id, patient_id). room_id is the exact stage room
--                                 (each stage is its own rooms row, linked by continues_from). Two stages that share a patient
--                                 have two independent sets; a set is never inherited through room lineage.
--   * emr_opening_note_revisions  every saved version (audit/readback) with the idempotency key of the save that made it.
--   * emr_opening_note_attempts   the set as it was at Case Start, copied once per assignment by the AFTER trigger in the same
--                                 statement that first sets case_started_at (20261120090000_case_started_at). Never updated
--                                 (a BEFORE UPDATE trigger refuses it); later edits to the set never reach a started attempt.
--   * entries: json array, canonical objects with exactly these keys:
--       id (uuid text, unique in the set), kind ('opening' | 'earlier'), discipline (allowed list), timeKind ('case_day' |
--       'shift'), caseDay (integer 0..365 when timeKind = case_day, else null), shiftLabel (1..60 chars when timeKind = shift,
--       else null), title (1..200), body (1..20000), planOnly (boolean: a plan, not a completed visit).
--     A non-empty set has exactly one 'opening' entry, first, with discipline 'Nursing'; the rest are 'earlier' entries.
--     An empty array clears the set (new attempts then start with no opening notes).
--
-- Access (functions check auth.uid() against profiles.role themselves; tables have RLS on, no policies, no grants):
--   * emr_opening_notes_get / emr_opening_notes_save: Super Admin only (42501 otherwise). Granted to authenticated only.
--   * emr_opening_notes_for_attempt: the attempt's own learner (student / test_user, same school as the assignment) or Super
--     Admin. Anyone else, including school admins and other learners, gets 42501. anon has no EXECUTE.
--   * Save is compare-and-set on the set version (version_conflict, PT409 -> HTTP 409) and idempotent on a client request
--     key (a repeated save with the same key returns the revision it created; reusing a key for different content, scope,
--     base version or actor fails with idempotency_key_reused, 22023).
--   * Scope validation: the patient must be the room's patient (rooms.patient_id, or legacy patients.room_id), and the school
--     must be the room's school or one of rooms.available_school_ids (22023 patient_room_mismatch / school_room_mismatch).
--
-- Run on a disposable database first. Not applied to any shared database by this change.
-- Rollback: supabase/rollbacks/20261213180000_emr_opening_notes_rollback.sql

create table if not exists public.emr_opening_note_sets (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools (id) on delete cascade,
  room_id bigint not null references public.rooms (id) on delete cascade,
  patient_id uuid not null references public.patients (id) on delete cascade,
  version integer not null check (version >= 1),
  entries jsonb not null check (jsonb_typeof(entries) = 'array'),
  entries_sha256 text not null,
  client_request_id uuid not null,
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint emr_opening_note_sets_scope_key unique (school_id, room_id, patient_id)
);

create table if not exists public.emr_opening_note_revisions (
  set_id uuid not null references public.emr_opening_note_sets (id) on delete cascade,
  version integer not null check (version >= 1),
  base_version integer not null check (base_version >= 0),
  entries jsonb not null check (jsonb_typeof(entries) = 'array'),
  entries_sha256 text not null,
  client_request_id uuid not null,
  saved_by uuid references public.profiles (id) on delete set null,
  saved_at timestamptz not null default now(),
  primary key (set_id, version),
  constraint emr_opening_note_revisions_request_key unique (client_request_id)
);

create table if not exists public.emr_opening_note_attempts (
  assignment_id uuid primary key references public.student_room_assignments (id) on delete cascade,
  -- No FK: the snapshot must survive (unchanged) even if the set is later removed.
  set_id uuid not null,
  school_id uuid not null,
  room_id bigint not null,
  patient_id uuid not null,
  set_version integer not null,
  entries jsonb not null check (jsonb_typeof(entries) = 'array'),
  entries_sha256 text not null,
  captured_at timestamptz not null default now()
);

alter table public.emr_opening_note_sets enable row level security;
alter table public.emr_opening_note_revisions enable row level security;
alter table public.emr_opening_note_attempts enable row level security;
-- No policies: no client role reads or writes these tables directly.
revoke all on public.emr_opening_note_sets from public, anon, authenticated;
revoke all on public.emr_opening_note_revisions from public, anon, authenticated;
revoke all on public.emr_opening_note_attempts from public, anon, authenticated;

comment on table public.emr_opening_note_sets is 'EMR opening notes: current Super Admin-authored set per school + stage room + patient. Read/write only through emr_opening_notes_* functions.';
comment on table public.emr_opening_note_attempts is 'EMR opening notes frozen at Case Start (one row per assignment, never updated).';

-- A frozen snapshot is never rewritten.
create or replace function public.emr_opening_notes_frozen_guard()
returns trigger
language plpgsql set search_path = pg_catalog, public
as $$
begin
  raise exception 'opening_notes_snapshot_is_frozen' using errcode = '42501';
end;
$$;
drop trigger if exists emr_opening_note_attempts_frozen on public.emr_opening_note_attempts;
create trigger emr_opening_note_attempts_frozen
  before update on public.emr_opening_note_attempts
  for each row execute function public.emr_opening_notes_frozen_guard();

create or replace function public.emr_opening_notes_is_super_admin()
returns boolean
language sql stable security definer set search_path = pg_catalog, public
as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'super_admin');
$$;

create or replace function public.emr_opening_notes_sha256(p_entries jsonb)
returns text
language sql immutable set search_path = pg_catalog, public
as $$ select encode(sha256(convert_to(p_entries::text, 'UTF8')), 'hex') $$;

-- The room's patient (rooms.patient_id; legacy rooms without one resolve through patients.room_id).
create or replace function public.emr_opening_notes_room_patient(p_room_id bigint)
returns uuid
language sql stable security definer set search_path = pg_catalog, public
as $$
  select case when r.patient_id is not null then r.patient_id
              else (select case when count(*) = 1 then (array_agg(pt.id))[1] end from public.patients pt where pt.room_id = r.id) end
    from public.rooms r where r.id = p_room_id;
$$;

create or replace function public.emr_opening_notes_check_scope(p_school_id uuid, p_room_id bigint, p_patient_id uuid)
returns void
language plpgsql stable security definer set search_path = pg_catalog, public
as $$
declare r record;
begin
  if p_school_id is null or p_room_id is null or p_patient_id is null then
    raise exception 'scope_required' using errcode = '22023';
  end if;
  select id, school_id, available_school_ids into r from public.rooms where id = p_room_id;
  if r.id is null then raise exception 'room_not_found' using errcode = 'P0002'; end if;
  if public.emr_opening_notes_room_patient(p_room_id) is distinct from p_patient_id then
    raise exception 'patient_room_mismatch' using errcode = '22023', detail = 'The patient is not the patient of this room/stage.';
  end if;
  if not exists (select 1 from public.schools s where s.id = p_school_id)
     or not (r.school_id = p_school_id or p_school_id = any (coalesce(r.available_school_ids, '{}'::uuid[]))) then
    raise exception 'school_room_mismatch' using errcode = '22023', detail = 'This room/stage is not available to that school.';
  end if;
end;
$$;

-- Validates and canonicalises an entries array. Raises invalid_entries (22023) with the reason in DETAIL.
create or replace function public.emr_opening_notes_canonical(p_entries jsonb)
returns jsonb
language plpgsql immutable set search_path = pg_catalog, public
as $$
declare
  e jsonb; k text; i integer := 0; out jsonb := '[]'::jsonb; ids text[] := '{}'; openings integer := 0;
  v_title text; v_body text; v_disc text; v_kind text; v_time text; v_day jsonb; v_shift text; v_plan jsonb; v_id text;
  allowed_keys constant text[] := array['id','kind','discipline','timeKind','caseDay','shiftLabel','title','body','planOnly'];
  disciplines constant text[] := array['Nursing','Physician','Advanced practice provider','Respiratory therapy','Pharmacy',
    'Physical therapy','Occupational therapy','Social work','Case management','Nutrition','Other'];
begin
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'invalid_entries' using errcode = '22023', detail = 'entries must be an array';
  end if;
  if jsonb_array_length(p_entries) > 20 then
    raise exception 'invalid_entries' using errcode = '22023', detail = 'at most 20 entries';
  end if;
  for e in select value from jsonb_array_elements(p_entries) loop
    if jsonb_typeof(e) <> 'object' then raise exception 'invalid_entries' using errcode = '22023', detail = format('entry %s is not an object', i); end if;
    for k in select jsonb_object_keys(e) loop
      if not k = any (allowed_keys) then raise exception 'invalid_entries' using errcode = '22023', detail = format('entry %s: unknown field %s', i, k); end if;
    end loop;
    v_id := e ->> 'id';
    if jsonb_typeof(e -> 'id') is distinct from 'string' or v_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or v_id = any (ids) then
      raise exception 'invalid_entries' using errcode = '22023', detail = format('entry %s: id must be a unique lowercase uuid', i);
    end if;
    ids := ids || v_id;
    v_kind := e ->> 'kind';
    if jsonb_typeof(e -> 'kind') is distinct from 'string' or v_kind not in ('opening', 'earlier') then
      raise exception 'invalid_entries' using errcode = '22023', detail = format('entry %s: kind', i);
    end if;
    v_disc := e ->> 'discipline';
    if jsonb_typeof(e -> 'discipline') is distinct from 'string' or not v_disc = any (disciplines) then
      raise exception 'invalid_entries' using errcode = '22023', detail = format('entry %s: discipline', i);
    end if;
    if v_kind = 'opening' then
      openings := openings + 1;
      if i <> 0 or v_disc <> 'Nursing' then
        raise exception 'invalid_entries' using errcode = '22023', detail = 'the opening entry must be the first entry and a Nursing note';
      end if;
    end if;
    v_time := e ->> 'timeKind';
    v_day := coalesce(e -> 'caseDay', 'null'::jsonb);
    v_shift := e ->> 'shiftLabel';
    if v_time = 'case_day' then
      if jsonb_typeof(v_day) <> 'number' or (v_day::text) !~ '^[0-9]+$' or (v_day::text)::integer > 365
         or coalesce(jsonb_typeof(e -> 'shiftLabel'), 'null') <> 'null' then
        raise exception 'invalid_entries' using errcode = '22023', detail = format('entry %s: caseDay must be a whole number 0..365', i);
      end if;
    elsif v_time = 'shift' then
      if jsonb_typeof(e -> 'shiftLabel') is distinct from 'string' or btrim(v_shift) = '' or v_shift <> btrim(v_shift) or char_length(v_shift) > 60
         or jsonb_typeof(v_day) <> 'null' then
        raise exception 'invalid_entries' using errcode = '22023', detail = format('entry %s: shiftLabel must be 1..60 characters', i);
      end if;
    else
      raise exception 'invalid_entries' using errcode = '22023', detail = format('entry %s: timeKind', i);
    end if;
    v_title := e ->> 'title';
    v_body := e ->> 'body';
    if jsonb_typeof(e -> 'title') is distinct from 'string' or btrim(v_title) = '' or v_title <> btrim(v_title) or char_length(v_title) > 200 then
      raise exception 'invalid_entries' using errcode = '22023', detail = format('entry %s: title must be 1..200 characters', i);
    end if;
    if jsonb_typeof(e -> 'body') is distinct from 'string' or btrim(v_body) = '' or v_body <> btrim(v_body) or char_length(v_body) > 20000 then
      raise exception 'invalid_entries' using errcode = '22023', detail = format('entry %s: body must be 1..20000 characters', i);
    end if;
    v_plan := e -> 'planOnly';
    if jsonb_typeof(v_plan) is distinct from 'boolean' then
      raise exception 'invalid_entries' using errcode = '22023', detail = format('entry %s: planOnly must be true or false', i);
    end if;
    out := out || jsonb_build_array(jsonb_build_object(
      'id', v_id, 'kind', v_kind, 'discipline', v_disc, 'timeKind', v_time,
      'caseDay', case when v_time = 'case_day' then v_day else 'null'::jsonb end,
      'shiftLabel', case when v_time = 'shift' then to_jsonb(v_shift) else 'null'::jsonb end,
      'title', v_title, 'body', v_body, 'planOnly', v_plan));
    i := i + 1;
  end loop;
  if i > 0 and openings <> 1 then
    raise exception 'invalid_entries' using errcode = '22023', detail = 'a set needs exactly one opening Nursing entry';
  end if;
  return out;
end;
$$;

create or replace function public.emr_opening_notes_set_json(s public.emr_opening_note_sets)
returns jsonb
language sql stable set search_path = pg_catalog, public
as $$
  select jsonb_build_object('setId', s.id, 'schoolId', s.school_id, 'roomId', s.room_id, 'patientId', s.patient_id,
    'version', s.version, 'entries', s.entries, 'entriesSha256', s.entries_sha256, 'requestId', s.client_request_id,
    'updatedAt', s.updated_at, 'replayed', false);
$$;

-- Super Admin authoring read (fresh read used for readback after a save).
create or replace function public.emr_opening_notes_get(p_school_id uuid, p_room_id bigint, p_patient_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public
as $$
declare s public.emr_opening_note_sets;
begin
  if not public.emr_opening_notes_is_super_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  perform public.emr_opening_notes_check_scope(p_school_id, p_room_id, p_patient_id);
  select * into s from public.emr_opening_note_sets where school_id = p_school_id and room_id = p_room_id and patient_id = p_patient_id;
  if s.id is null then
    return jsonb_build_object('setId', null, 'schoolId', p_school_id, 'roomId', p_room_id, 'patientId', p_patient_id,
      'version', 0, 'entries', '[]'::jsonb, 'entriesSha256', public.emr_opening_notes_sha256('[]'::jsonb), 'requestId', null,
      'updatedAt', null, 'replayed', false);
  end if;
  return public.emr_opening_notes_set_json(s);
end;
$$;

-- Super Admin save: compare-and-set on p_base_version (0 = no set yet), idempotent on p_request_id.
create or replace function public.emr_opening_notes_save(
  p_school_id uuid, p_room_id bigint, p_patient_id uuid, p_entries jsonb, p_base_version integer, p_request_id uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
  canon jsonb; sha text; s public.emr_opening_note_sets; rev public.emr_opening_note_revisions; nxt integer;
begin
  if not public.emr_opening_notes_is_super_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_request_id is null then raise exception 'request_id_required' using errcode = '22023'; end if;
  if p_base_version is null or p_base_version < 0 then raise exception 'invalid_base_version' using errcode = '22023'; end if;
  perform public.emr_opening_notes_check_scope(p_school_id, p_room_id, p_patient_id);
  canon := public.emr_opening_notes_canonical(p_entries);
  sha := public.emr_opening_notes_sha256(canon);

  -- Idempotency: serialise on the key, replay before the version check.
  perform pg_advisory_xact_lock(hashtextextended('emr_opening_notes:' || p_request_id::text, 0));
  select * into rev from public.emr_opening_note_revisions where client_request_id = p_request_id;
  if rev.set_id is not null then
    select * into s from public.emr_opening_note_sets where id = rev.set_id;
    if s.id is null or s.school_id <> p_school_id or s.room_id <> p_room_id or s.patient_id <> p_patient_id
       or rev.saved_by is distinct from auth.uid() or rev.entries_sha256 <> sha or rev.base_version <> p_base_version then
      raise exception 'idempotency_key_reused' using errcode = '22023', detail = 'This request key was already used for a different save.';
    end if;
    return jsonb_build_object('setId', rev.set_id, 'schoolId', s.school_id, 'roomId', s.room_id, 'patientId', s.patient_id,
      'version', rev.version, 'entries', rev.entries, 'entriesSha256', rev.entries_sha256, 'requestId', rev.client_request_id,
      'updatedAt', rev.saved_at, 'replayed', true);
  end if;

  select * into s from public.emr_opening_note_sets
   where school_id = p_school_id and room_id = p_room_id and patient_id = p_patient_id for update;
  if s.id is null then
    if p_base_version <> 0 then raise exception 'version_conflict' using errcode = 'PT409'; end if;
    insert into public.emr_opening_note_sets (school_id, room_id, patient_id, version, entries, entries_sha256, client_request_id, updated_by)
    values (p_school_id, p_room_id, p_patient_id, 1, canon, sha, p_request_id, auth.uid())
    on conflict on constraint emr_opening_note_sets_scope_key do nothing
    returning * into s;
    -- Someone else created this set's first version while we were deciding: our draft was based on "no set".
    if s.id is null then raise exception 'version_conflict' using errcode = 'PT409'; end if;
  else
    if s.version <> p_base_version then raise exception 'version_conflict' using errcode = 'PT409'; end if;
    nxt := s.version + 1;
    update public.emr_opening_note_sets
       set version = nxt, entries = canon, entries_sha256 = sha, client_request_id = p_request_id, updated_by = auth.uid(), updated_at = now()
     where id = s.id
    returning * into s;
  end if;
  insert into public.emr_opening_note_revisions (set_id, version, base_version, entries, entries_sha256, client_request_id, saved_by)
  values (s.id, s.version, p_base_version, canon, sha, p_request_id, auth.uid());
  return public.emr_opening_notes_set_json(s);
end;
$$;

-- Learner (own attempt) / Super Admin read of the set frozen at the attempt's Case Start.
create or replace function public.emr_opening_notes_for_attempt(p_assignment_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public
as $$
declare a record; p record; is_sa boolean; att public.emr_opening_note_attempts;
begin
  if auth.uid() is null then raise exception 'forbidden' using errcode = '42501'; end if;
  is_sa := public.emr_opening_notes_is_super_admin();
  select id, student_id, school_id, room_id, case_started_at into a from public.student_room_assignments where id = p_assignment_id;
  if not is_sa then
    select role, school_id into p from public.profiles where id = auth.uid();
    if a.id is null or p.role is null or p.role not in ('student', 'test_user')
       or a.student_id is distinct from auth.uid() or a.school_id is distinct from p.school_id then
      raise exception 'forbidden' using errcode = '42501'; -- someone else's attempt (or unknown id) looks the same
    end if;
  elsif a.id is null then
    raise exception 'attempt_not_found' using errcode = 'P0002';
  end if;
  select * into att from public.emr_opening_note_attempts where assignment_id = p_assignment_id;
  if att.assignment_id is null then
    return jsonb_build_object('assignmentId', p_assignment_id, 'frozen', false, 'caseStarted', a.case_started_at is not null,
      'version', 0, 'entries', '[]'::jsonb, 'entriesSha256', public.emr_opening_notes_sha256('[]'::jsonb), 'capturedAt', null);
  end if;
  return jsonb_build_object('assignmentId', p_assignment_id, 'frozen', true, 'caseStarted', true,
    'roomId', att.room_id, 'patientId', att.patient_id, 'version', att.set_version, 'entries', att.entries,
    'entriesSha256', att.entries_sha256, 'capturedAt', att.captured_at);
end;
$$;

-- Freeze at Case Start: copy the current set for (assignment school, assignment room, room patient), once.
create or replace function public.emr_opening_notes_capture_at_case_start()
returns trigger
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare s public.emr_opening_note_sets; pid uuid;
begin
  if new.case_started_at is not null and (tg_op = 'INSERT' or old.case_started_at is null) and new.room_id is not null then
    pid := public.emr_opening_notes_room_patient(new.room_id);
    if pid is not null then
      select * into s from public.emr_opening_note_sets where school_id = new.school_id and room_id = new.room_id and patient_id = pid;
      if s.id is not null and jsonb_array_length(s.entries) > 0 then
        insert into public.emr_opening_note_attempts (assignment_id, set_id, school_id, room_id, patient_id, set_version, entries, entries_sha256, captured_at)
        values (new.id, s.id, s.school_id, s.room_id, s.patient_id, s.version, s.entries, s.entries_sha256, new.case_started_at)
        on conflict (assignment_id) do nothing;
      end if;
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists emr_opening_notes_capture_at_case_start on public.student_room_assignments;
create trigger emr_opening_notes_capture_at_case_start
  after insert or update on public.student_room_assignments
  for each row execute function public.emr_opening_notes_capture_at_case_start();

revoke all on function public.emr_opening_notes_frozen_guard() from public, anon, authenticated;
revoke all on function public.emr_opening_notes_capture_at_case_start() from public, anon, authenticated;
revoke all on function public.emr_opening_notes_is_super_admin() from public, anon, authenticated;
revoke all on function public.emr_opening_notes_sha256(jsonb) from public, anon, authenticated;
revoke all on function public.emr_opening_notes_room_patient(bigint) from public, anon, authenticated;
revoke all on function public.emr_opening_notes_check_scope(uuid, bigint, uuid) from public, anon, authenticated;
revoke all on function public.emr_opening_notes_canonical(jsonb) from public, anon, authenticated;
revoke all on function public.emr_opening_notes_set_json(public.emr_opening_note_sets) from public, anon, authenticated;
revoke all on function public.emr_opening_notes_get(uuid, bigint, uuid) from public, anon;
revoke all on function public.emr_opening_notes_save(uuid, bigint, uuid, jsonb, integer, uuid) from public, anon;
revoke all on function public.emr_opening_notes_for_attempt(uuid) from public, anon;
grant execute on function public.emr_opening_notes_get(uuid, bigint, uuid) to authenticated;
grant execute on function public.emr_opening_notes_save(uuid, bigint, uuid, jsonb, integer, uuid) to authenticated;
grant execute on function public.emr_opening_notes_for_attempt(uuid) to authenticated;
