# 20261213020000 Test Rooms startup serialization: concurrency tests (THROWAWAY Postgres only)

Setup (2026-12-13 run): `docker run -d --name p85ser-scratch --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55721:5432 postgres:15.3-alpine`,
load `pg_dumpall --roles-only` + `pg_dump` of the disposable p85mon-db (real MAR chain incl. 20261029173000) into databases
`ctl` (left on 20261029173000) and `new` (`20261213020000` applied). `env.sh` targets 127.0.0.1:55721 and refuses anything else.

| script | what |
|---|---|
| `a.sh <db> <iters> [uuid-prefix]` | bursts of 4-8 simultaneous identical startup calls (same UUID, sessions released at one wall-clock instant); per burst: exactly 1 creation, all others identical to a later sequential retry, 0 errors, 1 assignment + 1 snapshot |
| `b.sh <db>` | winner holds the lock then rolls back / errors mid-function (injected scratch-only trigger, dropped at the end); one waiter creates, the rest replay, no orphan snapshots, no advisory locks left |
| `c.sh <db> <tag>` | independent UUIDs (same learner+room, other room, other test_user) do not wait while another UUID's start is uncommitted; same UUID waits and replays |
| `f.sh <db>` | denial/envelope/scope/retry-mismatch matrix; compare `ctl` vs `new` output |
| `capture.sh <db>` | replay envelope + MAR reader md5 for every pre-existing assignment (compare before/after the migration) |
| `hash.sh <container> [db]` | per-table md5 of all public rows |
| `dl.sh` | replay holding locks vs Case Start UPDATE, emr_monitoring_open_attempt, MAR reader (both lock orders): no deadlock |
| `e.sh <db>` | Room 101 Test Room Library start gate (`start_learning_library_test_room_practice`) under 4 simultaneous calls; DBs built by `run-learning-library-playback-gate.sh` cut before its race/rollback |
