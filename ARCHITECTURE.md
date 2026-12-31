# Nursebot / EMR Simulation – Architectural Overview

## High-Level
- Vite + React + TypeScript front-end (`src/`), Tailwind for styling.
- Supabase provides auth, Postgres, storage, and Edge Functions.
- Domain: EMR simulation with patients, rooms, assignments, labs, vitals, orders, and a nurse chat.
- No automated tests; linting via `npm run lint`.

## Key Domains & Data Flow
- **Patients/Rooms**
  - Patients link to rooms; room carries scenario metadata (nurse/EMR context, expected diagnosis/treatment, goals, difficulty, progress note, completion hints, orders config).
  - `src/features/emr/lib/api.ts` wraps Supabase CRUD and scope filtering (baseline/room/assignment) for patients, notes, labs, vitals, orders.
  - `PatientSidebar` + `EmrDashboard` render patient list and tabs (overview, vitals, notes, labs, orders).
- **Assignments (students)**
- `student_room_assignments` drive student views.
- `AssignmentView.tsx` embeds EHR tabs (non-admin) alongside nurse chatbot; scopes labs/orders to assignment + room; refresh tokens keep Labs in sync.
- `StudentDashboard.tsx` lists assignments/rooms; PDF viewers for case docs.
- Assignment rows also store `completion_hint_views`, which records when a student explicitly reveals an optional completion hint before submitting the final progress note.
- **Orders & Labs**
  - UI: `OrderEntry` to place orders; `OrdersManagement` lists active/all orders.
  - STAT labs and manual “Generate AI Labs” call Supabase Edge Function `lab-results` with rich context (patient, room, assignment, clinical notes, vitals, prior labs, current orders, room EMR/nurse context, expected diagnosis/treatment, goals, difficulty, objective, progress note, completion hint). Results are saved to `lab_results`; Labs tab refreshes. Fallback to local generator only on error.
  - Lab templates mapped from order names (`resolveLabTemplates` in `aiLabGenerator.ts`) to select appropriate tests.
  - Pending/non-STAT labs are not auto-generated.
- New UI assignment orders capture the legacy `ordered_by` role label from the authenticated placing account only when its profile is a student/test user and it owns the assignment. Baseline/room and administrator-authored labels retain their existing behavior. Missing identity or ownership evidence remains unrecorded. This client capture is not an immutable security-grade actor audit trail: `ordered_by` is mutable text and contains no actor UUID. Durable server-owned provenance remains tracked separately; do not backfill historic authorship or relax evaluation evidence safeguards.
- **Medications**
  - MAR admin authoring first reads an existing manual packet at the exact patient/room/case-version scope, even when the automatic MAR schema is ready. A confirmed empty manual packet may use the automatic baseline; packet read failures are displayed and never silently replaced by another source.
  - Existing manual entries (including fractional prior-hour timing) save through the revision-checked manual packet RPC. Admins see the full 72-hour authoring window by default; assignment snapshots remain pinned and read-only, so author edits do not rewrite existing attempts. Opening a chart never generates or saves MAR content.
  - Order picker pulls from `ordersData.ts` which now merges a CSV-driven set of ~360 meds (`generatedMedicationOrders.ts`) with the legacy 5 meds; deduped by name. Med entries carry routes, frequencies, default dose text, and renal/hepatic notes as instructions.
- **Vitals**
  - UI: `VitalSignsComponent`.
  - “Generate” calls Supabase Edge Function `vitals-generator` with the same rich context; saves to `vital_signs`. Fallback to local generator only on error.
  - Superadmins can optionally clamp generated vitals with min/max per parameter; superadmin saves are baseline (no assignment/room). Student views pull baseline + room/assignment-scoped rows via `emrApi.listVitals`.
- **Custom Overview & Images**
  - Custom overview sections on the dashboard support text/image; images now render larger and include a size slider per section (200–900px max height).
- **Clinical Notes**
  - `ClinicalNotes` fetch/add notes scoped by room/assignment/baseline; stored in `clinical_notes`.

