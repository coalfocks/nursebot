#!/usr/bin/env bash
# ISOLATED p89fm PREVIEW ONLY. Resets synthetic data in the disposable fm-db container (strip clocks restart 12 min back).
set -euo pipefail
D=$(cd "$(dirname "$0")" && pwd)
docker exec -i fm-db psql -q -v ON_ERROR_STOP=1 -U postgres < "$D/reset.sql" 2> /dev/null
docker exec -i fm-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$D/seed.sql"
