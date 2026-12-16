-- Nurse Althea. One aggregate read for the existing simulation charts.
-- Run in a read-only session. No writes, no per-patient rows and no chart text in the output.
-- Check the exact approved room key, label and forward patient link before trusting counts.
-- Include the single library practice case, 101. Exclude 00, 0101 and QA records.
-- The link signature is a single SHA256 over the entire sorted roster.
-- A successful result describes this snapshot only. It is not permission to apply an update.
-- exact_links checks every room ID, canonical label and patient UUID. raw_roster
-- independently checks every literal label as stored, including all spaces. Accept
-- only the Dec 9 roster or its Dec 16 rendering with one final ASCII space in L&D 03.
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
  blank_status, existing_full_code, other_status, text_conflicts, eligible
from totals cross join aliases cross join counts;
