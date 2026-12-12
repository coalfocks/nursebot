# Linked L&D stays (04 and 05, A → B → C): server carry-forward, private synthetic preview

**Status: phase 2 (private synthetic preview). Branch `feat/linked-ld-carry-forward`. Not applied to any shared or production database.**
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
- `viewer-qa.mjs`: headless browser QA of the viewer page (`EXPECT=bug|fixed`).
- `evidence/`: captured suite output and the viewer demo run on a disposable p85-schema clone (all four C paths, reload identical, retake = run 2).

## Phase 2 (2026-12-12)
**Blocker fixed: historical stages are read-only.** On the phase-1 viewer, with B open, selecting completed A and pressing "Sign a note" wrote the note into B (the button always targeted the open attempt). Reproduced in a headless browser (`evidence/browser-qa-bug/`), then fixed in both halves:
- **Server** (`linked__record`, checked first, replays included): a write lands only in the **open stage of an active run**. Completed stage → `stage_not_open`; any stage of an abandoned/completed run or a stale id from before a retake → `run_not_active`. Applies to learner (`linked_record`) and team/faculty (`linked_record_as`) writes. A replay of an existing event id into a closed stage is rejected too (`already_recorded: true`, nothing written). `linked_complete_stage` also refuses stages of a non-active run (an abandoned run can no longer be "completed" through its open stage).
- **Viewer**: writes target the attempt of the *selected* tab and only when that tab is the open, latest stage of the active run. Completed and abandoned tabs render a read-only panel with no write controls. Changing learner or chain, or starting a retake, clears the tab, the draft note and cached stage data; in-flight responses from a previous selection are dropped.
- **Frozen A**: tests assert A's `frozen_sha` and a recomputed sha of A's live ledger rows are identical before and after every write attempt (UI and direct calls), and after abandon + retake.
- **Mutation check**: removing the guard makes 15 checks fail (`evidence/mutation-guard-removed.txt`, run with `KEEP_GOING=1`); restored: all pass.

**Team narrative vs actual team orders** are separate sections in both views:
- `emr.team_narrative` / `nurse_context.team_narrative`: the variant handoff text (`opening_note`, `team_care`), flagged `kind: narrative`, `counts_as_order: false`, `credit_eligible: false`. It never creates an order, never feeds variant conditions, never earns credit (tested with a narrative-only variant that *says* the team gave a dose: no order, no MAR, no credit, C falls to `c-default`).
- `emr.team_orders` / `nurse_context.team_orders`: ledger rows with origin team/faculty/system only.
- Unchanged per Connor: nurse sees result **status only** (no values) and signed-note **titles only**.

**Actor is never inferred from `ordered_by`.** Actor = the server-set ledger `origin`. Orders now expose `origin` explicitly; nurse facts and credit use it. `ordered_by` in the output is a display alias of origin, never read back. Tests: payload `ordered_by`/`actor`/`origin` claims change nothing; a static check confirms no `linked_*` function reads an `ordered_by` field or a payload actor/origin.

**Later integration (documented only, nothing built against shared data):** verified learner actions should be fed from `medical_orders` by **source id** and the **authenticated assignment owner** first, then the MAR (`mar_administration_events`) by **order id**. Never infer the actor from `medical_orders.ordered_by`. `ledger.source_ref` holds the source id.

**Room protections unchanged:** rooms 36–41 cannot be deleted while a chain uses them (FK `on delete restrict`; checked in section 12). The room-lifecycle suite (`room-lifecycle.integration.sql`) still passes on its own scratch DB.

### Counts
- SQL suite: 114 (phase 1) → **153** (all ok). New: write-target guard (abandoned, stale-after-retake, completed-while-B-open, team writes, replays), frozen-hash before/after, narrative vs team orders, actor-from-origin, room protection.
- Browser QA of the viewer page (`viewer-qa.mjs`, headless Chrome, one worker): old build `EXPECT=bug` 2/2 (bug reproduced); fixed build `EXPECT=fixed` 17/17 locally and 17/17 through the Funnel URL (`evidence/browser-qa-fixed/`, `evidence/browser-qa-funnel/`, screenshots included).

### Private viewer
`https://skribert.tail12cdf0.ts.net/p83ld` (also `/p83ld/`, `/p83ld/viewer`, `/p83ld/viewer/`: all serve the page; no redirects). It is on the public Tailscale Funnel like `/p83g` and `/p83ui`: a path proxied to the localhost-bound gateway on `127.0.0.1:55664`, backed by the disposable `ldprev-db` / `ldprev-rest` containers. Synthetic data only; sign in with the p85 synthetic Super Admin. `/viewer/api/*` (except `meta`) needs that Super Admin token.
The page shows build evidence (migration, suite, demo, gateway and viewer sha256; suite, mutation and browser-QA counts) and offers: 04 learner vs team, 05 ordered vs started-then-held, C side by side for each, reload stability, retake isolation, and the read-only history check, plus manual control with read-only historical tabs.

