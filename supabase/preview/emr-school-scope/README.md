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
- Attempt orders write scope (draft migration `20261215050000`, preview DB only): `attempt-orders-preview.sql`
  (QA rows `95e0ae00-*`, re-run to restore), `qa-attempt-orders-rest.mjs <label> [out.json]` (REST role matrix as real
  sign-ins incl. the synthetic test user added to the backend accounts; 384 cases; prints a summary only),
  `hash-attempt-orders.sql` (row hashes excluding QA rows). Apply the migration with plain psql as `postgres`
  (no-JWT maintenance session); roll back with `supabase/rollbacks/20261215050000_attempt_orders_write_scope.rollback.sql`.
- Attempt orders patient/room scope (draft migration `20261215060000`, preview DB only): `patient-room-scope-preview.sql`
  (learner A attempts on the shared L&D 04 chart: stage A + B active, C completed; QA rows `95e0af00-*`; re-run to
  restore), `qa-patient-room-scope-rest.mjs <label> <pre|post> [out.json]` (8 real sign-ins x 44 cases; prints a
  summary only), `hash-patient-room-scope.sql` (non-QA row hashes incl. MAR). Roll back with
  `supabase/rollbacks/20261215060000_attempt_orders_patient_room_scope.rollback.sql` (before the 050000 rollback).
