-- v12: tie analytics to signed-in people, and give invites a per-artist identity.
--
--   * analytics_events.user_id — stamped SERVER-side from the session cookie, so
--     an admin can tell an invited artist's visit apart from a random one. The
--     client never sends it and cannot forge it.
--   * invites.name — the person's name, kept separate from `label` (which stays
--     the batch tag), so the invite table reads like a contact list.
--
-- Additive only. Apply with:
--   node scripts/apply-schema-remote.mjs schema_v12.sql --local
--   node scripts/apply-schema-remote.mjs schema_v12.sql
-- (Do NOT use `wrangler d1 execute --remote --file=` — that goes through D1's
--  import API, which an OAuth login token is not scoped for.)

ALTER TABLE analytics_events ADD COLUMN user_id TEXT;
CREATE INDEX IF NOT EXISTS idx_ae_user ON analytics_events (user_id, ts);

ALTER TABLE invites ADD COLUMN name TEXT DEFAULT '';
