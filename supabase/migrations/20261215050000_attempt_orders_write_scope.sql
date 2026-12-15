-- ============================================================================================================
-- NOT APPLIED to any shared database. DRAFT, PENDING POLICY REVIEW (PR 95). Do not apply to the shared/production
-- project until it has had a separate live review AND Cole's express approval (this is a policy change). Production
-- policy state has NOT been verified. Verified only on a throwaway local Postgres and the isolated p95emr preview DB.
-- Apply AFTER 20261214230000, 20261215020000 (and the rest of the PR 93 series).
-- Tests: supabase/tests/run-attempt-orders-write-scope.sh (pre/post/rollback/reapply, 600-case role matrix per phase).
--
-- Learner ATTEMPT order data (rows with assignment_id set) is writable only by the learner who owns the attempt,
-- and only while that attempt is active. Everyone else is read-only on it, including school admins of the owning
-- school, school admins of other schools, educators, and anyone on completed attempts.
--
-- Before: attempt rows on medical_orders / lab_results / imaging_studies were protected only by the
-- "allow authenticated write" RLS policies (any signed-in user), plus guard_completed_assignment_emr_write
-- (20261019100000), which lets school_admin / super_admin write completed attempts and lets anyone write active
-- ones. Case-level rows (assignment_id IS NULL) are already Super Admin only (20261215020000, item 16).
--
-- Rule (BEFORE INSERT/UPDATE/DELETE row trigger zz_guard_attempt_orders; old AND new row both checked):
--   allowed = public.rooms_write_actor_allowed()   (service_role JWT, sessions with no end-user JWT such as
--                                                   migrations/cron/maintenance, profiles.role = 'super_admin')
--          or public.attempt_orders_write_allowed(assignment_id):
--               assignment.student_id = auth.uid()
--               and profiles.role in ('student', 'test_user')
--               and assignment.status in ('assigned', 'in_progress', 'bedside')   (= WRITABLE_ATTEMPT_STATUSES in
--                                                   src/features/emr/lib/orderAccess.ts; test-user sandbox attempts
--                                                   follow the same rule)
--   Rows with no assignment on a side are left to the item 16 guard (case content, Super Admin only).
--   Exemption (same as item 16): the FK "assignment_id ... on delete set null" UPDATE that runs when an assignment
--   is deleted (school admin removing an own-student assignment, test room reset): allowed when the old assignment
--   no longer exists and nothing else on the row changed (updated_at/record_version excepted).
-- Identity comes from the JWT claims (auth.uid()/auth.role()), not current_user, so SECURITY DEFINER callers and FK
-- actions are covered the same way as direct REST writes.
--
-- Guarded: medical_orders, lab_results, imaging_studies (attempt rows), imaging_study_versions (versions of an
-- attempt study). NOT guarded here (separate review): clinical_notes, vital_signs (not order data),
-- mar_administration_events / mar_history_revisions attempt rows (written as the assigning school admin by
-- create_assignment_with_mar_materialization; guarding them would break case assignment), chat/consultant tables.
--
-- Additive only: no policy, grant, existing trigger or function is dropped or rewritten; no row is changed.
-- Idempotent (create or replace / drop trigger if exists).
-- Rollback: supabase/rollbacks/20261215050000_attempt_orders_write_scope.rollback.sql
-- ============================================================================================================

do $$
begin
  if to_regprocedure('public.rooms_write_actor_allowed()') is null then
    raise exception 'apply 20261214230000_rooms_super_admin_only_writes.sql first';
  end if;
  if to_regprocedure('public.guard_teaching_content_super_admin_only()') is null then
    raise exception 'apply 20261215020000_teaching_content_super_admin_only_writes.sql first';
  end if;
end $$;

