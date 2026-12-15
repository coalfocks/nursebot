#!/usr/bin/env bash
# Assign Cases MAR history: prepare an ISOLATED preview DB (container $DB, default adm-db) built by stack/up.sh. Never
# touches a shared project. Loads the MAR publish prep (same steps as mar-publish-preview-prep.sh), item 18, the learner-side MAR
# readers the base preview lacks (verbatim repo line ranges: get_manual_mar_packet, get_mar_assignment_reader,
# get_mar_history_revision + the scoped read policies of 20261019100011), then the synthetic seed. Prints row digests.
set -euo pipefail
R=$(cd "$(dirname "$0")/../../.." && pwd); M=$R/supabase/migrations; DB=${DB:-adm-db}
run() { docker exec -i "$DB" psql -q -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
# Same steps as mar-publish-preview-prep.sh (which is hard-wired to adm-db).
run -1 < "$R/supabase/tests/fixtures/mar-publish-schema.sql" > /dev/null
{ sed -n '14,84p;86,103p;131,177p' "$M/20261019100015_mar_materialization_scope_and_snapshot_reader.sql"
  sed -n '4,6p;12,73p' "$M/20261029170000_mar_role_reader_contract.sql"
  sed -n '43,78p' "$M/20261021141147_manual_mar_assignment_snapshot_hardening.sql"; } | run -1 > /dev/null
run -1 < "$R/supabase/preview/admin-patients/mar-publish-preview-seed.sql" > /dev/null
run -1 < "$M/20261215040000_mar_publish_super_admin_only.sql" > /dev/null
{ sed -n '80,115p' "$M/20261021141147_manual_mar_assignment_snapshot_hardening.sql"
  sed -n '205,242p' "$M/20261029170000_mar_role_reader_contract.sql"
  sed -n '283,292p' "$M/20261019100009_mar_authored_baseline_and_administrations.sql"
  echo 'grant select on public.mar_administration_events, public.mar_history_revisions to authenticated;'
  sed -n '6,30p;32,47p;62,77p' "$M/20261019100011_mar_read_scope_and_versions.sql"; } | run -1 > /dev/null
run -1 < "$R/supabase/preview/admin-patients/assign-mar-preview-seed.sql" > /dev/null
run -c "notify pgrst, 'reload schema'" > /dev/null
run -At -c "select 'versions=' || (select string_agg(room_id || ':' || case_version, ',' order by room_id) from public.mar_authored_case_versions) || ' packets=' || (select string_agg(room_id || ':' || case_version, ',' order by room_id) from public.manual_mar_packets) || ' assignments=' || (select count(*) from public.student_room_assignments)"
