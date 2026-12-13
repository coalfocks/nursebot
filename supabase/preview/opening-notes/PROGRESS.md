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
- [x] 3 api-checks.mjs 95/95 PASS (adds: anon has no EXECUTE on get/save/for_attempt; school admin owning an attempt row -> 403).
      sql-mutation-checks.sh: 18/18 KILLED (sql-mutation-results.txt). Initially 2 survived (any-role read, anon grant) ->
      checks added above. client-mutation-checks.py: 9/9 KILLED (client-mutation-results.txt); "save ignores selected
      school" survived first -> authoring test now saves after a school switch and asserts the s2 scope.
- [x] 4 ui-qa.mjs (headless Chrome, capped, one flow): 22/22 PASS (ui-qa-results.json). Found + fixed a real bug:
      ClinicalNotes hid authoring behind `!forceBaseline`, but forceBaseline = isSuperAdmin, so Super Admin never saw it
      (new ClinicalNotes.openingNotes.test.tsx fails on the old code, passes now). Preview build needed a router basename:
      build-preview.sh patches App.tsx for the preview build only and restores it (production App.tsx unchanged).
      Clean `vite build` (no preview env) audit: 0 hits for p88notes/p87vit/tail12cdf0/skribert/notes-db/api-checks/
      ui-qa/mutation-check/example.test/SYNTHETIC/Synthetic/PLACEHOLDER/vitest/testkit.
- [x] 5 preview rebuilt from d141899 and swapped (original bundle kept: ~/p88notes-backend/dist.bak-20261213T180713Z);
      reseeded baseline (2 demo sets, 2 frozen attempts); /p88notes 200; /p87vit /p85mon /p83ld 200, index byte-identical.
- [x] 6 README.md written; scratch (/tmp/p88, dist.new, prod build) removed.
