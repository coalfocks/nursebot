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
--   linked_case_stage_attempts           one per (run, stage): its own assignment, status, opening snapshot (variant, frozen at open)
--                                        and the stage's verified actions (frozen ONCE at completion, with a sha256).
--   linked_case_ledger                   append-only verified actions keyed by EVENT ID: orders, MAR events (parent = order event id),
--                                        returned/released results, signed notes. origin = learner | team | faculty | system.
--
-- Rules enforced here (server side, the browser supplies no timestamps and no origin):
--   * Bound: assignment learner/school/room and run patient come from the chain; an assignment belongs to exactly one attempt.
--   * Gated: stage k opens only after stage k-1 is completed; open and complete are idempotent.
--   * Frozen once: completing a stage closes its ledger; rows are immutable; later calls change nothing.
--   * Inherited: B sees A, C sees A+B in the EMR view and in the nurse context; never later stages, never unreleased results,
--     never another run.
--   * Nurse context is NARROWER than the EMR: prior orders, who placed them, MAR events, signed-note titles and updated vitals.
--     Returned lab values stay chart-only. Authored opening facts (variant) are kept separate from carried facts.
--   * An order is not a dose: ordering writes no MAR row; a MAR event names the order's event id and must be a legal transition.
--   * Dedupe by EVENT ID, never by order name: same event id = idempotent replay (or conflict if content differs); a new event id
--     with the same order name (a deliberate repeat CBC) is a distinct order with its own status.
--   * Team care is explicit (origin = team) and never earns learner credit; credit evidence = learner-origin rows only.
--   * Concurrency-safe run transitions (two tabs / sessions). LOCK ORDER, the same in every function, so no pair can deadlock:
--       1. pg_advisory_xact_lock(linked__run_key(chain, learner))   serialises start / open / record / complete / abandon per learner+chain
--       2. linked_case_runs row FOR UPDATE                          then the run status is RE-CHECKED under the lock
--       3. linked_case_stage_attempts row FOR UPDATE                then the attempt status is re-checked under the lock
--     (student_room_assignments / ledger rows are only touched after 3.) A function never takes a lock that is earlier in this
--     list than one it already holds. Transitions: run active -> completed (complete of stage C) | active -> abandoned (abandon);
--     a closed run never changes again (guarded UPDATE ... WHERE status = 'active' + row count, and the linked__run_guard trigger).
--     A complete that waited behind an abandon sees the abandoned run and writes nothing; an abandon that waited behind the final
--     complete sees the completed run and changes nothing; a start never returns a closing/closed run and never hits the
--     one-active-run unique index (a second concurrent start returns the run the first one created).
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
  snapshot jsonb not null default '{}'::jsonb,   -- frozen at OPEN: variant handoff + patient state (authored opening facts)
  frozen jsonb,                                  -- frozen at COMPLETE: this stage's verified actions (once)
  frozen_sha text,                               -- sha256 of frozen; never changes after completion
  opening_history jsonb,                         -- B/C only: ledger-derived order history through the LAST COMPLETED stage, frozen at OPEN
  opening_history_sha text,                      -- sha256 of opening_history; written once at open, never changes
  unique (run_id, stage_index),
  check ((status = 'open' and frozen is null and frozen_sha is null and completed_at is null)
      or (status = 'completed' and frozen is not null and frozen_sha is not null and completed_at is not null))
);

-- One row per verified action. event_id is the idempotency key (unique per run): retries carry the same event_id;
-- a deliberate repeat (e.g. a second CBC in B) carries a NEW event_id and is a distinct order even with the same name.
create table if not exists public.linked_case_ledger (
  id bigint generated always as identity primary key,
  run_id uuid not null references public.linked_case_runs(id) on delete cascade,
  attempt_id uuid not null references public.linked_case_stage_attempts(id) on delete cascade,
  stage_index smallint not null,
  event_id text not null check (event_id ~ '^[A-Za-z0-9_.:-]{1,80}$'),
  parent_event_id text,                           -- mar / result rows: the event_id of the ORDER they act on
  subject_key text not null check (length(subject_key) between 1 and 120),   -- order code / name (never a dedupe key)
  kind text not null check (kind in ('order', 'mar', 'result', 'note')),
  event text not null check (event in ('ordered', 'started', 'held', 'given', 'refused', 'resulted', 'released', 'signed')),
  origin text not null check (origin in ('learner', 'team', 'faculty', 'system')),
  payload jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),   -- server clock only
  elapsed_sec integer not null check (elapsed_sec >= 0),
  source_ref text,
  credit_eligible boolean not null,                 -- true only for origin = 'learner'; team/faculty/system never earn learner credit
  content_sha text not null,
  unique (run_id, event_id),
  check (credit_eligible = (origin = 'learner')),
  check ((kind in ('order', 'note')) = (parent_event_id is null))
);
alter table public.linked_case_stage_attempts add column if not exists opening_history jsonb;
alter table public.linked_case_stage_attempts add column if not exists opening_history_sha text;

