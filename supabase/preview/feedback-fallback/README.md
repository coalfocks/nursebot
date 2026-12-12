# Preview fixtures: feedback-status fallback (isolated, synthetic)

Lets you watch the "Generating feedback…" → result transition with **realtime unavailable** and a **delayed saved result**.
Not part of the app. Nothing here runs in any shared or production environment, and the app under test never writes.

- `fixtures.sql` - five synthetic completed assignments for Learner A1 (needs the p85 isolated schema and users, see `supabase/preview/README.md` on the monitoring branch) plus a table that schedules each result.
- `gateway.mjs` - password login, `/rest/v1` passthrough, **no `/realtime`** (so realtime never delivers), a scheduler that saves a fixture's result after its delay, and a small `/harness` page to see state and re-arm.

A fixture's delay starts the first time its owner loads the assignment. The scheduler is the only writer.

| Fixture | Starts as | Then |
| --- | --- | --- |
| 1 | pending | completed 20s after you open it |
| 2 | processing | completed 100s after you open it (the ED 24 shape: stale about two minutes) |
| 3 | processing | failed 25s after you open it |
| 4 | completed (scores saved) | control: nothing to wait for, no polling |
| 5 | processing | never saved: polling stays bounded |

Run: `ACCOUNTS=<accounts.json> PORT=55494 REST=<postgrest url> node gateway.mjs`.
