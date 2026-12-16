-- Create a school and its superadmin audit entry in ONE transaction.
--
-- Incident 2026-12-14: the deployed admin-user-management function inserted the
-- school and the admin_user_audit row in two separate PostgREST requests. The
-- audit insert was rejected (admin_user_audit_action_check did not allow
-- 'create_school' because 20261113150551 was never applied), leaving a school
-- with no audit entry. This function makes both writes succeed or fail together.
--
-- NOT APPLIED to any shared environment. Release requires explicit approval.

-- Idempotently make sure the audit trail accepts school creation (same constraint
-- as 20261113150551_admin_school_creation.sql, repeated so this file is
-- self-sufficient if applied on its own).
alter table public.admin_user_audit
  drop constraint if exists admin_user_audit_action_check;

alter table public.admin_user_audit
  add constraint admin_user_audit_action_check
  check (action in ('invite', 'scope_update', 'disable', 'enable', 'create_school'));

create or replace function public.admin_create_school_with_audit(
  p_actor_id uuid,
  p_name text,
  p_slug text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_school public.schools%rowtype;
begin
  if p_actor_id is null or p_name is null or p_slug is null
     or length(btrim(p_name)) = 0 or length(btrim(p_slug)) = 0 then
    raise exception 'actor, name, and slug are required' using errcode = '22023';
  end if;

  -- Serialize concurrent school creation so the name check below is race-free
  -- (schools only has a UNIQUE constraint on slug, not on name).
  perform pg_advisory_xact_lock(hashtext('public.admin_create_school_with_audit'));

  if exists (
    select 1 from public.schools s
    where s.slug = p_slug or lower(btrim(s.name)) = lower(btrim(p_name))
  ) then
    raise exception 'A school with this name or URL slug already exists'
      using errcode = '23505', hint = 'DUPLICATE_SCHOOL';
  end if;

  insert into public.schools (name, slug)
  values (p_name, p_slug)
  returning * into v_school;

  -- Any failure here (constraint, FK, permission) aborts the whole statement and
  -- rolls back the school insert above.
  insert into public.admin_user_audit (
    actor_user_id, target_user_id, email, action, school_id, role, before_state, after_state
  ) values (
    p_actor_id, null, v_school.name, 'create_school', v_school.id, null, null,
    jsonb_build_object('id', v_school.id, 'name', v_school.name, 'slug', v_school.slug)
  );

  return jsonb_build_object('id', v_school.id, 'name', v_school.name, 'slug', v_school.slug);
end;
$$;

comment on function public.admin_create_school_with_audit(uuid, text, text) is
  'Superadmin school creation: inserts the school and its admin_user_audit row atomically. Called only by the admin-user-management edge function (service role). Never sends invitations.';

revoke all on function public.admin_create_school_with_audit(uuid, text, text) from public;
revoke all on function public.admin_create_school_with_audit(uuid, text, text) from anon, authenticated;
grant execute on function public.admin_create_school_with_audit(uuid, text, text) to service_role;
