-- Read-only release check for the combined 4cb52cf candidate.
-- Use alongside inventory.sql, not as permission to deploy. No application rows are read.
-- With an earlier school release, expect "earlier school" before and "combined school" after.
-- Both MAR routines must agree. "pre-MAR" before and "combined MAR" after are the known states.
-- Stop on mixed versions, missing guards or access differences. Check the migration history separately.
-- Keep PR 94's rollback limited to the MAR routines. Never replay the old school migration on a newer installation.
WITH routines(label, sig, original, replacement) AS (
  VALUES
    ('school creation','public.admin_create_school_with_audit(uuid,text,text)',
     'b9a619575676a639405e3831ddddb470639112450d170ae345e37cc934ad92d6',
     'e86ab3147683821ed18352fc57201a87ec7edf47c07d4a9c715ff573ddfdc077'),
    ('automatic MAR','public.create_assignment_with_mar_materialization(uuid,uuid,uuid,integer,uuid,text,timestamptz,timestamptz,timestamptz)',
     'cba37e1e399eeb922afe2b43ed4230ca1d6a77f50dccb37e4efb0a49e7aa9b8f',
     '3c903efa93cbd6432a1d07a017b3a9dd3aff0df8e31bbca2bc4be38a9f3be72d'),
    ('manual MAR','public.manual_mar_snapshot_new_assignment()',
     '719e5ac1bac23f244d55fd5b4fb144e28cd5460d5571d5290a40e4cb3d185f75',
     '6e72248d92954a99ec8841747229922ac222a57724360cca1579d87a0c51ee4f')
), bodies AS (
  SELECT label, p.oid, p.prosecdef, original, replacement,
    encode(sha256(convert_to(replace(p.prosrc,chr(13),''),'UTF8')),'hex') AS digest
  FROM routines LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(sig)
), guards(label, fn, kind) AS (
  VALUES
    ('zz_guard_school_admin_assignment_scope','public.guard_school_admin_assignment_scope()',23),
    ('zz_guard_teaching_case_eligibility','public.guard_teaching_case_eligibility()',23),
    ('manual_mar_snapshot_assignment_insert','public.manual_mar_snapshot_new_assignment()',5)
), readers(label,sig) AS (
  VALUES
    ('published MAR lookup','public.get_mar_published_case_version(integer)'),
    ('manual packet lookup','public.get_manual_mar_packet(uuid,integer,uuid,text)'),
    ('frozen MAR reader','public.get_mar_assignment_reader(uuid)'),
    ('eligible room list','public.list_class_assignable_rooms(uuid)')
), checks(item,state) AS (
  SELECT label, CASE
    WHEN oid IS NULL THEN 'missing'
    WHEN NOT prosecdef THEN 'review function mode'
    WHEN label='school creation' AND
      (NOT has_function_privilege('service_role',oid,'EXECUTE') OR has_function_privilege('authenticated',oid,'EXECUTE')
       OR has_function_privilege('anon',oid,'EXECUTE')) THEN 'review grants'
    WHEN label='automatic MAR' AND
      (NOT has_function_privilege('authenticated',oid,'EXECUTE') OR has_function_privilege('anon',oid,'EXECUTE')) THEN 'review grants'
    WHEN digest=original THEN CASE WHEN label='school creation' THEN 'earlier school' ELSE 'pre-MAR' END
    WHEN digest=replacement THEN CASE WHEN label='school creation' THEN 'combined school' ELSE 'combined MAR' END
    ELSE 'review body' END FROM bodies
  UNION ALL
  SELECT label, CASE WHEN EXISTS (
    SELECT FROM pg_catalog.pg_trigger tr
    WHERE tr.tgrelid=to_regclass('public.student_room_assignments')
      AND tr.tgname=label AND NOT tr.tgisinternal AND tr.tgenabled IN ('O','A')
      AND tr.tgtype=kind AND tr.tgfoid=to_regprocedure(fn)
      AND tr.tgqual IS NULL AND tr.tgattr::text=''
    ) THEN 'ok' ELSE 'review trigger' END FROM guards
  UNION ALL
  SELECT label, CASE
    WHEN to_regprocedure(sig) IS NULL THEN 'missing'
    WHEN has_function_privilege('authenticated',to_regprocedure(sig),'EXECUTE')
      AND NOT has_function_privilege('anon',to_regprocedure(sig),'EXECUTE') THEN 'ok'
    ELSE 'review grants' END FROM readers
)
SELECT item,state FROM checks
UNION ALL
SELECT 'paired MAR routines',CASE WHEN count(DISTINCT state)=1 AND bool_and(state IN ('pre-MAR','combined MAR'))
  THEN min(state) ELSE 'review both routines' END FROM checks WHERE item IN ('automatic MAR','manual MAR')
ORDER BY 1;