## AI / Edge Functions
- **lab-results** (`supabase/functions/lab-results`): OpenAI-backed lab generation; supports batch tests with context; returns JSON labs. Used by STAT labs and manual AI labs.
- **vitals-generator** (`supabase/functions/vitals-generator`): OpenAI-backed vitals generation; returns JSON array of vitals.
- **chat** (`supabase/functions/chat`): Nurse chatbot backend used by `ChatInterface`.
- **generate-case-package** (`supabase/functions/generate-case-package`): Admin case-builder generator that turns a structured blueprint into a previewable v2 package for patient demographics, EMR artifacts, event context, orders, bedside interaction, nurse-chat rules, and hidden evaluation data.
- **patient-chat** (`supabase/functions/patient-chat`): Bedside patient conversation backend. It returns patient replies without writing to the main nurse-chat timeline, so bedside Q&A stays separate from nurse messages.
- **superadmin-report** (`supabase/functions/superadmin-report`): Curated operations wrapper that verifies `profiles.role = 'super_admin'` before returning cross-school summary/report data plus assignment evaluation rows joined with student/assigned-by profiles.
- Local generators (`aiLabGenerator.ts`) remain as fallbacks only.

## Chatbot
- `components/ChatInterface.tsx` subscribes to `chat_messages` by assignment. Generates initial prompt from room role/style/context (`lib/openai.ts`) and calls `chat` Edge Function for completions. Links to patient by roomId when available.

## Room Configuration
- `RoomEditor.tsx` (admin) manages room metadata: role/style, nurse context, EMR context (`emr_context`), expected diagnosis/treatment, goals, difficulty, objectives, progress note, completion hints, orders config, PDFs. Seeds initial labs/vitals when linking/creating patient (legacy).
- `CaseBuilder.tsx` (admin) captures v2 case blueprints, generates preview packages, regenerates individual package sections, and publishes generated packages into live rooms. Published rooms retain a nullable `case_blueprint_id`; a partial school/blueprint unique index makes repeat or concurrent publication reuse the same room. `rooms.emr_context` stores only an explicit learner-facing patient/EMR/event/orders allowlist under `source = case-builder-v2`; nurse and patient conversation prompts stay in their dedicated columns, and hidden evaluation content is excluded. Room-scoped generated notes are created for the linked EMR patient when structured identity data satisfies the patient schema.

## Scope & Persistence Rules
- Baseline (super admin) orders/labs/vitals save without assignmentId; roomId as applicable.
- Room-config orders/labs scoped to that room.
- Historical (baseline) lab sets: rows sharing `lab_results.baseline_set_id` form one set; legacy rows without an id are grouped by stored collection time. A set's learner-facing timing is `baseline_relative_offset_hours` (whole hours prior, 0-720), falling back to legacy per-row `relative_offset_hours`. The Labs grid shows that timing once in the set's column header (editable by super admins, e.g. "12 hours prior") and hides per-result collection/result times for baseline labs; simulation-ordered (room/assignment) labs keep per-result times. Relabelling a set only updates the offset (and assigns an id to a legacy set); values and stored timestamps are never rewritten. Logic lives in `src/features/emr/lib/labSets.ts`.
- Student assignment orders/labs/vitals scoped to that assignmentId + roomId; do not leak to other rooms/assignments.
- Student completion progress notes are stored in `clinical_notes` with `override_scope = 'assignment'` and the current `assignment_id`; they must not be saved as baseline/room-scoped notes.
- Each new `student_room_assignments` row receives an immutable `scenario_baseline` JSON snapshot of its room (versioned with `scenario_baseline_version`). Assignment-scoped runtime context overlays this snapshot on the live room; legacy assignments with no snapshot safely fall back to the live room.
- Assignment completion is explicit via the completion modal in `ChatInterface`: save `student_room_assignments.status = 'completed'` together with `completed_at` and `student_progress_note`, then append an assistant `<completed>` marker message. Assistant free-form replies must not auto-complete assignments.
- Completion hints in the finish-case modal are hidden by default; revealing one records a timestamp in `student_room_assignments.completion_hint_views`, and evaluation includes the viewed hints as part of grading context.
- Test users create self-serve room sessions (assignment-scoped) for sandboxing; reset clears assignment-scoped labs, orders, vitals, notes, imaging, and chat for that user.
- Context sent to AI includes patient info, room/assignment ids, clinical notes, vitals, prior labs, current orders, and room metadata (emr_context, nurse_context, expected diagnosis/treatment, goals, difficulty, objective, progress note, completion hint).
- Room creation seeds initial labs; vitals seeding is still manual (via baseline edits/AI). If you need initial vitals at room creation, add an insert into `vital_signs` using `emr_context.initial_vitals`.

