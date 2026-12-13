# Mutation checks: each mutation must make the targeted tests fail. Restores the file every time.
# ISOLATED p87vit PREVIEW ONLY. Usage: python3 -I mutation-checks.py <repo root>
import subprocess, sys, json, os
ROOT = sys.argv[1]
T = 'src/features/emr/lib/vitalSelection.test.ts src/features/emr/lib/vitalFlowsheet.test.ts src/features/emr/components/VitalsFlowsheet.test.tsx src/features/emr/components/VitalSigns.test.tsx src/features/emr/components/VitalsFlowsheet.isolation.test.tsx src/features/emr/lib/api.flowsheetIsolation.test.ts src/pages/EmrDashboard.overviewVitalsIsolation.test.tsx src/features/emr/lib/vitalSaveConfirmation.test.ts src/features/emr/components/VitalSigns.saveConfirmation.test.tsx src/features/emr/components/VitalsFlowsheet.saveConfirmation.test.tsx src/pages/EmrDashboard.overviewSaveConfirmation.test.tsx'
M = [
 ('latest-by-updated_at', 'src/features/emr/lib/vitalSelection.ts', "const byCollection = collectionMs(b) - collectionMs(a);", "const byCollection = (new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime()) || (collectionMs(b) - collectionMs(a));"),
 ('latest-ascending', 'src/features/emr/lib/vitalSelection.ts', "const byCollection = collectionMs(b) - collectionMs(a);", "const byCollection = collectionMs(a) - collectionMs(b);"),
 ('selector-ignores-active-attempt', 'src/features/emr/lib/vitalSelection.ts', "const scoped = assignmentId ? vitals.filter((vital) => vital.assignmentId === assignmentId) : [];", "const scoped: VitalSigns[] = [];"),
 ('format-zero-truthy', 'src/features/emr/lib/vitalSelection.ts', "typeof value === 'number' && Number.isFinite(value) ? String(value) : fallback;", "value ? String(value) : fallback;"),
 ('parse-zero-dropped', 'src/features/emr/lib/vitalSelection.ts', "  if (!text) return undefined;\n  const value = Number(text);", "  if (!text || text === '0') return undefined;\n  const value = Number(text);"),
 ('cell-zero-truthy', 'src/features/emr/lib/vitalFlowsheet.ts', "typeof value === 'number' && Number.isFinite(value) ? String(value) : null;", "value ? String(value) : null;"),
 ('exact-room-scope-off', 'src/features/emr/lib/vitalFlowsheet.ts', "!vital.flowsheetExactRoom || (context.roomId != null && vital.roomId === context.roomId);", "true;"),
 ('prospective-off', 'src/features/emr/lib/vitalFlowsheet.ts', "if (!context.assignmentId) return true; // authoring view: current heads", "return true;"),
 ('correction-heads-off', 'src/features/emr/lib/vitalFlowsheet.ts', ".filter((row) => !replaced.has(row.id))", ".filter(() => true)"),
 ('datatable-zero-dropped', 'src/features/emr/lib/vitalFlowsheet.ts', "if (typeof value === 'number' && Number.isFinite(value)) values[column] = value;", "if (value) values[column] = value;"),
 ('single-flight-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "if (!draft || roomId === null || inFlightKey.current || !signal) return; // single-flight", "if (!draft || roomId === null || !signal) return;"),
 # chart isolation guards (2026-12-13 isolation fix)
 ('iso-response-key-check-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "const isCurrent = (requestKey: string, signal: AbortSignal) => !signal.aborted && keyRef.current === requestKey;", "const isCurrent = (_requestKey: string, _signal: AbortSignal) => true;"),
 ('iso-read-key-check-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "const stale = () => seq !== loadSeq.current || signal.aborted || keyRef.current !== requestKey;", "const stale = () => false;"),
 ('iso-draft-key-scope-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "const addDraft = addState?.key === key ? addState : null;", "const addDraft = addState;"),
 ('iso-clear-on-key-change-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "    inFlightKey.current = null;\n    setEdit(null);\n    setAddDraft(null);", "    inFlightKey.current = null;"),
 ('iso-abort-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "return () => controller.abort();", "return () => undefined;"),
 ('iso-signal-not-passed', 'src/features/emr/components/VitalsFlowsheet.tsx', "await emrApi.listFlowsheetVitals(patient.id, assignmentId, roomId, { signal });", "await emrApi.listFlowsheetVitals(patient.id, assignmentId, roomId, {});"),
 ('iso-datatable-clear-on-switch-off', 'src/features/emr/components/VitalSigns.tsx', "  useEffect(() => {\n    setEditingVital(null);", "  useEffect(() => {\n    if (Math.random() > 2) setEditingVital(null);"),
 ('iso-datatable-all-identity-checks-off', 'src/features/emr/components/VitalSigns.tsx', "if (!requestIdentity.isCurrent(request)) return;", "", 'all'),
 ('failclosed-client-cutoff-off', 'src/features/emr/lib/vitalFlowsheet.ts', "if (!Number.isFinite(cutoff)) return false;", "if (!Number.isFinite(cutoff)) return true;"),
 ('failclosed-start-error-swallowed', 'src/features/emr/lib/api.ts', "    throw new AttemptStartUnavailableError();\n", "    return null;\n"),
 ('failclosed-retry-state-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "if (isAttemptStartUnavailable(error)) {", "if (false) {"),
 ('attempt-read-direct-table', 'src/features/emr/lib/api.ts', "      assignmentId\n        ? flowsheetRpc(", "      false\n        ? flowsheetRpc("),
 ('datatable-in-place-update', 'src/features/emr/components/VitalSigns.tsx', "if (isAdmin && typeof patient.roomId === 'number' && !editingVital.assignmentId) {", "if (false) {"),
 # Overview > Edit vitals late-response isolation (2026-12-13 overview fix)
 ('ov-all-post-await-checks-off', 'src/pages/EmrDashboard.tsx', "if (!isCurrentVitals(requestKey, signal)) return;", "", 'all'),
 ('ov-load-key-check-off', 'src/pages/EmrDashboard.tsx', "if (signal.aborted || vitalsKeyRef.current !== requestKey) return undefined; // late read for another chart", ""),
 ('ov-key-ref-not-updated', 'src/pages/EmrDashboard.tsx', "  vitalsKeyRef.current = vitalsKey; // updated during render", "  // vitalsKeyRef.current = vitalsKey; // updated during render"),
 ('ov-account-not-in-key', 'src/pages/EmrDashboard.tsx', "    accountId,\n    patientId: selectedPatient?.id ?? '',", "    accountId: null,\n    patientId: selectedPatient?.id ?? '',"),
 ('ov-clear-on-key-change-off', 'src/pages/EmrDashboard.tsx', "    vitalsInFlightKey.current = null;\n    setVitalsEditor(null);", "    vitalsInFlightKey.current = null;"),
 ('ov-abort-off', 'src/pages/EmrDashboard.tsx', "    void loadOverviewVitals(vitalsKey, controller.signal);\n    return () => controller.abort();", "    void loadOverviewVitals(vitalsKey, controller.signal);\n    return () => undefined;"),
 ('ov-overview-unkeyed', 'src/pages/EmrDashboard.tsx', "const overviewVitals = overviewVitalsState?.key === vitalsKey ? overviewVitalsState.vital : null;", "const overviewVitals = overviewVitalsState ? overviewVitalsState.vital : null;"),
 ('ov-editor-unkeyed', 'src/pages/EmrDashboard.tsx', "const vitalsEditor = vitalsEditorState?.key === vitalsKey ? vitalsEditorState : null;", "const vitalsEditor = vitalsEditorState;"),
 ('ov-notice-unkeyed', 'src/pages/EmrDashboard.tsx', "const vitalsNotice = vitalsNoticeState?.key === vitalsKey ? vitalsNoticeState.text : null;", "const vitalsNotice = vitalsNoticeState ? vitalsNoticeState.text : null;"),
 ('draft-dropped-on-error', 'src/features/emr/components/VitalsFlowsheet.tsx', "setEdit({ ...draft, status: 'editing', pending: undefined, unconfirmed: undefined, error: outcome.message }); // draft kept", 'setEdit(null);'),
 ('iso-datatable-late-save-check-off', 'src/features/emr/components/VitalSigns.tsx', 'const isCurrent = () => requestIdentity.isCurrent(request);', 'const isCurrent = () => true;'),
 ('ov-postsave-key-check-off', 'src/pages/EmrDashboard.tsx', 'const isCurrent = () => isCurrentVitals(requestKey, signal);', 'const isCurrent = () => true;'),
 ('ov-signal-not-passed', 'src/pages/EmrDashboard.tsx', 'readPendingVitalChart(pending, s), isCurrent, signal };', 'readPendingVitalChart(pending, s), isCurrent };'),
 ('ov-single-flight-off', 'src/pages/EmrDashboard.tsx', 'if (vitalsInFlightKey.current || draft.saving || draft.pending) return; // single-flight; unconfirmed: Recheck/Retry only', ''),
 ('ov-draft-dropped-on-error', 'src/pages/EmrDashboard.tsx', '{ ...prev!, saving: false, pending: undefined, unconfirmed: undefined, errors: [outcome.message] }', '{ ...prev!, values: {}, saving: false, pending: undefined, unconfirmed: undefined, errors: [outcome.message] }'),
 ('conf-fresh-read-off', 'src/features/emr/lib/vitalSaveConfirmation.ts', 'return readAndCheck(answered, deps, true);', "return { status: 'confirmed', row: { ...result.vital, previous: [], corrected: false } as never, rows: [], pending: answered };"),
 ('conf-response-identity-off', 'src/features/emr/lib/vitalSaveConfirmation.ts', 'if (!answered.returnedId || answered.returnedVersion === null) {', 'if (false) {'),
 ('conf-returned-id-ignored', 'src/features/emr/lib/vitalSaveConfirmation.ts', 'const byId = pending.returnedId ? all.get(pending.returnedId) : undefined;', 'const byId = undefined as VitalSigns | undefined;'),
 ('conf-version-match-off', 'src/features/emr/lib/vitalSaveConfirmation.ts', 'if ((pending.returnedVersion !== null && row.version !== pending.returnedVersion) || row.version !== expectedVersion) {', 'if (false) {'),
 ('conf-returned-version-only-off', 'src/features/emr/lib/vitalSaveConfirmation.ts', '(pending.returnedVersion !== null && row.version !== pending.returnedVersion) || ', ''),
 ('conf-exact-value-off', 'src/features/emr/lib/vitalSaveConfirmation.ts', 'if (mismatch) return unconfirmed(', 'if (false) return unconfirmed('),
 ('conf-zero-not-a-value', 'src/features/emr/lib/vitalSaveConfirmation.ts', "if (typeof stored !== 'number' || stored !== submitted) return column;", "if (typeof stored !== 'number' || (stored !== submitted && Boolean(submitted))) return column;"),
 ('conf-collection-time-off', 'src/features/emr/lib/vitalSaveConfirmation.ts', 'if (!sameInstant(row.timestamp, intent.collectedAt))', 'if (false)'),
 ('conf-current-head-off', 'src/features/emr/lib/vitalSaveConfirmation.ts', 'if (!heads.has(row.id)) return', 'if (false) return'),
 ('conf-request-key-match-off', 'src/features/emr/lib/vitalSaveConfirmation.ts', 'if (row.clientRequestId !== pending.requestId) return unconfirmed(', 'if (false) return unconfirmed('),
 ('conf-chart-match-off', 'src/features/emr/lib/vitalSaveConfirmation.ts', 'if (row.patientId !== pending.patientId || row.roomId !== pending.roomId) return', 'if (false) return'),
 ('key-reuse-off', 'src/features/emr/lib/vitalSaveConfirmation.ts', 'clientRequestId: pending.requestId,', 'clientRequestId: newRequestId(),', 'all'),
 ('recheck-writes', 'src/features/emr/lib/vitalSaveConfirmation.ts', "return readAndCheck(pending, { ...deps, write: () => Promise.reject(new Error('recheck never writes')) }, false);", 'return saveVitalWithConfirmation(pending, { ...deps, write: writePendingVital });'),
 ('ov-retry-before-recheck', 'src/pages/EmrDashboard.tsx', 'if (!draft?.pending || !draft.unconfirmed?.notRecorded || vitalsInFlightKey.current || !signal) return;', 'if (!draft?.pending || vitalsInFlightKey.current || !signal) return;'),
 ('fs-retry-before-recheck', 'src/features/emr/components/VitalsFlowsheet.tsx', 'if (!draft?.pending || !draft.unconfirmed?.notRecorded || inFlightKey.current || !signal) return;', 'if (!draft?.pending || inFlightKey.current || !signal) return;', 'all'),
 ('ov-keep-draft-off', 'src/pages/EmrDashboard.tsx', '        showRows(outcome.rows); // what the server has now (e.g. still the old reading)\n', '        showRows(outcome.rows); // what the server has now (e.g. still the old reading)\n        setVitalsEditor(null);\n        return;\n'),
 ('fs-keep-draft-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "        showFreshRows(requestKey, outcome.rows);\n        setEdit({\n          ...draft,\n          status: 'editing',", "        showFreshRows(requestKey, outcome.rows);\n        setEdit(null);\n        if (Math.random() > 2) setEdit({\n          ...draft,\n          status: 'editing',"),
 ('dt-keep-draft-off', 'src/features/emr/components/VitalSigns.tsx', '        setEditConfirm({ pending: outcome.pending, unconfirmed: { reason: outcome.reason, notRecorded: outcome.notRecorded, busy: false } });', '        setEditingVital(null);\n        setEditValues({});\n        return;'),
 ('dt-legacy-confirm-off', 'src/features/emr/components/VitalSigns.tsx', 'if (!matches) {', 'if (false) {'),
 ('notice-retry-before-recheck', 'src/features/emr/components/VitalSaveUnconfirmedNotice.tsx', "{state.notRecorded && (", "{true && ("),
]
out = []
ONLY = os.environ.get('ONLY')
for name, f, old, new, *mode in M:
    if ONLY and name not in ONLY.split(','): continue
    p = os.path.join(ROOT, f); src = open(p).read()
    if old not in src:
        out.append((name, 'NOT-APPLIED')); continue
    open(p, 'w').write(src.replace(old, new) if mode == ['all'] else src.replace(old, new, 1))
    try:
        r = subprocess.run(f'capped npx vitest run {T}', shell=True, cwd=ROOT, capture_output=True, text=True, timeout=300)
        killed = r.returncode != 0 and ('failed' in r.stdout or 'FAIL' in r.stdout)
        out.append((name, 'KILLED' if killed else 'SURVIVED'))
    finally:
        open(p, 'w').write(src)
    print(name, out[-1][1], flush=True)
json.dump(out, open(os.environ.get('OUT', '/dev/null'), 'w'))
print(f"{sum(1 for _, r in out if r == 'KILLED')}/{len(out)} killed")
