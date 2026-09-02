-- v44: one-time welcome tour for newly invited accounts.
--
-- Existing accounts have already learned the application, so mark them as
-- introduced when this migration lands. Accounts created afterwards keep the
-- NULL default until they finish or skip the welcome tour.

ALTER TABLE users ADD COLUMN welcome_tour_at INTEGER;

UPDATE users
   SET welcome_tour_at = created_at
 WHERE welcome_tour_at IS NULL;
