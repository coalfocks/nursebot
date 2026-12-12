-- Editable feedback prompts (Super Admin Feedback Prompts tab).
--
-- Four prompt texts that generate-feedback sends to the model become append-only
-- revisions: shared_evaluation (system instructions for both scoring sections),
-- communication and medical_decision_making (section instructions), and
-- written_feedback (learner commentary). The newest revision of a key is the active
-- one. generate-feedback reads the active revisions at run time (service role only),
-- falls back to the code text when a key has no revision, and stamps the revision ids
-- and hashes on every new run, so saved reviews and scores keep their original content.
-- The JSON/evidence output contract stays in code; save refuses text that no longer
-- names a section's required output fields.
--
-- Access: the table has no client grants and RLS with no policies. Clients use only the
-- RPCs below, which require auth.uid() to be a super_admin profile. get_active_feedback_prompts
-- is service_role only. Rollback: supabase/rollbacks/20261211170000_feedback_prompt_revisions.rollback.sql

create table if not exists public.feedback_prompt_revisions (
  id uuid primary key default gen_random_uuid(),
  prompt_key text not null check (prompt_key in ('shared_evaluation', 'communication', 'medical_decision_making', 'written_feedback')),
  revision integer not null check (revision >= 1),
  body text not null check (length(btrim(body)) > 0 and length(body) <= 60000),
  content_hash text not null,
  note text check (note is null or length(note) <= 500),
  request_id uuid unique,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (prompt_key, revision)
);
alter table public.feedback_prompt_revisions enable row level security;
revoke all on public.feedback_prompt_revisions from public, anon, authenticated;
grant select on public.feedback_prompt_revisions to service_role;

create or replace function public.feedback_prompt_revisions_append_only()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'FEEDBACK_PROMPT_REVISIONS_APPEND_ONLY';
end;
$$;
revoke all on function public.feedback_prompt_revisions_append_only() from public, anon, authenticated;
drop trigger if exists feedback_prompt_revisions_no_change on public.feedback_prompt_revisions;
create trigger feedback_prompt_revisions_no_change
before update or delete on public.feedback_prompt_revisions
for each row execute function public.feedback_prompt_revisions_append_only();
drop trigger if exists feedback_prompt_revisions_no_truncate on public.feedback_prompt_revisions;
create trigger feedback_prompt_revisions_no_truncate
before truncate on public.feedback_prompt_revisions
for each statement execute function public.feedback_prompt_revisions_append_only();

-- Required output-field names per key. Keep in sync with supabase/functions/_shared/feedback-prompt-rules.ts (a test compares them).
create or replace function public.feedback_prompt_required_tokens(p_key text)
returns text[] language sql immutable set search_path = '' as $$
  select case p_key
    when 'shared_evaluation' then array[]::text[]
    when 'communication' then array['communication_breakdown', 'focused_information_gathering', 'closed_loop_team_communication', 'efficiency_deduction']
    when 'medical_decision_making' then array['clinical_reasoning_breakdown', 'orders_monitoring_quality', 'clinical_reasoning_documentation', 'safety_deduction', 'safety_result']
    when 'written_feedback' then array['strengths', 'improvements', 'evidence_event_ids', 'insufficient_evidence']
    else null
  end
$$;

create or replace function public.feedback_prompts_require_super_admin()
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text;
begin
  if actor is null then raise exception 'FEEDBACK_PROMPTS_AUTH_REQUIRED'; end if;
  select role into actor_role from public.profiles where id = actor;
  if actor_role is distinct from 'super_admin' then raise exception 'FEEDBACK_PROMPTS_SUPER_ADMIN_REQUIRED'; end if;
  return actor;
end;
$$;
revoke all on function public.feedback_prompts_require_super_admin() from public, anon, authenticated;

create or replace function public.get_feedback_prompts()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform public.feedback_prompts_require_super_admin();
  select coalesce(jsonb_agg(item order by ord), '[]'::jsonb) into result
  from (
    select k.ord, jsonb_build_object(
      'key', k.key, 'revision', r.revision, 'body', r.body, 'content_hash', r.content_hash, 'note', r.note,
      'created_at', r.created_at, 'created_by', r.created_by,
      'created_by_name', (select p.full_name from public.profiles p where p.id = r.created_by)
    ) as item
    from (values (1, 'shared_evaluation'), (2, 'communication'), (3, 'medical_decision_making'), (4, 'written_feedback')) k(ord, key)
    left join lateral (
      select * from public.feedback_prompt_revisions x where x.prompt_key = k.key order by x.revision desc limit 1
    ) r on true
  ) s;
  return result;
end;
$$;

create or replace function public.list_feedback_prompt_revisions(p_key text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.feedback_prompts_require_super_admin();
  if public.feedback_prompt_required_tokens(p_key) is null then raise exception 'FEEDBACK_PROMPT_UNKNOWN_KEY'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'revision', r.revision, 'content_hash', r.content_hash, 'note', r.note, 'length', length(r.body),
      'created_at', r.created_at, 'created_by', r.created_by,
      'created_by_name', (select p.full_name from public.profiles p where p.id = r.created_by)
    ) order by r.revision desc)
    from (select * from public.feedback_prompt_revisions x where x.prompt_key = p_key order by x.revision desc limit 50) r
  ), '[]'::jsonb);
