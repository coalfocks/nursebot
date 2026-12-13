# Mutation checks: each mutation must make the targeted tests fail. Restores the file every time.
# ISOLATED p87vit PREVIEW ONLY. Usage: python3 -I mutation-checks.py <repo root>
import subprocess, sys, json, os
ROOT = sys.argv[1]
T = 'src/features/emr/lib/vitalSelection.test.ts src/features/emr/lib/vitalFlowsheet.test.ts src/features/emr/components/VitalsFlowsheet.test.tsx src/features/emr/components/VitalSigns.test.tsx'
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
 ('single-flight-off', 'src/features/emr/components/VitalsFlowsheet.tsx', "if (!edit || roomId === null || inFlight.current) return; // single-flight", "if (!edit || roomId === null) return;"),
 ('draft-dropped-on-error', 'src/features/emr/components/VitalsFlowsheet.tsx', "setEdit({ ...edit, status: 'editing', error: result.message }); // draft kept on conflict/error", "setEdit({ ...edit, draft: '', status: 'editing', error: result.message });"),
 ('datatable-in-place-update', 'src/features/emr/components/VitalSigns.tsx', "if (isAdmin && typeof patient.roomId === 'number' && !editingVital.assignmentId) {", "if (false) {"),
]
out = []
for name, f, old, new in M:
    p = os.path.join(ROOT, f); src = open(p).read()
    if old not in src:
        out.append((name, 'NOT-APPLIED')); continue
    open(p, 'w').write(src.replace(old, new, 1))
    try:
        r = subprocess.run(f'capped npx vitest run {T}', shell=True, cwd=ROOT, capture_output=True, text=True, timeout=300)
        killed = r.returncode != 0 and ('failed' in r.stdout or 'FAIL' in r.stdout)
        out.append((name, 'KILLED' if killed else 'SURVIVED'))
    finally:
        open(p, 'w').write(src)
    print(name, out[-1][1], flush=True)
json.dump(out, open('/dev/null', 'w'))
