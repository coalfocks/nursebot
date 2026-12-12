-- Linked L&D stays (A -> B -> C): server-side run binding, stage gating and carry-forward.
--
-- NOT APPLIED to any shared database. Reviewed only on throwaway Postgres (see supabase/tests/run-linked-ld-carry-forward.sh).
--
-- What exists today (main d08fe44): rooms.continues_from / Case Builder continues_from_room_id + source_patient_id give STATIC,
-- authoring-time continuity (a later room can show earlier rooms' room-scoped rows). Nothing is per learner: no gating of a later
-- stage on an earlier completion, no freezing of what this learner did, no runs or retakes. This migration adds exactly that and
-- keeps the stage rooms consistent with continues_from (B continues from A, C from B, one patient) rather than a second link.
--
-- Model
--   linked_case_chains / _chain_stages   faculty-authored chain: ONE patient, exactly three ordered stages (rooms).
--   linked_case_variants                 faculty-controlled conditions selecting a handoff + patient-state VARIANT for stage B/C.
--                                        A variant can carry only opening_note, team_care, summary, vitals: never goals.
--   linked_case_runs                     one learner + school + patient + chain; run_no (retake = new run, nothing shared).
--   linked_case_stage_attempts           one per (run, stage): its own assignment, status, frozen opening snapshot (variant).
--   linked_case_ledger                   append-only verified actions: orders, MAR events, released results, signed notes.
--
-- Rules enforced here (server side, the browser supplies no timestamps and no origin):
--   * Bound: assignment learner/school/room and run patient come from the chain; an assignment belongs to exactly one attempt.
--   * Gated: stage k opens only after stage k-1 is completed; open and complete are idempotent.
--   * Frozen once: completing a stage closes its ledger; rows are immutable; later calls change nothing.
--   * Inherited: B sees A, C sees A+B (EMR view and nurse-context facts come from the same function); never later stages, never
--     unreleased results, never another run.
--   * An order is not a dose: ordering writes no MAR row; a MAR event needs an existing order and a legal transition.
--   * No duplicate orders; learner credit exists only on the original learner-origin ledger row (carried copies are views).
--
-- Real-table mapping (later): ledger.source_ref points at the originating record (medical_orders / mar_administration_events /
-- clinical_notes / lab_results ids). This preview keeps the ledger self-contained so the rules can be tested without them.

create table if not exists public.linked_case_chains (
  id uuid primary key default gen_random_uuid(),
  chain_key text not null unique check (chain_key ~ '^[A-Za-z0-9_-]{2,40}$'),
  title text not null,
  school_id uuid references public.schools(id) on delete restrict,   -- null = every school
  patient_id uuid not null references public.patients(id) on delete restrict,
  is_active boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.linked_case_chain_stages (
  chain_id uuid not null references public.linked_case_chains(id) on delete cascade,
  stage_index smallint not null check (stage_index between 1 and 3),
  room_id bigint not null references public.rooms(id) on delete restrict,
  primary key (chain_id, stage_index),
  unique (chain_id, room_id)
);

create table if not exists public.linked_case_variants (
  id uuid primary key default gen_random_uuid(),
  chain_id uuid not null references public.linked_case_chains(id) on delete cascade,
  stage_index smallint not null check (stage_index in (2, 3)),
  variant_key text not null check (variant_key ~ '^[A-Za-z0-9_-]{1,60}$'),
  priority integer not null default 0,
  conditions jsonb not null default '{}'::jsonb,
  handoff jsonb not null default '{}'::jsonb,
  patient_state jsonb not null default '{}'::jsonb,
  unique (chain_id, stage_index, variant_key)
);

create table if not exists public.linked_case_runs (
  id uuid primary key default gen_random_uuid(),
  chain_id uuid not null references public.linked_case_chains(id) on delete restrict,
  learner_id uuid not null references public.profiles(id) on delete restrict,
  school_id uuid not null,
  patient_id uuid not null,
  run_no integer not null check (run_no >= 1),
  status text not null default 'active' check (status in ('active', 'completed', 'abandoned')),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (chain_id, learner_id, run_no)
);
create unique index if not exists linked_case_runs_one_active on public.linked_case_runs (chain_id, learner_id) where status = 'active';

create table if not exists public.linked_case_stage_attempts (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.linked_case_runs(id) on delete cascade,
  stage_index smallint not null check (stage_index between 1 and 3),
  room_id bigint not null,
  assignment_id uuid not null unique references public.student_room_assignments(id) on delete restrict,
  status text not null default 'open' check (status in ('open', 'completed')),
  opened_at timestamptz not null default now(),
  completed_at timestamptz,
  variant_key text,
  snapshot jsonb not null default '{}'::jsonb,   -- frozen at open: variant handoff + patient state
  carried_through bigint not null default 0,     -- highest ledger id that existed when this stage opened
  unique (run_id, stage_index)
);

create table if not exists public.linked_case_ledger (
  id bigint generated always as identity primary key,
  run_id uuid not null references public.linked_case_runs(id) on delete cascade,
  attempt_id uuid not null references public.linked_case_stage_attempts(id) on delete cascade,
  stage_index smallint not null,
  subject_key text not null check (length(subject_key) between 1 and 120),
  kind text not null check (kind in ('order', 'mar', 'result', 'note')),
  event text not null check (event in ('ordered', 'started', 'held', 'given', 'refused', 'released', 'signed')),
  event_seq smallint not null default 1 check (event_seq >= 1),
  origin text not null check (origin in ('learner', 'team', 'faculty', 'system')),
  payload jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),   -- server clock only
  elapsed_sec integer not null check (elapsed_sec >= 0),
  source_ref text,
  credit_eligible boolean not null default false,
  unique (run_id, stage_index, subject_key, event, event_seq)
);
create index if not exists linked_case_ledger_run_idx on public.linked_case_ledger (run_id, id);

-- ---------------------------------------------------------------- immutability
create or replace function public.linked__ledger_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then raise exception 'linked ledger rows are immutable'; end if;
  if tg_op = 'DELETE' and pg_trigger_depth() <= 1 then raise exception 'linked ledger rows are immutable'; end if;
  return coalesce(old, new);
end $$;
drop trigger if exists linked_ledger_guard on public.linked_case_ledger;
create trigger linked_ledger_guard before update or delete on public.linked_case_ledger for each row execute function public.linked__ledger_guard();

create or replace function public.linked__attempt_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() <= 1 then raise exception 'linked stage attempts cannot be deleted'; end if;
    return old;
  end if;
  if old.status = 'completed' then raise exception 'a completed stage attempt is frozen'; end if;
  if new.run_id is distinct from old.run_id or new.stage_index is distinct from old.stage_index or new.room_id is distinct from old.room_id
     or new.assignment_id is distinct from old.assignment_id or new.opened_at is distinct from old.opened_at or new.variant_key is distinct from old.variant_key
     or new.snapshot is distinct from old.snapshot or new.carried_through is distinct from old.carried_through then
    raise exception 'a stage attempt''s binding and opening snapshot never change';
  end if;
  return new;
end $$;
drop trigger if exists linked_attempt_guard on public.linked_case_stage_attempts;
create trigger linked_attempt_guard before update or delete on public.linked_case_stage_attempts for each row execute function public.linked__attempt_guard();

-- ---------------------------------------------------------------- RLS: read-only for owners/admins; all writes via the functions below
alter table public.linked_case_chains enable row level security;
alter table public.linked_case_chain_stages enable row level security;
alter table public.linked_case_variants enable row level security;
alter table public.linked_case_runs enable row level security;
alter table public.linked_case_stage_attempts enable row level security;
alter table public.linked_case_ledger enable row level security;
revoke all on public.linked_case_chains, public.linked_case_chain_stages, public.linked_case_variants, public.linked_case_runs,
  public.linked_case_stage_attempts, public.linked_case_ledger from public, anon, authenticated;
grant select on public.linked_case_chains, public.linked_case_chain_stages, public.linked_case_runs, public.linked_case_stage_attempts, public.linked_case_ledger to authenticated;
grant select on public.linked_case_variants to authenticated;

drop policy if exists linked_chains_read on public.linked_case_chains;
create policy linked_chains_read on public.linked_case_chains for select to authenticated using (is_active or public.is_super_admin());
drop policy if exists linked_stages_read on public.linked_case_chain_stages;
create policy linked_stages_read on public.linked_case_chain_stages for select to authenticated using (public.is_super_admin() or exists (select 1 from public.linked_case_chains c where c.id = chain_id and c.is_active));
drop policy if exists linked_variants_read on public.linked_case_variants;
create policy linked_variants_read on public.linked_case_variants for select to authenticated using (public.is_super_admin());   -- learners never read conditions or later-stage wording
drop policy if exists linked_runs_read on public.linked_case_runs;
create policy linked_runs_read on public.linked_case_runs for select to authenticated using (learner_id = auth.uid() or public.is_super_admin());
drop policy if exists linked_attempts_read on public.linked_case_stage_attempts;
create policy linked_attempts_read on public.linked_case_stage_attempts for select to authenticated
  using (public.is_super_admin() or exists (select 1 from public.linked_case_runs r where r.id = run_id and r.learner_id = auth.uid()));
drop policy if exists linked_ledger_read on public.linked_case_ledger;
create policy linked_ledger_read on public.linked_case_ledger for select to authenticated
  using (public.is_super_admin() or exists (select 1 from public.linked_case_runs r where r.id = run_id and r.learner_id = auth.uid()));

-- ---------------------------------------------------------------- authoring validation
create or replace function public.linked__conditions_valid(p jsonb) returns boolean language plpgsql immutable as $$
declare k text; t jsonb; tk text;
begin
  if p is null or jsonb_typeof(p) <> 'object' then return false; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('all', 'any', 'none') then return false; end if;
    if jsonb_typeof(p -> k) <> 'array' then return false; end if;
    for t in select * from jsonb_array_elements(p -> k) loop
      if jsonb_typeof(t) <> 'object' or not (t ? 'subject') or jsonb_typeof(t -> 'subject') <> 'string' then return false; end if;
      for tk in select jsonb_object_keys(t) loop
        if tk not in ('subject', 'state', 'ever', 'origin', 'doses_given') then return false; end if;
      end loop;
      if t ? 'state' and (t ->> 'state') not in ('none', 'ordered', 'started', 'held', 'given', 'refused', 'released', 'signed') then return false; end if;
      if t ? 'ever' and (t ->> 'ever') not in ('ordered', 'started', 'held', 'given', 'refused', 'released', 'signed') then return false; end if;
      if t ? 'origin' and (t ->> 'origin') not in ('learner', 'team', 'faculty', 'system') then return false; end if;
      if t ? 'doses_given' and jsonb_typeof(t -> 'doses_given') <> 'boolean' then return false; end if;
    end loop;
  end loop;
  return true;
end $$;

create or replace function public.linked__variant_guard() returns trigger language plpgsql as $$
declare k text;
begin
  if not public.linked__conditions_valid(new.conditions) then raise exception 'invalid variant conditions'; end if;
  if jsonb_typeof(new.handoff) <> 'object' or jsonb_typeof(new.patient_state) <> 'object' then raise exception 'handoff and patient_state must be objects'; end if;
  for k in select jsonb_object_keys(new.handoff) loop
    if k not in ('opening_note', 'team_care') then raise exception 'a variant may set only opening_note and team_care in handoff (got %)', k; end if;
  end loop;
  for k in select jsonb_object_keys(new.patient_state) loop
    if k not in ('summary', 'vitals') then raise exception 'a variant may set only summary and vitals in patient_state (got %): goals are never changed by a variant', k; end if;
  end loop;
  return new;
end $$;
drop trigger if exists linked_variant_guard on public.linked_case_variants;
create trigger linked_variant_guard before insert or update on public.linked_case_variants for each row execute function public.linked__variant_guard();

create or replace function public.linked_validate_chain(p_chain uuid) returns text[] language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.linked_case_chains%rowtype; s record; problems text[] := '{}'; prev_room bigint; n int;
begin
  select * into c from public.linked_case_chains where id = p_chain;
  if not found then return array['chain not found']; end if;
  select count(*) into n from public.linked_case_chain_stages where chain_id = p_chain;
  if n <> 3 then problems := problems || format('a chain needs exactly three stages (has %s)', n); end if;
  for s in select cs.stage_index, cs.room_id, r.patient_id as room_patient, r.continues_from, r.school_id as room_school
             from public.linked_case_chain_stages cs join public.rooms r on r.id = cs.room_id where cs.chain_id = p_chain order by cs.stage_index loop
    if s.room_patient is distinct from c.patient_id then problems := problems || format('stage %s room %s is not bound to the chain patient', s.stage_index, s.room_id); end if;
    if s.stage_index > 1 and s.continues_from is distinct from prev_room then problems := problems || format('stage %s room %s must continue from room %s (rooms.continues_from)', s.stage_index, s.room_id, prev_room); end if;
    if c.school_id is not null and s.room_school is not null and s.room_school <> c.school_id then problems := problems || format('stage %s room %s belongs to another school', s.stage_index, s.room_id); end if;
    prev_room := s.room_id;
  end loop;
  for s in select g.stage_index from generate_series(2, 3) as g(stage_index) loop
    if not exists (select 1 from public.linked_case_variants v where v.chain_id = p_chain and v.stage_index = s.stage_index and v.conditions = '{}'::jsonb) then
      problems := problems || format('stage %s needs a default variant (empty conditions) so every path has a handoff', s.stage_index);
    end if;
  end loop;
  return problems;
end $$;

create or replace function public.linked__chain_guard() returns trigger language plpgsql as $$
declare problems text[];
begin
  if tg_op = 'INSERT' then
    if new.is_active then raise exception 'add the stages and variants first, then activate the chain'; end if;
    return new;
  end if;
  if new.is_active then
    problems := public.linked_validate_chain(new.id);
    if cardinality(problems) > 0 then raise exception 'chain cannot be activated: %', array_to_string(problems, '; '); end if;
  end if;
  return new;
end $$;
drop trigger if exists linked_chain_guard on public.linked_case_chains;
create trigger linked_chain_guard before insert or update of is_active on public.linked_case_chains for each row execute function public.linked__chain_guard();

-- ---------------------------------------------------------------- helpers
create or replace function public.linked__stage_label(p smallint) returns text language sql immutable as $$ select chr(64 + p::int) $$;

create or replace function public.linked__next_state(cur text, ev text) returns text language sql immutable as $$
  select case
    when ev = 'ordered' then case when cur is null then 'ordered' end
    when cur is null then null
    when ev = 'started' then case when cur in ('ordered', 'held') then 'started' end
    when ev = 'held' then case when cur in ('ordered', 'started', 'given') then 'held' end
    when ev = 'given' then case when cur in ('ordered', 'started', 'given') then 'given' end
    when ev = 'refused' then case when cur in ('ordered', 'started', 'held') then 'refused' end
  end
$$;

-- Per subject, as of the end of stage p_upto: current state, who ordered it, dose count and the full history.
create or replace function public.linked__subject_states(p_run uuid, p_upto smallint) returns jsonb language sql stable as $$
  with rows as (select * from public.linked_case_ledger where run_id = p_run and stage_index <= p_upto order by id),
  per as (
    select subject_key,
           (array_agg(kind order by id))[1] as kind,
           (array_agg(payload ->> 'label' order by id) filter (where event in ('ordered', 'released', 'signed')))[1] as label,
           (array_agg(event order by id))[cardinality(array_agg(event order by id))] as last_event,
           (array_agg(origin order by id) filter (where event in ('ordered', 'released', 'signed')))[1] as first_origin,
           (array_agg(stage_index order by id) filter (where event in ('ordered', 'released', 'signed')))[1] as first_stage,
           count(*) filter (where event = 'given') as doses,
           jsonb_agg(jsonb_build_object('stage', public.linked__stage_label(stage_index), 'event', event, 'seq', event_seq, 'origin', origin,
                                        'elapsed_sec', elapsed_sec, 'payload', payload) order by id) as events
      from rows group by subject_key)
  select coalesce(jsonb_object_agg(subject_key, jsonb_build_object(
           'kind', kind, 'label', label, 'state', last_event, 'origin', first_origin, 'stage', public.linked__stage_label(first_stage),
           'doses', doses, 'events', events)), '{}'::jsonb) from per
$$;

create or replace function public.linked__term_ok(states jsonb, term jsonb) returns boolean language plpgsql immutable as $$
declare st jsonb := states -> (term ->> 'subject');
begin
  if term ? 'state' then
    if term ->> 'state' = 'none' then if st is not null then return false; end if;
    else if st is null or st ->> 'state' <> term ->> 'state' then return false; end if;
    end if;
  end if;
  if term ? 'ever' then
    if st is null or not exists (select 1 from jsonb_array_elements(st -> 'events') e where e ->> 'event' = term ->> 'ever') then return false; end if;
  end if;
  if term ? 'origin' then
    if st is null or st ->> 'origin' <> term ->> 'origin' then return false; end if;
  end if;
  if term ? 'doses_given' then
    if st is null or ((st ->> 'doses')::int > 0) <> (term ->> 'doses_given')::boolean then return false; end if;
  end if;
  return true;
end $$;

create or replace function public.linked__conditions_hold(states jsonb, cond jsonb) returns boolean language plpgsql immutable as $$
declare t jsonb; any_hit boolean := false;
begin
  if cond ? 'all' then for t in select * from jsonb_array_elements(cond -> 'all') loop if not public.linked__term_ok(states, t) then return false; end if; end loop; end if;
  if cond ? 'none' then for t in select * from jsonb_array_elements(cond -> 'none') loop if public.linked__term_ok(states, t) then return false; end if; end loop; end if;
  if cond ? 'any' then
    for t in select * from jsonb_array_elements(cond -> 'any') loop if public.linked__term_ok(states, t) then any_hit := true; exit; end if; end loop;
    if not any_hit then return false; end if;
  end if;
  return true;
end $$;

create or replace function public.linked__actor() returns jsonb language plpgsql stable as $$
begin
  return jsonb_build_object('uid', auth.uid(), 'service', coalesce(current_setting('role', true), '') = 'service_role', 'admin', coalesce(public.is_super_admin(), false));
end $$;

-- ---------------------------------------------------------------- run / stage lifecycle
create or replace function public.linked__open_stage(p_run uuid, p_stage smallint) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare run public.linked_case_runs%rowtype; a public.linked_case_stage_attempts%rowtype; v public.linked_case_variants%rowtype; room bigint; asg uuid; states jsonb;
        vkey text; snap jsonb := '{}'::jsonb; carried bigint;
begin
  select * into run from public.linked_case_runs where id = p_run for update;
  if not found or run.status <> 'active' then return jsonb_build_object('opened', false, 'reason', 'run_not_active'); end if;
  select * into a from public.linked_case_stage_attempts where run_id = p_run and stage_index = p_stage;
  if found then return jsonb_build_object('opened', true, 'created', false, 'attempt_id', a.id, 'stage', public.linked__stage_label(p_stage), 'status', a.status); end if;
  if p_stage > 1 and not exists (select 1 from public.linked_case_stage_attempts where run_id = p_run and stage_index = p_stage - 1 and status = 'completed') then
    return jsonb_build_object('opened', false, 'reason', 'previous_stage_not_completed');
  end if;
  select room_id into room from public.linked_case_chain_stages where chain_id = run.chain_id and stage_index = p_stage;
  if room is null then return jsonb_build_object('opened', false, 'reason', 'no_such_stage'); end if;
  if p_stage > 1 then
    states := public.linked__subject_states(p_run, (p_stage - 1)::smallint);
    for v in select * from public.linked_case_variants where chain_id = run.chain_id and stage_index = p_stage order by priority desc, variant_key loop
      if public.linked__conditions_hold(states, v.conditions) then vkey := v.variant_key; snap := jsonb_build_object('variant_key', v.variant_key, 'handoff', v.handoff, 'patient_state', v.patient_state); exit; end if;
    end loop;
  end if;
  select coalesce(max(id), 0) into carried from public.linked_case_ledger where run_id = p_run;
  insert into public.student_room_assignments (student_id, room_id, school_id, assigned_by, status, is_sandbox, case_started_at)
    values (run.learner_id, room, run.school_id, run.learner_id, 'in_progress', false, now()) returning id into asg;
  insert into public.linked_case_stage_attempts (run_id, stage_index, room_id, assignment_id, variant_key, snapshot, carried_through)
    values (p_run, p_stage, room, asg, vkey, snap, carried) returning * into a;
  return jsonb_build_object('opened', true, 'created', true, 'attempt_id', a.id, 'stage', public.linked__stage_label(p_stage), 'status', a.status, 'variant_key', vkey);
end $$;

create or replace function public.linked_start_run(p_chain uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare act jsonb := public.linked__actor(); uid uuid := (public.linked__actor() ->> 'uid')::uuid; c public.linked_case_chains%rowtype; prof record; run public.linked_case_runs%rowtype; n int; res jsonb;
begin
  if uid is null then raise exception 'sign in required' using errcode = '28000'; end if;
  select * into c from public.linked_case_chains where id = p_chain and is_active;
  if not found then return jsonb_build_object('started', false, 'reason', 'chain_not_available'); end if;
  select id, school_id, role into prof from public.profiles where id = uid;
  if prof.school_id is null or (c.school_id is not null and c.school_id <> prof.school_id) then return jsonb_build_object('started', false, 'reason', 'school_scope'); end if;
  select * into run from public.linked_case_runs where chain_id = p_chain and learner_id = uid and status = 'active';
  if found then
    return jsonb_build_object('started', true, 'created', false, 'run_id', run.id, 'run_no', run.run_no);
  end if;
  select coalesce(max(run_no), 0) + 1 into n from public.linked_case_runs where chain_id = p_chain and learner_id = uid;
  insert into public.linked_case_runs (chain_id, learner_id, school_id, patient_id, run_no) values (p_chain, uid, prof.school_id, c.patient_id, n) returning * into run;
  res := public.linked__open_stage(run.id, 1::smallint);
  return jsonb_build_object('started', true, 'created', true, 'run_id', run.id, 'run_no', run.run_no, 'stage1', res);
end $$;

create or replace function public.linked_open_stage(p_run uuid, p_stage int) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := (public.linked__actor() ->> 'uid')::uuid;
begin
  if uid is null or not exists (select 1 from public.linked_case_runs where id = p_run and learner_id = uid) then return jsonb_build_object('opened', false, 'reason', 'not_your_run'); end if;
  if p_stage not between 1 and 3 then return jsonb_build_object('opened', false, 'reason', 'no_such_stage'); end if;
  return public.linked__open_stage(p_run, p_stage::smallint);
end $$;

create or replace function public.linked_complete_stage(p_attempt uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := (public.linked__actor() ->> 'uid')::uuid; a public.linked_case_stage_attempts%rowtype; run public.linked_case_runs%rowtype; n int;
begin
  select a2.* into a from public.linked_case_stage_attempts a2 join public.linked_case_runs r on r.id = a2.run_id where a2.id = p_attempt and r.learner_id = uid for update of a2;
  if not found then return jsonb_build_object('completed', false, 'reason', 'not_your_attempt'); end if;
  select count(*) into n from public.linked_case_ledger where attempt_id = a.id;
  if a.status = 'completed' then return jsonb_build_object('completed', true, 'changed', false, 'ledger_rows', n); end if;
  update public.linked_case_stage_attempts set status = 'completed', completed_at = now() where id = a.id;
  update public.student_room_assignments set status = 'completed', completed_at = now() where id = a.assignment_id;
  if a.stage_index = 3 then update public.linked_case_runs set status = 'completed', finished_at = now() where id = a.run_id; end if;
  return jsonb_build_object('completed', true, 'changed', true, 'ledger_rows', n, 'run_completed', a.stage_index = 3);
end $$;

create or replace function public.linked_abandon_run(p_run uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := (public.linked__actor() ->> 'uid')::uuid; n int;
begin
  update public.linked_case_runs set status = 'abandoned', finished_at = now() where id = p_run and learner_id = uid and status = 'active';
  get diagnostics n = row_count;
  return jsonb_build_object('abandoned', n = 1);
end $$;

-- ---------------------------------------------------------------- recording verified actions
create or replace function public.linked__record(p_attempt uuid, p_origin text, p_subject text, p_kind text, p_event text, p_payload jsonb, p_seq int, p_source_ref text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.linked_case_stage_attempts%rowtype; run public.linked_case_runs%rowtype; states jsonb; st jsonb; next_state text; existing public.linked_case_ledger%rowtype;
        new_id bigint; el int; label text;
begin
  select * into a from public.linked_case_stage_attempts where id = p_attempt for update;
  if not found then return jsonb_build_object('recorded', false, 'reason', 'no_such_attempt'); end if;
  select * into run from public.linked_case_runs where id = a.run_id for update;
  if a.status <> 'open' or run.status <> 'active' then return jsonb_build_object('recorded', false, 'reason', 'stage_closed'); end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or pg_column_size(p_payload) > 8192 then return jsonb_build_object('recorded', false, 'reason', 'bad_payload'); end if;
  if not ((p_kind = 'order' and p_event = 'ordered') or (p_kind = 'mar' and p_event in ('started', 'held', 'given', 'refused'))
          or (p_kind = 'result' and p_event = 'released') or (p_kind = 'note' and p_event = 'signed')) then
    return jsonb_build_object('recorded', false, 'reason', 'bad_event');
  end if;
  if p_event in ('ordered', 'released', 'signed') then
    label := p_payload ->> 'label';
    if label is null or length(btrim(label)) not between 1 and 200 then return jsonb_build_object('recorded', false, 'reason', 'label_required'); end if;
  end if;
  if p_kind = 'result' and p_origin not in ('faculty', 'system') then return jsonb_build_object('recorded', false, 'reason', 'results_are_released_by_faculty'); end if;
  if p_kind = 'note' and p_origin not in ('learner', 'faculty') then return jsonb_build_object('recorded', false, 'reason', 'bad_origin'); end if;
  if p_seq is null or p_seq < 1 or p_seq > 99 then return jsonb_build_object('recorded', false, 'reason', 'bad_seq'); end if;

  select * into existing from public.linked_case_ledger where run_id = a.run_id and stage_index = a.stage_index and subject_key = p_subject and event = p_event and event_seq = p_seq;
  if found then
    -- Same actor repeating the same event is an idempotent replay; another actor's identical order is a duplicate (and gets no credit).
    if p_kind = 'order' and existing.origin <> p_origin then
      return jsonb_build_object('recorded', false, 'reason', 'duplicate_order', 'existing', jsonb_build_object('stage', public.linked__stage_label(existing.stage_index), 'origin', existing.origin, 'state', 'ordered'));
    end if;
    return jsonb_build_object('recorded', false, 'reason', 'already_recorded', 'id', existing.id);
  end if;

  states := public.linked__subject_states(a.run_id, a.stage_index);
  st := states -> p_subject;
  if p_kind = 'order' then
    if st is not null then
      return jsonb_build_object('recorded', false, 'reason', 'duplicate_order', 'existing', jsonb_build_object('stage', st ->> 'stage', 'origin', st ->> 'origin', 'state', st ->> 'state'));
    end if;
  elsif p_kind = 'mar' then
    if st is null or st ->> 'kind' <> 'order' then return jsonb_build_object('recorded', false, 'reason', 'no_order'); end if;
    next_state := public.linked__next_state(st ->> 'state', p_event);
    if next_state is null then return jsonb_build_object('recorded', false, 'reason', 'invalid_transition', 'state', st ->> 'state'); end if;
  elsif p_kind in ('result', 'note') then
    if st is not null then return jsonb_build_object('recorded', false, 'reason', 'already_recorded'); end if;
  end if;

  el := greatest(0, floor(extract(epoch from (now() - a.opened_at)))::int);
  insert into public.linked_case_ledger (run_id, attempt_id, stage_index, subject_key, kind, event, event_seq, origin, payload, elapsed_sec, source_ref, credit_eligible)
    values (a.run_id, a.id, a.stage_index, p_subject, p_kind, p_event, p_seq, p_origin, p_payload, el, p_source_ref, p_origin = 'learner') returning id into new_id;
  return jsonb_build_object('recorded', true, 'id', new_id, 'elapsed_sec', el, 'state', coalesce(next_state, p_event));
end $$;

-- The learner's own actions: origin is always 'learner'; results can never be released by a learner.
create or replace function public.linked_record(p_attempt uuid, p_subject text, p_kind text, p_event text, p_payload jsonb default '{}'::jsonb, p_event_seq int default 1, p_source_ref text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := (public.linked__actor() ->> 'uid')::uuid;
begin
  if uid is null or not exists (select 1 from public.linked_case_stage_attempts a join public.linked_case_runs r on r.id = a.run_id where a.id = p_attempt and r.learner_id = uid) then
    return jsonb_build_object('recorded', false, 'reason', 'not_your_attempt');
  end if;
  return public.linked__record(p_attempt, 'learner', p_subject, p_kind, p_event, p_payload, p_event_seq, p_source_ref);
end $$;

-- Team / faculty / system actions (the "team order", released results). Super admin or service role only; the origin is explicit.
create or replace function public.linked_record_as(p_attempt uuid, p_origin text, p_subject text, p_kind text, p_event text, p_payload jsonb default '{}'::jsonb, p_event_seq int default 1, p_source_ref text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare act jsonb := public.linked__actor();
begin
  if not ((act ->> 'admin')::boolean or (act ->> 'service')::boolean) then return jsonb_build_object('recorded', false, 'reason', 'faculty_only'); end if;
  if p_origin not in ('team', 'faculty', 'system') then return jsonb_build_object('recorded', false, 'reason', 'bad_origin'); end if;
  return public.linked__record(p_attempt, p_origin, p_subject, p_kind, p_event, p_payload, p_event_seq, p_source_ref);
end $$;

-- ---------------------------------------------------------------- the one read: EMR view + nurse-context facts for a stage
create or replace function public.linked_stage_context(p_attempt uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare act jsonb := public.linked__actor(); uid uuid := (public.linked__actor() ->> 'uid')::uuid; a public.linked_case_stage_attempts%rowtype; run public.linked_case_runs%rowtype;
        chain public.linked_case_chains%rowtype; states jsonb; orders jsonb; mar jsonb; results jsonb; notes jsonb; facts jsonb; own jsonb;
begin
  select * into a from public.linked_case_stage_attempts where id = p_attempt;
  if not found then return null; end if;
  select * into run from public.linked_case_runs where id = a.run_id;
  if not (run.learner_id = uid or (act ->> 'admin')::boolean or (act ->> 'service')::boolean) then return null; end if;
  select * into chain from public.linked_case_chains where id = run.chain_id;
  states := public.linked__subject_states(a.run_id, a.stage_index);   -- stages <= this one only: never a later stage, never another run

  select coalesce(jsonb_agg(jsonb_build_object('subject_key', k, 'label', v ->> 'label', 'state', v ->> 'state', 'ordered_by', v ->> 'origin', 'from_stage', v ->> 'stage',
           'carried', (v ->> 'stage') <> public.linked__stage_label(a.stage_index), 'doses_given', (v ->> 'doses')::int,
           'credit', case when v ->> 'origin' = 'learner' then jsonb_build_object('stage', v ->> 'stage', 'once', true) else null end,
           'history', v -> 'events') order by v ->> 'stage', (select min((e ->> 'elapsed_sec')::int) from jsonb_array_elements(v -> 'events') e), k), '[]'::jsonb)
    into orders from jsonb_each(states) as s(k, v) where v ->> 'kind' = 'order';
  select coalesce(jsonb_agg(jsonb_build_object('order', k, 'order_label', v ->> 'label', 'stage', e ->> 'stage', 'event', e ->> 'event', 'seq', (e ->> 'seq')::int, 'origin', e ->> 'origin',
           'at_elapsed_sec', (e ->> 'elapsed_sec')::int, 'payload', e -> 'payload') order by e ->> 'stage', (e ->> 'elapsed_sec')::int), '[]'::jsonb)
    into mar from jsonb_each(states) as s(k, v), jsonb_array_elements(v -> 'events') e where v ->> 'kind' = 'order' and e ->> 'event' in ('started', 'held', 'given', 'refused');
  select coalesce(jsonb_agg(jsonb_build_object('subject_key', k, 'label', v ->> 'label', 'released_by', v ->> 'origin', 'from_stage', v ->> 'stage', 'carried', (v ->> 'stage') <> public.linked__stage_label(a.stage_index),
           'at_elapsed_sec', ((v -> 'events') -> 0 ->> 'elapsed_sec')::int, 'payload', (v -> 'events') -> 0 -> 'payload') order by v ->> 'stage', k), '[]'::jsonb)
    into results from jsonb_each(states) as s(k, v) where v ->> 'kind' = 'result';
  select coalesce(jsonb_agg(jsonb_build_object('subject_key', k, 'title', v ->> 'label', 'signed_by', v ->> 'origin', 'from_stage', v ->> 'stage', 'carried', (v ->> 'stage') <> public.linked__stage_label(a.stage_index),
           'payload', (v -> 'events') -> 0 -> 'payload') order by v ->> 'stage', k), '[]'::jsonb)
    into notes from jsonb_each(states) as s(k, v) where v ->> 'kind' = 'note';

  -- Nurse-context facts come from the SAME structures as the EMR view above. Wording is a placeholder until it is supplied.
  select coalesce(jsonb_agg(f order by ord), '[]'::jsonb) into facts from (
    select 1 as ord, format('Order "%s": placed by %s in Stage %s; state now: %s; doses given: %s.', o ->> 'label', o ->> 'ordered_by', o ->> 'from_stage', o ->> 'state', o ->> 'doses_given') as f
      from jsonb_array_elements(orders) o
    union all
    select 2, format('MAR: "%s" %s in Stage %s (%s).', m ->> 'order_label', m ->> 'event', m ->> 'stage', m ->> 'origin') from jsonb_array_elements(mar) m
    union all
    select 3, format('Result "%s" released in Stage %s.', r ->> 'label', r ->> 'from_stage') from jsonb_array_elements(results) r
    union all
    select 4, format('Signed note "%s" from Stage %s.', n ->> 'title', n ->> 'from_stage') from jsonb_array_elements(notes) n
  ) x;

  select coalesce(jsonb_agg(jsonb_build_object('subject_key', l.subject_key, 'kind', l.kind, 'event', l.event, 'seq', l.event_seq, 'origin', l.origin, 'elapsed_sec', l.elapsed_sec, 'credit_eligible', l.credit_eligible, 'source_ref', l.source_ref) order by l.id), '[]'::jsonb)
    into own from public.linked_case_ledger l where l.attempt_id = a.id;

  return jsonb_build_object(
    'chain_key', chain.chain_key, 'run_id', run.id, 'run_no', run.run_no, 'patient_id', run.patient_id, 'learner_id', run.learner_id, 'school_id', run.school_id,
    'stage', jsonb_build_object('index', a.stage_index, 'label', public.linked__stage_label(a.stage_index), 'room_id', a.room_id, 'assignment_id', a.assignment_id, 'status', a.status),
    'variant', jsonb_build_object('key', a.variant_key, 'handoff', a.snapshot -> 'handoff', 'patient_state', a.snapshot -> 'patient_state'),
    'emr', jsonb_build_object('orders', orders, 'mar', mar, 'results', results, 'notes', notes),
    'nurse_context', jsonb_build_object('wording', 'placeholder', 'facts', facts),
    'own_ledger', own);
end $$;

-- ---------------------------------------------------------------- grants
revoke all on function public.linked__record(uuid, text, text, text, text, jsonb, int, text) from public, anon, authenticated;
revoke all on function public.linked__open_stage(uuid, smallint) from public, anon, authenticated;
revoke all on function public.linked_validate_chain(uuid) from public, anon;
grant execute on function public.linked_validate_chain(uuid) to authenticated, service_role;
revoke all on function public.linked_start_run(uuid), public.linked_open_stage(uuid, int), public.linked_complete_stage(uuid), public.linked_abandon_run(uuid),
  public.linked_record(uuid, text, text, text, jsonb, int, text), public.linked_stage_context(uuid) from public, anon;
grant execute on function public.linked_start_run(uuid), public.linked_open_stage(uuid, int), public.linked_complete_stage(uuid), public.linked_abandon_run(uuid),
  public.linked_record(uuid, text, text, text, jsonb, int, text), public.linked_stage_context(uuid) to authenticated, service_role;
revoke all on function public.linked_record_as(uuid, text, text, text, text, jsonb, int, text) from public, anon;
grant execute on function public.linked_record_as(uuid, text, text, text, text, jsonb, int, text) to authenticated, service_role;   -- authenticated only reaches it as a super admin (checked inside)
