-- p91adm preview QA digest (synthetic): records that must not change across rooms-readonly-qa.mjs.
select md5(
 coalesce((select string_agg((id,name,display_name)::text,'|' order by id) from public.schools),'') ||
 coalesce((select string_agg((id,email,full_name,role,school_id,study_year)::text,'|' order by id) from public.profiles where id <> 'b9100000-0000-4000-8000-000000000007'),'') ||
 coalesce((select string_agg((id,first_name,last_name,mrn,date_of_birth,gender,school_id,room_id,deleted_at,admission_date,service,attending_physician)::text,'|' order by id) from public.patients),'') ||
 coalesce((select string_agg((id,room_number,school_id,available_school_ids,is_active,patient_id,learner_program)::text,'|' order by id) from public.rooms where room_number not in ('QA-OWN-A','QA13-SUPER')),''));
