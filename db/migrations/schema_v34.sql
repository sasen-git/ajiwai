-- v34: make the per-buyer active checkout cap database-enforced.
--
-- New checkout code claims one of three numbered slots. The partial unique
-- index makes parallel requests contend atomically instead of all passing a
-- COUNT(*) check before any insert becomes visible. Reservations created by
-- the previous deploy have NULL user_slot and naturally expire within 15
-- minutes; the new code counts those legacy holds while allocating slots.
ALTER TABLE checkout_reservations ADD COLUMN user_slot INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS idx_checkout_user_active_slot
  ON checkout_reservations (user_id, user_slot)
  WHERE status = 'active' AND user_slot IS NOT NULL;
