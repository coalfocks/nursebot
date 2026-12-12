# p85mon: PR 85 Monitoring in the real learner flow (isolated preview)

Synthetic only. Disposable containers; nothing here touches a shared or production database. Authored wording is PLACEHOLDER.

Learner path: **Test Rooms → Start session (Room SYN-LD05A) → Open EMR → Overview → Open monitor**.
"Open monitor" (src/features/emr/monitoring/OpenMonitorAction.tsx) appears on the EMR Overview only when the server says
Monitoring is enabled for this learner's attempt (the same `/meta` check that shows the Monitoring tab).

| Piece | Where |
| --- | --- |
| Postgres 15 `p85mon-db` | 127.0.0.1:55701 — `base-schema.generated.sql` + migration `20261212140000_emr_monitoring_server_state.sql` + `standins.sql` + `seed.sql` (`init.sql` from the p85 stack first) |
| PostgREST `p85mon-rest` | 127.0.0.1:55702 (network `p85monnet`) |
| `monitoring-gateway.mjs` (PR 85, unchanged) | 127.0.0.1:55703 — `/auth/v1` synthetic login, `/rest/v1`, `/monitoring/v1` |
| `front.mjs` | 127.0.0.1:55704 — static build (SPA fallback) + `/api/*` → gateway, same origin |
| Funnel | `/p85mon` → 127.0.0.1:55704 |

`standins.sql` replaces the Test Rooms prerequisites (published MAR version, manual MAR readiness, test-user assignment
creation) with preview-only functions of the same signatures, so the real Test Rooms page creates a real
`student_room_assignments` row for the test_user. It is NOT the real MAR packet logic.

Build: `VITE_SUPABASE_URL=<origin>/p85mon/api VITE_SUPABASE_ANON_KEY=<anon> VITE_EMR_MONITORING_API_URL=<origin>/p85mon/api/monitoring/v1 npx vite build --base /p85mon/`
(`App.tsx` routes under `import.meta.env.BASE_URL`; the default `/` build is unchanged).

QA: `ACCOUNTS=~/p85mon-backend/accounts.json SHOTS=<dir> node supabase/preview/emr-flow/qa.mjs <origin>/p85mon` (resets test state first).
Reset by hand: `docker exec -i p85mon-db psql -U postgres < supabase/preview/emr-flow/reset.sql`.

Tear down:
```
tailscale funnel --https=443 --set-path=/p85mon off
kill $(cat ~/p85mon-backend/front.pid) $(cat ~/p85mon-backend/gateway.pid)
docker rm -f p85mon-rest p85mon-db && docker network rm p85monnet && rm -rf ~/p85mon-backend
```
