# Guarded-commit tests on a real (throwaway) Postgres

Runs the real `generate-feedback` source against a throwaway Postgres + PostgREST with a stubbed model, so the
row lock, the guards and the one-transaction commit are exercised for real. Synthetic data only; nothing touches
Supabase, OpenAI or any shared database.

```
supabase/tests/feedback-harness/real-db/up.sh                    # docker: pgg-db (55611) + pgg-rest (55612)
deno run -A supabase/tests/feedback-harness/real-db/run.ts supabase/functions [--json out.json]
supabase/tests/feedback-harness/real-db/down.sh
```

`schema.sql` is a minimal stand-in schema; `up.sh` then applies the real migration
`20261212180000_feedback_guarded_commit.sql` unchanged. To see the behavior before the fix, point `run.ts` at an
older checkout of `supabase/functions` (it fails the overlap/stale-read scenarios by design).

`lab.ts` + `lab.html` are an interactive preview of the same thing (pick a starting review, request and mid-flight event; compare pre-fix vs. fixed).

Scenarios: ordinary retry on every saved-result shape (scores, legacy grade incl. 0, debrief, nurse feedback, completed unscored, saved no-activity even when activity arrives later); a result arriving mid-retry; overlapping requests; stale opener read; failing retry; genuinely empty opener (single + overlapping); who may regrade (learner/anonymous/other-school admin refused 403 or 401; super admin, same-school admin and service role allowed), including through rerun-assessments end to end; atomicity both ways; comments-only merge; RPC grants. `harness.ts` is the shared stub backend (model, auth, PostgREST proxy).
opener-only read; failing retry; saved no-activity review (still empty / activity arrived); genuinely empty
opener (single and overlapping); explicit admin regrade; atomicity in both directions; comments-only merge; RPC grants.