-- Faculty-editable HISTORY PLACEHOLDER per order subject. {history} is filled at B/C open from THIS learner's ledger (this run,
-- completed stages before the one opening). Wording is PLACEHOLDER until Connor's team supplies it; clinical rules come later.
create table if not exists public.linked_case_history_templates (
  chain_id uuid not null references public.linked_case_chains(id) on delete cascade,
  subject_key text not null check (length(subject_key) between 1 and 120),
  subject_label text not null check (length(subject_label) between 1 and 120),
  template text not null check (position('{history}' in template) > 0 and length(template) <= 2000),
  no_order_text text not null default 'no order' check (length(no_order_text) between 1 and 200),
  sort integer not null default 0,
  wording text not null default 'PLACEHOLDER' check (wording in ('PLACEHOLDER', 'FACULTY')),
  updated_at timestamptz not null default now(),
  primary key (chain_id, subject_key)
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
     or new.snapshot is distinct from old.snapshot or new.opening_history is distinct from old.opening_history
     or new.opening_history_sha is distinct from old.opening_history_sha then
    raise exception 'a stage attempt''s binding and opening snapshot never change';
  end if;
  return new;
end $$;
drop trigger if exists linked_attempt_guard on public.linked_case_stage_attempts;
create trigger linked_attempt_guard before update or delete on public.linked_case_stage_attempts for each row execute function public.linked__attempt_guard();

-- A run's binding never changes, and a closed run (completed / abandoned) never changes at all. Defence in depth for the guarded
-- status UPDATEs below: even a stale writer that skipped the lock cannot flip an abandoned run to completed or back.
create or replace function public.linked__run_guard() returns trigger language plpgsql as $$
begin
  if new.id is distinct from old.id or new.chain_id is distinct from old.chain_id or new.learner_id is distinct from old.learner_id
     or new.school_id is distinct from old.school_id or new.patient_id is distinct from old.patient_id or new.run_no is distinct from old.run_no then
    raise exception 'a linked run''s binding never changes';
  end if;
  if old.status <> 'active' then raise exception 'linked run % is % and can no longer change', old.id, old.status using errcode = 'LD410'; end if;
  return new;
end $$;
drop trigger if exists linked_run_guard on public.linked_case_runs;
create trigger linked_run_guard before update on public.linked_case_runs for each row execute function public.linked__run_guard();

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
alter table public.linked_case_history_templates enable row level security;
revoke all on public.linked_case_history_templates from public, anon, authenticated;
grant select on public.linked_case_history_templates to authenticated;
drop policy if exists linked_history_templates_read on public.linked_case_history_templates;
create policy linked_history_templates_read on public.linked_case_history_templates for select to authenticated using (public.is_super_admin());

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

-- Order-thread transitions. An order is not a dose: 'ordered' writes no MAR row; doses are 'given' MAR events.
-- 'resulted' (a lab value returned but NOT released) never changes the visible state.
create or replace function public.linked__next_state(cur text, ev text) returns text language sql immutable as $$
  select case
    when cur is null then null
    when ev = 'started' then case when cur in ('ordered', 'held') then 'started' end
    when ev = 'held' then case when cur in ('ordered', 'started', 'given') then 'held' end
    when ev = 'given' then case when cur in ('ordered', 'started', 'given') then 'given' end
    when ev = 'refused' then case when cur in ('ordered', 'started', 'held') then 'refused' end
    when ev = 'resulted' then case when cur = 'ordered' then 'ordered' end
    when ev = 'released' then case when cur = 'ordered' then 'released' end
  end
$$;

-- Threads (one per order / note event_id) as of the end of stage p_upto, in THIS run only.
-- Unreleased 'resulted' rows are excluded here, so nothing downstream (EMR, nurse, variants) can ever see them.
create or replace function public.linked__threads(p_run uuid, p_upto smallint) returns jsonb language sql stable as $$
  with rows as (select * from public.linked_case_ledger where run_id = p_run and stage_index <= p_upto and event <> 'resulted'),
  roots as (select * from rows where parent_event_id is null)
  select coalesce(jsonb_object_agg(r.event_id, jsonb_build_object(
           'event_id', r.event_id, 'root_id', r.id, 'subject_key', r.subject_key, 'kind', r.kind, 'label', r.payload ->> 'label',
           'origin', r.origin, 'stage', public.linked__stage_label(r.stage_index), 'at_elapsed_sec', r.elapsed_sec, 'payload', r.payload,
           'state', (select x.event from rows x where x.event_id = r.event_id or x.parent_event_id = r.event_id order by x.id desc limit 1),
           'doses', (select count(*) from rows x where x.parent_event_id = r.event_id and x.event = 'given'),
           'events', (select coalesce(jsonb_agg(jsonb_build_object('event_id', x.event_id, 'stage', public.linked__stage_label(x.stage_index), 'event', x.event,
                        'origin', x.origin, 'elapsed_sec', x.elapsed_sec, 'payload', x.payload) order by x.id), '[]'::jsonb)
                      from rows x where x.event_id = r.event_id or x.parent_event_id = r.event_id))), '{}'::jsonb)
    from roots r
$$;

-- Latest order per subject (what faculty conditions are written against).
create or replace function public.linked__by_subject(threads jsonb) returns jsonb language sql immutable as $$
  select coalesce(jsonb_object_agg(subject, t), '{}'::jsonb) from (
    select distinct on (v ->> 'subject_key') v ->> 'subject_key' as subject, v as t
      from jsonb_each(threads) e(k, v) where v ->> 'kind' = 'order' order by v ->> 'subject_key', (v ->> 'root_id')::bigint desc) s
$$;

-- The visible state of a thread for the MAR/state machine. Mirrors linked__threads.state but ignores the 'given' preference
-- for transition purposes: the last non-resulted event wins.
create or replace function public.linked__thread_state(p_run uuid, p_upto smallint, p_root text) returns text language sql stable as $$
  select x.event from public.linked_case_ledger x
   where x.run_id = p_run and x.stage_index <= p_upto and x.event <> 'resulted' and (x.event_id = p_root or x.parent_event_id = p_root)
   order by x.id desc limit 1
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


-- ---------------------------------------------------------------- ledger-derived opening history (frozen at open)
-- Status words carry the recorded event as-is. An order is not a dose: ordered / started / held / administered are distinct.
-- Results: status only ("result released"); values stay chart-only and never reach this text.
create or replace function public.linked__status_word(ev text) returns text language sql immutable as $$
  select case ev when 'ordered' then 'ordered' when 'started' then 'started' when 'held' then 'held' when 'given' then 'administered (dose given)'
                 when 'refused' then 'refused' when 'released' then 'result released (value in chart only)' else ev end
$$;

-- History of THIS run through stage p_upto, COMPLETED stages only (the stage being opened, later stages, other runs, retakes and
-- other learners are never read). Grouped by ORDER EVENT ID; entries in LEDGER SEQUENCE (ledger.id), never by name or timestamp.
-- Actor = the server-set ledger origin of each row (never ordered_by / payload). Team-placed orders are listed in their own
-- section; nothing here is credit evidence. "no order" is used ONLY when the subject has no order in the covered stages.
create or replace function public.linked__history(p_run uuid, p_upto smallint) returns jsonb language sql stable as $$
  with run as (select * from public.linked_case_runs where id = p_run),
  rows as (
    select l.* from public.linked_case_ledger l
      join public.linked_case_stage_attempts s on s.id = l.attempt_id and s.run_id = p_run and s.status = 'completed'
     where l.run_id = p_run and l.stage_index <= p_upto and l.event <> 'resulted' and l.kind in ('order', 'mar', 'result')),
  roots as (select * from rows where kind = 'order'),
  ent as (
    select r.id as root_seq, r.event_id as order_id, r.subject_key, r.origin as placed_by, x.id as seq, x.elapsed_sec, x.occurred_at, x.stage_index, x.origin as actor, x.event
      from roots r join rows x on x.event_id = r.event_id or x.parent_event_id = r.event_id),
  orders as (
    select e.subject_key, e.order_id, min(e.root_seq) as root_seq, min(e.placed_by) as placed_by,
           jsonb_agg(jsonb_build_object('seq', e.seq, 'stage', public.linked__stage_label(e.stage_index), 'actor', e.actor, 'status', e.event,
                                        'status_text', public.linked__status_word(e.event)) order by e.seq) as entries,
           string_agg(format('%s — %s %s', public.linked__stage_label(e.stage_index), e.actor, public.linked__status_word(e.event)), '; ' order by e.seq) as line
      from ent e group by e.subject_key, e.order_id),
  subjects as (
    select t.subject_key, t.subject_label, t.template, t.no_order_text, t.sort, t.wording from public.linked_case_history_templates t, run where t.chain_id = run.chain_id
    union all
    select distinct o.subject_key, o.subject_key, '[PLACEHOLDER] ' || o.subject_key || ' history: {history}', 'no order', 1000000, 'PLACEHOLDER'
      from orders o, run where not exists (select 1 from public.linked_case_history_templates t where t.chain_id = run.chain_id and t.subject_key = o.subject_key)),
  filled as (
    select s.*, (select jsonb_agg(jsonb_build_object('order_id', o.order_id, 'placed_by', o.placed_by, 'entries', o.entries) order by o.root_seq) from orders o where o.subject_key = s.subject_key) as all_orders,
           (select string_agg(format('Order %s (%s): %s.', o.order_id, s.subject_label, o.line), ' ' order by o.root_seq) from orders o where o.subject_key = s.subject_key) as hist
      from subjects s)
  select jsonb_build_object(
    'generated_from', 'ledger', 'wording', 'PLACEHOLDER', 'counts_as_credit', false,
    'covered_stages', (select coalesce(jsonb_agg(public.linked__stage_label(s.stage_index) order by s.stage_index), '[]'::jsonb)
                         from public.linked_case_stage_attempts s where s.run_id = p_run and s.status = 'completed' and s.stage_index <= p_upto),
    'subjects', coalesce((select jsonb_agg(jsonb_build_object(
        'subject_key', f.subject_key, 'subject_label', f.subject_label, 'template', f.template, 'template_wording', f.wording,
        'no_order', f.hist is null,
        'learner_orders', coalesce((select jsonb_agg(x) from jsonb_array_elements(f.all_orders) x where x ->> 'placed_by' = 'learner'), '[]'::jsonb),
        'team_orders', coalesce((select jsonb_agg(x) from jsonb_array_elements(f.all_orders) x where x ->> 'placed_by' <> 'learner'), '[]'::jsonb),
        'text', replace(f.template, '{history}', coalesce(f.hist, f.no_order_text))) order by f.sort, f.subject_key) from filled f), '[]'::jsonb),
    'text', coalesce((select string_agg(replace(f.template, '{history}', coalesce(f.hist, f.no_order_text)), E'\n' order by f.sort, f.subject_key) from filled f), ''))
$$;

-- Faculty edits the per-subject placeholder (super admin / service role only). Edits never rewrite an already-opened stage's text.
create or replace function public.linked_set_history_template(p_chain uuid, p_subject text, p_label text, p_template text, p_no_order_text text default 'no order')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare act jsonb := public.linked__actor();
begin
  if not ((act ->> 'admin')::boolean or (act ->> 'service')::boolean) then return jsonb_build_object('saved', false, 'reason', 'faculty_only'); end if;
  if p_template is null or position('{history}' in p_template) = 0 then return jsonb_build_object('saved', false, 'reason', 'template_needs_history_token'); end if;
  insert into public.linked_case_history_templates (chain_id, subject_key, subject_label, template, no_order_text)
    values (p_chain, p_subject, coalesce(p_label, p_subject), p_template, coalesce(p_no_order_text, 'no order'))
    on conflict (chain_id, subject_key) do update set subject_label = excluded.subject_label, template = excluded.template, no_order_text = excluded.no_order_text, updated_at = now();
  return jsonb_build_object('saved', true);
end $$;

-- ---------------------------------------------------------------- run / stage lifecycle
-- Lock step 1 key: one advisory lock per learner + chain (collisions only add serialisation, never wrong results).
create or replace function public.linked__run_key(p_chain uuid, p_learner uuid) returns bigint language sql immutable as $$
  select hashtextextended('linked_case_run:' || p_chain::text || ':' || p_learner::text, 0)
$$;

-- Lock steps 1 + 2 for an existing run: advisory(learner, chain) then the run row FOR UPDATE. Returns the run as it is NOW
-- (committed state after any wait), or a row of nulls if there is no such run. chain_id / learner_id never change (linked__run_guard),
-- so reading them before taking the lock is safe.
create or replace function public.linked__lock_run(p_run uuid) returns public.linked_case_runs language plpgsql set search_path = public, pg_temp as $$
declare r public.linked_case_runs%rowtype;
begin
  select * into r from public.linked_case_runs where id = p_run;
  if not found then return r; end if;
  perform pg_advisory_xact_lock(public.linked__run_key(r.chain_id, r.learner_id));
  select * into r from public.linked_case_runs where id = p_run for update;
  return r;
end $$;
create or replace function public.linked__open_stage(p_run uuid, p_stage smallint) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare run public.linked_case_runs%rowtype; a public.linked_case_stage_attempts%rowtype; v public.linked_case_variants%rowtype; room bigint; asg uuid; states jsonb;
        vkey text; snap jsonb := '{}'::jsonb; hist jsonb; hist_sha text;
begin
  run := public.linked__lock_run(p_run);   -- lock steps 1 + 2, then re-check under the lock
  if run.id is null or run.status <> 'active' then return jsonb_build_object('opened', false, 'reason', 'run_not_active'); end if;
  select * into a from public.linked_case_stage_attempts where run_id = p_run and stage_index = p_stage;
  if found then return jsonb_build_object('opened', true, 'created', false, 'attempt_id', a.id, 'stage', public.linked__stage_label(p_stage), 'status', a.status, 'variant_key', a.variant_key); end if;
  if p_stage > 1 and not exists (select 1 from public.linked_case_stage_attempts where run_id = p_run and stage_index = p_stage - 1 and status = 'completed') then
    return jsonb_build_object('opened', false, 'reason', 'previous_stage_not_completed');
  end if;
  select room_id into room from public.linked_case_chain_stages where chain_id = run.chain_id and stage_index = p_stage;
  if room is null then return jsonb_build_object('opened', false, 'reason', 'no_such_stage'); end if;
  if p_stage > 1 then
    states := public.linked__by_subject(public.linked__threads(p_run, (p_stage - 1)::smallint));
    for v in select * from public.linked_case_variants where chain_id = run.chain_id and stage_index = p_stage order by priority desc, variant_key loop
      if public.linked__conditions_hold(states, v.conditions) then vkey := v.variant_key; snap := jsonb_build_object('variant_key', v.variant_key, 'handoff', v.handoff, 'patient_state', v.patient_state); exit; end if;
    end loop;
    -- FREEZE ON OPEN: the order history is generated ONCE here from this run's completed stages before p_stage, and stored.
    hist := public.linked__history(p_run, (p_stage - 1)::smallint);
    hist_sha := encode(sha256(convert_to(hist::text, 'UTF8')), 'hex');
  end if;
  insert into public.student_room_assignments (student_id, room_id, school_id, assigned_by, status, is_sandbox, case_started_at)
    values (run.learner_id, room, run.school_id, run.learner_id, 'in_progress', false, now()) returning id into asg;
  insert into public.linked_case_stage_attempts (run_id, stage_index, room_id, assignment_id, variant_key, snapshot, opening_history, opening_history_sha)
    values (p_run, p_stage, room, asg, vkey, snap, hist, hist_sha) returning * into a;
  return jsonb_build_object('opened', true, 'created', true, 'attempt_id', a.id, 'stage', public.linked__stage_label(p_stage), 'status', a.status, 'variant_key', vkey);
end $$;

create or replace function public.linked_start_run(p_chain uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := (public.linked__actor() ->> 'uid')::uuid; c public.linked_case_chains%rowtype; prof record; run public.linked_case_runs%rowtype; n int; res jsonb;
begin
  if uid is null then raise exception 'sign in required' using errcode = '28000'; end if;
  select * into c from public.linked_case_chains where id = p_chain and is_active;
  if not found then return jsonb_build_object('started', false, 'reason', 'chain_not_available'); end if;
  select id, school_id, role into prof from public.profiles where id = uid;
  if prof.school_id is null or (c.school_id is not null and c.school_id <> prof.school_id) then return jsonb_build_object('started', false, 'reason', 'school_scope'); end if;
  -- Lock step 1 BEFORE the lookup: a concurrent start for the same learner + chain waits here, then sees the run the first one
  -- created (fresh statement snapshot after the wait) instead of racing it into the one-active-run unique index.
  perform pg_advisory_xact_lock(public.linked__run_key(p_chain, uid));
  -- Lock step 2: if an active run exists, lock it. A run that is being completed/abandoned holds this row lock; after it commits
  -- the row no longer matches status = 'active' and is skipped, so a closing or closed run is never returned (a retake is created).
  select * into run from public.linked_case_runs where chain_id = p_chain and learner_id = uid and status = 'active' for update;
  if found then return jsonb_build_object('started', true, 'created', false, 'run_id', run.id, 'run_no', run.run_no); end if;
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

-- Completion freezes this stage's verified actions ONCE. A second call changes nothing and returns the same hash.
-- Concurrency: lock order advisory -> run -> attempt, and the run status is re-checked UNDER the run lock before anything is frozen
-- or finalised. A complete that waited behind an abandon writes nothing (no freeze, no assignment change, no run change).
create or replace function public.linked_complete_stage(p_attempt uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := (public.linked__actor() ->> 'uid')::uuid; a public.linked_case_stage_attempts%rowtype; run public.linked_case_runs%rowtype;
        rid uuid; fz jsonb; sha text; n int;
begin
  -- unlocked lookup of the attempt's run (an attempt's run_id never changes: linked__attempt_guard)
  select a2.run_id into rid from public.linked_case_stage_attempts a2 join public.linked_case_runs r on r.id = a2.run_id where a2.id = p_attempt and r.learner_id = uid;
  if not found then return jsonb_build_object('completed', false, 'reason', 'not_your_attempt'); end if;
  run := public.linked__lock_run(rid);                                                         -- lock steps 1 + 2
  select * into a from public.linked_case_stage_attempts where id = p_attempt for update;      -- lock step 3
  -- retry of an already-completed stage: same hash, nothing changes (whatever happened to the run since)
  if a.status = 'completed' then return jsonb_build_object('completed', true, 'changed', false, 'frozen_sha', a.frozen_sha, 'frozen_rows', jsonb_array_length(a.frozen)); end if;
  -- RE-CHECK under the run lock: still active, and still this attempt's run
  if run.id is null or run.id <> a.run_id or run.status <> 'active' then
    return jsonb_build_object('completed', false, 'reason', 'run_not_active', 'run_status', run.status);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('event_id', l.event_id, 'parent_event_id', l.parent_event_id, 'subject_key', l.subject_key, 'kind', l.kind, 'event', l.event,
           'origin', l.origin, 'payload', l.payload, 'elapsed_sec', l.elapsed_sec, 'credit_eligible', l.credit_eligible) order by l.id), '[]'::jsonb)
    into fz from public.linked_case_ledger l where l.attempt_id = a.id;
  sha := encode(sha256(convert_to(fz::text, 'UTF8')), 'hex');
  begin   -- all or nothing: the freeze, the assignment and (stage C) the run transition commit together or not at all
    update public.linked_case_stage_attempts set status = 'completed', completed_at = now(), frozen = fz, frozen_sha = sha where id = a.id;
    update public.student_room_assignments set status = 'completed', completed_at = now() where id = a.assignment_id;
    if a.stage_index = 3 then
      -- GUARDED transition: only an ACTIVE run becomes completed; anything else undoes this block.
      update public.linked_case_runs set status = 'completed', finished_at = now() where id = a.run_id and status = 'active';
      get diagnostics n = row_count;
      if n <> 1 then raise exception 'linked run % is no longer active', a.run_id using errcode = 'LD409'; end if;
    end if;
  exception when sqlstate 'LD409' then
    return jsonb_build_object('completed', false, 'reason', 'run_not_active', 'run_status', (select status from public.linked_case_runs where id = a.run_id));
  end;
  return jsonb_build_object('completed', true, 'changed', true, 'frozen_sha', sha, 'frozen_rows', jsonb_array_length(fz), 'run_completed', a.stage_index = 3);
