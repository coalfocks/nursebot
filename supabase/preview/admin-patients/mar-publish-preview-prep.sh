#!/usr/bin/env bash
# PR 93 item 18: prepare the ISOLATED p91adm preview DB (container adm-db) for the MAR publish QA. Never touches a
# shared project. Loads the latest REPO definitions of the MAR publish/assign/snapshot functions (verbatim line ranges,
# the same ones the SQL suite uses), the preview-only schema mirrors the generated base schema lacks
# (tests/fixtures/mar-publish-schema.sql), then the synthetic seed. Prints the MAR digest. Idempotent seed.
set -euo pipefail
R=$(cd "$(dirname "$0")/../../.." && pwd); M=$R/supabase/migrations
run() { docker exec -i adm-db psql -q -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
run -1 < "$R/supabase/tests/fixtures/mar-publish-schema.sql" > /dev/null
{ sed -n '14,84p;86,103p;131,177p' "$M/20261019100015_mar_materialization_scope_and_snapshot_reader.sql"
  sed -n '4,6p;12,73p' "$M/20261029170000_mar_role_reader_contract.sql"
  sed -n '43,78p' "$M/20261021141147_manual_mar_assignment_snapshot_hardening.sql"; } | run -1 > /dev/null
run -1 < "$R/supabase/preview/admin-patients/mar-publish-preview-seed.sql" > /dev/null
run -c "notify pgrst, 'reload schema'" > /dev/null  # PostgREST must see the new functions
run -At < "$R/supabase/preview/admin-patients/stack/mar-publish-digest.sql"
