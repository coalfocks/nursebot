-- ISOLATED p95emr PREVIEW ONLY. Read-only row hashes of order/lab/imaging/assignment/notes/vitals/MAR/feedback tables,
-- excluding QA-owned rows (ids 95e0ae00-*, 95e0de00-*, 95e0af00-*) and probe inserts ('ao-rest insert', 'aps-rest insert').
select t, n, h from (
  select 1 o, 'medical_orders' t, count(*) n, md5(coalesce(string_agg(x::text, '|' order by x.id), '')) h from public.medical_orders x where left(x.id::text, 8) not in ('95e0ae00', '95e0de00', '95e0af00') and coalesce(x.order_name, '') not in ('ao-rest insert', 'aps-rest insert')
  union all select 2, 'lab_results', count(*), md5(coalesce(string_agg(x::text, '|' order by x.id), '')) from public.lab_results x where left(x.id::text, 8) not in ('95e0ae00', '95e0de00', '95e0af00') and coalesce(x.test_name, '') not in ('ao-rest insert', 'aps-rest insert')
  union all select 3, 'imaging_studies', count(*), md5(coalesce(string_agg(x::text, '|' order by x.id), '')) from public.imaging_studies x where left(x.id::text, 8) not in ('95e0ae00', '95e0de00', '95e0af00') and coalesce(x.order_name, '') not in ('ao-rest insert', 'aps-rest insert')
  union all select 4, 'imaging_study_versions', count(*), md5(coalesce(string_agg(x::text, '|' order by x.id), '')) from public.imaging_study_versions x where left(x.id::text, 8) not in ('95e0ae00', '95e0de00', '95e0af00') and coalesce(x.report, '') not in ('ao-rest insert', 'aps-rest insert')
  union all select 5, 'student_room_assignments', count(*), md5(coalesce(string_agg(x::text, '|' order by x.id), '')) from public.student_room_assignments x where left(x.id::text, 8) <> '95e0af00'
  union all select 6, 'clinical_notes', count(*), md5(coalesce(string_agg(x::text, '|' order by x.id), '')) from public.clinical_notes x
  union all select 7, 'vital_signs', count(*), md5(coalesce(string_agg(x::text, '|' order by x.id), '')) from public.vital_signs x
  union all select 8, 'mar_administration_events', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.mar_administration_events x
  union all select 9, 'mar_history_revisions', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.mar_history_revisions x
) s order by o;
