# p88notes — EMR opening notes preview (ISOLATED, synthetic only)

Super Admin authors, in **Notes**, one opening-note set per **school + room (= stage) + patient**: one Nursing opening
entry plus optional earlier entries (discipline, case day or shift, title, body, plan-only flag). Plans are rendered in a
separate "Plans — not completed visits" section with a "Plan — not yet done" badge. Saves are compare-and-set +
idempotent, and the UI says "saved" only after a fresh read shows exactly what was submitted. At Case Start the current
set is copied into the attempt (frozen); learners get a larger, expandable, **read-only** view of their own attempt's copy.
Existing notes, learner work, scores and attempts started before a set existed are untouched (no backfill).
All text here is obviously synthetic placeholder text; Connor authors the clinical text.

- Migration: `supabase/migrations/20261213180000_emr_opening_notes.sql` (additive, idempotent: re-applied twice, exit 0)
- Rollback:  `supabase/rollbacks/20261213180000_emr_opening_notes_rollback.sql`
- Client: `src/features/emr/lib/openingNotes{,Api}.ts`, `components/OpeningNotes{Authoring,View,AttemptPanel}.tsx`,
  wired in `components/ClinicalNotes.tsx`. `lib/vitalSaveConfirmation.ts` is identical to main (e7ea641).
- NOT applied to any shared/production database. No prompt changes. Only Funnel path: `/p88notes`.

## Preview
- URL: https://skribert.tail12cdf0.ts.net/p88notes/
- Sign-ins: `~/p88notes-backend/accounts.json` (mode 600; passwords never printed). Accounts: `p88notes.superadmin`,
  `p88notes.testuser.a` / `learner.b` (School 1), `learner.c` (School 2), `admin.school1` / `admin.school2`.
- Super Admin: EMR -> patient "Synthetic Notes Patient" (room SYN-NOTES-B = 4102, stage A = 4101) -> Notes.
- Learner: `/p88notes/emr?assignmentId=<id>&roomId=<room>` -> Notes (learner.b's two started attempts show the demo sets).

## Stack (backend dir `~/p88notes-backend`)
notes-db (Postgres 15.3, 127.0.0.1:55741) + notes-rest (PostgREST, :55742) on docker network `p88notesnet`,
`gateway.mjs` :55743 (auth + rest), `front.mjs` :55744 (static `dist` + `/api` proxy) behind Funnel `/p88notes`.
- Up (idempotent): `bash supabase/preview/opening-notes/stack/up.sh`
- Reseed baseline: `bash supabase/preview/opening-notes/reset.sh` (`BARE=1` = no demo sets; tests use BARE)
- Rebuild: `OUT=~/p88notes-backend/dist.new bash supabase/preview/opening-notes/build-preview.sh`, then swap
  `mv dist dist.bak-<ts> && mv dist.new dist`. The script gives the router a `/p88notes` basename for this build only
  (App.tsx restored on exit) and refuses a bundle that references the shared project.
- Teardown: `kill $(cat ~/p88notes-backend/{gateway,front}.pid); docker rm -f notes-db notes-rest; docker network rm p88notesnet`,
  then remove the Funnel path (`tailscale funnel --set-path /p88notes off`, check `tailscale funnel status` first) and
  `~/p88notes-backend`.
- Rollback (if ever applied anywhere): run the rollback file; it drops only the opening-notes trigger/functions/tables.

## Results (tested source d141899; bundle `p88notes-d141899`, index-COFdm6l_.js sha256 cdc0cdf6cc87b583…)
- tsc (tsconfig.app.json): 338 errors = main baseline; 0 in touched files. eslint clean on touched + new files.
- vitest: 1083 passed (main 1059 + 24 new); 3 failed files = same Deno-only files as main.
- API `api-checks.mjs`: 95/95 (access matrix incl. anon/school admins/other learners, saved readback, idempotent
  replay + key reuse, stale 409, validation, patient/room/school mismatch, unknown room 404, two stages sharing a patient,
  school-scoped sets, past vs new attempt, edit after start leaves the started attempt byte-identical, pause/resume,
  frozen guard, clinical_notes unchanged, concurrency).
- SQL mutations `sql-mutation-checks.sh`: 18/18 KILLED (`sql-mutation-results.txt`).
- Client mutations `client-mutation-checks.py`: 9/9 KILLED (`client-mutation-results.txt`).
- Browser `ui-qa.mjs` (headless Chrome, one flow): 22/22 (`ui-qa-results.json`).
- Clean production `vite build` (no preview env): 0 hits for preview/harness/test strings
  (p88notes, p87vit, tail12cdf0, skribert, notes-db, api-checks, ui-qa, mutation-check, example.test, Synthetic, PLACEHOLDER,
  vitest, testkit).
- Neighbour previews /p87vit /p85mon /p83ld: 200, byte-identical index before/after.

## Fixed during this pass
- `vitalSaveConfirmation.ts` had 3 helpers exported for reuse; reverted to e7ea641, private copies in openingNotes.ts.
- Not-found errors used P0002 (PostgREST 500) -> PT404 (404).
- Super Admin never saw authoring (`!forceBaseline`, but forceBaseline = isSuperAdmin) -> fixed + wiring test.

## Survivors / not verified
- No surviving mutations after adding checks (first pass: anon EXECUTE grant, any-role attempt read, client school scope).
- Not verified: real Supabase Auth/GoTrue (preview gateway issues HS256 JWTs), real PostgREST version in prod, RLS against
  the full production schema (preview uses a generated subset + stand-ins), the actual Case Start path in the app UI (tests
  start attempts via the status update that sets case_started_at), mobile/narrow layouts, screen readers, performance with
  large sets, and Connor's real clinical text.
- Super Admin viewing a learner attempt now sees that attempt's frozen notes panel (forceBaseline no longer hides it).
