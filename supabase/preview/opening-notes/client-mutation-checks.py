#!/usr/bin/env python3
# Client mutation checks (no network): break one client guard, the focused vitest files must FAIL; file restored after each.
# usage: python3 -I client-mutation-checks.py <repo root>
import os, subprocess, sys
R = sys.argv[1]
TESTS = ['src/features/emr/lib/openingNotes.test.ts', 'src/features/emr/components/OpeningNotesView.test.tsx', 'src/features/emr/components/OpeningNotesAuthoring.test.tsx']
LIB, VIEW, AUTH = 'src/features/emr/lib/openingNotes.ts', 'src/features/emr/components/OpeningNotesView.tsx', 'src/features/emr/components/OpeningNotesAuthoring.tsx'
MUTS = [
  ('readback-ignores-entries', LIB, "if (!sameEntries(fresh.entries, pending.entries)) return unconfirmed('The saved notes differ from what was submitted.');", ''),
  ('readback-ignores-request-key', LIB, 'if (fresh.requestId !== pending.requestId) {', 'if (false) {'),
  ('readback-ignores-scope', LIB, 'if (fresh.schoolId !== pending.schoolId || fresh.roomId !== pending.roomId || fresh.patientId !== pending.patientId) {', 'if (false) {'),
  ('saved-without-readback', LIB, 'return readAndCheck(answered, deps, true);', "return { status: 'confirmed', set: result.set, pending: answered };"),
  ('plans-mixed-with-completed', LIB, 'completed: entries.filter((e) => !e.planOnly && e.kind !== \'opening\'),', "completed: entries.filter((e) => e.kind !== 'opening'),"),
  ('entries-not-expandable', VIEW, '{open && (', '{true && ('),
  ('learner-view-editable', VIEW, '<p className="whitespace-pre-wrap text-sm leading-6 text-slate-800">{entry.body}</p>', '<textarea defaultValue={entry.body} />'),
  ('save-ignores-selected-school', AUTH, 'scope: { schoolId, roomId, patientId }, baseVersion', "scope: { schoolId: schools[0]?.id ?? '', roomId, patientId }, baseVersion"),
  ('conflict-drops-draft', AUTH, "? { ...prev, saving: false, pending: undefined, unconfirmed: undefined, errors: [outcome.message], conflict: outcome.kind === 'conflict' } // draft kept", "? { ...prev, entries: [], saving: false, pending: undefined, unconfirmed: undefined, errors: [outcome.message], conflict: outcome.kind === 'conflict' }"),
]
env = dict(os.environ, CAP=os.environ.get('CAP', '3G'))
def run():
  p = subprocess.run([os.path.expanduser('~/.local/bin/capped'), 'npx', 'vitest', 'run', *TESTS], cwd=R, capture_output=True, text=True, env=env)
  return p.returncode
print('baseline', 'PASS' if run() == 0 else 'FAIL')
for name, path, old, new in MUTS:
  f = os.path.join(R, path); src = open(f).read()
  if old not in src: print(name, 'NO-MATCH'); continue
  try:
    open(f, 'w').write(src.replace(old, new, 1)); rc = run()
  finally:
    open(f, 'w').write(src)
  print(name, 'KILLED' if rc != 0 else 'SURVIVED')
