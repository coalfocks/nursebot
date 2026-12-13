#!/usr/bin/env python3
# p85mon PREVIEW ONLY. Prints a repo fixture with the statements that would collide with the p85mon base schema removed.
# The fixture files themselves are not edited. Everything else (MAR tables, functions, prod-verbatim policies, triggers) passes through.
import re, sys
path = sys.argv[1]
skip_tables = set(sys.argv[2].split(',')) if len(sys.argv) > 2 and sys.argv[2] else set()
skip_funcs = set(sys.argv[3].split(',')) if len(sys.argv) > 3 and sys.argv[3] else set()
skip_line_res = [re.compile(p) for p in sys.argv[4:]]
out, mode = [], None
for line in open(path):
    if mode == 'table':
        if re.match(r'^\);', line): mode = None
        continue
    if mode == 'func':
        if re.match(r'^;\s*$', line) or re.match(r'^\$function\$;\s*$', line): mode = None
        continue
    m = re.match(r'^create table public\.(\w+) \(', line, re.I)
    if m and m.group(1) in skip_tables:
        mode = None if line.rstrip().endswith(');') else 'table'; continue
    m = re.match(r'^CREATE OR REPLACE FUNCTION public\.(\w+)\(', line)
    if m and m.group(1) in skip_funcs:
        mode = 'func'; continue
    if any(r.search(line) for r in skip_line_res): continue
    out.append(line)
sys.stdout.write(''.join(out))
