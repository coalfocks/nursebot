-- PR 109 at dd990d1. Optional SELECT when the local Supabase ledger is available.
-- Use a role authorized to read both tables. No student or audit contents are returned.
-- Compare each recorded version with inventory.sql. Review any differences
-- before choosing an action. An absent ledger entry alone does not justify replay.
WITH planned(version, feature) AS (
  VALUES
    ('20261212180000', 'feedback commit'),
    ('20261214200000', 'atomic school creation'),
    ('20261216001000', 'patient archive'),
    ('20261216003000', 'unused school removal'),
    ('20261216004000', 'clinical tags')
), history AS (
  SELECT p.version, p.feature, count(m.version) AS matches
    FROM planned p LEFT JOIN supabase_migrations.schema_migrations m ON m.version::text=p.version
    GROUP BY p.version, p.feature
), steps AS (
  SELECT *,bool_or(matches=0) OVER (ORDER BY version) AS earlier_missing FROM history
)
SELECT version AS item, feature, CASE
    WHEN matches=0 THEN 'not recorded'
    WHEN matches>1 THEN 'duplicate'
    WHEN earlier_missing THEN 'check earlier gaps'
    ELSE 'recorded'
  END AS state
FROM steps
UNION ALL
SELECT 'audit', 'existing school audit actions', CASE
  WHEN EXISTS (
    SELECT FROM public.admin_user_audit
    WHERE action NOT IN ('invite','scope_update','disable','enable','create_school','delete_school')
  ) THEN 'check action constraint'
  WHEN NOT EXISTS (SELECT FROM history WHERE version='20261214200000' AND matches>0)
    AND EXISTS (SELECT FROM public.admin_user_audit WHERE action='delete_school')
    THEN 'review before school creation migration'
  ELSE 'compatible' END
ORDER BY item;
