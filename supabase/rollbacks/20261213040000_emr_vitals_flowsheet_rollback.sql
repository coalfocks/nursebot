-- Rollback of 20261213040000_emr_vitals_flowsheet. Drops the flowsheet functions and columns.
-- DATA: flowsheet corrections/added observations are rows in vital_signs; they are deleted first (originals were never
-- modified, so the pre-flowsheet chart is restored exactly). Export them first if they must be kept:
--   select * from public.vital_signs where flowsheet_exact_room or corrects_vital_id is not null;
-- the restrictive policy references the columns and is_super_admin(); drop it first (existing policies are untouched)
drop policy if exists emr_vitals_flowsheet_rows_super_admin_only on public.vital_signs;
-- restore get_assignment_event_manifest's vital content expression exactly (reverse of the migration's replacement)
do $$
declare
  d text;
  old_expr constant text := $e$to_jsonb(v) - 'id' - 'assignment_id' - 'patient_id' - 'room_id' - 'school_id' - 'created_at' - 'updated_at' - 'deleted_at',$e$;
  new_expr constant text := $e$to_jsonb(v) - 'id' - 'assignment_id' - 'patient_id' - 'room_id' - 'school_id' - 'created_at' - 'updated_at' - 'deleted_at' - 'corrects_vital_id' - 'effective_from' - 'edited_by' - 'version' - 'flowsheet_exact_room' - 'client_request_id' - (case when v.oxygen_device is null then 'oxygen_device' else '' end) - (case when v.oxygen_flow_lpm is null then 'oxygen_flow_lpm' else '' end),$e$;
begin
  if to_regprocedure('public.get_assignment_event_manifest(uuid)') is null then return; end if;
  d := pg_get_functiondef('public.get_assignment_event_manifest(uuid)'::regprocedure);
  if position(new_expr in d) > 0 then
    execute replace(d, new_expr, old_expr);
  end if;
end $$;
drop function if exists public.emr_vitals_flowsheet_attempt_rows(uuid, uuid, bigint);
drop function if exists public.emr_vitals_flowsheet_by_request(uuid);
drop function if exists public.emr_vitals_flowsheet_add(bigint, uuid, timestamptz, jsonb, uuid);
drop function if exists public.emr_vitals_flowsheet_add(bigint, uuid, timestamptz, jsonb);  -- pre-idempotency signature
drop function if exists public.emr_vitals_flowsheet_correct(uuid, uuid, bigint, integer, jsonb, uuid);
drop function if exists public.emr_vitals_flowsheet_correct(uuid, uuid, bigint, integer, jsonb);  -- pre-idempotency signature
drop function if exists public.emr_vitals_flowsheet_replay(uuid, uuid, bigint, uuid, timestamptz, jsonb);
drop function if exists public.emr_vitals_flowsheet_correct(uuid, bigint, integer, jsonb);  -- pre-isolation signature
drop function if exists public.emr_vitals_flowsheet_row_in_chart(public.vital_signs, uuid, bigint);
drop function if exists public.emr_vitals_flowsheet_room_lineage(bigint);
drop function if exists public.emr_vitals_flowsheet_patient_in_room(uuid, bigint);
drop function if exists public.emr_vitals_flowsheet_apply_values(public.vital_signs, jsonb);
drop function if exists public.emr_vitals_flowsheet_is_super_admin();
-- delete correction chains head-first (FK on corrects_vital_id is restrict)
do $$
begin
  -- idempotent: nothing to delete once the columns are gone (re-run after a completed rollback)
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'vital_signs' and column_name = 'flowsheet_exact_room') then
    return;
  end if;
  loop
    delete from public.vital_signs v
     where (v.flowsheet_exact_room or v.corrects_vital_id is not null)
       and not exists (select 1 from public.vital_signs c where c.corrects_vital_id = v.id);
    exit when not found;
  end loop;
end $$;
drop index if exists public.vital_signs_correction_head_uidx;
drop index if exists public.vital_signs_client_request_uidx;
alter table public.vital_signs drop constraint if exists vital_signs_pain_range;
alter table public.vital_signs drop constraint if exists vital_signs_oxygen_flow_nonneg;
alter table public.vital_signs
  drop column if exists client_request_id,
  drop column if exists flowsheet_exact_room,
  drop column if exists version,
  drop column if exists edited_by,
  drop column if exists effective_from,
  drop column if exists corrects_vital_id,
  drop column if exists oxygen_flow_lpm,
  drop column if exists oxygen_device;
