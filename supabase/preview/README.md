# Isolated EMR Monitoring preview backend

Throwaway stack for hosting a **preview** of the real learner EMR with server-held Monitoring. Synthetic data only. Never point it at, or copy data from, a shared or production database. Nothing here is applied to any shared database.

Pieces (all on one host, none shared):

| Piece | What | Notes |
| --- | --- | --- |
| Postgres 15 (`p85-db`) | disposable DB | base schema generated from `src/lib/database.types.ts` (`gen-base-schema.mjs`), plus the real migration `20261212140000_emr_monitoring_server_state.sql` |
| PostgREST (`p85-rest`) | the app's `/rest/v1` | row-level security as in the preview schema; the monitoring tables/functions are not reachable through it |
| `monitoring-gateway.mjs` | `/auth/v1` (synthetic password login), `/rest/v1` passthrough, `/monitoring/v1` (the monitoring API) | bundles `src/features/emr/monitoring/server/handlers.ts`; calls service-role-only DB functions with the verified user id |
| seed | `seed-emr-monitoring-preview.mjs` | 2 schools, 5 synthetic users, 3 rooms, 6 assignments |

The server logic that decides what a learner may receive lives in `src/features/emr/monitoring/server/handlers.ts` (framework-free, unit-tested). In production the same module belongs in an edge function behind the same database functions.

## Build the frontend against it
```
VITE_SUPABASE_URL=<gateway base> VITE_SUPABASE_ANON_KEY=<anon key> VITE_EMR_MONITORING_API_URL=<gateway base>/monitoring/v1 npx vite build --outDir dist-emr-preview
```
Without `VITE_EMR_MONITORING_API_URL` the Monitoring tab never appears (feature off).

## Checks
- `supabase/tests/run-emr-monitoring-server-state.sh` (SQL: access matrix, freezing, clock, privileges, rollback) on a scratch Postgres.
- `node supabase/preview/api-checks.mjs` (API end to end; needs `ACCOUNTS`, `SEED_IDS`, `BASE`). It changes room configs and starts attempt clocks, so reset afterwards.

## Lifecycle timing fixtures
`seed-lifecycle-fixtures.mjs` adds five synthetic assignments (scheduled hours early; completed with no trace; case started 300s ago and completed at 75s with a running attempt; active, started 300s before seeding; sandbox with a future window) and is re-runnable. Their times are relative to when it runs, so re-run it to re-time them (and clear attempts) before a retest.

## Reset test state (keeps users, rooms, assignments)
```
delete from public.emr_monitoring_attempts;   -- every learner's attempt and clock start over
-- and re-seed room configs from the fixtures if an authoring test changed them
```

## Tear down
```
tailscale funnel --https=443 --set-path=/p85 off
docker rm -f p85-rest p85-db && docker network rm p85net
kill $(cat ~/p85-backend/gateway.pid) && rm -rf ~/p85-backend
```