end $$;

-- Abandon: lock order advisory -> run, re-check under the lock. Idempotent and mutually exclusive with completing stage C:
--   active          -> abandoned   {abandoned: true,  changed: true}
--   abandoned       -> (no change) {abandoned: true,  changed: false}                         (retry / second tab)
--   completed       -> (no change) {abandoned: false, changed: false, reason: run_completed}  (stage C won the race)
-- Completed stages keep their frozen rows; the open stage stays open and its assignment is NOT finalised (it is simply read-only
-- because the run is no longer active).
create or replace function public.linked_abandon_run(p_run uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := (public.linked__actor() ->> 'uid')::uuid; run public.linked_case_runs%rowtype; n int;
begin
  if uid is null or not exists (select 1 from public.linked_case_runs where id = p_run and learner_id = uid) then
    return jsonb_build_object('abandoned', false, 'changed', false, 'reason', 'not_your_run');
  end if;
  run := public.linked__lock_run(p_run);   -- lock steps 1 + 2
  if run.status = 'abandoned' then return jsonb_build_object('abandoned', true, 'changed', false, 'run_status', run.status); end if;
  if run.status <> 'active' then return jsonb_build_object('abandoned', false, 'changed', false, 'reason', 'run_completed', 'run_status', run.status); end if;
  update public.linked_case_runs set status = 'abandoned', finished_at = now() where id = p_run and status = 'active';
  get diagnostics n = row_count;
  return jsonb_build_object('abandoned', n = 1, 'changed', n = 1, 'run_status', 'abandoned');
end $$;

-- ---------------------------------------------------------------- recording verified actions
create or replace function public.linked__record(p_attempt uuid, p_origin text, p_event_id text, p_kind text, p_event text, p_subject text, p_parent text, p_payload jsonb, p_source_ref text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.linked_case_stage_attempts%rowtype; run public.linked_case_runs%rowtype; existing public.linked_case_ledger%rowtype; parent public.linked_case_ledger%rowtype;
        cur text; nxt text; new_id bigint; el int; label text; subj text; sha text;
begin
  select * into a from public.linked_case_stage_attempts where id = p_attempt;   -- unlocked lookup (run_id never changes)
  if not found then return jsonb_build_object('recorded', false, 'reason', 'no_such_attempt'); end if;
  run := public.linked__lock_run(a.run_id);                                        -- lock steps 1 + 2
  select * into a from public.linked_case_stage_attempts where id = p_attempt for update;   -- lock step 3, re-read under the locks
  if p_event_id is null or p_event_id !~ '^[A-Za-z0-9_.:-]{1,80}$' then return jsonb_build_object('recorded', false, 'reason', 'event_id_required'); end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or pg_column_size(p_payload) > 8192 then return jsonb_build_object('recorded', false, 'reason', 'bad_payload'); end if;

  -- WRITE TARGET GUARD (checked before anything else, replays included): a write lands only in the OPEN stage of an ACTIVE run.
  -- A completed (historical) stage, any stage of an abandoned/completed run, and stale ids from before a retake are all rejected,
  -- whatever tab the client happened to be showing. This is the server half of "historical stages are read-only".
  -- A late retry of an event id that already exists is still rejected (nothing is written); 'already_recorded' tells the client so.
  if run.status <> 'active' then
    return jsonb_build_object('recorded', false, 'reason', 'run_not_active', 'run_status', run.status,
      'already_recorded', exists (select 1 from public.linked_case_ledger where run_id = a.run_id and event_id = p_event_id));
  end if;
  if a.status <> 'open' or exists (select 1 from public.linked_case_stage_attempts x where x.run_id = a.run_id and x.stage_index > a.stage_index) then
    return jsonb_build_object('recorded', false, 'reason', 'stage_not_open', 'stage', public.linked__stage_label(a.stage_index), 'stage_status', a.status,
      'already_recorded', exists (select 1 from public.linked_case_ledger where run_id = a.run_id and event_id = p_event_id));
  end if;

  -- Idempotency by EVENT ID (never by order name). Same id + same content = replay; same id + other content = conflict.
  select * into existing from public.linked_case_ledger where run_id = a.run_id and event_id = p_event_id;
  if found then
    sha := encode(sha256(convert_to(jsonb_build_array(a.stage_index, p_kind, p_event, coalesce(p_subject, existing.subject_key), p_parent, p_origin, p_payload)::text, 'UTF8')), 'hex');
    if existing.content_sha = sha then return jsonb_build_object('recorded', false, 'reason', 'already_recorded', 'idempotent', true, 'id', existing.id); end if;
    return jsonb_build_object('recorded', false, 'reason', 'event_id_conflict', 'id', existing.id);
  end if;

  if not ((p_kind = 'order' and p_event = 'ordered') or (p_kind = 'mar' and p_event in ('started', 'held', 'given', 'refused'))
          or (p_kind = 'result' and p_event in ('resulted', 'released')) or (p_kind = 'note' and p_event = 'signed')) then
    return jsonb_build_object('recorded', false, 'reason', 'bad_event');
  end if;
  if p_kind = 'result' and p_origin not in ('faculty', 'system') then return jsonb_build_object('recorded', false, 'reason', 'results_are_released_by_faculty'); end if;
  if p_kind = 'note' and p_origin not in ('learner', 'faculty') then return jsonb_build_object('recorded', false, 'reason', 'bad_origin'); end if;

  if p_kind in ('order', 'note') then
    if p_parent is not null then return jsonb_build_object('recorded', false, 'reason', 'unexpected_parent'); end if;
    label := p_payload ->> 'label';
    if label is null or length(btrim(label)) not between 1 and 200 then return jsonb_build_object('recorded', false, 'reason', 'label_required'); end if;
    if p_subject is null or length(p_subject) not between 1 and 120 then return jsonb_build_object('recorded', false, 'reason', 'subject_required'); end if;
    subj := p_subject;
    nxt := p_event;
  else
    -- MAR / result rows act on an existing ORDER of THIS run, from this stage or an earlier one.
    select * into parent from public.linked_case_ledger where run_id = a.run_id and event_id = p_parent and kind = 'order' and stage_index <= a.stage_index;
    if not found then return jsonb_build_object('recorded', false, 'reason', 'no_order'); end if;
    if p_subject is not null and p_subject <> parent.subject_key then return jsonb_build_object('recorded', false, 'reason', 'subject_mismatch'); end if;
    subj := parent.subject_key;
    cur := public.linked__thread_state(a.run_id, a.stage_index, p_parent);
    if p_event = 'released' and exists (select 1 from public.linked_case_ledger where run_id = a.run_id and parent_event_id = p_parent and event = 'released') then
      return jsonb_build_object('recorded', false, 'reason', 'already_released');
    end if;
    nxt := public.linked__next_state(cur, p_event);
    if nxt is null then return jsonb_build_object('recorded', false, 'reason', 'invalid_transition', 'state', cur); end if;
  end if;

  sha := encode(sha256(convert_to(jsonb_build_array(a.stage_index, p_kind, p_event, subj, p_parent, p_origin, p_payload)::text, 'UTF8')), 'hex');
  el := greatest(0, floor(extract(epoch from (now() - a.opened_at)))::int);
  insert into public.linked_case_ledger (run_id, attempt_id, stage_index, event_id, parent_event_id, subject_key, kind, event, origin, payload, elapsed_sec, source_ref, credit_eligible, content_sha)
    values (a.run_id, a.id, a.stage_index, p_event_id, p_parent, subj, p_kind, p_event, p_origin, p_payload, el, p_source_ref, p_origin = 'learner', sha) returning id into new_id;
  return jsonb_build_object('recorded', true, 'id', new_id, 'elapsed_sec', el, 'state', nxt);
end $$;

-- The learner's own actions: origin is always 'learner'; a learner can never record or release a result.
create or replace function public.linked_record(p_attempt uuid, p_event_id text, p_kind text, p_event text, p_subject text default null, p_parent_event_id text default null,
  p_payload jsonb default '{}'::jsonb, p_source_ref text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := (public.linked__actor() ->> 'uid')::uuid;
begin
  if uid is null or not exists (select 1 from public.linked_case_stage_attempts a join public.linked_case_runs r on r.id = a.run_id where a.id = p_attempt and r.learner_id = uid) then
    return jsonb_build_object('recorded', false, 'reason', 'not_your_attempt');
  end if;
  return public.linked__record(p_attempt, 'learner', p_event_id, p_kind, p_event, p_subject, p_parent_event_id, p_payload, p_source_ref);
end $$;

-- Team / faculty / system actions (team orders, returned + released results). Super admin or service role only; origin is explicit.
create or replace function public.linked_record_as(p_attempt uuid, p_origin text, p_event_id text, p_kind text, p_event text, p_subject text default null,
  p_parent_event_id text default null, p_payload jsonb default '{}'::jsonb, p_source_ref text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare act jsonb := public.linked__actor();
begin
  if not ((act ->> 'admin')::boolean or (act ->> 'service')::boolean) then return jsonb_build_object('recorded', false, 'reason', 'faculty_only'); end if;
  if p_origin not in ('team', 'faculty', 'system') then return jsonb_build_object('recorded', false, 'reason', 'bad_origin'); end if;
  return public.linked__record(p_attempt, p_origin, p_event_id, p_kind, p_event, p_subject, p_parent_event_id, p_payload, p_source_ref);
end $$;

-- ---------------------------------------------------------------- the one read: EMR view + (narrower) nurse context for a stage
-- EMR: orders (pending/started/held/...), MAR events, RELEASED results with values + release timing, signed notes.
-- Nurse: authored opening facts (variant handoff + patient state, frozen at open) kept SEPARATE from carried facts; carried facts
--        are prior orders + who placed them + MAR events + signed-note titles + updated vitals. NO result values, NO unreleased data.
-- Credit evidence: this stage's own learner-origin rows only. Carried rows and team/faculty rows never count.
create or replace function public.linked_stage_context(p_attempt uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare act jsonb := public.linked__actor(); uid uuid := (public.linked__actor() ->> 'uid')::uuid; a public.linked_case_stage_attempts%rowtype; run public.linked_case_runs%rowtype;
        chain public.linked_case_chains%rowtype; th jsonb; lbl text; orders jsonb; mar jsonb; results jsonb; notes jsonb; facts jsonb; credit jsonb; prior jsonb;
        narrative jsonb; team_orders jsonb; handoff jsonb;
begin
  select * into a from public.linked_case_stage_attempts where id = p_attempt;
  if not found then return null; end if;
  select * into run from public.linked_case_runs where id = a.run_id;
  if not (run.learner_id = uid or (act ->> 'admin')::boolean or (act ->> 'service')::boolean) then return null; end if;
  select * into chain from public.linked_case_chains where id = run.chain_id;
  lbl := public.linked__stage_label(a.stage_index);
  th := public.linked__threads(a.run_id, a.stage_index);   -- stages <= this one, this run only, released data only

  select coalesce(jsonb_agg(jsonb_build_object('event_id', v ->> 'event_id', 'subject_key', v ->> 'subject_key', 'label', v ->> 'label', 'state', v ->> 'state',
           'pending', v ->> 'state' = 'ordered', 'origin', v ->> 'origin', 'ordered_by', v ->> 'origin', 'from_stage', v ->> 'stage', 'at_elapsed_sec', (v ->> 'at_elapsed_sec')::int,
           'carried', (v ->> 'stage') <> lbl, 'doses_given', (v ->> 'doses')::int) order by (v ->> 'root_id')::bigint), '[]'::jsonb)
    into orders from jsonb_each(th) s(k, v) where v ->> 'kind' = 'order';
  select coalesce(jsonb_agg(jsonb_build_object('event_id', e ->> 'event_id', 'order_event_id', v ->> 'event_id', 'order_label', v ->> 'label', 'stage', e ->> 'stage',
           'event', e ->> 'event', 'origin', e ->> 'origin', 'at_elapsed_sec', (e ->> 'elapsed_sec')::int, 'carried', (e ->> 'stage') <> lbl, 'payload', e -> 'payload')
           order by e ->> 'stage', (e ->> 'elapsed_sec')::int, e ->> 'event_id'), '[]'::jsonb)
    into mar from jsonb_each(th) s(k, v), jsonb_array_elements(v -> 'events') e where v ->> 'kind' = 'order' and e ->> 'event' in ('started', 'held', 'given', 'refused');
  select coalesce(jsonb_agg(jsonb_build_object('event_id', e ->> 'event_id', 'order_event_id', v ->> 'event_id', 'order_label', v ->> 'label', 'released_by', e ->> 'origin',
           'released_in_stage', e ->> 'stage', 'released_at_elapsed_sec', (e ->> 'elapsed_sec')::int, 'carried', (e ->> 'stage') <> lbl, 'value', e -> 'payload')
           order by e ->> 'stage', e ->> 'event_id'), '[]'::jsonb)
    into results from jsonb_each(th) s(k, v), jsonb_array_elements(v -> 'events') e where v ->> 'kind' = 'order' and e ->> 'event' = 'released';
  select coalesce(jsonb_agg(jsonb_build_object('event_id', v ->> 'event_id', 'title', v ->> 'label', 'signed_by', v ->> 'origin', 'from_stage', v ->> 'stage',
           'at_elapsed_sec', (v ->> 'at_elapsed_sec')::int, 'carried', (v ->> 'stage') <> lbl, 'body', v -> 'payload' -> 'body') order by (v ->> 'root_id')::bigint), '[]'::jsonb)
    into notes from jsonb_each(th) s(k, v) where v ->> 'kind' = 'note';

  -- Nurse facts are built from the EMR structures but deliberately omit results (values stay chart-only). Wording: PLACEHOLDER.
  select coalesce(jsonb_agg(f order by ord, n), '[]'::jsonb) into facts from (
    select 1 as ord, row_number() over () as n, jsonb_build_object('type', 'order', 'event_id', o ->> 'event_id', 'actor', o ->> 'origin', 'stage', o ->> 'from_stage',
             'text', format('[PLACEHOLDER] Order "%s" placed by %s in Stage %s; status: %s; doses given: %s.', o ->> 'label', o ->> 'origin', o ->> 'from_stage',
                            case when o ->> 'state' = 'released' then 'resulted (see chart)' else o ->> 'state' end, o ->> 'doses_given')) as f
      from jsonb_array_elements(orders) o
    union all
    select 2, row_number() over (), jsonb_build_object('type', 'mar', 'event_id', m ->> 'event_id', 'actor', m ->> 'origin', 'stage', m ->> 'stage',
             'text', format('[PLACEHOLDER] MAR: "%s" %s in Stage %s by %s.', m ->> 'order_label', m ->> 'event', m ->> 'stage', m ->> 'origin')) from jsonb_array_elements(mar) m
    union all
    select 3, row_number() over (), jsonb_build_object('type', 'note', 'event_id', x ->> 'event_id', 'actor', x ->> 'signed_by', 'stage', x ->> 'from_stage',
             'text', format('[PLACEHOLDER] Signed note "%s" from Stage %s.', x ->> 'title', x ->> 'from_stage')) from jsonb_array_elements(notes) x
  ) q;

  -- TEAM NARRATIVE vs ACTUAL TEAM ORDERS are separate sections. The narrative is the authored handoff text frozen at open (variant
  -- opening_note + team_care). It is never an order, never feeds variant conditions and never earns credit. Actual team orders are
  -- ledger rows with origin team/faculty/system (actor = server-set origin, never a payload or ordered_by field).
  narrative := jsonb_build_object('kind', 'narrative', 'counts_as_order', false, 'credit_eligible', false, 'wording', 'PLACEHOLDER',
                 'variant_key', a.variant_key, 'opening_note', a.snapshot -> 'handoff' -> 'opening_note', 'team_care', coalesce(a.snapshot -> 'handoff' -> 'team_care', '[]'::jsonb));
  select coalesce(jsonb_agg(o order by n), '[]'::jsonb) into team_orders
    from jsonb_array_elements(orders) with ordinality x(o, n) where o ->> 'origin' in ('team', 'faculty', 'system');

  -- OPENING HANDOFF = the history stored at open (never regenerated here) + the faculty-selected patient-state variant, separately.
  handoff := case when a.stage_index = 1 then null else jsonb_build_object('wording', 'PLACEHOLDER', 'history', a.opening_history, 'history_sha', a.opening_history_sha,
               'text', a.opening_history ->> 'text', 'patient_state', coalesce(a.snapshot -> 'patient_state', '{}'::jsonb), 'variant_key', a.variant_key) end;
  select coalesce(jsonb_agg(jsonb_build_object('event_id', l.event_id, 'kind', l.kind, 'event', l.event, 'subject_key', l.subject_key) order by l.id), '[]'::jsonb)
    into credit from public.linked_case_ledger l where l.attempt_id = a.id and l.credit_eligible;
  select coalesce(jsonb_agg(jsonb_build_object('stage', public.linked__stage_label(p.stage_index), 'frozen_sha', p.frozen_sha) order by p.stage_index), '[]'::jsonb)
    into prior from public.linked_case_stage_attempts p where p.run_id = a.run_id and p.stage_index < a.stage_index;

  return jsonb_build_object(
    'chain_key', chain.chain_key, 'run_id', run.id, 'run_no', run.run_no, 'patient_id', run.patient_id, 'learner_id', run.learner_id, 'school_id', run.school_id,
    'stage', jsonb_build_object('index', a.stage_index, 'label', lbl, 'room_id', a.room_id, 'assignment_id', a.assignment_id, 'status', a.status, 'frozen_sha', a.frozen_sha),
    'prior_stages', prior,
    'variant', jsonb_build_object('key', a.variant_key),
    'opening_handoff', handoff,
    'emr', jsonb_build_object('orders', orders, 'team_orders', team_orders, 'team_narrative', narrative, 'mar', mar, 'results', results, 'notes', notes),
    'nurse_context', jsonb_build_object(
       'wording', 'PLACEHOLDER',
       'opening_handoff', handoff,
       'opening_facts', jsonb_build_object('handoff', coalesce(a.snapshot -> 'handoff', '{}'::jsonb), 'patient_state', coalesce(a.snapshot -> 'patient_state', '{}'::jsonb)),
       'team_narrative', narrative,
       'team_orders', (select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(facts) f where f ->> 'type' = 'order' and f ->> 'actor' in ('team', 'faculty', 'system')),
       'vitals', a.snapshot -> 'patient_state' -> 'vitals',
       'carried_facts', facts,
       'excludes', jsonb_build_array('result_values', 'unreleased_results', 'later_stages')),
    'credit_evidence', credit);
end $$;

-- Scoring evidence for a whole run: learner-origin rows only (team / faculty / system rows and carried copies never count).
create or replace function public.linked_learner_credit_evidence(p_run uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare act jsonb := public.linked__actor();
begin
  if not ((act ->> 'admin')::boolean or (act ->> 'service')::boolean or exists (select 1 from public.linked_case_runs where id = p_run and learner_id = (act ->> 'uid')::uuid)) then return null; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('stage', public.linked__stage_label(l.stage_index), 'event_id', l.event_id, 'kind', l.kind, 'event', l.event, 'subject_key', l.subject_key) order by l.id), '[]'::jsonb)
            from public.linked_case_ledger l where l.run_id = p_run and l.credit_eligible);
end $$;

-- ---------------------------------------------------------------- grants
revoke all on function public.linked__record(uuid, text, text, text, text, text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.linked__open_stage(uuid, smallint) from public, anon, authenticated;
revoke all on function public.linked__lock_run(uuid) from public, anon, authenticated;
revoke all on function public.linked_validate_chain(uuid) from public, anon;
grant execute on function public.linked_validate_chain(uuid) to authenticated, service_role;
revoke all on function public.linked_start_run(uuid), public.linked_open_stage(uuid, int), public.linked_complete_stage(uuid), public.linked_abandon_run(uuid),
  public.linked_record(uuid, text, text, text, text, text, jsonb, text), public.linked_stage_context(uuid), public.linked_learner_credit_evidence(uuid) from public, anon;
grant execute on function public.linked_start_run(uuid), public.linked_open_stage(uuid, int), public.linked_complete_stage(uuid), public.linked_abandon_run(uuid),
  public.linked_record(uuid, text, text, text, text, text, jsonb, text), public.linked_stage_context(uuid), public.linked_learner_credit_evidence(uuid) to authenticated, service_role;
revoke all on function public.linked_set_history_template(uuid, text, text, text, text) from public, anon;
grant execute on function public.linked_set_history_template(uuid, text, text, text, text) to authenticated, service_role;   -- super admin only (checked inside)
revoke all on function public.linked_record_as(uuid, text, text, text, text, text, text, jsonb, text) from public, anon;
grant execute on function public.linked_record_as(uuid, text, text, text, text, text, text, jsonb, text) to authenticated, service_role;   -- authenticated reaches it only as a super admin (checked inside)
