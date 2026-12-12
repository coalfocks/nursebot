import sys
src=open('supabase/migrations/20261212200000_linked_case_runs_carry_forward.sql').read()
M={
 'ledger-order': [("order by e.seq) as entries","order by e.elapsed_sec) as entries"),("'; ' order by e.seq)","'; ' order by e.elapsed_sec)")],
 'scope-stage-bound': [("where l.run_id = p_run and l.stage_index <= p_upto and l.event","where l.run_id = p_run and l.event")],
 'scope-completed-only': [("s.run_id = p_run and s.status = 'completed'\n","s.run_id = p_run\n")],
 'freeze': [("'text', a.opening_history ->> 'text',","'text', public.linked__history(a.run_id, (a.stage_index - 1)::smallint) ->> 'text',"),
            ("'history', a.opening_history,","'history', public.linked__history(a.run_id, (a.stage_index - 1)::smallint),")],
 'no-order-only-when-none': [("coalesce(f.hist, f.no_order_text)","case when exists (select 1 from orders o where o.subject_key = f.subject_key and o.placed_by = 'learner' and o.line like '%' || public.linked__stage_label(p_upto) || ' — learner ordered%') then f.hist else f.no_order_text end")],
 'actor-from-ordered_by': [("x.stage_index, x.origin as actor, x.event","x.stage_index, coalesce(x.payload ->> 'ordered_by', x.origin) as actor, x.event")],
}
name=sys.argv[1]; s=src
for a,b in M[name]:
    assert a in s, (name,a); s=s.replace(a,b)
open(f'/tmp/ldp3/mig-{name}.sql','w').write(s)
