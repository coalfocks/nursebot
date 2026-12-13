#!/usr/bin/env bash
# ISOLATED p87vit PREVIEW ONLY. Resets synthetic data in the disposable vit-db container.
set -euo pipefail
D=$(cd "$(dirname "$0")" && pwd)
docker exec -i vit-db psql -q -v ON_ERROR_STOP=1 -U postgres < "$D/reset.sql"
docker exec -i vit-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$D/seed.sql"
