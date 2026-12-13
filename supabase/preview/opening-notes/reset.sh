#!/usr/bin/env bash
# ISOLATED p88notes PREVIEW ONLY. Resets synthetic data in the disposable notes-db container. BARE=1 skips the demo sets.
set -euo pipefail
D=$(cd "$(dirname "$0")" && pwd)
docker exec -i notes-db psql -q -v ON_ERROR_STOP=1 -U postgres < "$D/reset.sql" 2> /dev/null
docker exec -i notes-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$D/seed.sql"
if [ "${BARE:-0}" != 1 ]; then docker exec -i notes-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$D/demo.sql" > /dev/null; fi
