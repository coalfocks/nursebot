#!/bin/bash
# Linked L&D two-session OVERLAP tests (20261212200000) on a THROWAWAY Postgres 15 with dblink (postgres:15.3-alpine ships it).
# Never point this at a shared project.
#   docker run -d --name ld-scratch-pg --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55651:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55651 PGUSER=postgres supabase/tests/run-linked-ld-overlap.sh
#   MIG=<other migration file> to run against another build; KEEP_GOING=1 to report every failure instead of stopping at the first.
set -euo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
psql -qtA -d postgres -c "drop database if exists ld_race" -c "create database ld_race" >/dev/null
export PGDATABASE=ld_race
export PGOPTIONS="-c client_min_messages=warning"
psql -qtA -v ON_ERROR_STOP=1 -f supabase/tests/fixtures/linked-ld-schema.sql >/dev/null
MIG=${MIG:-supabase/migrations/20261212200000_linked_case_runs_carry_forward.sql}
psql -qtA -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null
echo "migration: $MIG ($(sha256sum "$MIG" | cut -c1-16))"
PGOPTIONS="-c client_min_messages=notice -c lock_timeout=30s -c statement_timeout=300s${KEEP_GOING:+ -c t.keep_going=1}" out=$(timeout 600 psql -qtA -v ON_ERROR_STOP=1 -v school_id=a0000000-0000-4000-8000-0000000000a1 -f supabase/tests/linked-ld-overlap.integration.sql 2>&1) || { echo "$out" | grep -E "NOTICE: +(info|FAIL)|ERROR" | sed -E 's/^.*NOTICE: +//' | tail -8 >&2; echo "FAILED" >&2; exit 1; }
echo "$out" | grep -E "NOTICE:" | sed -E 's/^.*NOTICE: +//' | sed 's/^/  /'
echo "$out" | tail -1
echo "ok-count: $(echo "$out" | grep -c 'NOTICE: *ok: ')"
echo "fail-count: $(echo "$out" | grep -c 'NOTICE: *FAIL: ')"
