begin;
-- Simulation data rehearsal only. All changes roll back. Use a dedicated, authorized
-- maintenance session after release clearance. No function, role or policy changes.
set local lock_timeout='1s';
set local statement_timeout='20s';
set local search_path=pg_catalog,public,pg_temp;
do $prepare$
declare
  rel text;
  notes text := 'select null::bigint room_id, null::uuid patient_id, null::jsonb note where false';
begin
  if public.rooms_write_actor_allowed() is not true then
    raise exception 'STOP unauthorized actor';
  end if;
  -- Abort instead of queueing behind a chart or assignment writer. Locks permit reads.
  lock table public.rooms in share mode nowait;
  lock table public.patients in share row exclusive mode nowait;
  lock table public.clinical_notes, public.medical_orders, public.case_blueprints in share mode nowait;
  foreach rel in array array['public.rooms','public.patients','public.clinical_notes','public.medical_orders',
    'public.case_blueprints','public.room_opening_nurse_notes','public.room_opening_histories_and_physicals']
  loop
    if to_regclass(rel) is null then continue; end if;
    if row_security_active(to_regclass(rel)) then
      raise exception 'STOP incomplete visibility';
    end if;
    if rel in ('public.room_opening_nurse_notes','public.room_opening_histories_and_physicals') then
      execute format('lock table %s in share mode nowait',to_regclass(rel));
      notes:=notes||format(' union all select room_id,patient_id,note from %s',to_regclass(rel));
    end if;
  end loop;
  execute 'create temporary view na_openings as '||notes;
