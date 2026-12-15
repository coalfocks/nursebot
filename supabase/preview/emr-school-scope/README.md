# p95emr isolated preview (EMR admin school scope)

Throwaway stack for the EMR school-scope fix. Synthetic data only; never points at a shared or production project.

- `up.sh`: Postgres 15.3 (`emr95-db`, 127.0.0.1:55861) + PostgREST v12.2.3 (`emr95-rest`, 127.0.0.1:55862) on network
  `p95emrnet`. Same fixture chain as `../admin-patients/stack/up.sh` (76 charts; Admin > Patients 65 for Academy A,
  60 for Academy B) plus `seed.sql` (grading/learner assignments, no extra patients). Fresh JWT secret, anon key, DB
  password and synthetic passwords are generated into `~/p95emr-backend` (mode 600) and never printed.
- `build-preview.sh`: SPA build served under `/p95emr/` (API via `/p95emr/api`).
- Gateway/front: copies of `../admin-patients/stack/{gateway,front}.mjs`, run as transient user units
  `p95emr-gateway` (55863) and `p95emr-front` (55864); Tailscale Funnel path `/p95emr`.
- `qa.mjs`: headless Chrome QA (one flow at a time); reads accounts from the backend dir, prints no credentials.