-- True when the signed-in end user is the learner (student / test_user) who owns this attempt and it is active.
create or replace function public.attempt_orders_write_allowed(p_assignment uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.student_room_assignments a
    join public.profiles p on p.id = a.student_id
    where a.id = p_assignment
      and a.student_id = auth.uid()
      and p.role in ('student', 'test_user')
      and a.status in ('assigned', 'in_progress', 'bedside')
  );
$$;

revoke all on function public.attempt_orders_write_allowed(uuid) from public, anon, authenticated;

comment on function public.attempt_orders_write_allowed(uuid) is
  'PR 95: the caller (JWT) is the student/test_user owning this attempt and the attempt is active (assigned, in_progress, bedside).';

-- tg_argv[0]: 'attempt' (row has assignment_id) | 'imaging_version' (attempt = parent imaging study's assignment).
create or replace function public.guard_attempt_orders_write_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  mode text := coalesce(tg_argv[0], 'attempt');
  old_attempt text;
  new_attempt text;
begin
  if public.rooms_write_actor_allowed() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if mode = 'attempt' then
    if tg_op <> 'INSERT' then old_attempt := to_jsonb(old) ->> 'assignment_id'; end if;
    if tg_op <> 'DELETE' then new_attempt := to_jsonb(new) ->> 'assignment_id'; end if;
    -- FK "on delete set null" after the assignment was deleted (authorized on student_room_assignments itself).
    if tg_op = 'UPDATE'
       and old_attempt is not null
       and new_attempt is null
       and not exists (select 1 from public.student_room_assignments a where a.id::text = old_attempt)
       and (to_jsonb(new) - array['assignment_id', 'updated_at', 'record_version'])
         = (to_jsonb(old) - array['assignment_id', 'updated_at', 'record_version']) then
      return new;
    end if;
  elsif mode = 'imaging_version' then
    -- A missing parent (cascade from an already-checked imaging_studies delete) is not an attempt write here.
    if tg_op <> 'INSERT' then
      select s.assignment_id::text into old_attempt from public.imaging_studies s where s.id = old.study_id;
    end if;
    if tg_op <> 'DELETE' then
      select s.assignment_id::text into new_attempt from public.imaging_studies s where s.id = new.study_id;
    end if;
  else
    raise exception 'guard_attempt_orders_write_scope: unknown mode %', mode;
  end if;

  if (old_attempt is null or public.attempt_orders_write_allowed(old_attempt::uuid))
     and (new_attempt is null or public.attempt_orders_write_allowed(new_attempt::uuid)) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  raise exception using
    errcode = '42501',
    message = format('ATTEMPT_ORDERS_READ_ONLY: only the learner can change orders on their own active attempt (%s).', tg_table_name),
    hint = 'Reviewing, grading and assigning are not affected. Completed attempts are read-only.';
end;
$$;

revoke all on function public.guard_attempt_orders_write_scope() from public, anon, authenticated;

comment on function public.guard_attempt_orders_write_scope() is
  'PR 95: learner attempt order rows are writable only by the owning learner on an active attempt, Super Admin, the service role or sessions without an end-user JWT.';

drop trigger if exists zz_guard_attempt_orders on public.medical_orders;
create trigger zz_guard_attempt_orders
  before insert or update or delete on public.medical_orders
  for each row execute function public.guard_attempt_orders_write_scope('attempt');

drop trigger if exists zz_guard_attempt_orders on public.lab_results;
create trigger zz_guard_attempt_orders
  before insert or update or delete on public.lab_results
  for each row execute function public.guard_attempt_orders_write_scope('attempt');

drop trigger if exists zz_guard_attempt_orders on public.imaging_studies;
create trigger zz_guard_attempt_orders
  before insert or update or delete on public.imaging_studies
  for each row execute function public.guard_attempt_orders_write_scope('attempt');

drop trigger if exists zz_guard_attempt_orders on public.imaging_study_versions;
create trigger zz_guard_attempt_orders
  before insert or update or delete on public.imaging_study_versions
  for each row execute function public.guard_attempt_orders_write_scope('imaging_version');
