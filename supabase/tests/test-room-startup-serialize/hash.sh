# usage: hash.sh <container> [db] -> per-table md5 of all rows
C=$1; DB=${2:-postgres}
docker exec $C psql -U postgres -d $DB -qtAX -c "
do \$\$ declare t text; h text; begin
 create temp table _h(t text, n bigint, h text);
 for t in select tablename from pg_tables where schemaname='public' order by 1 loop
   execute format('insert into _h select %L, count(*), md5(coalesce(string_agg(x::text, %L order by x::text), %L)) from public.%I x', t, chr(10), '', t);
 end loop; end \$\$;
select t||' '||n||' '||h from _h order by t;" </dev/null
