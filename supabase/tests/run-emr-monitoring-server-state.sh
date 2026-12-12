#!/bin/bash
# EMR Monitoring server state (20261212140000) on a THROWAWAY Postgres 15. Never point this at a shared project.
#   docker run -d --name ems-scratch --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55461:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55461 PGUSER=postgres supabase/tests/run-emr-monitoring-server-state.sh
#   docker rm -f ems-scratch
set -euo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
psql -qtA -d postgres -c "drop database if exists ems_scratch" -c "create database ems_scratch" >/dev/null
export PGDATABASE=ems_scratch
psql -qtA -v ON_ERROR_STOP=1 -f supabase/tests/emr-monitoring-server-state.integration.sql
psql -qtA -d postgres -c "drop database ems_scratch" >/dev/null
