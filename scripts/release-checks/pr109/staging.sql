-- Staging readiness for PR 109 dd990d1. One SELECT over catalogs, no user rows.
-- Run before inventory.sql. Reports missing prerequisites together, including
-- when auth or the Supabase roles do not exist. A pass is only structural.
-- Use a full isolated Supabase instance for real sign-in and service testing.
-- Do not create mock auth tables, copy real users or alter production to satisfy this.
-- Restore the matching pre-release schema first. If just the audit table is
-- absent in isolated staging, its original migration is 20261015014836.
-- The six service entry points require the additional public fields below.
-- inventory.sql checks the feedback and release-specific objects in detail.
WITH required(area, relation, names) AS (
  VALUES
    ('auth','auth.users','id email created_at'),
    ('auth','auth.identities','user_id'),
    ('auth','auth.sessions','user_id'),
    ('audit','public.admin_user_audit','id actor_user_id target_user_id school_id email action role before_state after_state created_at'),
    ('directory','public.profiles','id email full_name role school_id created_at updated_at learner_program specialization_interest study_year phone_number sms_consent is_admin'),
    ('directory','public.schools','id name slug display_name enabled_programs'),
    ('assignment','public.student_room_assignments','id student_id room_id school_id status completed_at scenario_baseline feedback_status technical_incomplete communication_score mdm_score communication_breakdown mdm_breakdown is_sandbox effective_date'),
    ('feedback','public.feedback_assessment_runs','id assignment_id result'),
    ('bedside','public.rooms','id room_number emr_context patient_conversation_prompt patient_conversation_enabled patient_participation_reason patient_speaker_type'),
    ('bedside','public.patient_chat_messages','assignment_id reply_to_client_message_id role content'),
    ('bedside','public.patient_chat_requests','id assignment_id client_message_id status response_content response_role lease_expires_at updated_at')
), relations AS (
  SELECT r.area,r.relation AS item,c.oid,c.relkind,r.names
  FROM required r LEFT JOIN pg_catalog.pg_namespace n ON n.nspname=split_part(r.relation,'.',1)
  LEFT JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid AND c.relname=split_part(r.relation,'.',2)
), fields AS (
  SELECT r.area,r.item,r.oid,r.relkind,
         string_agg(w.field,', ' ORDER BY w.field) FILTER (WHERE a.attnum IS NULL) AS missing
  FROM relations r CROSS JOIN LATERAL unnest(string_to_array(r.names,' ')) w(field)
  LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid AND a.attname=w.field AND a.attnum>0 AND NOT a.attisdropped
  GROUP BY r.area,r.item,r.oid,r.relkind
), results AS (
  SELECT area,item,CASE WHEN oid IS NULL THEN 'missing table'
    WHEN relkind NOT IN ('r','p') THEN 'check relation type'
    WHEN missing IS NOT NULL THEN 'missing fields: '||missing ELSE 'ok' END AS state
  FROM fields
  UNION ALL
  SELECT 'auth',role_name,CASE WHEN EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname=role_name)
    THEN 'ok' ELSE 'missing role' END FROM (VALUES ('anon'),('authenticated'),('service_role')) roles(role_name)
  UNION ALL
  SELECT 'auth','auth.uid()',CASE WHEN EXISTS (
    SELECT FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON p.pronamespace=n.oid
    WHERE n.nspname='auth' AND p.proname='uid' AND p.pronargs=0 AND p.prorettype='uuid'::regtype
  ) THEN 'ok' ELSE 'missing UUID function' END
  UNION ALL
  SELECT 'auth','auth.users.id',CASE WHEN EXISTS (
    SELECT FROM relations r JOIN pg_catalog.pg_constraint k ON k.conrelid=r.oid
      JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid AND a.attname='id' AND NOT a.attisdropped
    WHERE r.item='auth.users' AND a.atttypid='uuid'::regtype AND k.contype='p' AND k.conkey=ARRAY[a.attnum]
  ) THEN 'ok' ELSE 'check UUID primary key' END
)
SELECT area,item,state FROM results ORDER BY state='ok',area,item;
