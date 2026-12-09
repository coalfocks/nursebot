-- Rollback for 20261210010000_manual_mar_publish_from_saved_history.sql. Idempotent.
-- Removes only the function that migration added. It does NOT delete a packet,
-- audit row or authored case version the function already created: those are
-- normal manual-MAR data (identical to an editor save + publish) that learner
-- attempts may already be snapshotted from. To undo the one-time Room 101
-- publish itself, see
-- supabase/scripts/20261210_room_101_first_mar_packet.down.sql (guarded).
-- Frontend note: after this rollback the editor's "Publish packet from saved
-- history" button gets an RPC error and nothing is written; existing packets
-- keep opening on the manual path.
begin;
drop function if exists public.publish_manual_mar_packet_from_history(uuid, integer, integer, text);
commit;
