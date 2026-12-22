-- Review only. Run after the core protections on a host that already uses pg_cron.
-- Register only as a private maintenance owner. This does not enable extensions.
begin;
do $$
begin
  if not exists(select from pg_extension where extname='pg_cron') or
     to_regprocedure('private_study.retry_cleanup()') is null then
    raise exception 'Missing maintenance prerequisites';
  end if;
  if current_user in ('authenticated','anon','service_role') or auth.uid() is not null then
    raise exception 'Requires maintenance context';
  end if;
  if exists (select from cron.job where jobname='study-retry-private-cleanup') then
    raise exception 'Maintenance job already registered';
  end if;
end $$;
select cron.schedule('study-retry-private-cleanup','*/5 * * * *','select private_study.retry_cleanup()');
commit;
