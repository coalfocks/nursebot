# Linked L&D stays (04 and 05, A → B → C): server carry-forward, private synthetic preview

**Status: phase 1. Authored on branch `feat/linked-ld-carry-forward`. Not applied to any shared or production database.**
Every handoff string, patient-state string and clinical rule here is a **PLACEHOLDER** until Connor supplies the wording and rules.

## What already existed (main `d08fe44`)
- `rooms.continues_from` (20250316) and Case Builder `continues_from_room_id` / `source_patient_id` (20261015050000): static, authoring-time lineage.
- EMR `getRoomLineage()` in `src/features/emr/lib/api.ts`: a later room shows earlier rooms' room-scoped rows.
- Room lifecycle rules (20261209160000). PR #85's A→B→C handoff is browser-only (not on main).

None of that is per learner: no gate, no freeze, no runs, no retakes. This migration adds exactly that and **reuses `continues_from`**:
a chain cannot be activated unless B continues from A and C from B, on one patient (`linked_validate_chain`). There is no second link.

## Design (migration `supabase/migrations/20261212200000_linked_case_runs_carry_forward.sql`)
| Table | Purpose |
| --- | --- |
| `linked_case_chains`, `linked_case_chain_stages` | Faculty chain: one patient, exactly three ordered rooms (04 = rooms 36/37/38, 05 = 39/40/41). |
| `linked_case_variants` | Faculty conditions for stage B/C that pick a handoff (`opening_note`, `team_care`) and patient state (`summary`, `vitals`) at open. A trigger rejects any other key, so a variant can never touch goals. |
| `linked_case_runs` | One learner + school + patient + chain + `run_no`. One active run per learner and chain. A retake is a new run. |
| `linked_case_stage_attempts` | One per (run, stage), its own `student_room_assignments` row. `snapshot` is frozen at open. `frozen` + `frozen_sha` are written once at completion. |
| `linked_case_ledger` | Append-only verified actions, unique by `(run_id, event_id)`. `kind` = order, mar, result or note. `origin` = learner, team, faculty or system. `parent_event_id` points MAR and result rows at the order's event id. |

Rules, all enforced in SQL (security-definer functions; tables are read-only to clients through RLS):
1. **Binding.** `linked_start_run` binds the run to the caller, the caller's school (it must match the chain's school) and the chain's patient. Record, open, complete and context calls reject other learners. MAR and result rows can only reference orders in the same run.
2. **Gate.** `linked_open_stage(run, k)` refuses `previous_stage_not_completed` unless stage k-1 of the same run is completed. Opening is idempotent.
3. **Freeze once.** `linked_complete_stage` snapshots the stage's own ledger rows into `frozen` with a sha256. Calling it again returns the same hash and changes nothing. A completed attempt and every ledger row are immutable (triggers). A completed stage accepts nothing new.
4. **Carry-forward.** `linked_stage_context(attempt)` reads only ledger rows with `stage_index <= this stage` in this run. B gets A. C gets A and B. It never sees later stages or another run.
   - **EMR**: orders (`pending`, started, held, given, refused, released), with `ordered_by`, `from_stage` and `at_elapsed_sec`; MAR events; **released** results with value, `released_in_stage` and `released_at_elapsed_sec`; signed notes.
   - **Nurse (narrower)**: `opening_facts` (the authored variant handoff and patient state, kept separate), `vitals`, and `carried_facts`: prior orders, who placed them, MAR events and signed-note titles. **Result values are never included.**
   - Unreleased results (`event = 'resulted'`) are filtered out before anything is built. EMR, nurse context and variant conditions never see them.
5. **Variants.** These are chosen once at open from the state at the end of the previous stage, using the latest order per subject. Conditions: `all` / `any` / `none` terms on `state`, `ever`, `origin` and `doses_given`. Example paths: learner vs team key order (04); ordered-only vs started-then-held (05).
6. **An order is not a dose.** Ordering writes no MAR row. A MAR event needs the order's event id and a legal transition (ordered/held→started; ordered/started/given→held; ordered/started/given→given; ordered/started/held→refused). `doses_given` counts only `given`.
7. **Dedupe by event id, never by name.**
   - Same event id with the same content: an idempotent replay (`already_recorded`, no row, no credit).
   - Same event id with different content: `event_id_conflict`.
   - A new event id with the same order name (a deliberate repeat CBC in B) is a distinct order with its own status.
8. **Team care never earns learner credit.** `origin` is set by the server. `linked_record` always writes `learner`. `linked_record_as` (super admin or service role only) writes team, faculty or system. `credit_eligible = (origin = 'learner')` is a CHECK constraint. `credit_evidence` in the context covers this stage's own learner rows only. `linked_learner_credit_evidence(run)` returns learner rows only.

## Tests
`supabase/tests/run-linked-ld-carry-forward.sh` runs fixture → migration twice (idempotent) → demo chains → `linked-ld-carry-forward.integration.sql` on a throwaway Postgres 15. It refuses non-local hosts.
```
docker run -d --name ld-scratch-pg --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55651:5432 postgres:15.3-alpine
PGHOST=127.0.0.1 PGPORT=55651 PGUSER=postgres supabase/tests/run-linked-ld-carry-forward.sh
```
The suite covers:
- authoring validation
- binding (cross-learner, cross-school, cross-run) and the ordering gate
- freeze-once idempotency
- B ⊇ A and C ⊇ A+B in both the EMR and the nurse context; no future data; no unreleased results
- carried pending orders, released results with timing, MAR changes and signed notes
- event-id dedupe, including a deliberate repeat CBC; nurse narrower than the EMR; team care earns no credit
- the 04 learner and team paths and the 05 ordered-only and started-then-held paths, each checked in C
- reload stability and retake isolation

## Preview files (synthetic only)
- `demo-chains.sql`: the two demo chains, rooms 36–41 and placeholder variants. Needs `-v school_id=<uuid>`.
- `preview-reset.sql`: **preview database only**. Wipes linked runs so the demos can be replayed.
- `gateway.mjs` + `viewer.html`: a minimal private test viewer. It runs the four scripted demos (`POST /viewer/api/demo/{04-learner,04-team,05-ordered,05-held}`) plus manual stage actions as the synthetic super admin. It binds 127.0.0.1 only. No public or tailnet URL in phase 1.
  Run: `ACCOUNTS=<p85 accounts.json> PORT=55664 REST=<postgrest url> node gateway.mjs`.
- `evidence/`: captured suite output (114 checks) and the viewer demo run on a disposable p85-schema clone (all four C paths, reload identical, retake = run 2).

## Teardown
Teardown only ever touches throwaway containers:
- `docker rm -f ld-scratch-pg` (test DB)
- `docker rm -f ldprev-db ldprev-rest` (viewer DB, if started)
- stop the `gateway.mjs` process

Nothing was applied to a shared project, so there is nothing to roll back there. A rollback file comes with the real migration PR.
