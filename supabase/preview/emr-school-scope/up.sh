#!/usr/bin/env bash
# ISOLATED p95emr PREVIEW ONLY (EMR admin school scope; copied from admin-patients/stack/up.sh). Disposable stack: emr95-db (Postgres 15.3) +
# emr95-rest (PostgREST v12.2.3) on private docker network p95emrnet. Loads the SAME fixture schema, repo rooms RLS migration,
# the NOT-APPLIED migrations under review (incl. item 15 class assignment eligibility) and the synthetic seeds used by the SQL suites. Writes synthetic accounts/keys to
# $B (mode 600). Re-running keeps existing secrets. Never points at a shared database. Uses only images already present.
set -euo pipefail
R=$(cd "$(dirname "$0")/../../.." && pwd); B=${B:-$HOME/p95emr-backend}
umask 077; mkdir -p "$B"
[ -f "$B/dbpass" ] || python3 -c 'import secrets;print(secrets.token_urlsafe(24))' > "$B/dbpass"
[ -f "$B/accounts.json" ] || python3 - "$B/accounts.json" <<'PY'
import json, secrets, sys
users = [
  ('1', 'superadmin', 'Preview Super Admin'), ('2', 'scoped-superadmin', 'Preview Scoped Super Admin'),
  ('3', 'admin.a', 'School Admin A (synthetic)'), ('4', 'admin.b', 'School Admin B (synthetic)'),
  ('5', 'admin.new', 'New School Admin (synthetic)'), ('6', 'learner', 'Learner (synthetic)'),
  ('7', 'student.b', 'Student B (synthetic)')]
out = [{'id': f'b9100000-0000-4000-8000-00000000000{n}', 'email': f'p95emr.{k}@example.test', 'full_name': name,
        'password': secrets.token_urlsafe(12)} for n, k, name in users]
