# Vitals flowsheet — isolated p87vit preview (PREVIEW ONLY)

Disposable, synthetic-data-only stack for reviewing the EMR vitals flowsheet (branch `feat/emr-vitals-flowsheet`).
Nothing here touches a shared or production database. Nothing in this directory is imported by `src/` or shipped in
the production bundle (verified: production `vite build` contains no `p87vit`, `tail12cdf0`, `example.test`,
`ISOLATED`, `ui-qa`, `api-checks`, harness or port strings; the 3 occurrences of "Synthetic" are pre-existing on main).

URL: https://skribert.tail12cdf0.ts.net/p87vit/ (Tailscale Funnel path `/p87vit` → `127.0.0.1:55724`).
Synthetic sign-ins live outside the repo (`~/p87vit-backend/accounts.json`, mode 600). Never commit them.

## Pieces
| Piece | Where | Port |
|---|---|---|
| Postgres 15.3 (`vit-db`, docker `postgres:15.3-alpine`) | container | 127.0.0.1:55721 |
| PostgREST v12.2.3 (`vit-rest`) | container | 127.0.0.1:55722 |
| Gateway: synthetic password login + REST passthrough (`stack/gateway.mjs`) | `~/p87vit-backend` | 127.0.0.1:55723 |
| Front: static SPA + `/api/*` → gateway (`stack/front.mjs`) | `~/p87vit-backend` | 127.0.0.1:55724 |

Schema load order: `stack/init.sql` (roles, `auth.uid()`) → `base-schema.generated.sql` (from `gen-base-schema.mjs`,
i.e. `src/lib/database.types.ts`) → `standins.sql` → `supabase/migrations/20261213040000_emr_vitals_flowsheet.sql` → `seed.sql`.

Fidelity limits (read before trusting a result): the base schema is generated from TS types, so production RLS policies
and most older triggers are NOT present (`vital_signs` has RLS off here). Access control verified here is the
migration's own SECURITY DEFINER role checks (Super Admin only; learners/test users/school admins 403, anon 401).
Production RLS on `vital_signs` is unchanged by this migration and was not exercised. Prospective pinning
(`effective_from` vs `case_started_at`) is applied in the shared client read logic (`resolveFlowsheetVitals`), not in RLS.

## Run
```bash
R=~/clawd/worktrees/nursebot-vitals-flowsheet; P=$R/supabase/preview/vitals-flowsheet; B=~/p87vit-backend
# 1. data reset (keeps schema): wipe synthetic rows and reseed
bash $P/reset.sh
# 2. (re)apply the migration after editing it (idempotent)
docker exec -i vit-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < $R/supabase/migrations/20261213040000_emr_vitals_flowsheet.sql
# 3. build the SPA against the preview gateway (refuses to output a bundle that references the shared project)
bash $P/build-preview.sh
# 4. servers (if not running)
(cd $B && PORT=55723 REST=http://127.0.0.1:55722 nohup node gateway.mjs > gateway.log 2>&1 & echo $! > gateway.pid)
(cd $B && PORT=55724 GATEWAY=http://127.0.0.1:55723 DIST=$B/dist MOUNT=/p87vit nohup node front.mjs > front.log 2>&1 & echo $! > front.pid)
```

## Checks
```bash
# API (31 checks: denial matrix, latest-by-collection-time, CAS 409, prospective + room/stage hashes, stage-A no-leak)
for f in vitalFlowsheet scope; do (cd $R && npx esbuild src/features/emr/lib/$f.ts --bundle --platform=node --format=esm --outfile=$B/lib/$f.js); done
bash $P/reset.sh && ACCOUNTS=$B/accounts.json LIB=$B/lib BASE=http://127.0.0.1:55723 ANON=$(cat $B/anon.key) node $P/api-checks.mjs
# Browser (42 checks, headless Chrome through the Funnel URL; screenshots + results.json in OUT)
bash $P/reset.sh && PW_CORE=~/skriber-fe/node_modules/playwright-core node $P/ui-qa.mjs $B/accounts.json OUT
# Mutation checks: 26 client mutants (vitest; 2 known survivors, see below) and 13 SQL mutants (api-checks); all must be KILLED
python3 -I $P/mutation-checks.py $R
bash $P/sql-mutation-checks.sh $R
```

Known client-mutant survivors (pre-existing, no unit test covers them): `iso-draft-key-scope-off` (redundant with the
key-change effect clearing the add draft) and `iso-datatable-late-save-check-off` (a late Data Table conflict could set
the edit error on another chart; the success path re-checks before writing). Add a test before trusting that path.

## Teardown
```bash
kill $(cat ~/p87vit-backend/gateway.pid) $(cat ~/p87vit-backend/front.pid)
docker rm -f vit-rest vit-db            # add -v / docker volume rm to drop the anonymous data volume
tailscale funnel --https=443 --set-path=/p87vit off   # removes ONLY the /p87vit route; leave p85mon/p83ld/ldprev alone
rm -rf ~/p87vit-backend                 # synthetic accounts, keys, build output
```

## Rollback (shared environments)
`supabase/rollbacks/20261213040000_emr_vitals_flowsheet_rollback.sql` drops the four functions, deletes flowsheet-authored
rows (corrections and added observations), the head index, the two check constraints and the seven added columns
(including `oxygen_device` / `oxygen_flow_lpm` values). Verified on vit-db: after rollback 0 functions / 0 added columns;
re-applying the migration restores 4 functions.

## sha256 (source at the commit that last updated this block; served bundle built from the same source)
```
3fc2edf34c13a7b1252bd9b250238fa72c1fdc974f5e2230fc0b2e8ae658cc0f  supabase/migrations/20261213040000_emr_vitals_flowsheet.sql
d06e5dcc3392f2a1cd73e520a10d994c0cd030f119e4b3dc78b75fe7e3ee13a9  supabase/rollbacks/20261213040000_emr_vitals_flowsheet_rollback.sql
2e38a1f949c09552bbdfdeda75d1dacf51be9e4e6a827d88ffc0653615fd259b  src/features/emr/lib/vitalSelection.ts
a1a8010e928f9892078b72fe024d665f6cfd1c43d2aa839fde7eb4a86fc90641  src/features/emr/lib/vitalFlowsheet.ts
3cbb9560dab224c9d0efade06f713076059506d521b3b4da56e202c43e4c88b1  src/features/emr/lib/api.ts
bb7d7034c58280c5012291eb2c21d2fb511a6f4594341626406e0da9b53f1614  src/features/emr/components/VitalsFlowsheet.tsx
91aa959833709d459349ef3dfb44b2abbde678ef01e4f4a7b737fa745a723143  src/features/emr/components/VitalSigns.tsx
40154d0f4b726b27fe9cbcbac8e1a7695f3f8e242f80cd15454ef5a6324e8b26  src/pages/EmrDashboard.tsx
cdcc8bb33157dbfd04a59c11c806a77eb39aa33491d41826a14c892751e910f3  src/App.tsx
485d392603d674368221b06da8fce9d60aff1484275ffbfa166ffc7254ae914d  (served) dist/index.html
f0a557fe8927123cc775b4cba71e70c658d2172501cd006b60fadad0bc9875cc  (served) dist/assets/index-CO3gU9ec.js
```
