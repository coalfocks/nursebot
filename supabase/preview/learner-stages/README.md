# Independent learner-stage preview (p95stage)

Synthetic only. Do not execute seed/schema files against any shared or production database.
This preview uses a read-only dump of the existing synthetic p95emr database, imported into a new
`p95stage-db` (own bind-mounted data directory and Docker network). The source preview is never reset or seeded.
Keys are independent; existing synthetic p95emr browser sign-ins are also accepted here. No credentials in this repo.

Ports: DB 55901, REST 55902, auth gateway 55903, frontend 55904, monitoring 55905; all localhost.
The public route is `/p95stage`. Frontend build-only patches add its basename and separate `p95stage-auth` storage key;
shared/production builds and browser sessions are not changed. Backups/output are preserved.

Fixture prerequisites (new preview only): existing assignment-window/Case Start and monitoring migrations
20261016190000, 20261120090000, 20261212140000, 20261212230000, 20261213010000, 20261213030000.
`vitals-schema.sql` and `mar-read-schema.sql` supply missing fixture columns and verbatim existing reader contracts;
no new authorization policy design or production change. The monitoring adapter runs the unchanged real router/handlers,
verified synthetic JWTs and the existing service-role monitoring functions, never client-supplied elapsed time.

`seed.sql` adds only synthetic 05 A/B/C attempts, per-attempt order/vital/MAR markers, and monitoring configs:

- Existing learner A: 05A active, 05B active latest, prior completed B (grade 88), 05C unreleased tomorrow.
- Existing sandbox tester: active 05A/B/C, prior completed B (grade 88). The latest B matches Test Rooms Continue.
- IDs: `95a50000-0000-4000-8000-000000000001` through `...0008` (see `stage_qa.attempts`).
- Completed links pin the requested historical attempt; general EMR chooses the latest released stage attempt.
- Monitoring is captured at Case Start by existing triggers. Browsing never creates an assignment or monitoring attempt.

Run the focused tests and `build-preview.sh`, preserving every existing preview and rollback.
Browser QA checks exact-stage address/header and attempt-specific monitor/orders/MAR/vitals, refresh, Back/Forward,
future/deep-link refusal (effective date plus the existing classroom window rule; sandbox keeps its existing window exception), completed history, and unchanged data hashes/counts. No chat messages or real data edits.
