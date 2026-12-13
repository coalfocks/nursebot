# p88notes opening-notes preview — progress

- [x] Known issue: `src/features/emr/lib/vitalSaveConfirmation.ts` had 3 helpers exported (newRequestId, SaveTimeoutError,
      withTimeout) only so openingNotes.ts could reuse them. Not justified for a just-shipped file (PR #89): reverted to
      e7ea641; openingNotes.ts now has private copies. `git diff origin/main -- vitalSaveConfirmation.ts` is empty.
- [ ] 1 review
- [ ] 2 tsc/eslint/vitest + new tests
- [ ] 3 API checks + mutation checks
- [ ] 4 browser flow + bundle audit
- [ ] 5 rebuild/swap preview, reseed, neighbour stacks
- [ ] 6 README, cleanup
