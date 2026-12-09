-- Rollback for 20261209_enable_learning_library_practice_card_room_101.sql. Idempotent.
-- Disables (does not delete) the library-level card row, so its audit columns
-- survive. Practice attempts already started from the card are kept and keep
-- opening for their owner via /practice/:id; no NEW attempt can start and the
-- Learning Library card shows "not available yet".
update public.learning_library_practice_card
   set enabled = false, updated_at = now()
 where card_key = 'library' and enabled;