## Post-case teaching

Migration `20261229163500` creates an empty private catalog and a table for assignment copies. No case text ships with the migration. Only the database owner should load separately reviewed releases. Keep the schema outside the exposed API schemas. Never put teaching copy into room goals, scenario snapshots or grading inputs.

- Each release identifies one room, its owning school and patient, the assignment version, and one manual or automatic medication record (MAR) source and content hash. Compute the room fingerprint in PostgreSQL using `encode(sha256(convert_to((to_jsonb(room) - 'updated_at')::text, 'UTF8')), 'hex')` in the same time zone used for assignment creation. Independently verify linked chart data before release. The room hash covers only fields in the room snapshot.
- On a new insert in the `assigned` state, the trigger copies the title and paragraphs only for an eligible learner, a matching room snapshot and exactly one matching MAR snapshot. Existing assignments are never backfilled. Changes to the catalog affect only later inserts. A missing or ambiguous snapshot leaves the assignment without this extra text.
- On a completed review, the screen and print sheet use `get_completed_assignment_teaching` to read the assignment copy. The RPC requires the same learner and school, a saved review or score component, and no technical or no-activity exclusion. Older reviews and failed lookups retain their saved goals. The feature never recalculates a score.
- Run `supabase/tests/assigned_teaching.integration.sql` in a fresh disposable cluster only. The test creates roles and commits migrations. The rollback in `supabase/rollbacks/20261229163500_assigned_teaching_rollback.sql` removes the trigger and read path while keeping both private tables. Re-enable by restoring only the functions, grants and trigger.

## Commands
- Dev: `npm run dev`
- Lint: `npm run lint`
- Build: `npm run build`
- Preview: `npm run preview`
- Legacy room migration: `npm run migrate:case-blueprints -- --dry-run` to inspect, then optionally `npm run migrate:case-blueprints -- --generate` after the `generate-case-package` function is deployed.
- Supabase functions (serve): `npx supabase functions serve <name>`
- Supabase functions (deploy): `npx supabase functions deploy lab-results vitals-generator chat generate-case-package patient-chat ...`

## Front-End Structure
- `src/pages/` routes (EmrDashboard, AssignmentView, StudentDashboard, admin screens).
- `src/pages/SuperAdminPortal.tsx` is a non-advertised route (`/superadmin/portal`) that consumes `superadmin-report`; route and backend both enforce superadmin-only access.
- `src/features/emr/components/` EMR UI (Orders, Labs, Vitals, Notes, PatientSidebar, UI primitives).
- `src/features/emr/lib/` API wrapper, types, local generators, orders data.
- Global styles: `src/index.css` (medical-grid layout, scroll behavior).

## Notable UX/Layouts
- EMR grid: sidebar scrolls independently; main content scrolls.
- Student AssignmentView: side-by-side nurse chat + EHR tabs (no admin controls).
- Labs tab auto-refreshes after STAT orders and manual AI generation.

## Environment & Secrets
- Front-end env: `.env.local` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, etc.).
- Edge Functions: `OPENAI_API_KEY` required; set via `supabase secrets set`.
- Service scripts: `SUPABASE_SERVICE_ROLE_KEY` as needed.

## Super Admin school management

