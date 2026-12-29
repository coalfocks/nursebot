-- Narrow, atomic save: never writes chart content, prompts, goals or case mapping.
create or replace function public.save_room_grading_settings(
  p_room_id bigint, p_difficulty text, p_multiplier numeric, p_note_elements jsonb,
  p_expected_updated_at timestamptz
) returns public.rooms
language plpgsql security invoker set search_path = public
as $$
declare r public.rooms; ctx jsonb; evaluation jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'super_admin'
  ) then raise exception 'Super Admin required' using errcode = '42501'; end if;
  if p_difficulty is not null and p_difficulty not in ('beginner','intermediate','advanced') then
    raise exception 'Invalid difficulty'; end if;
  if p_multiplier is null or p_multiplier < 0.75 or p_multiplier > 1.5 then
    raise exception 'Multiplier must be between 0.75 and 1.5'; end if;
  if p_note_elements is null or jsonb_typeof(p_note_elements) <> 'array' then
    raise exception 'Note criteria must be a string array'; end if;
  if exists (select 1 from jsonb_array_elements(p_note_elements) e where jsonb_typeof(e) <> 'string') then
    raise exception 'Note criteria must be a string array'; end if;
  select * into r from public.rooms where id = p_room_id for update;
  if not found then raise exception 'Room not found'; end if;
  if r.updated_at is distinct from p_expected_updated_at then
    raise exception 'Save conflict: reload the room before retrying'; end if;
  begin ctx := nullif(r.emr_context, '')::jsonb;
  exception when invalid_text_representation then ctx := jsonb_build_object('context', r.emr_context); end;
  if ctx is null then ctx := '{}'::jsonb; end if;
  if jsonb_typeof(ctx) <> 'object' then raise exception 'EMR context is not an object; no fields changed'; end if;
  evaluation := coalesce(ctx->'evaluation', '{}'::jsonb);
  if jsonb_typeof(evaluation) <> 'object' then raise exception 'Evaluation is not an object; no fields changed'; end if;
  ctx := jsonb_set(ctx, '{evaluation}', evaluation || jsonb_build_object(
    'leniencyMultiplier', round(p_multiplier, 2), 'noteElements', p_note_elements));
  update public.rooms set difficulty_level = p_difficulty, emr_context = ctx::text,
    updated_at = clock_timestamp() where id = p_room_id returning * into r;
  return r;
end;
$$;
revoke all on function public.save_room_grading_settings(bigint,text,numeric,jsonb,timestamptz) from public, anon;
grant execute on function public.save_room_grading_settings(bigint,text,numeric,jsonb,timestamptz) to authenticated;
