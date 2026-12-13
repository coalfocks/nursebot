-- p85mon PREVIEW ONLY. The repo fixture redefines auth.uid()/auth.role() for its psql harness; restore the preview's
-- PostgREST-compatible versions (same as init.sql) so the gateway's JWT claims resolve.
\set ON_ERROR_STOP on
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(current_setting('request.jwt.claim.sub', true), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')), '')::uuid
$$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))
$$;
notify pgrst, 'reload schema';
