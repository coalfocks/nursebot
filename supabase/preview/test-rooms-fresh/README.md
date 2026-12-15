# p96tr: isolated Test Rooms "Reset" preview (PR 96)

PREVIEW ONLY. Synthetic data. Never points at a shared or production database. Nothing in THIS folder is a migration (the PR's one migration, `20261215160000_test_room_atomic_active_reset`, lives in supabase/migrations and is applied here, in the preview DB only).

| piece | where |
|---|---|
| `p96tr-db` (Postgres 15.3) | 127.0.0.1:55881, docker network `p96trnet` |
| `p96tr-rest` (PostgREST v12.2.3) | 127.0.0.1:55882 |
| `p96tr-gateway` (user unit, `gateway.mjs`) | 127.0.0.1:55883: synthetic password login + REST passthrough |
| `p96tr-front` (user unit, `front.mjs`) | 127.0.0.1:55884, Tailscale Funnel path `/p96tr` |
| secrets / accounts / dist | `~/p96tr-backend` (mode 700/600; never commit or print) |

`up.sh` builds the DB from the synthetic p85mon preview dump plus, PREVIEW ONLY: `fidelity.sql` (the production attempt-row FKs and
`*_assignment_scope_check` constraints), the PR 93 prerequisites (20261214213000, 20261214230000, 20261215020000), the Learning
Library chain (20261209200000, 20261209230000, 20261210200000 + card row for Room 101 = id 9605), the PR 95 attempt-orders
guard (20261215050000/060000/070000 read from `origin/fix/emr-admin-school-scope` @ f50b2ad), then `seed.sql`.

Build: `OUT=~/p96tr-backend/dist bash build-preview.sh` (stamp `p96tr-<sha>`). For a local-only repro build of another ref,
set `API_URL=http://127.0.0.1:<port>/p96tr/api BUILD_PREFIX=p96tr-main` and serve it on a temporary port.

QA: `node qa.mjs <app-url> <label> main|fix` (headless Chrome, one flow at a time; prints PASS/FAIL/INFO, no credentials).
The fix run changes data (new attempts, active session C reset): rebuild the DB first (`docker rm -f p96tr-db && bash up.sh && docker restart p96tr-rest`).

Tear down: `tailscale funnel --https=443 --set-path=/p96tr off; systemctl --user stop p96tr-front p96tr-gateway;
docker rm -f p96tr-rest p96tr-db; docker network rm p96trnet; rm -rf ~/p96tr-backend`.

`atomic-reset-tests.sql`: SQL checks for `reset_test_user_active_session` (per-step failure injection, completed/other-user/classroom/Library-gate refusals, replay). Run it against a DISPOSABLE copy of the preview DB only (`createdb` + `pg_dump | psql`); it rolls back and writes nothing. Output is NOTICE lines `RESULT|PASS|FAIL|name|detail`.