json.dump({'jwt_secret': secrets.token_urlsafe(48), 'users': out}, open(sys.argv[1], 'w'), indent=1)
PY
[ -f "$B/anon.key" ] || python3 - "$B" <<'PY'
import json, hmac, hashlib, base64, sys
d = sys.argv[1]; cfg = json.load(open(f'{d}/accounts.json'))
b = lambda x: base64.urlsafe_b64encode(x).rstrip(b'=').decode()
h = b(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(',', ':')).encode())
p = b(json.dumps({"role": "anon", "iss": "p95emr-preview", "iat": 1700000000, "exp": 4102444800}, separators=(',', ':')).encode())
s = b(hmac.new(cfg['jwt_secret'].encode(), f"{h}.{p}".encode(), hashlib.sha256).digest())
open(f'{d}/anon.key', 'w').write(f"{h}.{p}.{s}")
PY
chmod 600 "$B"/dbpass "$B"/accounts.json "$B"/anon.key
cp "$R/supabase/preview/admin-patients/stack/gateway.mjs" "$R/supabase/preview/admin-patients/stack/front.mjs" "$B/"
docker image inspect postgres:15.3-alpine postgrest/postgrest:v12.2.3 > /dev/null
docker network inspect p95emrnet > /dev/null 2>&1 || docker network create p95emrnet > /dev/null
if ! docker inspect emr95-db > /dev/null 2>&1; then
  docker run -d --name emr95-db --network p95emrnet -p 127.0.0.1:55861:5432 -e POSTGRES_PASSWORD="$(cat "$B/dbpass")" --memory 384m postgres:15.3-alpine > /dev/null
  for _ in $(seq 1 60); do docker exec emr95-db pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done; sleep 2
  run() { docker exec -i emr95-db psql -q -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
  run -1 < "$R/supabase/tests/fixtures/admin-patients-schema.sql" > /dev/null
  run -v dbpass="$(cat "$B/dbpass")" > /dev/null <<'SQL'
select format('create role authenticator login noinherit password %L', :'dbpass') where not exists (select 1 from pg_roles where rolname = 'authenticator') \gexec
grant anon, authenticated, service_role to authenticator;
SQL
  for f in "$R/supabase/migrations/20250319000000_room_all_schools_access.sql" \
           "$R/supabase/migrations/20261214213000_admin_list_school_patients.sql" \
           "$R/supabase/tests/fixtures/admin-patients-seed.sql" \
           "$R/supabase/tests/fixtures/rooms-readonly-schema.sql" \
           "$R/supabase/preview/admin-patients/rooms-readonly-preview.sql" \
           "$R/supabase/preview/admin-patients/rooms-readonly-preview-seed.sql" \
           "$R/supabase/migrations/20261214230000_rooms_super_admin_only_writes.sql" \
           "$R/supabase/preview/admin-patients/assignments-list-preview.sql" \
           "$R/supabase/tests/fixtures/class-assignment-eligibility-seed.sql"; do
    run -1 < "$f" > /dev/null
  done
  # Item 15 (NOT APPLIED elsewhere): prove the eligibility migration leaves the saved synthetic assignments unchanged.
  DIG="select count(*) || ' ' || md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.student_room_assignments t"
  D0=$(run -At -c "$DIG")
  run -1 < "$R/supabase/migrations/20261215010000_class_assignment_room_eligibility.sql" > /dev/null
  D1=$(run -At -c "$DIG")
  echo "saved assignments before/after 20261215010000: $D0 / $D1 unchanged=$([ "$D0" = "$D1" ] && echo true || echo false)"
  [ "$D0" = "$D1" ]
  # Item 16 (NOT APPLIED elsewhere): teaching-content tables (same fixtures as run-teaching-content-readonly.sh), synthetic
  # seed, then 20261215020000; prove it leaves every saved teaching-content row unchanged.
  for f in tests/fixtures/teaching-content-schema.sql MFP migrations/20250314000000_create_case_blueprints.sql \
           migrations/20260806190000_allow_test_users_to_write_assignment_orders.sql \
           migrations/20261019100000_completed_assignment_emr_write_guard.sql \
           migrations/20261210010000_manual_mar_publish_from_saved_history.sql tests/fixtures/teaching-content-seed.sql; do
    if [ "$f" = MFP ]; then
      sed -e '/^create table public.medical_orders (/,/^);/d' -e 's/, public.medical_orders from anon/ from anon/' \
        "$R/supabase/tests/fixtures/mar-first-packet-schema.sql" | run -1 > /dev/null
    else
      run -1 < "$R/supabase/$f" > /dev/null
    fi
  done
  TDIG="select md5(concat_ws('#', (select string_agg(t::text,'|' order by t::text) from public.clinical_notes t), (select string_agg(t::text,'|' order by t::text) from public.lab_results t), (select string_agg(t::text,'|' order by t::text) from public.vital_signs t), (select string_agg(t::text,'|' order by t::text) from public.medical_orders t), (select string_agg(t::text,'|' order by t::text) from public.imaging_studies t), (select string_agg(t::text,'|' order by t::text) from public.imaging_study_versions t), (select string_agg(t::text,'|' order by t::text) from public.case_blueprints t), (select string_agg(t::text,'|' order by t::text) from public.manual_mar_packets t), (select string_agg(t::text,'|' order by t::text) from public.mar_history_revisions t), (select string_agg(t::text,'|' order by t::text) from public.mar_administration_events t), (select string_agg(t::text,'|' order by t::text) from public.student_room_assignments t)))"
  T0=$(run -At -c "$TDIG")
  run -1 < "$R/supabase/migrations/20261215020000_teaching_content_super_admin_only_writes.sql" > /dev/null
  T1=$(run -At -c "$TDIG")
  echo "teaching content before/after 20261215020000: $T0 / $T1 unchanged=$([ "$T0" = "$T1" ] && echo true || echo false)"
  [ "$T0" = "$T1" ]
  # Item 17 (preview only): teaching-chart seed, then 20261215030000; pre-existing rows must not change.
  run -1 < "$R/supabase/preview/admin-patients/teaching-chart-preview-seed.sql" > /dev/null
  P0=$(run -At < "$R/supabase/preview/admin-patients/stack/teaching-chart-digest.sql")
  run -1 < "$R/supabase/migrations/20261215030000_teaching_chart_patient_write_guard.sql" > /dev/null
  P1=$(run -At < "$R/supabase/preview/admin-patients/stack/teaching-chart-digest.sql")
  echo "patients/rooms/assignments/chart before/after 20261215030000 unchanged=$([ "$P0" = "$P1" ] && echo true || echo false)"
  [ "$P0" = "$P1" ]
  # p95emr: synthetic grading/learner assignments (no extra patients; keeps the 76 / 65 / 60 chart counts).
  run -1 < "$R/supabase/preview/emr-school-scope/seed.sql" > /dev/null
  # p95emr Orders QA: app order columns on the fixture medical_orders table + synthetic stale/failed lab orders (no policy changes).
  run -1 < "$R/supabase/preview/emr-school-scope/orders-preview.sql" > /dev/null
  # Preview reads only what the Admin > Patients screen needs.
  run -c "grant select on public.profiles to authenticated; notify pgrst, 'reload schema'" > /dev/null
fi
if ! docker inspect emr95-rest > /dev/null 2>&1; then
  SECRET=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["jwt_secret"])' "$B/accounts.json")
  docker run -d --name emr95-rest --network p95emrnet -p 127.0.0.1:55862:3000 --memory 192m \
    -e PGRST_DB_URI="postgres://authenticator:$(cat "$B/dbpass")@emr95-db:5432/postgres" -e PGRST_DB_SCHEMAS=public \
    -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET="$SECRET" postgrest/postgrest:v12.2.3 > /dev/null
fi
echo "stack up: emr95-db 127.0.0.1:55861, emr95-rest 127.0.0.1:55862; backend dir $B"
