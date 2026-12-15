-- Item 17 preview digest: patients / rooms / assignments / chart tables as they existed before the item 17 seed.
select 'patients ' || count(*) || ' ' || md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.patients t where t.mrn not like 'SYN-I17-%';
select 'rooms ' || count(*) || ' ' || md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.rooms t where t.room_number not like 'A-I17-%';
select 'assignments ' || count(*) || ' ' || md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.student_room_assignments t;
select 'chart ' || md5(concat_ws('#', (select string_agg(t::text,'|' order by t::text) from public.clinical_notes t),
  (select string_agg(t::text,'|' order by t::text) from public.vital_signs t), (select string_agg(t::text,'|' order by t::text) from public.lab_results t),
  (select string_agg(t::text,'|' order by t::text) from public.medical_orders t)));
select 'i17 ' || count(*) || ' ' || md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.patients t where t.mrn like 'SYN-I17-%';
