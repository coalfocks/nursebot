-- Data repair for 20261211150000_mar_case_version_provenance.sql.
-- Restores student_room_assignments.case_key_version to the manual-MAR case
-- version recorded on the assignment's own frozen snapshot, for exactly the
-- assignments in v_ids. Default scope: ED 22 attempt 17ed4e47 only.
-- To include other mismatched attempts, add their ids to v_ids (find them with
-- supabase/scripts/20261211_repair_mar_case_version.check.sql).
--
-- Refuses unless, for every id: the assignment has a snapshot, its
-- case_key_version differs from the snapshot's, the grading key it holds is
-- already preserved in assessment_case_key_version, and the room/patient match.
-- Writes only case_key_version (+ one audit row). All other assignment columns
-- (grade, feedback, scores, provenance, updated_at, timestamps) and the
-- snapshots are verified byte-identical inside the same transaction, or the
-- whole run rolls back. Safe to re-run (a repaired id is reported and skipped).
-- Undo: 20261211_repair_mar_case_version.down.sql
begin;
do $$
declare
  v_ids uuid[] := array['17ed4e47-5a8e-40f3-870a-aa9e84ee7003']::uuid[];
  v_todo uuid[];
  v_bad integer;
  v_before text;
  v_after text;
  v_snap_before text;
  v_snap_after text;
  v_n integer;
begin
  if to_regclass('public.mar_case_version_repair_log') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'student_room_assignments' and column_name = 'assessment_case_key_version') then
    raise exception 'refusing: apply 20261211150000_mar_case_version_provenance.sql first';
  end if;
  select array_agg(a.id) into v_todo
    from public.student_room_assignments a
    join public.manual_mar_assignment_snapshots s on s.assignment_id = a.id
   where a.id = any(v_ids) and a.case_key_version is distinct from s.case_version;
  if v_todo is null then raise notice 'nothing to repair: every listed assignment already matches its snapshot'; return; end if;

  select count(*) into v_bad
    from unnest(v_todo) t(id)
    join public.student_room_assignments a on a.id = t.id
    join public.manual_mar_assignment_snapshots s on s.assignment_id = a.id
    join public.rooms r on r.id = a.room_id
   where a.room_id is distinct from s.room_id
      or r.patient_id is distinct from s.patient_id
      or a.assessment_case_key_version is distinct from a.case_key_version
      or a.case_key_version not like 'case-key-v%';
  if v_bad > 0 then raise exception 'refusing: % assignment(s) fail the scope/provenance checks', v_bad; end if;

  -- case_key_version is the only column allowed to differ afterwards
  select md5(string_agg((to_jsonb(a) - 'case_key_version')::text, '|' order by a.id)) into v_before
    from public.student_room_assignments a where a.id = any(v_todo);
  select md5(string_agg(to_jsonb(s)::text, '|' order by s.id)) into v_snap_before
    from public.manual_mar_assignment_snapshots s where s.assignment_id = any(v_todo);

  -- Keep updated_at exact, and let this one repair past the immutability guard.
  alter table public.student_room_assignments disable trigger preserve_assignment_mar_case_version;
  alter table public.student_room_assignments disable trigger update_assignments_updated_at;

  insert into public.mar_case_version_repair_log(assignment_id, prior_case_key_version, restored_case_key_version, snapshot_id)
    select a.id, a.case_key_version, s.case_version, s.id
      from public.student_room_assignments a
      join public.manual_mar_assignment_snapshots s on s.assignment_id = a.id
     where a.id = any(v_todo);
  update public.student_room_assignments a
     set case_key_version = s.case_version
    from public.manual_mar_assignment_snapshots s
   where s.assignment_id = a.id and a.id = any(v_todo);
  get diagnostics v_n = row_count;

  alter table public.student_room_assignments enable trigger update_assignments_updated_at;
  alter table public.student_room_assignments enable trigger preserve_assignment_mar_case_version;

  if v_n <> array_length(v_todo, 1) then raise exception 'updated % row(s), expected %', v_n, array_length(v_todo, 1); end if;
  select md5(string_agg((to_jsonb(a) - 'case_key_version')::text, '|' order by a.id)) into v_after
    from public.student_room_assignments a where a.id = any(v_todo);
  select md5(string_agg(to_jsonb(s)::text, '|' order by s.id)) into v_snap_after
    from public.manual_mar_assignment_snapshots s where s.assignment_id = any(v_todo);
  if v_before is distinct from v_after then raise exception 'refusing: columns other than case_key_version changed'; end if;
  if v_snap_before is distinct from v_snap_after then raise exception 'refusing: snapshots changed'; end if;
  if exists (select 1 from public.student_room_assignments a join public.manual_mar_assignment_snapshots s on s.assignment_id = a.id
              where a.id = any(v_todo) and a.case_key_version is distinct from s.case_version) then
    raise exception 'refusing: a repaired row still differs from its snapshot';
  end if;
  raise notice 'repaired % assignment(s): %', v_n, v_todo;
end $$;
commit;
