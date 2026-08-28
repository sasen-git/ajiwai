-- v35: give room photos collected before versioned retention a finite expiry.
--
-- The old endpoint stored CURRENT_TIMESTAMP text; the new one stores epoch ms.
-- Handle both affinities. Anything unparsable receives 90 days from migration
-- time instead of remaining unbounded.
UPDATE room_pool
   SET expires_at = COALESCE(
     CASE
       WHEN typeof(created_at) IN ('integer','real') THEN CAST(created_at AS INTEGER)
       ELSE unixepoch(created_at) * 1000
     END,
     CAST(strftime('%s','now') AS INTEGER) * 1000
   ) + 7776000000
 WHERE expires_at IS NULL;
