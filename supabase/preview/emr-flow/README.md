# p85mon: PR 85 Monitoring in the real learner flow (isolated preview)

Synthetic only. Disposable containers; nothing here touches a shared or production database. Authored wording is PLACEHOLDER.

Learner path: **Test Rooms → Start session (Room SYN-LD05A) → Open EMR → Overview → Open monitor**.
"Open monitor" (src/features/emr/monitoring/OpenMonitorAction.tsx) appears on the EMR Overview only when the server says
Monitoring is enabled for this learner's attempt (the same `/meta` check that shows the Monitoring tab).

| Piece | Where |
| --- | --- |
| Postgres 15 `p85mon-db` | 127.0.0.1:55701 — `base-schema.generated.sql` + migrations `20261212140000_emr_monitoring_server_state.sql` + `standins.sql` + `seed.sql`, then the REAL triggers `20261016190000_enforce_assignment_window_activation.sql`, `20261120090000_case_started_at.sql` and `20261212230000_emr_monitoring_freeze_at_case_start.sql` (`init.sql` from the p85 stack first) |
| PostgREST `p85mon-rest` | 127.0.0.1:55702 (network `p85monnet`) |
| `monitoring-gateway.mjs` (PR 85, unchanged) | 127.0.0.1:55703 — `/auth/v1` synthetic login, `/rest/v1`, `/monitoring/v1` |
| `front.mjs` | 127.0.0.1:55704 — static build (SPA fallback) + `/api/*` → gateway, same origin |
| Funnel | `/p85mon` → 127.0.0.1:55704 |

**Real MAR (2026-12-13):** `mar-real/apply.sh` runs after `standins.sql` + `seed.sql` and replaces the MAR stand-ins with the
repo's real MAR startup, immutable snapshot and reader (see "Real MAR" below). The paragraph that follows describes the original stand-ins.

`standins.sql` replaces the Test Rooms prerequisites (published MAR version, manual MAR readiness, test-user assignment
creation) with preview-only functions of the same signatures, so the real Test Rooms page creates a real
`student_room_assignments` row for the test_user. It is NOT the real MAR packet logic. Like the real function it inserts the assignment as `assigned`; Case Start is the
learner's own `assigned -> in_progress` update from the assignment page, which runs through the real `case_started_at` and
window-activation triggers. Monitoring settings are frozen by `20261212230000` in that same statement (not at the first EMR open).

Build: `VITE_SUPABASE_URL=<origin>/p85mon/api VITE_SUPABASE_ANON_KEY=<anon> VITE_EMR_MONITORING_API_URL=<origin>/p85mon/api/monitoring/v1 npx vite build --base /p85mon/`
(`App.tsx` routes under `import.meta.env.BASE_URL`; the default `/` build is unchanged).

`20261213010000_emr_monitoring_read_waits_for_completion.sql` is applied on top (2026-12-13): `/meta` and `/window` take FOR SHARE on the
learner's own assignment row, so a read that overlaps an uncommitted completion waits and serves the settled trace. Rollback:
`supabase/rollbacks/20261213010000_emr_monitoring_read_waits_for_completion_rollback.sql`. Overlap tests:
`supabase/tests/run-emr-monitoring-completion-overlap.sh` (scratch Postgres). UI completion pass: `qa-complete-with-note.mjs`.

QA: `ACCOUNTS=~/p85mon-backend/accounts.json SHOTS=<dir> node supabase/preview/emr-flow/qa.mjs <origin>/p85mon` (resets test state first).
Reset by hand: `docker exec -i p85mon-db psql -U postgres < supabase/preview/emr-flow/reset.sql`.

Tear down:
```
tailscale funnel --https=443 --set-path=/p85mon off
kill $(cat ~/p85mon-backend/front.pid) $(cat ~/p85mon-backend/gateway.pid)
docker rm -f p85mon-rest p85mon-db && docker network rm p85monnet && rm -rf ~/p85mon-backend
```

## Real MAR (replaces the MAR stand-ins)
`DB=postgres supabase/preview/emr-flow/mar-real/apply.sh` (p85mon-db only; take a `pg_dump` first, the fixture part is not re-runnable):
1. `mar-real/00-drop-standins.sql` drops the stand-in `get_mar_eligible_case_version`, `get_manual_mar_readiness`,
   `create_test_user_assignment_with_manual_snapshot` and the preview's blanket `student_room_assignments` policies; aligns two
   generated column types with production (`rooms.available_school_ids` uuid[], `student_room_assignments.effective_date` timestamptz);
   adds the prod `update_assignments_updated_at` trigger and a minimal `auth.users(id)` (FK target for 20261019100011; no GoTrue here).
