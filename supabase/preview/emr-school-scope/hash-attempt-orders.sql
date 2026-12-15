-- ISOLATED p95emr PREVIEW ONLY. Row hashes of order/lab/imaging/assignment tables, excluding QA-owned rows
-- (ids 95e0ae00-*, 95e0de00-* and probe inserts 'ao-rest insert'). Read-only.
select 'medical_orders', count(*), md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.medical_orders t where t.id::text not like '95e0ae00%' and t.id::text not like '95e0de00%' and coalesce(t.order_name, '') <> 'ao-rest insert'
union all select 'lab_results', count(*), md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.lab_results t where t.id::text not like '95e0ae00%' and coalesce(t.test_name, '') <> 'ao-rest insert'
union all select 'imaging_studies', count(*), md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.imaging_studies t where t.id::text not like '95e0ae00%' and coalesce(t.order_name, '') <> 'ao-rest insert'
union all select 'imaging_study_versions', count(*), md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.imaging_study_versions t where t.id::text not like '95e0ae00%' and coalesce(t.report, '') <> 'ao-rest insert'
union all select 'student_room_assignments', count(*), md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.student_room_assignments t
union all select 'clinical_notes', count(*), md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.clinical_notes t
union all select 'vital_signs', count(*), md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.vital_signs t;
