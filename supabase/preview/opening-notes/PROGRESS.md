# p88notes opening-notes preview — progress

- [x] Known issue: `src/features/emr/lib/vitalSaveConfirmation.ts` had 3 helpers exported (newRequestId, SaveTimeoutError,
      withTimeout) only so openingNotes.ts could reuse them. Not justified for a just-shipped file (PR #89): reverted to
      e7ea641; openingNotes.ts now has private copies. `git diff origin/main -- vitalSaveConfirmation.ts` is empty.
- [x] 1 review: migration additive + idempotent (re-applied twice on notes-db, exit 0); RLS on, no policies/grants on tables;
      get/save Super Admin only, for_attempt own learner (student/test_user, same school) or Super Admin; scope check
      (patient = room patient, school = room school or available_school_ids); snapshot copied once by AFTER trigger at
      case_started_at, BEFORE UPDATE guard; plan-only kept as boolean and rendered in a separate "Plans — not completed
      visits" section. Fix: room_not_found / attempt_not_found used P0002 (PostgREST -> 500), now PT404 (-> 404).
      api-checks.mjs fixes: compare jsonb entries with sorted keys; same-key race now sends identical entries.
      API checks: 91/91 PASS (BARE reset).
- [x] 2 tsc (tsconfig.app.json): 338 errors = main baseline, 0 in touched files. eslint clean on touched + new test files.
      vitest: 1080 passed (main 1059 + 21 new), 3 failed files = the same Deno-only files as main
      (chat/nurse-context, consultant-chat/context, consultant-chat/response). New tests: lib/openingNotes.test.ts (11),
      components/OpeningNotesView.test.tsx (5: learner read-only, expand, full view, attempt panel), components/
      OpeningNotesAuthoring.test.tsx (5: author+plan -> saved only after readback, readback mismatch -> unconfirmed,
      client validation, school scoping, conflict keeps draft).
- [ ] 3 API checks + mutation checks
- [ ] 4 browser flow + bundle audit
- [ ] 5 rebuild/swap preview, reseed, neighbour stacks
- [ ] 6 README, cleanup