end
$prepare$;
create temporary view na_review as
with expected(label, owner_state, extra) as (
  values
    ('101','same',0),
    ('201','same',0),
    ('202','same',0),
    ('203','same',0),
    ('204','same',0),
    ('205','same',0),
    ('206','same',0),
    ('207','same',0),
    ('208','unowned',0),
    ('209','unowned',0),
    ('210','unowned',0),
    ('301','unowned',0),
    ('302','same',0),
    ('303','same',0),
    ('304','same',0),
    ('305','same',0),
    ('306','same',0),
    ('307','same',0),
    ('308','same',0),
    ('309','same',0),
    ('310','same',0),
    ('401','same',0),
    ('402','same',0),
    ('403','same',0),
    ('404','same',0),
    ('405','same',0),
    ('406','same',0),
    ('407','same',0),
    ('408','same',0),
    ('409','same',0),
    ('410','same',0),
    ('501','unowned',0),
    ('502','same',0),
    ('503','same',0),
    ('504','same',0),
    ('505','same',0),
    ('506','other',0),
    ('507','other',0),
    ('508','other',0),
    ('509','other',1),
    ('510','other',0),
    ('ED 20','same',0),
    ('ED 21','same',0),
    ('ED 22','same',0),
    ('ED 23','same',0),
    ('ED 24','same',0),
    ('ED 25','same',0),
    ('ED 26','same',0),
    ('ED 27','same',1),
    ('ED 28','same',1),
    ('ED 29','same',1),
    ('L&D 01','same',0),
    ('L&D 02','same',0),
    ('L&D 03','same',0),
    ('L&D 04 A','same',0),
    ('L&D 04 B','same',0),
    ('L&D 04 C','same',0),
    ('L&D 05 A','same',0),
    ('L&D 05 B','same',0),
    ('L&D 05 C','same',0),
    ('L&D 06','same',0)
), scoped as materialized (
  select e.label, e.owner_state, e.extra, r.id as room_id, r.room_number, r.patient_id,
    r.is_active is true and nullif(to_jsonb(r)->>'archived_at','') is null as active,
    p.id is not null and p.deleted_at is null as present,
    case when r.school_id is null then 'missing room owner'
         when p.school_id is null then 'unowned'
         when p.school_id <> r.school_id then 'other'
         else 'same' end as actual_owner,
    (select count(*) from public.patients other
     where other.room_id = r.id and other.id <> r.patient_id and other.deleted_at is null) as actual_extra
  from expected e
  left join public.rooms r on btrim(r.room_number) = e.label
  left join public.patients p on p.id = r.patient_id
), totals as (
  select count(room_id) as links, count(distinct patient_id) as charts,
    count(*) filter (where not active or not present) as inactive_or_missing,
    count(*) filter (where actual_owner <> owner_state or actual_extra <> extra) as exception_changes,
    count(*) filter (where actual_owner='unowned') as unowned,
    count(*) filter (where actual_owner='other') as different_owner,
    sum(actual_extra) as extra_reverse,
    count(*) filter (where actual_owner <> 'same' or actual_extra <> 0) as flagged_links,
    count(*) = 61 and count(distinct room_id) = 61
      and encode(sha256(convert_to(string_agg(room_id::text || ':' || label || ':' || patient_id::text,
        '|' order by room_id), 'UTF8')), 'hex') = 'c8f1ac3b2ec5187d0244498088b919046cdd9e5bf0dff62ca7ca9a14bf3e1795' as exact_links,
    case encode(sha256(convert_to(string_agg(room_id::text || ':' || room_number || ':' || patient_id::text,
        '|' order by room_id), 'UTF8')), 'hex')
      when 'c8f1ac3b2ec5187d0244498088b919046cdd9e5bf0dff62ca7ca9a14bf3e1795' then 'canonical'
      when 'cc1852d602251387c66a5aef62ee9574b3ec7d844590e9ddc581416964dc0b4e' then 'L&D 03 trailing space'
      else 'unrecognized'
    end as raw_roster
  from scoped
), aliases as (
  select count(*) as other_links
  from public.rooms r
  where r.patient_id in (select patient_id from scoped)
    and not exists (select 1 from scoped s where s.room_id=r.id)
), linked as (
  select p.id as patient_id, p.code_status, p.custom_overview_sections, p.intake_output,
         array_agg(distinct s.room_id) as room_ids
  from public.patients p join scoped s on s.patient_id = p.id
  where p.deleted_at is null
  group by p.id
),
texts as (
  select l.patient_id, 'room ' || r.room_number || '.' || f.k as source, f.v as txt
  from linked l join public.rooms r on r.id = any (l.room_ids)
  cross join lateral (values
    ('context', r.context), ('nurse_context', r.nurse_context), ('emr_context', r.emr_context), ('case_goals', r.case_goals),
    ('progress_note', r.progress_note), ('example_progress_note', r.example_progress_note),
    ('patient_conversation_prompt', r.patient_conversation_prompt), ('objective', r.objective), ('bedside_hint', r.bedside_hint),
    ('completion_hint', r.completion_hint), ('expected_diagnosis', r.expected_diagnosis),
    ('consultant_response_prompt', r.consultant_response_prompt), ('hospital_timeline', r.hospital_timeline::text),
    ('orders_config', r.orders_config::text)) as f(k, v)
  union all
  select l.patient_id, 'case_blueprint ' || b.id::text, to_jsonb(b)::text
  from linked l join public.rooms r on r.id = any (l.room_ids) join public.case_blueprints b on b.id = r.case_blueprint_id
  union all
  select l.patient_id, 'patient.custom_overview_sections', l.custom_overview_sections::text from linked l
  union all
  select l.patient_id, 'patient.intake_output', l.intake_output::text from linked l
  union all
  select l.patient_id, 'clinical_note ' || n.id::text || ' [' || coalesce(n.override_scope, 'baseline') || ']', coalesce(n.title, '') || E'\n' || coalesce(n.content, '')
  from linked l join public.clinical_notes n on n.patient_id = l.patient_id and n.deleted_at is null and n.assignment_id is null
  union all
  select l.patient_id, 'medical_order ' || o.id::text || ' [' || coalesce(o.override_scope, 'baseline') || ']', coalesce(o.order_name, '') || ' ' || coalesce(o.instructions, '')
  from linked l join public.medical_orders o on o.patient_id = l.patient_id and o.deleted_at is null and o.assignment_id is null
  union all
  select l.patient_id, 'opening note', e.note::text
  from linked l join pg_temp.na_openings e on e.patient_id=l.patient_id and e.room_id=any(l.room_ids)
),
mentions as (
  select distinct t.patient_id, m.kind
  -- JSON-serialized text keeps escaped whitespace ("\nCode status"): turn literal \n \r \t into spaces first.
  from (select patient_id, source, regexp_replace(txt, '\\[nrt]', ' ', 'g') as txt from texts) t
  cross join (values
    ('limitation', '\mDNR\M|\mDNI\M|\mDNAR\M|\mdo[[:space:]-]+not[[:space:]-]+(attempt[[:space:]-]+)?resuscitate\M|\mdo[[:space:]-]+not[[:space:]-]+intubate\M|\mno[[:space:]-]+code\M(?![[:space:]-]+(blue|called|event))|\m(limited|partial|chemical|modified)[[:space:]-]+code\M|\mallow[[:space:]-]+natural[[:space:]-]+death\M|\mcomfort[[:space:]-]+(care|measures)[[:space:]-]+only\M|\mcomfort[[:space:]-]+focused\M|\m(transition(ed)?|change[sd]?|moved?)[[:space:]]+to[[:space:]]+comfort\M|\mhospice\M|\m(POLST|MOLST)\M'),
    ('undocumented', '\mcode[[:space:]-]+status[[:space:]]*[:-]?[[:space:]]*(is[[:space:]]+)?(not[[:space:]]+(yet[[:space:]]+)?documented|undocumented|unknown|pending|to[[:space:]]+be[[:space:]]+(determined|discussed|addressed)|tbd|not[[:space:]]+(yet[[:space:]]+)?(discussed|addressed|established))'),
    ('full_code', '\mfull[[:space:]-]+code\M')
  ) as m(kind, pattern)
  where t.txt is not null and t.txt ~* m.pattern
), review as (
  select l.patient_id, nullif(btrim(l.code_status),'') is null as blank,
    lower(regexp_replace(btrim(l.code_status),'[[:space:]_-]+',' ','g')) in ('full code','fullcode') as full_code,
    exists (select 1 from mentions m where m.patient_id=l.patient_id
      and m.kind in ('limitation','undocumented')) as conflict
  from linked l
), counts as (
  select count(*) filter (where blank) as blank_status,
    count(*) filter (where full_code) as existing_full_code,
    count(*) filter (where not blank and not full_code) as other_status,
    count(*) filter (where conflict) as text_conflicts,
    count(*) filter (where blank and not conflict) as eligible
  from review
)
select case
  when exact_links is not true or links <> 61 or charts <> 57 then 'STOP: links changed'
  when raw_roster = 'unrecognized' then 'STOP: unrecognized labels'
  when inactive_or_missing <> 0 or other_links <> 0 then 'STOP: inactive, missing or shared elsewhere'
  when exception_changes <> 0 then 'STOP: review school or reverse links'
  when text_conflicts <> 0 or other_status <> 0 then 'STOP: review status conflict'
  when existing_full_code = 57 then '57 already Full Code'
  when eligible = 57 and blank_status = 57 then '57 blank, exact roster'
  else 'STOP: mixed status'
