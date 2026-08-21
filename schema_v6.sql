-- Tastemaker: keep the two signals distinct in the vote log.
--   'taste' = art-only pairwise ("which would you rather live with?")
--   'room'  = same-room A/B placement ("which belongs in this room?")
-- Additive. Apply LOCAL first, verify, then remote once approved:
--   npx wrangler d1 execute ajiwai --local  --file=schema_v6.sql
--   npx wrangler d1 execute ajiwai --remote --file=schema_v6.sql

ALTER TABLE taste_votes ADD COLUMN kind TEXT DEFAULT 'taste'; -- taste | room
ALTER TABLE taste_votes ADD COLUMN room_id TEXT;              -- scene id for room votes