## Teardown
Teardown only ever touches throwaway containers:
- `docker rm -f ld-scratch-pg` (test DB)
- `docker rm -f ldprev-db ldprev-rest` (viewer DB, if started)
- stop the `gateway.mjs` process (`kill $(cat ~/ldprev-viewer/gw.pid)`)
- remove only the viewer route: `tailscale funnel --https=443 --set-path /p83ld off` (leave the other routes alone; check `tailscale funnel status` afterwards)

Nothing was applied to a shared project, so there is nothing to roll back there. A rollback file comes with the real migration PR.

## Phase 3 (2026-12-12): opening handoff history comes from the ledger, frozen at open
**Bug (Connor, hosted A2 retakes), reproduced on the pre-fix build** (`evidence/phase3/repro-before-fix.txt`, fresh runs):
- Room 04, no order in A and the first order in B: C opened with "the learner placed the key order in **Stage A**".
- Room 05, ordered and started in A, then held in B: B opened with "**no key order** was placed in Stage A" and C with "started in **Stage B** and then held". The MAR itself was correct.

**Root cause:** the opening text was the faculty variant's `opening_note`, chosen by conditions on the *latest state* of the subject. The stage names and "no order" were hard-coded in the variant wording, not read from the learner's ledger.

**Fix (migration 20261212200000, preview only):**
- `linked_case_history_templates`: a faculty-editable **history placeholder per order subject** (`{history}` token, `wording = PLACEHOLDER`). It is edited through `linked_set_history_template` (super admin or service role only) and from the viewer.
- `linked__history(run, upto)` reads **this run only** and **completed stages ≤ upto** only. When B opens it reads A; when C opens it reads A and B. Rows are grouped **by order event id**. Entries are in **ledger sequence** (`ledger.id`), never by name or timestamp. The actor is the server-set `origin`, never `ordered_by` or a payload field. Statuses are carried as recorded: ordered / started / held / administered (dose given) / refused / result released (value in chart only). Unreleased results are excluded and no values are shown. Learner-placed and team-placed orders are separate sections, and the history is never credit. "no order" appears **only** when the subject has no order in the covered stages.
- **Freeze on open:** `linked__open_stage` stores `opening_history` and its `opening_history_sha` once. Both are immutable (attempt guard). `linked_stage_context` returns the stored copy as `opening_handoff` (EMR level) and `nurse_context.opening_handoff`, and never regenerates it. Template edits and later ledger rows don't rewrite an opened stage. A retake generates from its own run.
- **Variants** still select patient state (summary, vitals) and the separate team narrative. Their `opening_note` wording no longer asserts any order history. Goals are untouched. The MAR logic is unchanged.

Example output (fresh runs, disposable DB, `evidence/phase3/repro-after-fix.txt`):
- 04 B: `[PLACEHOLDER] Key order history: no order`
- 04 C: `... Order repro-b-key (key order): B — learner ordered.`
- 05 B: `... Order repro-a-key (key order): A — learner ordered; A — learner started.`
- 05 C: `... Order repro-a-key (key order): A — learner ordered; A — learner started; B — learner held.`

**Tests:** SQL suite 153 → **195** (all ok). The new section 13 covers:
- the 04 and 05 examples
- learner vs team sections
- grouping by order id, including repeats and retries
- ledger order with tied and backwards timestamps
- results as status only
- freeze (reloads, template edit, an injected later ledger row, update blocked)
- retake and abandoned-run isolation
- completed-stage-only scope
- actor from origin

Three phase-2 assertions on the old variant wording were rewritten to assert the ledger history.

**Mutation checks** (`evidence/phase3/mutations/`, `mutate.py`, run with `KEEP_GOING=1`; restored: 195 ok):

| Mutation | Checks that fail |
| --- | --- |
| ledger order → `elapsed_sec` | 1 |
| stage bound removed | 1 |
| completed-only removed | 2 |
| freeze → live regeneration | 3 |
| "no order" unless a learner order was placed in the last stage | 4 |
| actor from `ordered_by` | 2 |

**Browser QA** (`viewer-qa-phase3.mjs`, headless Chrome, one worker, `capped`): 15/15 locally and 15/15 through `/p83ld`. The phase-2 `viewer-qa.mjs` also passes, 17/17 locally and through `/p83ld`.

## Phase 4 (2026-12-12): concurrency-safe run transitions (two tabs / sessions)
**Bug (Connor, two sessions on 7a54b1c), reproduced** with real overlapping transactions (`evidence/phase4/overlap-before-fix-7a54b1c.txt`, 55 of 97 checks fail):
- Session 1 holds `abandon` uncommitted while session 2 completes the stage. For **A/B** the complete did not wait: it read a stale `active`, froze the stage and finalised the assignment. The run then ended abandoned with that stage completed. For **C** the complete waited only at the run UPDATE, then overwrote the committed abandon: `run: completed`.
- Two simultaneous `linked_start_run` calls: the second hit `duplicate key ... linked_case_runs_chain_id_learner_id_run_no_key`. A start racing an uncommitted abandon or C-complete returned the **closing** run.

