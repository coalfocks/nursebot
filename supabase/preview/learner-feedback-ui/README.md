# Preview: learner feedback UI against the guarded function (isolated, synthetic)

Private, disposable. Nothing here touches a shared or production system. The app build points at this gateway only.

Pieces
- `schema-ext.sql` + a `pg_dump` clone of the p85 synthetic schema + the guarded migration (`20261212180000`, candidate v6) in a throwaway Postgres (`p83ui-db`, 55631) with its own PostgREST (`p83ui-rest`, 55632). `service_role` bypasses RLS like Supabase.
- `seed.sql` (made by `make-seed.py` from `ui-fixture-gen.ts`, which runs the real function): five scenarios for Learner A1.
- `supabase/tests/feedback-harness/real-db/ui-backend.ts` (55633): the real guarded `generate-feedback` (candidate v6) with a stubbed model and the same JWT validation as the gateway.
- `gateway.mjs` (55634, Funnel path `/p83ui`): login, `/rest` passthrough, silent realtime, `/functions/v1/generate-feedback` proxied to the backend, and `/harness` (Super Admin) to reset scenarios and arm two synthetic network faults (lose the response / deny the retry).
- `harness-reset.sql` (apply after `seed.sql`, then `notify pgrst, 'reload schema'`): `preview_ui_reset_scenario` resets ONE scenario in one transaction (history-run delete + row restore, all or nothing); `preview_ui_scenario_receipt` / `preview_ui_scenario_list` read the live state and real run counts. The gateway re-arms a scenario's fault only after an independent read-back confirms the reset (0 runs, row equals `initial`, same `updated_at`); otherwise it reports failure and arms nothing.
- `harness-reset-qa.mjs`: API-level QA of the harness page (inline script parses), reset rollback / both-writes-fail / DB-unreachable, and the five scenarios. `ACCOUNTS=<accounts.json> node harness-reset-qa.mjs http://127.0.0.1:55634 https://<funnel>/p83ui/harness` (injects temporary failing triggers into `p83ui-db` only and drops them).
- `ui-qa-display.mjs`: headless-Chrome QA of the learner review display (all five scenarios, each with (a) the normal view, (b) print to PDF with the PDF text extracted and checked, (c) a page reload): one review button, the "not scored" explanation in print, the specific refused-retry message after a reload, 0/5 kept distinct from ungraded. `ACCOUNTS=<accounts.json> HOST_MAP=<funnel public ip> node ui-qa-display.mjs <draft-app-url> http://127.0.0.1:55634`. It resets each scenario through the harness before using it.
- Harness URL: `https://<funnel>/p83ui/harness`.
- App build: current main d08fe44 (PR #86) + PR 83, `VITE_SUPABASE_URL=<funnel>/p83ui`, draft Netlify deploy (never `--prod`).

Scenarios (Learner A1): 1 failed opener then Retry; 2 genuine 0/5; 3 lost response with the result saved; 4 denied retry (synthetic 403); 5 saved 4/3 control.

Teardown: `tailscale funnel --https=443 --set-path=/p83ui off`; stop `gateway.mjs` and `ui-backend.ts` (pids in `~/p83ui-backend/*.pid`); `docker rm -f p83ui-rest p83ui-db; docker network rm p83ui-net`.
