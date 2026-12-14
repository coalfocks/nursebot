import subprocess, sys
H='src/features/emr/lib/staffIdentityRedaction.ts'; C='src/features/emr/components/ClinicalNotes.tsx'; D='src/pages/EmrDashboard.tsx'
M=[
 ('byline hide', C, "const byline = redactStaff ? learnerSafeAuthorLabel(note.author) : note.author;", "const byline = note.author;"),
 ('title redaction', C, "{shown(note.title)}", "{note.title}"),
 ('body redaction', C, "{shown(note.content)}", "{note.content}"),
 ('signature rule', H, "${ci('by')}", "${ci('xqzq')}"),
 ('labeled header rule', H, "${HEADER_LABELS}[ \\\\t]*:", "(?!)[ \\\\t]*:"),
 ('email rule', H, "new RegExp(EMAIL, 'g')", "/(?!)/g"),
 ('known staff names', H, "knownStaffPatterns(options.staffNames ?? [], isPatient)", "([] as RegExp[])"),
 ('trailing signature', H, "(?:--?|–|—|~)", "(?:QQQ)"),
 ('patient guard', H, "const keep = (candidate: string) => isPatient(candidate) || isNeutral(candidate);", "const keep = (candidate: string) => isNeutral(candidate);"),
 ('Collected row omission', D, "{!learnerChartView && (", "{true && ("),
 ('delivery note redaction', D, "{learnerChartView\n", "{false\n"),
 ('learner gate -> always', H, "boolean => !hasAdminAccess(profile);", "boolean => true;"),
 ('learner gate -> never', H, "boolean => !hasAdminAccess(profile);", "boolean => false;"),
]
tests=['src/features/emr/lib/staffIdentityRedaction.test.ts','src/features/emr/components/ClinicalNotes.staffRedaction.test.tsx','src/pages/EmrDashboard.learnerStaffRedaction.test.tsx']
ok=True
for name,f,a,b in M:
  s=open(f).read()
  if a not in s: print('MISSING', name); ok=False; continue
  open(f,'w').write(s.replace(a,b,1))
  try:
    r=subprocess.run(['capped','npx','vitest','run',*tests],capture_output=True,text=True)
  finally:
    open(f,'w').write(s)
  import re
  m=re.search(r'Tests\s+.*', re.sub(r'\x1b\[[0-9;]*m','',r.stdout))
  killed = r.returncode!=0
  ok &= killed
  print(('KILLED ' if killed else 'SURVIVED ')+name+' :: '+(m.group(0) if m else '?'))
print('ALL KILLED' if ok else 'SOME SURVIVED')