**Fix (migration 20261212200000, preview only).** Every function uses one lock order: `pg_advisory_xact_lock(linked__run_key(chain, learner))`, then the run row `FOR UPDATE`, then the attempt row `FOR UPDATE`. The order is documented in the migration header.
- `linked__lock_run(run)` takes the first two locks. `linked__open_stage`, `linked__record`, `linked_complete_stage` and `linked_abandon_run` all use it.
- `linked_complete_stage` **re-checks the run under the lock**: it must still be active and must be the attempt's run. Otherwise it returns `run_not_active` and writes nothing: no freeze, no assignment change, no run change. The freeze, the assignment and the C transition run in one all-or-nothing block. The C transition is guarded: `UPDATE ... WHERE status = 'active'` plus a row-count check.
- `linked_abandon_run` locks and re-checks the run. Its results:
  - active → `{abandoned: true, changed: true}`
  - already abandoned → `{abandoned: true, changed: false}` (idempotent)
  - completed → `{abandoned: false, changed: false, reason: run_completed}`, no change
  - another learner's run → `not_your_run`

  Completed stages keep their frozen rows. The open stage stays open and its assignment is **not** finalised.
- `linked_start_run` takes the advisory lock **before** the active-run lookup, then locks the active row `FOR UPDATE`. A concurrent second start returns the run the first one created (`created: false`). A start that waits behind a close creates a fresh retake after a commit, or returns the still-active run after a rollback. It never returns a closing or closed run.
- `linked__run_guard` (trigger): a run's binding never changes, and a completed or abandoned run never changes again (defence in depth).

**Overlap tests** (`supabase/tests/linked-ld-overlap.integration.sql` + `run-linked-ld-overlap.sh`): **97 ok**. Each test uses two real backends via dblink, impersonated as PostgREST does. The holder runs `BEGIN; action` and the other session's call is sent asynchronously. The harness waits until `pg_stat_activity` shows that backend blocked on a lock (bounded at 5 s), then commits or rolls back the holder. Remote sessions use `lock_timeout` 6 s, `statement_timeout` 20 s and `deadlock_timeout` 200 ms, so a hang or deadlock becomes a FAIL. Coverage:
- S1: abandon held, then complete A/B/C.
- S2: complete held, then abandon A/B/C.
- S3: rollback paths both ways, idempotent abandon, double complete.
- S4: double start, double start after an abandon, 15 unsequenced bursts.
- S5: start racing an abandon or C-complete (commit and rollback), and start-first.
- S6: retake isolation after each close type.
- S7: record against complete, abandon and start in both orders, plus multi-call transactions. No deadlocks (`pg_stat_database.deadlocks = 0`).
- S8: fault injection for the guarded C transition, and the run guard.
- S9: static lock-order checks.

Final state for each commit order:

| Holder → waiter | Result |
| --- | --- |
| abandon → complete (A, B or C) | run **abandoned**; the complete returns `run_not_active`; stage open, no freeze, assignment `in_progress` |
| complete A/B → abandon | stage completed + frozen + assignment completed, then run **abandoned**; no later stage |
| complete C → abandon | run **completed**; abandon `run_completed`, no change |
| abandon / complete C → start | start waits; after commit: new run (run_no + 1); after rollback: same active run |
| start → abandon / complete C | start returns the run (active at that moment); the close then applies |
| start → start | one run; second caller gets the same id, `created: false` |

**Mutations** (`evidence/phase4/mutations/`, `mutate.py`, `KEEP_GOING=1`; restored: 97 + 195 ok):

| Mutation | Overlap checks that fail |
| --- | --- |
| complete without the run lock | 13 (S1/A, S1/B, S2/A, S2/B + static). S1/C still passes because the guarded C UPDATE holds. |
| ... and without the re-check | 13 (plus 1 in the main suite) |
| start without the advisory lock | 5: S4a, S4b, S4c duplicate key + static |
| start without `FOR UPDATE` (advisory lock kept) | 1, static only. Redundant: every closer also takes the advisory lock, so the start already waits. |
| C transition unguarded | 1: S8 gets an LD410 error from the run guard instead of a clean `run_not_active` |
| ... and no run guard | 4: S8 flips the run to completed |

The main suite is **195 ok** before and after. Browser QA on the updated preview (`evidence/phase4/browser-qa-*`, headless, `capped`, one flow at a time): `viewer-qa.mjs` 17/17 and `viewer-qa-phase3.mjs` 15/15, locally and through `/p83ld`.
The preview DB (`ldprev-db`) got the updated migration, and `linked_preview_reset()` was run, so earlier preview runs are gone. No rollback file yet: as with phases 1 to 3, it comes with the real migration PR.
