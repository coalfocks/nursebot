# p89fm: learner fetal monitor layout preview (isolated, synthetic data only)

This is a presentation-only change to the learner Monitoring strip (`src/features/emr/monitoring/MonitoringChart.tsx`,
`chartLayout.ts`, `EmrMonitoringTab.tsx`). Signals, timing, prompts, scoring, case data, the monitoring config and the
freeze-at-Case-Start behaviour are not changed. The rendered sample series match main exactly; the
`MonitoringChart.layout.test.tsx` "data series identity" tests check this against a fixture generated from unmodified
main e7ea641 (`__fixtures__/chartSeries.main-e7ea641.json`, recipe in `gen-series-fixture.main.tsx.txt`).

Nothing here touches a shared or production database. Nothing under this directory goes into `src/` or the production
bundle. The only Funnel path is `/p89fm`.

## The four plots
FHR, TOCO, maternal pulse and SpO2. The applied-support band that used to sit under SpO2 (the oxygen timeline plot) is
removed from the learner view. The applied-oxygen readout (`Support: …`) and the live SpO2 trace are kept. The
"Oxygen and oximetry timeline" block (with its Ordered/Applied list) is shown only when `allowTestOrders && oximetryEnabled`,
so learners do not see it by default. The Super Admin author preview still draws the band (`showSupportStrip`).

The top bar carries the interval key "10 s per division · 1 min bold · FHR 10 bpm/row". The FHR part only appears when the
fetal monitor is connected. At 250-300% zoom the key truncates (the full text is in `title`) so the Full screen button stays in the bar.
In full screen, history jumps (marks View, the page buttons, Return to live) scroll the strip back to the top.
In full screen while reviewing history the bar compacts (badge "Review", the clock keeps "Attempt time" only for screen readers
and in `title`, tighter gaps, "End of trace" for an ended trace) so the WHOLE key fits next to Return to live and Exit full screen at
731x411. Below ~700 px wide (250%+ zoom) it may still truncate.

Short viewports: the learner patient banner (`src/features/emr/learnerPatientBanner.ts`) is sticky at normal heights but
scrolls away at viewport height <= 524 CSS px (the monitor small-stack threshold: 490 px stack + 34 px bar), so it never
covers the tab strip or the Full screen button. ui-qa.mjs checks this with real mouse clicks (page.mouse.click at the element
centre plus elementFromPoint) after scrolling and after Exit full screen, at 731x411, 1280x720 and 512x288.

Learner chart staff identity (display only): for the learner and sandbox/test-user chart (any profile that is not
super_admin/school_admin) `src/features/emr/lib/staffIdentityRedaction.ts` masks staff names/emails as `[staff]` in note
titles and bodies and the Overview Delivery Note, and hides note author bylines (the system labels "Student" and
"Prior stage N (authored case)" stay). Stored notes, edit forms, audit fields and admin views are unchanged. The learner
Overview "Recent Vitals" card omits the Collected row (admin keeps it; the Vitals tab keeps every collection time).
seed.sql gives room 8901 an OB/GYN specialty, a delivery note and three notes with SYNTHETIC staff names
(Synthea Staffwell, Morrow Vantly, Torvin Pelsing, Quill Ashgrove, Kestrel Dunmore, *@example.test). `chart-qa.mjs`
checks learner A + test user B (redacted, no Collected row) and Super Admin + School 1 Admin (unchanged).
`qa/staff-redaction-mutations.py` checks that removing each guard fails a test.

## Preview
- URL: https://skribert.tail12cdf0.ts.net/p89fm/
- Sign-ins: `~/p89fm-backend/accounts.json` (mode 600; passwords are never printed or committed). Accounts:
  `p89fm.superadmin`, `p89fm.admin.school1`, `p89fm.learner.a` (student), `p89fm.testuser.b` (test_user),
  `p89fm.learner.c` (student, not started).
- Learner A: `/p89fm/emr?assignmentId=a8900000-0000-4000-8000-0000000000a1&roomId=8901` -> Monitoring tab. The room uses
  `fetalStart: connected`, so the strip runs from the start of the stage. reset.sh back-dates the attempt clock 12 minutes
  so a full 10-minute view is visible immediately.
- Postpartum check (fetal off): `assignmentId=a8900000-0000-4000-8000-0000000000a2&roomId=8902`.
- Test user B: `assignmentId=a8900000-0000-4000-8000-0000000000b1&roomId=8901`.

## Stack (backend dir `~/p89fm-backend`)
- `fm-db`: Postgres 15.3 on 127.0.0.1:55761.
- `fm-rest`: PostgREST v12.2.3 on :55762. It shares the private docker network `p89fmnet` with fm-db.
- `gateway.mjs`: :55763. It handles synthetic auth, passes REST through, and serves `/functions/v1/emr-monitoring/*` with the
  unmodified production router (`supabase/functions/emr-monitoring/router.ts` + `handlers.generated.mjs`, copied to `lib/`)
  in-process under `node --experimental-transform-types`.
- `front.mjs`: :55764. It serves the static `dist` and proxies `/api` behind the Funnel path `/p89fm`.
- The schema is the generated base schema plus stand-ins, then these migrations from main: case_started_at, the four
  emr_monitoring migrations and the vitals flowsheet.

Commands:
- Up (idempotent): `bash supabase/preview/fetal-monitor-ui/stack/up.sh`
- Reseed: `bash supabase/preview/fetal-monitor-ui/reset.sh`
- Rebuild: `OUT=~/p89fm-backend/dist.new bash supabase/preview/fetal-monitor-ui/build-preview.sh`, then
  `mv dist dist.bak-<ts> && mv dist.new dist`. For this build only, the router gets a `/p89fm` basename; App.tsx is
  restored on exit.
- Browser QA (headless Chrome, one flow at a time): `bash reset.sh && PW_CORE=<playwright-core dir> node ui-qa.mjs ~/p89fm-backend/accounts.json <outDir>`

## Teardown / rollback
- Teardown:
  1. Stop the processes: `kill $(cat ~/p89fm-backend/{gateway,front}.pid)`.
  2. Remove the containers and network: `docker rm -f fm-db fm-rest; docker network rm p89fmnet`.
  3. Run `tailscale funnel status`, then remove the path: `tailscale funnel --set-path /p89fm off`.
  4. Delete `~/p89fm-backend`.
- Rollback of the UI change: revert the branch commits. There is no migration, no data change and no config change.

## Not covered (honest list)
See the final report / PR notes. In short:
- Real browser zoom is emulated by a smaller CSS viewport plus deviceScaleFactor in headless Chrome.
- There is no real device testing, screen reader testing or Safari/Firefox testing.
- Auth is HS256 from the preview gateway, not Supabase Auth.
- The base schema is a generated subset.
