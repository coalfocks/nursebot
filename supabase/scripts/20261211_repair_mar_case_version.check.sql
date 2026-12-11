-- Read-only: every assignment whose case_key_version differs from its frozen
-- manual MAR snapshot (these raise MANUAL_MAR_*_SCOPE_MISMATCH for the learner).
select a.id as assignment_id, a.room_id, a.status, a.is_sandbox, a.student_id,
       a.case_key_version, a.assessment_case_key_version, s.case_version as snapshot_case_version
  from public.student_room_assignments a
  join public.manual_mar_assignment_snapshots s on s.assignment_id = a.id
 where a.case_key_version is distinct from s.case_version
 order by a.room_id, a.created_at;
