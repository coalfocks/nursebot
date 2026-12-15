-- PR 93 item 18 preview digest: existing MAR versions, packets, frozen MAR snapshots, MAR history/events, assignments,
-- materialization ops, feedback (rows present before the QA; QA rows are excluded by the QA script itself).
select 'versions=' || (select count(*) from public.mar_authored_case_versions) || ' ' || md5(concat_ws('#',
  (select string_agg(t::text, '|' order by t::text) from public.mar_authored_case_versions t),
  (select string_agg(t::text, '|' order by t::text) from public.manual_mar_packets t),
  (select string_agg(t::text, '|' order by t::text) from public.manual_mar_assignment_snapshots t),
  (select string_agg(t::text, '|' order by t::text) from public.mar_administration_events t),
  (select string_agg(t::text, '|' order by t::text) from public.mar_history_revisions t),
  (select string_agg(t::text, '|' order by t::text) from public.mar_assignment_baseline_versions t),
  (select string_agg(t::text, '|' order by t::text) from public.mar_assignment_materialization_operations t),
  (select string_agg(t::text, '|' order by t::text) from public.student_room_assignments t),
  (select string_agg(t::text, '|' order by t::text) from public.case_feedback t)));
