# Vitals flowsheet — isolated p87vit preview (PREVIEW ONLY)

Disposable, synthetic-data-only stack for reviewing the EMR vitals flowsheet (branch `feat/emr-vitals-flowsheet`).
Nothing here touches a shared or production database. Nothing in this directory is imported by `src/` or shipped in
the production bundle (verified: production `vite build` contains no `p87vit`, `tail12cdf0`, `example.test`,
`ISOLATED`, `ui-qa`, `api-checks`, `mutation-checks`, harness or port strings, re-checked at the Overview-edit fix).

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
# API (67 checks: denial matrix, latest-by-collection-time, CAS 409, prospective + room/stage hashes, stage-A no-leak,
#      attempt-read ownership/cutoff [H], Overview > Edit vitals correction path [I])
for f in vitalFlowsheet scope; do (cd $R && npx esbuild src/features/emr/lib/$f.ts --bundle --platform=node --format=esm --outfile=$B/lib/$f.js); done
bash $P/reset.sh && ACCOUNTS=$B/accounts.json LIB=$B/lib BASE=http://127.0.0.1:55723 ANON=$(cat $B/anon.key) node $P/api-checks.mjs
# Browser (42 checks, headless Chrome through the Funnel URL; screenshots + results.json in OUT)
bash $P/reset.sh && PW_CORE=~/skriber-fe/node_modules/playwright-core node $P/ui-qa.mjs $B/accounts.json OUT
# Browser chart isolation (23 checks: flowsheet Add/correct switch, late save/read, fail-closed start time,
# Overview > Edit vitals late save + late reload + same-chart save)
bash $P/reset.sh && PW_CORE=~/skriber-fe/node_modules/playwright-core node $P/ui-qa-isolation.mjs $B/accounts.json OUT
# Browser confirm-after-save (65 checks: false success / lost response / retry-same-key in all four writes; resets vit-db itself)
PW_CORE=~/skriber-fe/node_modules/playwright-core node $P/ui-qa-confirm.mjs $B/accounts.json OUT [baseUrl]
# Mutation checks: 41 client mutants (vitest; 34 killed, 7 known redundant-layer survivors, see below) and 13 SQL mutants
# (api-checks, all killed). ONLY=name1,name2 runs a subset; the harness restores every file after each mutant.
python3 -I $P/mutation-checks.py $R
bash $P/sql-mutation-checks.sh $R
```

## Overview > Edit vitals isolation (fix on top of 808fd4a)
Defect (808fd4a): `EmrDashboard.handleSaveVitals` awaited the save and the reload with no isolation check, then wrote
`overviewVitals`/`vitalsForm` and closed the modal using whatever chart was open by then. Delay A's save or reload, Cancel,
select B, open B's editor, let A finish: B's 98% became A's 96% and B's editor was overwritten/closed. It also saved a
Super Admin edit with `addVitals` (baseline scope), i.e. an in-place UPDATE of the latest baseline row, bypassing the
audited, prospective, exact-room path.

Fix: Overview vitals, the editor and its notice carry the chart key from `flowsheetIsolationKey` (auth user id + patient
+ room/stage + attempt), read through `vitalsKeyRef` (updated during render). Every await in `handleSaveVitals` (save,
post-save reload, conflict reload, catch) and the read in `loadOverviewVitals` re-check the key (and AbortSignal) before
touching state; a stale response is dropped (it may still have completed on the server, and shows on A's next read). A key
change aborts in-flight requests, closes the editor and drops its draft/notice; account change is part of the key. Cancel
closes only the editor; Edit vitals cannot reopen on the same chart until the in-flight save settles (single-flight). Writes
go through `correctFlowsheetVital` (latest reading; base version CAS) or `addFlowsheetObservation` (no reading yet), both
with room context, so patient-room validation, attempt cutoff, fail-closed start time and audit apply. No room → button
disabled. Learners never see the button (unchanged).

Async handlers audited (post-await chart check):
| Handler | Result |
|---|---|
| EmrDashboard `handleSaveVitals` (Overview Edit vitals) | FIXED (above) |
| EmrDashboard Overview vitals load (was inside the patient effect) | FIXED: keyed `loadOverviewVitals` |
| EmrDashboard `handleSaveCustomSections` | FIXED: by-id functional update (a late save no longer re-selects A); editor closes only on same chart |
| EmrDashboard `handleImageUpload` | FIXED: late upload not written into another chart's draft |
| EmrDashboard Save baseline (patient fields/room number) | FIXED: by-id functional update (no snap back to A) |
| EmrDashboard Add lab (manual) / Generate via AI | FIXED: form reset only on the same chart (refresh token is harmless) |
| EmrDashboard I/O save | FIXED: by-id update; modal closes only on same chart |
| EmrDashboard medication order save | FIXED: late order no longer prepended to another chart's list |
| EmrDashboard patient/room/assignment loaders, room meta, orders | already guarded (`isCurrentPatientRequest`) |
| VitalSigns Data Table `handleSaveVitalEdit` + `reloadVitals` | already guarded; NEW test covers late conflict/error on B's open editor (kills `iso-datatable-late-save-check-off`) |
| VitalSigns `handleGenerateVitals` | FIXED: `isGenerating` reset on identity change and only cleared by the same chart |
| VitalSigns list/room-context loaders, flowsheet `onSaved` reload | already guarded |
| VitalsFlowsheet `load`, `saveEdit`, `saveAdd`, `retry` | already guarded (key + AbortSignal after each await) |

Tests: `src/pages/EmrDashboard.overviewVitalsIsolation.test.tsx` (11) + 1 Data Table test in `VitalSigns.test.tsx`.
On 808fd4a source: 10 of the 11 Overview tests fail (only "same chart applies normally" passes, as it should).

Known client-mutant survivors (each is a second layer behind a guard whose own mutant is KILLED; not observable through
React Testing Library because `act()` flushes the key-change effect before assertions):
`iso-draft-key-scope-off`, `ov-overview-unkeyed`, `ov-editor-unkeyed`, `ov-notice-unkeyed` (render-time key filter; the
key-change effect clears the same state), `ov-conflict-reload-key-check-off`, `ov-catch-key-check-off` (the editor
update is also matched by key + editor id), `ov-single-flight-off` (Save is disabled while saving and the editor cannot
reopen while a save is in flight). `ov-all-post-await-checks-off`, `ov-postsave-key-check-off`,
`ov-postreload-key-check-off`, `ov-load-key-check-off`, `ov-key-ref-not-updated`, `ov-account-not-in-key`,
`ov-clear-on-key-change-off`, `ov-abort-off`, `ov-signal-not-passed`, `ov-draft-dropped-on-error` are KILLED.

Not covered: the browser QA of the Overview scenario ran only against the fixed bundle (no 808fd4a browser run; the
React test is the before/after proof). Production RLS and the shared environment were not exercised. Non-vitals handlers
in the audit table were fixed by reading, not by new tests.

## Reliable save confirmation (confirm-after-save, 2026-12-13, on top of 1c9b4a9)

Every vitals editor reports "saved" only after a fresh read of the same chart (patient + exact room, current heads) shows
the row the server returned: same id AND version (version = base + 1 for a correction, 1 for an add), this write's
`client_request_id`, exactly the submitted values (0 is a value; null clears) and collection time, and for a correction
the current head of that reading. Otherwise the editor and draft stay open with a persistent "Couldn’t confirm this was
saved" notice and **Recheck** (read only). **Retry save** appears only after a recheck found nothing recorded and resends
with the SAME request key; the server replays the first row instead of inserting a duplicate
(`emr_vitals_flowsheet_replay`, replay before CAS, `by_request` lookup). Shared code: `src/features/emr/lib/vitalSaveConfirmation.ts`,
`components/VitalSaveUnconfirmedNotice.tsx`. Wired into Flowsheet (correct + add), Overview > Edit vitals
(`EmrDashboard.handleSaveVitals`), Data Table edit (room readings via the audited correction RPC). The Data Table legacy
in-place row update (attempt-scoped rows / roomless patients) now also requires a fresh read showing the row with the
submitted values before "Vital sign updated."; it keeps the editor with the warning otherwise (the UPDATE is idempotent, so
saving again is the retry). Chart-switch guards, prospective scope, server-side attempt cutoff, fail-closed start time,
409 handling and audit are unchanged; the helper re-checks the chart key after every await and returns `stale` (touch
nothing) on a switch.

Pain rule: untouched. Legacy pain values are not re-validated; validation of new/changed pain values is an OPEN product
decision (not made here).

Audited/tested (vitest, source ec00b1a+): shared suite (a–i, i2) runs against all three views (Flowsheet correct, Flowsheet
add, Overview, Data Table): false success (success with new id but fresh read returns previous rows), lost response,
timeout, missing id/version, wrong value incl. zero pain/O2 flow, Recheck never writes, Retry only after not-recorded and
reuses the key, double-click and same-tick double-click send one write, chart switch while confirmation pending never
shows A's warning on B. Unit tests for the pure check (id/version/key/value/time/head/room mismatches).

Client mutation checks (`mutation-checks.py`, 59 mutants): **49 killed, 10 survived**. Survivors, all second layers behind
a KILLED primary guard: `iso-draft-key-scope-off`, `ov-overview-unkeyed`, `ov-editor-unkeyed`, `ov-notice-unkeyed`
(render-time key filters; the key-change effect clears the same state), `iso-response-key-check-off`,
`iso-datatable-all-identity-checks-off`, `ov-all-post-await-checks-off`, `ov-load-key-check-off` (these now only remove
the component-level checks; the helper's own `isCurrent` re-check after every await is the primary guard and its mutants
`ov-postsave-key-check-off` / `iso-datatable-late-save-check-off` are KILLED; a late A outcome is also hidden by the
render-time key filter), `ov-retry-before-recheck`, `fs-retry-before-recheck` (handler guard; the Retry button is not
rendered until a recheck found nothing recorded, and `notice-retry-before-recheck` is KILLED).
Confirmation mutants KILLED: fresh read removed, response identity check, returned id ignored, version match, returned
version match, exact value match, zero treated as no value, collection time, current head, request key match, chart
match, key reuse (new key on retry), recheck writes, keep-draft off in all three views, Data Table legacy confirm off.

Verified 2026-12-13 (second pass, source = ec00b1a, unchanged through HEAD; build id `p87vit-d6ee2a3`):
- Preview DB: `client_request_id` migration applied to vit-db only (1 column, `emr_vitals_flowsheet_replay`/`by_request` present).
- api-checks **90/90** (adds [J] replay by another Super Admin -> 400, replay after the room is re-assigned to another
  patient -> 400; keyed repeat returns the same row; three concurrent keyed adds/corrections -> one row).
- SQL mutants (`sql-mutation-checks.sh`): **23/23 killed** (13 earlier + 10 idempotency: replay removed in add/correct,
  replay after CAS, no reuse check, no advisory lock + no unique index, key not stored on add/correct, by_request without
  role check, replay without actor check, replay without patient check). Restore: 0 fails.
- Browser, candidate bundle on a temporary local front (127.0.0.1:55725, removed afterwards): ui-qa **42/42**,
  ui-qa-isolation **23/23** (chart-switch guards), NEW `ui-qa-confirm.mjs` **65/65**: false success (200 + new id, stale
  fresh read), lost response after the write, lost request before the write (Recheck -> nothing recorded -> Retry with the
  same key -> one row) for Flowsheet correct, Flowsheet add, Overview > Edit vitals and Data Table edit, plus a chart switch
  while unconfirmed.
- Old behavior (1c9b4a9 build, scratch worktree, removed): `ui-qa-confirm.mjs` **8/37** — no "Couldn't confirm" notice in
  any of the 12 scenarios; false success shows "Correction saved" in Overview and Data Table and silently closes the
  editor (draft dropped, stale grid) in Flowsheet correct/add; no request key sent. The 8 passes are "draft kept" after a
  network error (old code kept the editor open on errors).
- Production `vite build` string audit: no `p87vit`, `tail12cdf0`, `example.test`, `ISOLATED`, `PLACEHOLDER`, `SYN-VIT`,
  harness/QA/mutation/port strings (only `localhost` hit is supabase-js's own default constant).
- p87vit swapped by rename-exchange to `index-5KWjU5dF.js`; previous a1ab6a9 bundle (`index-Dloj2urg.js`) kept as
  `~/p87vit-backend/dist.bak-20261213T055136Z`. Preview data reseeded to the 5-row baseline. /p85mon, /p83ld: 200, unchanged.

Not verified: production RLS / shared environment; the Data Table legacy in-place UPDATE path (attempt-scoped rows /
roomless patients) is covered by vitest only, not by the browser checks; real timeouts (20 s) only in vitest.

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

## sha256 (source at the commit that last updated this block; served bundle built from a1ab6a9, src identical to HEAD)
```
3fc2edf34c13a7b1252bd9b250238fa72c1fdc974f5e2230fc0b2e8ae658cc0f  supabase/migrations/20261213040000_emr_vitals_flowsheet.sql
d06e5dcc3392f2a1cd73e520a10d994c0cd030f119e4b3dc78b75fe7e3ee13a9  supabase/rollbacks/20261213040000_emr_vitals_flowsheet_rollback.sql
2e38a1f949c09552bbdfdeda75d1dacf51be9e4e6a827d88ffc0653615fd259b  src/features/emr/lib/vitalSelection.ts
a1a8010e928f9892078b72fe024d665f6cfd1c43d2aa839fde7eb4a86fc90641  src/features/emr/lib/vitalFlowsheet.ts
3cbb9560dab224c9d0efade06f713076059506d521b3b4da56e202c43e4c88b1  src/features/emr/lib/api.ts
bb7d7034c58280c5012291eb2c21d2fb511a6f4594341626406e0da9b53f1614  src/features/emr/components/VitalsFlowsheet.tsx
a20e453eff94e7f9a9107bfb93ed1b48fda41d6f1ab6a5f71c92d5a3010ea5d3  src/features/emr/components/VitalSigns.tsx
3e1bff25eef78eb9b70b1db21da286bd80a06b28c9dcadd39124f09ad0fd6908  src/pages/EmrDashboard.tsx
66a607075aca532633e8f04a60f8a38957b82446144adbb8ca13fa84aa86bfc5  src/pages/EmrDashboard.overviewVitalsIsolation.test.tsx
cdcc8bb33157dbfd04a59c11c806a77eb39aa33491d41826a14c892751e910f3  src/App.tsx
77b9822d42daf3ca839cb61c09355fb9a18aa3069c31c2eb42635d8e64a5b2c3  (served, pre-swap) dist/index.html
4fb121e1968d8ba1250448581a55d25377aaf97a98d8212462337cf947a4d0bd  (served) dist/assets/index-Dloj2urg.js
```
Previous bundle (808fd4a, `index-CO3gU9ec.js`) kept as `~/p87vit-backend/dist.bak-20261213T045237Z`. Rollback: swap it
back into `dist` (same rename-exchange as the deploy).

Served since 2026-12-13T05:51Z: `dist/assets/index-5KWjU5dF.js`
`3edb7387b5320a229cf82edc0f150534d9d411b02845752d749c9442ba0ca19e`, `dist/index.html`
`cdccb583960b7bd20c94c45a8072e8eaf00986da9bbd556279ca539b524ddf1c`. Rollback: rename-exchange `dist.bak-20261213T055136Z`
back into `dist`.

## Returned-id mismatch fix (2026-12-13, on top of c0c3735 = main c5060a1 for this file)
Defect: `checkPendingVitalWrite` confirmed when the response named row A but the only fresh row was B with the same request
key/version/time/values (fell through to `byKey[0]`). Fix: when the response carried an id and the fresh read has no row
with that id -> unconfirmed (`notRecorded: false`, so no Retry). With no id received (lost response) Recheck still confirms
by the request key. Tests: 3 unit + shared suite case `(c2)` in all four editors (Flowsheet correct/add, Overview, Data
Table). On c0c3735: 6 fail (returns confirmed). Mutants: guard removed -> 6 fail; `byKey` fallback removed -> 10 fail.
vitest 1053 pass (c0c3735: 1046) + the 3 Deno-only file failures; tsc 338 (none in changed files); eslint clean.
Browser on the swapped bundle: ui-qa 42/42, ui-qa-isolation 23/23, ui-qa-confirm 65/65 (no new browser scenario for c2).
```
c2c82ae854f7e2b79f7c883978a767a26d4cb1077540574bbff379a5cd0b1172  src/features/emr/lib/vitalSaveConfirmation.ts
021cbd2fe4467a3a74493ef1015fdd5cf0d5e5499132fc5f38e2b97e92cefcdc  src/features/emr/lib/vitalSaveConfirmation.test.ts
e561a2ca83ddab181296f8f188a2ab304be82ab41cc53b10505896b0efd4fc4d  src/features/emr/lib/vitalSaveConfirmation.testkit.ts
b0b70d49476274307baec8a2e9dc3704ea364507de1d02fb0de15283b4262519  (served, build p87vit-6720dce) dist/assets/index-Dw9HJiYw.js
754c02d9a2188deb6404730a0a69642ccb78d7649caa35092d1f0da3d48e4889  (served) dist/index.html
```
Served since 2026-12-13T06:35Z. Previous bundle (`index-5KWjU5dF.js`) kept as `~/p87vit-backend/dist.bak-20261213T063522Z`;
rollback = rename-exchange it back into `dist`. Data reseeded to the 5-row baseline (fingerprint matches); no migration change.
