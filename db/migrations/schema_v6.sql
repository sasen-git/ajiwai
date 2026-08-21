-- Tastemaker: keep the two signals distinct in the vote log.
--   'taste' = art-only pairwise ("which would you rather live with?")
--   'room'  = same-room A/B placement ("which belongs in this room?")
-- Additive. Apply LOCAL first, verify, then remote once approved:
--   node scripts/apply-schema-remote.mjs schema_v6.sql --local
--   node scripts/apply-schema-remote.mjs schema_v6.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)
ALTER TABLE taste_votes ADD COLUMN kind TEXT DEFAULT 'taste'; -- taste | room
ALTER TABLE taste_votes ADD COLUMN room_id TEXT;              -- scene id for room votes
