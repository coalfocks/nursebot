#!/bin/bash
# Starts the throwaway Postgres + PostgREST used by run.ts. Prints nothing secret; all credentials are local to the containers.
set -euo pipefail
cd "$(dirname "$0")"
docker rm -f pgg-rest pgg-db >/dev/null 2>&1 || true
docker network create pggnet >/dev/null 2>&1 || true
docker run -d --name pgg-db --network pggnet -e POSTGRES_PASSWORD=pgpw -p 127.0.0.1:55611:5432 postgres:15.3-alpine >/dev/null
for i in $(seq 1 40); do docker exec pgg-db pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
docker exec -i pgg-db psql -v ON_ERROR_STOP=1 -q -U postgres < schema.sql
docker exec -i pgg-db psql -v ON_ERROR_STOP=1 -q -U postgres < "${MIGRATION:-../../../migrations/20261212180000_feedback_guarded_commit.sql}"
SECRET=$(head -c 32 /dev/urandom | base64 | tr -d '=+/' | head -c 40)
echo "$SECRET" > /tmp/pgg-jwt-secret
docker run -d --name pgg-rest --network pggnet -p 127.0.0.1:55612:3000 \
  -e PGRST_DB_URI=postgres://authenticator:authpw@pgg-db:5432/postgres -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon \
  -e PGRST_JWT_SECRET="$SECRET" postgrest/postgrest:v12.2.3 >/dev/null
sleep 3
echo up
