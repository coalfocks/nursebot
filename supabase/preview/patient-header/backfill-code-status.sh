#!/usr/bin/env bash
# ISOLATED p90hdr PREVIEW ONLY. Code-status backfill against the disposable hdr-db container (never a shared database).
# Usage: bash backfill-code-status.sh [dry-run|apply]   (default dry-run: everything runs in one transaction, then ROLLBACK)
# Receipt: printed and saved to $B/receipts/<run_id>.txt; apply also keeps rows in preview_backfill.code_status_receipts.
# Rollback of an applied run: RUN_ID=<run_id> bash rollback-code-status.sh
set -euo pipefail
MODE=${1:-dry-run}; [ "$MODE" = dry-run ] || [ "$MODE" = apply ] || { echo "mode must be dry-run or apply" >&2; exit 2; }
D=$(cd "$(dirname "$0")" && pwd); B=${B:-$HOME/p90hdr-backend}; mkdir -p "$B/receipts"
RUN_ID="cs-$(date -u +%Y%m%dT%H%M%S%3NZ)-$MODE-$$"
[ ! -e "$B/receipts/$RUN_ID.txt" ] || { echo "receipt $RUN_ID exists" >&2; exit 3; }
# Guard: only the throwaway preview container (no Supabase-managed schemas, synthetic schools only).
GUARD=$(docker exec hdr-db psql -U postgres -Atc "select (select count(*) from pg_namespace where nspname in ('supabase_migrations','storage','realtime','vault'))::text || ':' || (select count(*) from public.patients where mrn not like 'SYN-%')::text")
[ "$GUARD" = "0:0" ] || { echo "refusing: hdr-db does not look like the synthetic preview DB ($GUARD)" >&2; exit 3; }
END=ROLLBACK; [ "$MODE" = apply ] && END=COMMIT
{ echo "\\set ON_ERROR_STOP 1"; echo "begin;"; echo "create temp table plan on commit drop as"
  grep -v '^[[:space:]]*--' "$D/code-status-plan.sql"; echo ";"
  cat "$D/backfill-code-status.sql"; echo "$END;"; } \
  | docker exec -i hdr-db psql -U postgres -v run_id="$RUN_ID" -v mode="$MODE" -P pager=off 2>&1 | tee "$B/receipts/$RUN_ID.txt"
echo "receipt: $B/receipts/$RUN_ID.txt ($END)"
