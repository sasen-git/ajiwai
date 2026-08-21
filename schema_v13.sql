-- v13: structured moderation feedback.
--
--   * artworks.feedback_flags — JSON array of the specific things a listing is
--     still missing (["dims","price"]). The free-text note in moderation_note
--     stays as it was; this makes the same feedback renderable as a checklist in
--     the artist's studio, so "we need a bit more" never reads as a rejection.
--
-- Additive only. Apply with:
--   node scripts/apply-schema-remote.mjs schema_v13.sql --local
--   node scripts/apply-schema-remote.mjs schema_v13.sql
-- The API tolerates this column's absence, so applying it late is safe.

ALTER TABLE artworks ADD COLUMN feedback_flags TEXT DEFAULT '[]';