2. `supabase/tests/fixtures/learning-library-practice-schema.sql` (prod-verbatim MAR snapshot tables/trigger, startup functions,
   `student_room_assignments` policies) and `supabase/tests/fixtures/mar-first-packet-schema.sql` (packet/history tables,
   `get_manual_mar_packet`, `save_mar_history_atomic`, readiness), filtered by `mar-real/filter-fixture.py` only to skip tables the
   base schema already has and the fixture's own `student_room_assignments_case_timestamps` (the real 20261120090000 one stays).
   The fixture files are not edited.
3. Migrations, unchanged, in order: `20261019100011` (mar_assignment_baseline_versions), `20261029170000` (get_mar_assignment_reader),
   `20261029173000` (retry hardening), `20261030010848` (history-preserving sandbox attempts), `20261211150000` (case-version protection).
4. `mar-real/50-seed-mar.sql`: two synthetic PLACEHOLDER packets (`syn-mar-v1`, 4 events each, offsets 1/4/8/12 h and 2/6/10/16 h).
5. `mar-real/90-post.sql`: restores the preview's PostgREST-compatible `auth.uid()/auth.role()` and reloads the PostgREST schema cache.

Checks: `LD=<test_user SYN-LD05A assignment> supabase/preview/emr-flow/mar-real/checks.sh` (isolation, immutability, retry/concurrency);
UI: `SHOTS=<dir> node supabase/preview/emr-flow/qa-mar.mjs`. Reset: `reset.sql` then `mar-real/50-seed-mar.sql`.
Still preview-only (not MAR): `standins.sql`'s profiles/schools policies, `is_super_admin`, learner_program columns and the empty
walkthrough tables. Content tables (patients, rooms, vital_signs, notes, labs, orders, `manual_mar_packets`, ...) have no RLS here.

## Assignment ordering parity (2026-12-13): `60-assignment-ordering-parity.sql`
Test Rooms picks the room's "Continue session" attempt as the first row of `student_room_assignments` ordered by
`created_at desc` (src/pages/TestRooms.tsx). Production defines `created_at timestamptz DEFAULT now()` (migration
20250204050056) and the real `create_test_user_assignment_with_manual_snapshot` omits `created_at`, so every attempt gets
its insert time. The preview's `base-schema.generated.sql` (from TS types) had no default, so every preview row was NULL,
the ORDER BY was a full tie, and Continue opened the oldest attempt (heap order). The script restores the production
defaults (`created_at`/`updated_at` `now()`) and `student_room_assignments_official_idx`, then backfills only NULL
`created_at` with the earliest timestamp the row already has (`least(effective_date, window_start, case_started_at,
updated_at, completed_at)`), with row triggers off so nothing else changes; repaired rows are logged in
`preview_parity.created_at_backfill`. Idempotent. Apply after `mar-real/apply.sh`:
`docker exec -i p85mon-db psql -U postgres -v ON_ERROR_STOP=1 < supabase/preview/emr-flow/60-assignment-ordering-parity.sql`.
Rollback: `60-assignment-ordering-parity-rollback.sql` (restores the logged NULLs and drops the defaults/index).
UI check (non-destructive, adds attempts): `SHOTS=<dir> node supabase/preview/emr-flow/qa-continue-session.mjs` (Continue = newest while active,
after completion, in a separate tab and after reload; SYN-NOMON too). Real-code note: TestRooms orders `created_at desc` with
PostgREST's default NULLS FIRST and no tiebreaker; with production's `DEFAULT now()` and no writer passing `created_at`, NULLs and
same-transaction ties do not occur on the Test Rooms path, so this is hardening only, not changed here.

## Settings editor: reload after a save conflict (2026-12-13)
`qa-settings-reload-mocked.mjs` drives the editor's "Reload server version" flow after a 409 (delayed read with typing
attempts, programmatic edit during the read, 500 / network-abort reload failures, retry, Discard, tab-close guard) against an
in-memory compare-and-set server for two SCRATCH rooms. The HTML/JS comes from a local build dir; every non-GET outside the
mock (except the stateless synthetic login) is aborted, so it never writes to p85mon:
`ACCOUNTS=~/p85mon-backend/accounts.json DIST=<build dir> TEMPLATE=<a config json> node supabase/preview/emr-flow/qa-settings-reload-mocked.mjs <origin>/p85mon`.
Unit tests: `src/features/emr/monitoring/MonitoringAuthoring.reload.test.tsx`.
