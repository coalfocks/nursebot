select (select count(*) from student_room_assignments)||'|'||(select count(*) from emr_monitoring_attempts)||'|'||md5(concat_ws('|',
 (select string_agg(to_jsonb(t)::text,'|' order by id) from student_room_assignments t),
 (select string_agg(to_jsonb(t)::text,'|' order by assignment_id) from emr_monitoring_attempts t),
 (select string_agg(to_jsonb(t)::text,'|' order by assignment_id,case_version) from mar_assignment_baseline_versions t),
 (select string_agg(to_jsonb(t)::text,'|' order by assignment_id) from manual_mar_assignment_snapshots t),
 (select string_agg(to_jsonb(t)::text,'|' order by id) from mar_administration_events t),
 (select string_agg(to_jsonb(t)::text,'|' order by id) from medical_orders t),
 (select string_agg(to_jsonb(t)::text,'|' order by id) from vital_signs t)));