end;
$$;

create or replace function public.get_feedback_prompt_revision(p_key text, p_revision integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r public.feedback_prompt_revisions%rowtype;
begin
  perform public.feedback_prompts_require_super_admin();
  if public.feedback_prompt_required_tokens(p_key) is null then raise exception 'FEEDBACK_PROMPT_UNKNOWN_KEY'; end if;
  select * into r from public.feedback_prompt_revisions where prompt_key = p_key and revision = p_revision;
  if not found then raise exception 'FEEDBACK_PROMPT_REVISION_NOT_FOUND'; end if;
  return jsonb_build_object('key', r.prompt_key, 'revision', r.revision, 'body', r.body, 'content_hash', r.content_hash, 'note', r.note, 'created_at', r.created_at);
end;
$$;

create or replace function public.save_feedback_prompt(
  p_request_id uuid, p_key text, p_expected_revision integer, p_body text, p_note text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid;
  current_rev integer;
  current_body text;
  prior public.feedback_prompt_revisions%rowtype;
  token text;
  new_rev integer;
  new_hash text;
  new_id uuid;
begin
  actor := public.feedback_prompts_require_super_admin();
  if p_request_id is null or p_expected_revision is null or p_expected_revision < 0 then raise exception 'FEEDBACK_PROMPT_INVALID_REQUEST'; end if;
  if public.feedback_prompt_required_tokens(p_key) is null then raise exception 'FEEDBACK_PROMPT_UNKNOWN_KEY'; end if;
  if p_body is null or length(btrim(p_body)) = 0 then raise exception 'FEEDBACK_PROMPT_EMPTY'; end if;
  if length(p_body) > 60000 then raise exception 'FEEDBACK_PROMPT_TOO_LONG'; end if;
  if p_note is not null and length(p_note) > 500 then raise exception 'FEEDBACK_PROMPT_NOTE_TOO_LONG'; end if;
  foreach token in array public.feedback_prompt_required_tokens(p_key) loop
    if position(token in p_body) = 0 then raise exception 'FEEDBACK_PROMPT_MISSING_REQUIRED_FIELD: %', token; end if;
  end loop;
  new_hash := encode(sha256(convert_to(p_body, 'UTF8')), 'hex');

  perform pg_advisory_xact_lock(hashtext('feedback-prompt:' || p_key));
  select * into prior from public.feedback_prompt_revisions where request_id = p_request_id;
  if found then
    if prior.prompt_key is distinct from p_key or prior.content_hash is distinct from new_hash then raise exception 'FEEDBACK_PROMPT_RETRY_PAYLOAD_MISMATCH'; end if;
    return jsonb_build_object('key', prior.prompt_key, 'revision', prior.revision, 'content_hash', prior.content_hash, 'reused', true);
  end if;
  select revision, body into current_rev, current_body
    from public.feedback_prompt_revisions where prompt_key = p_key order by revision desc limit 1;
  current_rev := coalesce(current_rev, 0);
  if current_rev <> p_expected_revision then raise exception 'FEEDBACK_PROMPT_REVISION_CONFLICT'; end if;
  if current_body is not null and current_body = p_body then raise exception 'FEEDBACK_PROMPT_UNCHANGED'; end if;
  new_rev := current_rev + 1;
  insert into public.feedback_prompt_revisions(prompt_key, revision, body, content_hash, note, request_id, created_by)
    values (p_key, new_rev, p_body, new_hash, nullif(btrim(p_note), ''), p_request_id, actor) returning id into new_id;
  return jsonb_build_object('key', p_key, 'revision', new_rev, 'content_hash', new_hash, 'reused', false);
end;
$$;

create or replace function public.get_active_feedback_prompts()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'FEEDBACK_PROMPTS_SERVICE_ROLE_REQUIRED'; end if;
  return coalesce((
    select jsonb_object_agg(r.prompt_key, jsonb_build_object('revision', r.revision, 'body', r.body, 'content_hash', r.content_hash))
    from (select distinct on (prompt_key) * from public.feedback_prompt_revisions order by prompt_key, revision desc) r
  ), '{}'::jsonb);
end;
$$;

revoke all on function public.get_feedback_prompts() from public, anon, authenticated;
revoke all on function public.list_feedback_prompt_revisions(text) from public, anon, authenticated;
revoke all on function public.get_feedback_prompt_revision(text, integer) from public, anon, authenticated;
revoke all on function public.save_feedback_prompt(uuid, text, integer, text, text) from public, anon, authenticated;
revoke all on function public.get_active_feedback_prompts() from public, anon, authenticated;
revoke all on function public.feedback_prompt_required_tokens(text) from public, anon, authenticated;
grant execute on function public.get_feedback_prompts() to authenticated;
grant execute on function public.list_feedback_prompt_revisions(text) to authenticated;
grant execute on function public.get_feedback_prompt_revision(text, integer) to authenticated;
grant execute on function public.save_feedback_prompt(uuid, text, integer, text, text) to authenticated;
grant execute on function public.get_active_feedback_prompts() to service_role;
