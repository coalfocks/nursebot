#!/usr/bin/env bash
# ISOLATED p90hdr PREVIEW ONLY. Resets synthetic data in the disposable hdr-db container (never a shared database).
set -euo pipefail
D=$(cd "$(dirname "$0")" && pwd)
docker exec -i hdr-db psql -q -v ON_ERROR_STOP=1 -U postgres < "$D/reset.sql" 2> /dev/null
docker exec -i hdr-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$D/seed.sql"
docker exec -i hdr-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$D/seed-new-attempts.sql"
docker exec -i hdr-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$D/seed-casebuilder.sql"
