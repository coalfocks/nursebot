-- Undo for 20261211_seed_feedback_prompts_from_live.sql: removes ONLY seed revisions (revision 1, no author)
-- of keys that have no later revision. Edited keys are left alone. The table is append-only, so the guard
-- trigger is disabled for this statement and re-enabled in the same transaction.
begin;
alter table public.feedback_prompt_revisions disable trigger feedback_prompt_revisions_no_change;
delete from public.feedback_prompt_revisions r
 where r.revision = 1 and r.created_by is null
   and not exists (select 1 from public.feedback_prompt_revisions later where later.prompt_key = r.prompt_key and later.revision > 1);
alter table public.feedback_prompt_revisions enable trigger feedback_prompt_revisions_no_change;
commit;
