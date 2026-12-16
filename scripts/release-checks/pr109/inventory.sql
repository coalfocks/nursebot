-- Read-only inventory for PR 109 at dd990d1. No DDL or row changes.
-- Run before the release and again after all five migrations in a test environment.
-- Before: check prerequisites and compare absent items with the migration ledger.
-- After: expect nine present items and three prerequisites marked ok.
-- The fourth migration replaces the school-create function from the second.
-- A body difference (including whitespace) requires review, never blind replay.
-- Definitions are SHA-256 of the final function bodies in the frozen Git tree.
-- Privilege and trigger checks supplement functional tests. They do not replace them.
-- Run with a database operator role on authorized staging. Returns no application rows.
-- A missing prerequisite or a partial entry needs investigation before rollout.
-- Compare with the actual migration ledger separately. This does not test Edge deployments.
WITH expected_body(proc, digest) AS (
  VALUES
    ('commit_feedback_result','e46e7e9c3512b701dab0ee56812b8b4c510e3c3ba79255b288029a82cb56cdfe'),
    ('admin_create_school_with_audit','e86ab3147683821ed18352fc57201a87ec7edf47c07d4a9c715ff573ddfdc077'),
    ('delete_simulation_patient','4578f08d3aa69bfae9f4ece4d9838d1764f47f2f0c3023bbef0d558ee7102323'),
    ('check_room_patient_is_available','bf6b44748f8cb34eb2f3c615248f23a5e06adfdf20374e57c01fdeebfc81b011'),
    ('delete_unused_school','97ced30cd660e08ca085fcb59b1dfb0689e9bc60d019d9aa83b3834d7f754e60'),
    ('check_room_availability_school_refs','ef2c49196f334a06ddd6088bd6a1b51ec41fccd88a05bfb6bf8cdc271c3eea73'),
    ('save_room_clinical_tags','1e291dbc35394316ea987278c3f39bada90a8c48de70cc93a660899339b2ec54'),
    ('get_completed_assignment_clinical_tags','5b05a30cbf65b5159b003faea2561db526f0491714f3be465cfe8772b620c367')
), functions(version, signature, service_only) AS (
  VALUES
    ('20261212180000','public.commit_feedback_result(uuid,text,jsonb,jsonb,boolean)',true),
    ('20261214200000','public.admin_create_school_with_audit(uuid,text,text)',true),
    ('20261216001000','public.delete_simulation_patient(uuid,uuid,text)',false),
    ('20261216003000','public.delete_unused_school(uuid,uuid,text,text)',true),
    ('20261216004000','public.save_room_clinical_tags(bigint,text[],text[])',false),
    ('20261216004000','public.get_completed_assignment_clinical_tags(uuid)',false)
), routines AS (
  SELECT version, signature, service_only, to_regprocedure(signature) AS fn, digest
    FROM functions JOIN expected_body ON proc=split_part(split_part(signature,'(',1),'.',2)
), columns_needed(relation, names) AS (
  VALUES
   ('public.profiles','id role school_id'),
   ('public.rooms','id room_number school_id available_school_ids patient_id'),
   ('public.patients','id school_id room_id updated_at deleted_at'),
   ('public.schools','id name slug'),
   ('public.admin_user_audit','action actor_user_id email school_id role before_state after_state target_user_id'),
   ('public.student_room_assignments','id student_id room_id status school_id feedback_status feedback_error communication_score mdm_score grade communication_breakdown mdm_breakdown learning_objectives nurse_feedback feedback_generated_at scoring_start_at rubric_version assessment_case_key_version assessment_version source_event_ids technical_incomplete safety_result feedback_debrief case_key_version'),
   ('public.feedback_assessment_runs','id assignment_id attempt_id rubric_version case_key_version assessment_version scoring_start_at source_event_ids technical_incomplete input_fingerprint result created_at'),
   ('public.case_blueprints','source_patient_id'),
   ('public.learning_library_practice_card','room_id'),
   ('public.learning_library_practice_rooms','room_id'),
   ('public.walkthrough_sandbox_launches','room_id')
), missing AS (
  SELECT relation||'.'||col AS key FROM columns_needed
    CROSS JOIN LATERAL unnest(string_to_array(names,' ')) AS fields(col)
    WHERE NOT EXISTS (
      SELECT FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass(relation)
      AND attname=col AND attnum>0 AND NOT attisdropped
    )
), checks AS (
  SELECT 'prerequisite' AS area, 'manifest execution by feedback service' AS item,
    CASE WHEN coalesce(has_function_privilege('service_role',to_regprocedure('public.get_assignment_event_manifest(uuid)'),'EXECUTE'),false)
         THEN 'ok' ELSE 'missing' END AS state
  UNION ALL SELECT 'prerequisite','legacy patient-deletion overload',
    CASE WHEN to_regprocedure('public.delete_simulation_patient(uuid,uuid,timestamp with time zone)') IS NULL THEN 'ok' ELSE 'conflict' END
  UNION ALL SELECT 'prerequisite','room school availability type',
    CASE WHEN EXISTS(SELECT FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.rooms')
        AND attname='available_school_ids' AND atttypid='uuid[]'::regtype AND NOT attisdropped) THEN 'ok' ELSE 'check type' END
  UNION ALL SELECT 'prerequisite',key,'missing' FROM missing
  UNION ALL SELECT version,signature,
    CASE WHEN fn IS NULL THEN 'absent'
         WHEN has_function_privilege('anon',fn,'EXECUTE')
            OR has_function_privilege('authenticated',fn,'EXECUTE') IS DISTINCT FROM (NOT service_only)
            OR (service_only AND NOT has_function_privilege('service_role',fn,'EXECUTE'))
           THEN 'check permissions'
         WHEN NOT EXISTS (
             SELECT FROM pg_catalog.pg_proc p WHERE p.oid=fn AND p.prosecdef
             AND encode(sha256(convert_to(replace(p.prosrc,chr(13),''),'UTF8')),'hex')=digest
           ) THEN 'check definition'
         ELSE 'present' END
    FROM routines
  UNION ALL SELECT '20261216004000','clinical tag storage',
    CASE WHEN to_regclass('public.room_clinical_tags') IS NULL THEN 'absent'
         WHEN NOT EXISTS (SELECT FROM pg_catalog.pg_class WHERE oid=to_regclass('public.room_clinical_tags') AND relrowsecurity)
           OR NOT EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid=to_regclass('public.room_clinical_tags') AND polname='room administrators read clinical tags')
           OR NOT has_table_privilege('authenticated',to_regclass('public.room_clinical_tags'),'SELECT')
           OR has_table_privilege('authenticated',to_regclass('public.room_clinical_tags'),'INSERT,UPDATE,DELETE')
           OR has_table_privilege('anon',to_regclass('public.room_clinical_tags'),'SELECT,INSERT,UPDATE,DELETE')
           THEN 'check permissions' ELSE 'present' END
  UNION ALL SELECT version,trigger_name,
    CASE WHEN NOT EXISTS (SELECT FROM pg_catalog.pg_trigger
      WHERE tgrelid=to_regclass('public.rooms') AND tgname=trigger_name AND NOT tgisinternal) THEN 'absent'
      WHEN EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE tgrelid=to_regclass('public.rooms')
        AND tgname=trigger_name AND tgenabled in ('O','A') AND tgfoid=to_regprocedure('public.'||trigger_name||'()')
        AND EXISTS (
          SELECT FROM pg_catalog.pg_proc p JOIN expected_body b ON b.proc=trigger_name
          WHERE p.oid=tgfoid AND encode(sha256(convert_to(replace(p.prosrc,chr(13),''),'UTF8')),'hex')=b.digest
        )) THEN 'present'
      ELSE 'check trigger' END
    FROM (VALUES ('20261216001000','check_room_patient_is_available'),
                 ('20261216003000','check_room_availability_school_refs')) AS protection(version,trigger_name)
)
SELECT area, item, state FROM checks ORDER BY area, item;
