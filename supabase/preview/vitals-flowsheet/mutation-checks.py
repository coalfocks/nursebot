# Mutation checks: each mutation must make the targeted tests fail. Restores the file every time.
# ISOLATED p87vit PREVIEW ONLY. Usage: python3 -I mutation-checks.py <repo root>
import subprocess, sys, json, os
ROOT = sys.argv[1]
T = 'src/features/emr/lib/vitalSelection.test.ts src/features/emr/lib/vitalFlowsheet.test.ts src/features/emr/components/VitalsFlowsheet.test.tsx src/features/emr/components/VitalSigns.test.tsx src/features/emr/components/VitalsFlowsheet.isolation.test.tsx src/features/emr/lib/api.flowsheetIsolation.test.ts src/pages/EmrDashboard.overviewVitalsIsolation.test.tsx'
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
 ('draft-dropped-on-error', 'src/features/emr/components/VitalsFlowsheet.tsx', "setEdit({ ...draft, status: 'editing', error: result.message }); // draft kept on conflict/error", "setEdit({ ...draft, draft: '', status: 'editing', error: result.message });"),
 # chart isolation guards (2026-12-13 isolation fix)
 ('iso-response-key-check-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "const isCurrent = (requestKey: string, signal: AbortSignal) => !signal.aborted && keyRef.current === requestKey;", "const isCurrent = (_requestKey: string, _signal: AbortSignal) => true;"),
 ('iso-read-key-check-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "const stale = () => seq !== loadSeq.current || signal.aborted || keyRef.current !== requestKey;", "const stale = () => false;"),
 ('iso-draft-key-scope-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "const addDraft = addState?.key === key ? addState : null;", "const addDraft = addState;"),
 ('iso-clear-on-key-change-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "    inFlightKey.current = null;\n    setEdit(null);\n    setAddDraft(null);", "    inFlightKey.current = null;"),
 ('iso-abort-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "return () => controller.abort();", "return () => undefined;"),
 ('iso-signal-not-passed', 'src/features/emr/components/VitalsFlowsheet.tsx', "await emrApi.listFlowsheetVitals(patient.id, assignmentId, roomId, { signal });", "await emrApi.listFlowsheetVitals(patient.id, assignmentId, roomId, {});"),
 ('iso-datatable-late-save-check-off', 'src/features/emr/components/VitalSigns.tsx', "if (!requestIdentity.isCurrent(request)) return; // late response for another chart: discard", ""),
 ('iso-datatable-clear-on-switch-off', 'src/features/emr/components/VitalSigns.tsx', "  useEffect(() => {\n    setEditingVital(null);", "  useEffect(() => {\n    if (Math.random() > 2) setEditingVital(null);"),
 ('iso-datatable-all-identity-checks-off', 'src/features/emr/components/VitalSigns.tsx', "if (!requestIdentity.isCurrent(request)) return;", "", 'all'),
 ('failclosed-client-cutoff-off', 'src/features/emr/lib/vitalFlowsheet.ts', "if (!Number.isFinite(cutoff)) return false;", "if (!Number.isFinite(cutoff)) return true;"),
 ('failclosed-start-error-swallowed', 'src/features/emr/lib/api.ts', "    throw new AttemptStartUnavailableError();\n", "    return null;\n"),
 ('failclosed-retry-state-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "if (isAttemptStartUnavailable(error)) {", "if (false) {"),
 ('attempt-read-direct-table', 'src/features/emr/lib/api.ts', "      assignmentId\n        ? flowsheetRpc(", "      false\n        ? flowsheetRpc("),
 ('datatable-in-place-update', 'src/features/emr/components/VitalSigns.tsx', "if (isAdmin && typeof patient.roomId === 'number' && !editingVital.assignmentId) {", "if (false) {"),
 # Overview > Edit vitals late-response isolation (2026-12-13 overview fix)
 ('ov-postsave-key-check-off', 'src/pages/EmrDashboard.tsx', "if (!isCurrentVitals(requestKey, signal)) return; // late response for another chart: discard", ""),
 ('ov-postreload-key-check-off', 'src/pages/EmrDashboard.tsx', "      await loadOverviewVitals(requestKey, signal); // readback from the server, not local state\n      if (!isCurrentVitals(requestKey, signal)) return;\n", "      await loadOverviewVitals(requestKey, signal); // readback from the server, not local state\n"),
 ('ov-conflict-reload-key-check-off', 'src/pages/EmrDashboard.tsx', "          const latest = await loadOverviewVitals(requestKey, signal);\n          if (!isCurrentVitals(requestKey, signal)) return;\n", "          const latest = await loadOverviewVitals(requestKey, signal);\n"),
 ('ov-catch-key-check-off', 'src/pages/EmrDashboard.tsx', "    } catch (error) {\n      if (!isCurrentVitals(requestKey, signal)) return;\n", "    } catch (error) {\n"),
 ('ov-all-post-await-checks-off', 'src/pages/EmrDashboard.tsx', "if (!isCurrentVitals(requestKey, signal)) return;", "", 'all'),
 ('ov-load-key-check-off', 'src/pages/EmrDashboard.tsx', "if (signal.aborted || vitalsKeyRef.current !== requestKey) return undefined; // late read for another chart", ""),
 ('ov-key-ref-not-updated', 'src/pages/EmrDashboard.tsx', "  vitalsKeyRef.current = vitalsKey; // updated during render", "  // vitalsKeyRef.current = vitalsKey; // updated during render"),
 ('ov-account-not-in-key', 'src/pages/EmrDashboard.tsx', "    accountId,\n    patientId: selectedPatient?.id ?? '',", "    accountId: null,\n    patientId: selectedPatient?.id ?? '',"),
 ('ov-clear-on-key-change-off', 'src/pages/EmrDashboard.tsx', "    vitalsInFlightKey.current = null;\n    setVitalsEditor(null);", "    vitalsInFlightKey.current = null;"),
 ('ov-abort-off', 'src/pages/EmrDashboard.tsx', "    void loadOverviewVitals(vitalsKey, controller.signal);\n    return () => controller.abort();", "    void loadOverviewVitals(vitalsKey, controller.signal);\n    return () => undefined;"),
 ('ov-overview-unkeyed', 'src/pages/EmrDashboard.tsx', "const overviewVitals = overviewVitalsState?.key === vitalsKey ? overviewVitalsState.vital : null;", "const overviewVitals = overviewVitalsState ? overviewVitalsState.vital : null;"),
 ('ov-editor-unkeyed', 'src/pages/EmrDashboard.tsx', "const vitalsEditor = vitalsEditorState?.key === vitalsKey ? vitalsEditorState : null;", "const vitalsEditor = vitalsEditorState;"),
 ('ov-notice-unkeyed', 'src/pages/EmrDashboard.tsx', "const vitalsNotice = vitalsNoticeState?.key === vitalsKey ? vitalsNoticeState.text : null;", "const vitalsNotice = vitalsNoticeState ? vitalsNoticeState.text : null;"),
 ('ov-signal-not-passed', 'src/pages/EmrDashboard.tsx', "            { signal },\n          )\n        : await emrApi.addFlowsheetObservation", "            {},\n          )\n        : await emrApi.addFlowsheetObservation"),
 ('ov-single-flight-off', 'src/pages/EmrDashboard.tsx', "if (vitalsInFlightKey.current || draft.saving) return; // single-flight", ""),
 ('ov-draft-dropped-on-error', 'src/pages/EmrDashboard.tsx', "{ ...prev!, saving: false, errors: [result.message] }", "{ ...prev!, values: {}, saving: false, errors: [result.message] }"),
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
