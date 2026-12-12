#!/bin/bash
# Linked L&D carry-forward (20261212200000) on a THROWAWAY Postgres 15. Never point this at a shared project.
#   docker run -d --name ld-scratch-pg --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55651:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55651 PGUSER=postgres supabase/tests/run-linked-ld-carry-forward.sh
#   docker rm -f ld-scratch-pg
set -euo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
psql -qtA -d postgres -c "drop database if exists ld_scratch" -c "create database ld_scratch" >/dev/null
export PGDATABASE=ld_scratch
export PGOPTIONS="-c client_min_messages=warning"
psql -qtA -v ON_ERROR_STOP=1 -f supabase/tests/fixtures/linked-ld-schema.sql >/dev/null
MIG=${MIG:-supabase/migrations/20261212200000_linked_case_runs_carry_forward.sql}
psql -qtA -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null
psql -qtA -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null   # re-apply is harmless
echo "migration applied twice: ok"
PGOPTIONS="-c client_min_messages=notice${KEEP_GOING:+ -c t.keep_going=1}" out=$(psql -qtA -v ON_ERROR_STOP=1 -v school_id=a0000000-0000-4000-8000-0000000000a1 -f supabase/tests/linked-ld-carry-forward.integration.sql 2>&1) || { echo "$out" | grep -E "FAIL|ERROR" | head -5 >&2; echo "FAILED" >&2; exit 1; }
echo "$out" | grep -E "^(NOTICE:|psql:.*NOTICE:)" | sed -E 's/^.*NOTICE: +//' | sed 's/^/  /'
echo "$out" | tail -1
echo "ok-count: $(echo "$out" | grep -c 'ok: ')"
echo "fail-count: $(echo "$out" | grep -c 'FAIL: ')"   # non-zero only with KEEP_GOING=1 (mutation runs)