end as status_check,
  exact_links, raw_roster, links, charts, inactive_or_missing, other_links, exception_changes,
  unowned, different_owner, extra_reverse, flagged_links,
  blank_status, existing_full_code, other_status, text_conflicts, eligible,
  array(select patient_id from review order by patient_id) as targets,
  (select count(*) from linked where code_status='Full Code') as exact_status,
  exists (select 1 from pg_temp.na_openings o
          where (o.room_id in (select room_id from scoped) or o.patient_id in (select patient_id from scoped))
          and not exists (select 1 from scoped s where s.room_id=o.room_id and s.patient_id=o.patient_id)) as bad_opening
from totals cross join aliases cross join counts;

-- Hash all patient fields except the two expected to change on the 57 target records.
-- Preserve all fields on excluded charts, including the four additional reverse pointers.
create temporary view na_integrity as
select
  (select sha256(convert_to(string_agg(
    case when p.id=any(q.targets) then (to_jsonb(p)-'code_status'-'updated_at')::text
         else to_jsonb(p)::text end,'|' order by p.id),'UTF8')) from public.patients p) as charts,
  (select sha256(convert_to(string_agg(jsonb_build_array(id,school_id,patient_id,room_number)::text,
    '|' order by id),'UTF8')) from public.rooms) as links
from pg_temp.na_review q;
do $update$
declare
  initial record;
  checked record;
  saved record;
  current_state record;
  actual uuid[];
begin
  select * into strict initial from pg_temp.na_review;
  if initial.bad_opening then raise exception 'STOP changed opening link'; end if;
  if initial.status_check='57 already Full Code' and initial.exact_status=57 then return; end if;
  if initial.status_check is distinct from '57 blank, exact roster'
     or cardinality(initial.targets) is distinct from 57 or initial.eligible<>57
     or initial.unowned<>5 or initial.different_owner<>5 or initial.extra_reverse<>4 or initial.flagged_links<>13
  then raise exception 'Preflight rejected (%)',initial.status_check; end if;
  select * into strict saved from pg_temp.na_integrity;
  with changed as (
    update public.patients p set code_status='Full Code'
    where p.id=any(initial.targets) and p.deleted_at is null and nullif(btrim(p.code_status),'') is null
    returning p.id
  ) select array_agg(id order by id) into actual from changed;
  if actual is distinct from initial.targets then raise exception 'STOP unexpected write set'; end if;
  set constraints all immediate;
  select * into strict checked from pg_temp.na_review;
  if checked.status_check is distinct from '57 already Full Code'
     or checked.exact_status is distinct from 57 or checked.targets is distinct from initial.targets
     or checked.bad_opening or checked.raw_roster is distinct from initial.raw_roster
  then raise exception 'STOP readback mismatch'; end if;
  select * into strict current_state from pg_temp.na_integrity;
  if saved is distinct from current_state then raise exception 'STOP other data changed'; end if;
end
$update$;
select status_check,links,charts,flagged_links,exact_status,text_conflicts from pg_temp.na_review;
drop view pg_temp.na_integrity, pg_temp.na_review, pg_temp.na_openings;
rollback;
