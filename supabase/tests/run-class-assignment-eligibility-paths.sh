#!/usr/bin/env bash
# Item 15: proves the Library (Room 101 practice card + playback gate) and Test Room start paths are UNCHANGED
# with the PR 93 guards installed. Runs the repo's run-learning-library-playback-gate.sh unmodified except that
# 20261214213000, 20261214230000 and 20261215010000 (all NOT APPLIED elsewhere) are applied right after its
# fixture schema (plus a fixture-gap shim: patients.room_id, which the real schema has), so every Library/Test Room migration and integration check runs with the guards active.
# The rooms/patients content triggers of 20261214230000 are dropped here (this fixture's auth.role() reports
# 'authenticated' for its no-JWT seeding sessions; those triggers are covered by run-rooms-readonly.sh). Both
# student_room_assignments guards stay installed: they are what this runner checks.
# THROWAWAY local Postgres only (own container, tmpfs, removed afterwards). No pulls.
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
NAME=ca-paths-$$; PORT=${CA_PATHS_PORT:-55931}
TMP=$(mktemp -d); cleanup() { docker rm -f "$NAME" > /dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT
docker run -d --name "$NAME" --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust --memory 384m \
  -p 127.0.0.1:$PORT:5432 postgres:15.3-alpine > /dev/null
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done; sleep 2
ANCHOR='run supabase/tests/fixtures/learning-library-practice-schema.sql'
grep -qx "$ANCHOR" "$R/supabase/tests/run-learning-library-playback-gate.sh"
sed "s#^$ANCHOR\$#$ANCHOR\npsql -qtA -c \"alter table public.patients add column if not exists room_id bigint\"\nrun supabase/migrations/20261214213000_admin_list_school_patients.sql\nrun supabase/migrations/20261214230000_rooms_super_admin_only_writes.sql\npsql -qtA -c \"drop trigger zz_guard_rooms_super_admin_only on public.rooms; drop trigger zz_guard_patient_room_link on public.patients\"\nrun supabase/migrations/20261215010000_class_assignment_room_eligibility.sql\npsql -qtA -c \"select 'guards installed: ' || count(*) from pg_trigger where tgname in ('zz_guard_school_admin_assignment_scope','zz_guard_teaching_case_eligibility')\"#" \
  "$R/supabase/tests/run-learning-library-playback-gate.sh" > "$TMP/run.sh"
cp "$TMP/run.sh" "$R/supabase/tests/.ca-paths-run.sh"; trap 'rm -f "$R/supabase/tests/.ca-paths-run.sh"; cleanup' EXIT
PGHOST=127.0.0.1 PGPORT=$PORT PGUSER=postgres bash "$R/supabase/tests/.ca-paths-run.sh"
