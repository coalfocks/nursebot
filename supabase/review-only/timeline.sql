-- Preserve the app's existing school checks. The previous body is no longer directly callable.
begin;
alter function public.get_assignment_event_manifest(uuid) rename to manifest_before_study;
alter function public.manifest_before_study(uuid) set schema private_study;
revoke all on function private_study.manifest_before_study(uuid) from public,anon,authenticated,service_role;
create function public.get_assignment_event_manifest(p_assignment_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not public.case_use_allowed(p_assignment_id,false) then
   raise exception 'No case review available' using errcode='42501';
 end if;
 return private_study.manifest_before_study(p_assignment_id);
end $$;
revoke all on function public.get_assignment_event_manifest(uuid) from public,anon;
grant execute on function public.get_assignment_event_manifest(uuid) to authenticated,service_role;
commit;
