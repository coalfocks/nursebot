# Mutation checks: each mutation must make the targeted tests fail. Restores the file every time.
# ISOLATED p87vit PREVIEW ONLY. Usage: python3 -I mutation-checks.py <repo root>
import subprocess, sys, json, os
ROOT = sys.argv[1]
T = 'src/features/emr/lib/vitalSelection.test.ts src/features/emr/lib/vitalFlowsheet.test.ts src/features/emr/components/VitalsFlowsheet.test.tsx src/features/emr/components/VitalSigns.test.tsx src/features/emr/components/VitalsFlowsheet.isolation.test.tsx src/features/emr/lib/api.flowsheetIsolation.test.ts'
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
