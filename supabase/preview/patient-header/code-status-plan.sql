-- READ-ONLY plan for the code-status backfill (a single SELECT; safe to run in a read-only transaction).
-- One row per LINKED chart = a non-deleted patient that a room displays (rooms.patient_id; the header/banner reads this link).
-- Patients linked only through the legacy patients.room_id (while the room displays another patient) are out of scope.
-- Sources scanned for explicit code-status language are AUTHORED case content only (learner attempt content is excluded):
--   linked rooms (case text fields, hospital_timeline, orders_config), their case blueprints, the patient's custom overview
--   sections / intake-output, and baseline/room clinical notes and medical orders (assignment_id is null).
-- Patterns are kept in sync with src/features/emr/lib/codeStatus.ts (parity checked by check-parity.sh).
-- action: none (status present; 'present_disagrees_with_text' rows are reported as conflicts but never changed) | set_full_code (missing, no conflict) | flag_conflict (missing + explicit limitation or
--         "code status not documented" language: NEVER defaulted, left for a human).
with linked as (
  select p.id as patient_id, p.school_id, p.code_status, p.custom_overview_sections, p.intake_output,
         array_agg(distinct r.id order by r.id) as room_ids,
         string_agg(distinct r.room_number, ', ' order by r.room_number) as rooms
  from public.patients p
  join public.rooms r on r.patient_id = p.id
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
  select t.patient_id, t.source, m.kind,
         substring(t.txt from '(?i)(.{0,40}(' || m.pattern || ').{0,40})') as excerpt
  -- JSON-serialized text keeps escaped whitespace ("\nCode status"): turn literal \n \r \t into spaces first.
  from (select patient_id, source, regexp_replace(txt, '\\[nrt]', ' ', 'g') as txt from texts) t
  cross join (values
    ('limitation', '\mDNR\M|\mDNI\M|\mDNAR\M|\mdo[[:space:]-]+not[[:space:]-]+(attempt[[:space:]-]+)?resuscitate\M|\mdo[[:space:]-]+not[[:space:]-]+intubate\M|\mno[[:space:]-]+code\M(?![[:space:]-]+(blue|called|event))|\m(limited|partial|chemical|modified)[[:space:]-]+code\M|\mallow[[:space:]-]+natural[[:space:]-]+death\M|\mcomfort[[:space:]-]+(care|measures)[[:space:]-]+only\M|\mcomfort[[:space:]-]+focused\M|\m(transition(ed)?|change[sd]?|moved?)[[:space:]]+to[[:space:]]+comfort\M|\mhospice\M|\m(POLST|MOLST)\M'),
    ('undocumented', '\mcode[[:space:]-]+status[[:space:]]*[:-]?[[:space:]]*(is[[:space:]]+)?(not[[:space:]]+(yet[[:space:]]+)?documented|undocumented|unknown|pending|to[[:space:]]+be[[:space:]]+(determined|discussed|addressed)|tbd|not[[:space:]]+(yet[[:space:]]+)?(discussed|addressed|established))'),
    ('full_code', '\mfull[[:space:]-]+code\M')
  ) as m(kind, pattern)
  where t.txt is not null and t.txt ~* m.pattern
)
select l.patient_id, l.school_id, l.rooms, l.room_ids, l.code_status as current_code_status,
       case
         -- stored status present but authored text disagrees (Full Code vs limitation, or a limitation vs "full code"): flagged, untouched
         when lower(regexp_replace(btrim(coalesce(l.code_status, '')), '[[:space:]_-]+', ' ', 'g')) in ('full code', 'fullcode')
              and exists (select 1 from mentions m where m.patient_id = l.patient_id and m.kind in ('limitation', 'undocumented')) then 'present_disagrees_with_text'
         when nullif(btrim(coalesce(l.code_status, '')), '') is not null
              and lower(regexp_replace(btrim(l.code_status), '[[:space:]_-]+', ' ', 'g')) not in ('full code', 'fullcode')
              and exists (select 1 from mentions m where m.patient_id = l.patient_id and m.kind = 'full_code') then 'present_disagrees_with_text'
         when nullif(btrim(coalesce(l.code_status, '')), '') is not null then 'present'
         when exists (select 1 from mentions m where m.patient_id = l.patient_id and m.kind in ('limitation', 'undocumented')) then 'missing_conflict'
         when exists (select 1 from mentions m where m.patient_id = l.patient_id and m.kind = 'full_code') then 'missing_text_says_full_code'
         else 'missing_no_mentions'
       end as classification,
       case
         when nullif(btrim(coalesce(l.code_status, '')), '') is not null then 'none'
         when exists (select 1 from mentions m where m.patient_id = l.patient_id and m.kind in ('limitation', 'undocumented')) then 'flag_conflict'
         else 'set_full_code'
       end as action,
       coalesce((select jsonb_agg(jsonb_build_object('source', m.source, 'kind', m.kind, 'excerpt', m.excerpt) order by m.kind, m.source)
                 from mentions m where m.patient_id = l.patient_id), '[]'::jsonb) as evidence
from linked l
order by l.rooms, l.patient_id
