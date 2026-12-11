-- Rolls back 20261211170000_feedback_prompt_revisions.sql. Removes the RPCs and the table.
-- The table is the only copy of saved prompt revisions: export it first if you want to keep them.
-- generate-feedback treats a missing get_active_feedback_prompts() as "use the code text".
drop function if exists public.get_active_feedback_prompts();
drop function if exists public.save_feedback_prompt(uuid, text, integer, text, text);
drop function if exists public.get_feedback_prompt_revision(text, integer);
drop function if exists public.list_feedback_prompt_revisions(text);
drop function if exists public.get_feedback_prompts();
drop function if exists public.feedback_prompts_require_super_admin();
drop function if exists public.feedback_prompt_required_tokens(text);
drop table if exists public.feedback_prompt_revisions;
drop function if exists public.feedback_prompt_revisions_append_only();