School creation is independent of invitations. The server uses the audited creation function introduced in 20261214200000. The later 20261216003000 migration retains that name and return format and checks that both the school and audit writes took effect. Confirm the migration ledger before rollout. Do not reapply the older constraint after enabling deletion.

Only a verified Super Admin may request removal of an unused school. The service checks the ID, name, slug, references and audit under lock. Removing an unused school preserves its creation history. A stale or unconfirmed response requires checking the directory before trying again. The migration does not remove existing schools or change any assignments.

For isolated SQL tests, apply the fixture in supabase/tests/fixtures/school-lifecycle-schema.sql to a disposable database, then migrations 20261015014836, 20261113150551, 20261214200000 and 20261216003000 in order, followed by supabase/tests/school-lifecycle.integration.sql.

### Teaching chart demographics

Migration 20261218140500 adds an optional course profile. No charts are enrolled by the migration. Super Admin can preview a reviewed JSON array in Patients and apply once across shared charts using enroll_teaching_charts. Each entry has patient (UUID), rooms (all forward room IDs, sorted), label, dob (expected date), age (years), months for infants and optionally expected and kg for a weight correction. The server compares the exact old values, retains the prior DOB and fallback weight and records its activation time. Never add an enrollment file to source control.

At case start the displayed DOB is derived from the authored age and calendar day in Phoenix. Infant dates shift by calendar months. Profiles are read without an annual write. Older attempts use the previous demographics. Vitals precedence is unchanged. No assignment, note, or prompt updates.

### Admission series for overlapping Room 401 import
Migration 20261222020000 adds an initially empty opt-in. The Vitals editor retains all source columns. Super Admin can select the reviewed admission series for future starts only. The server compares all current source IDs at activation, then verifies the exact ordered IDs, room, learner, patient and Case Start on each attempt. Both Overview and Vitals use emrApi.listFlowsheetVitals. Any source change or unavailable confirmation retains the full import. Case-relative intervals are display-only. No authored measurements or saved attempts are overwritten.

### Opening imaging and stage history

The Super Admin editor publishes room and patient specific revisions through
emr_opening_history_for_case. Apply 20261222030000 first. The empty table changes
no cases. Only the chart editor publishes. Reopening verifies the new revision.
A school may read eligible shared histories. A learner reads only their own
started encounter at the version current at its start. Study offsets are in
minutes before simulation start, keyed to reported, completed, non-attempt
studies. Pending reports stay pending. No persisted calendar time sets the label.
Stage 05 C alone can display its exact authored induction order as discontinued.
Shared orders, MAR, prompts, signed work, and imaging records are never rewritten.
Reverse the client first for rollback. Preserve the revision table and revert
by publishing corrected history for future starts. Simulated physician consult
aliases are display-only and leave learner and non-physician attribution intact.

Opening study snapshots are original synthetic teaching images in public/teaching-scans.
They contain no identifiers. Reuse a normal view only for compatible normal reports.
The viewer matches normalized complete report text and room, requires a versioned
offset or a published prior read, and defers to uploaded images. A changed report
requires review and a new mapping. The client index is presentation only. The
server independently intersects requested timing with eligible orders and
studies. Run supabase/tests/opening-history.mjs with @electric-sql/pglite in an
isolated test environment. It creates only an in-memory synthetic database.

The MAR waits for the assignment status and version before mounting its reader.
Confirmed missing snapshots retain their original warning. Order rows omit
unverified timestamps and do not infer pending results from active imaging orders.
Only the exact ED 24 opening film after timing publication uses the admission
symptoms for its displayed indication. Older attempts and source reads stay intact.

Room 404 chest requests reuse the saved completed film instead of creating an
AI-generated duplicate. Imaging titles and generic X-ray instructions must identify
chest anatomy in both client and opening-history RPC gates; unrelated X-rays do
not unlock it. An already-visited Orders panel stays mounted across tab changes,
while account/chart/attempt/access changes still invalidate its write token.
The function-only chest gate migration does not modify saved chart or attempt rows.
