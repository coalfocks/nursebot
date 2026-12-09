-- Rollback for 20261209_enable_learning_library_practice_rooms.sql. Idempotent.
-- Disables (does not delete) the approvals, so the audit columns survive.
-- Existing practice attempts are kept (learner history) and their owners can
-- still open them via /practice/:id; no NEW attempt can start, and the Learning
-- Library shows "No practice case is configured for this video yet" again.
update public.learning_library_practice_rooms
   set enabled = false, updated_at = now()
 where video_id in (
  '8d70f650-bfad-40d8-b52e-bf39f549db62','ef3cf2ec-2091-4db7-86ac-5910aaced43c',
  '623d49a5-3400-4d32-9a84-3a82b536841c','a25d3424-afdf-42a4-b8e3-ea8652c78e2e',
  '1a004bd9-a257-4fd5-a285-f72ddd501e78','06216dc8-3420-49c3-a10c-dee8455a47db',
  '4580468f-2aec-4fff-9444-6a7ed50ddc9e');
