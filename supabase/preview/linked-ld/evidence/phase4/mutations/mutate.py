#!/usr/bin/env python3
# Phase 4 mutation checks: write a mutated copy of the migration to OUT (never edits the real file).
# usage: mutate.py <name> <migration> <out>
import sys
name, src, out = sys.argv[1:4]
s = open(src).read()
def rep(old, new):
    global s
    assert s.count(old) == 1, (name, old[:70], s.count(old))
    s = s.replace(old, new)
LOCK = "  run := public.linked__lock_run(rid);                                                         -- lock steps 1 + 2\n"
if name == 'complete-no-run-lock':            # (1) complete reads the run without advisory/FOR UPDATE (stale-read recheck)
    rep(LOCK, "  select * into run from public.linked_case_runs where id = rid;\n")
elif name == 'complete-no-run-lock-no-recheck':  # (1b) ... and without the re-check at all
    rep(LOCK, "  select * into run from public.linked_case_runs where id = rid;\n")
    rep("  if run.id is null or run.id <> a.run_id or run.status <> 'active' then", "  if false then")
elif name == 'start-no-serialisation':         # (2) start without the learner+chain advisory lock
    rep("  perform pg_advisory_xact_lock(public.linked__run_key(p_chain, uid));\n", "")
elif name == 'start-no-row-lock':              # (2b) start keeps the advisory lock but reads the active run without FOR UPDATE
    rep("where chain_id = p_chain and learner_id = uid and status = 'active' for update;", "where chain_id = p_chain and learner_id = uid and status = 'active';")
elif name == 'complete-unguarded-transition':  # (3) C transition without WHERE status = 'active' + row count
    rep("where id = a.run_id and status = 'active';\n      get diagnostics n = row_count;\n      if n <> 1 then raise exception 'linked run % is no longer active', a.run_id using errcode = 'LD409'; end if;",
        "where id = a.run_id;")
elif name == 'complete-unguarded-transition-no-run-guard':  # (3b) ... and without the linked__run_guard trigger
    rep("where id = a.run_id and status = 'active';\n      get diagnostics n = row_count;\n      if n <> 1 then raise exception 'linked run % is no longer active', a.run_id using errcode = 'LD409'; end if;",
        "where id = a.run_id;")
    rep("create trigger linked_run_guard before update on public.linked_case_runs for each row execute function public.linked__run_guard();", "")
else:
    sys.exit('unknown mutation ' + name)
open(out, 'w').write(s)
