# Scratch only. Sourced by the 20261213020000 concurrency tests. Work files go to /tmp/p85ser.
case "${PGHOST:-127.0.0.1}" in 127.0.0.1|localhost) ;; *) echo "refusing: local scratch Postgres only" >&2; exit 1;; esac
mkdir -p /tmp/p85ser/er /tmp/p85ser/dl
export PGHOST=127.0.0.1 PGPORT=55721 PGUSER=postgres
A=a0000000-0000-4000-8000-0000000000a1; B=a0000000-0000-4000-8000-0000000000b1; Cs=a0000000-0000-4000-8000-0000000000c1
D1=a0000000-0000-4000-8000-0000000000d1; D2=a0000000-0000-4000-8000-0000000000d2; S=a0000000-0000-4000-8000-0000000000e1
FN=public.create_test_user_assignment_with_manual_snapshot
# callas db uid sql  (each call its own session; timeouts so hangs fail)
callas() { local role=authenticated claims="{\"sub\":\"$2\",\"role\":\"authenticated\"}"; [ -z "$2" ] && { role=anon; claims='{"role":"anon"}'; }
  printf "\\\\set VERBOSITY terse\nset lock_timeout='15s'; set statement_timeout='20s';\nset role %s; select set_config('request.jwt.claims', '%s', false) \\\\g /dev/null\n%s;\n" "$role" "$claims" "$3" \
  | psql -d "$1" -qtAX 2>&1 | grep -v '^$' | tail -1 | sed 's/^psql:[^E]*ERROR:/ERR:/; s/^ERROR: */ERR:/'; }
start() { echo "select $FN('$2', 2005, 'syn-mar-v1', '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z', null)::text"; }
# burst db n uuid [uid] -> prints one result per caller (all start at the same wall-clock instant)
burst() { local db=$1 n=$2 id=$3 uid=${4:-$A} T i; T=$(date -u -d '+1 sec' '+%Y-%m-%d %H:%M:%S.%N+00'); rm -rf /tmp/p85ser/br; mkdir -p /tmp/p85ser/br
  for i in $(seq 1 $n); do callas $db $uid "select pg_sleep_until('$T') \\g /dev/null
$(start x $id)" > /tmp/p85ser/br/$i & done; wait; cat /tmp/p85ser/br/*; }
summ() { sed -E 's/.*"replayed": (true|false).*/\1/; s/^(ERR:[^(]{0,60}).*/\1/' | sort | uniq -c | tr '\n' ';' | tr -s ' '; }
acl() { psql -d $1 -qtAX -c "select coalesce(proacl::text,'')||' owner='||proowner::regrole::text||' secdef='||prosecdef::text||' cfg='||coalesce(proconfig::text,'')||' args='||pg_get_function_identity_arguments(oid)||' ret='||prorettype::regtype::text||' vol='||provolatile::text||' lang='||(select lanname from pg_language where oid=prolang)::text from pg_proc where proname='create_test_user_assignment_with_manual_snapshot'" </dev/null; }
fd() { psql -d $1 -qtAX -c "select pg_get_functiondef('$FN(uuid,integer,text,timestamptz,timestamptz,timestamptz)'::regprocedure)" </dev/null; }
