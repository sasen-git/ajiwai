-- v24: buyer reviews. One per order — the review is of a purchase, not a vibe,
-- so only the buyer of a paid order can leave one, and buying twice earns two.
--
--   * stars 1–5, a short optional note.
--   * show_name — the buyer chooses AT REVIEW TIME whether their name appears
--     on the artist's public page; default is no, shown as "a collector".
--     Purchases are private by default everywhere else (users.pub_sections),
--     and a review must not leak what the buyer keeps hidden.
--   * artist_id denormalised so the storefront's average is one indexed query.
--
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v24.sql --local
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v24.sql
-- Verify:
--   SELECT name FROM sqlite_master WHERE type='table' AND name='reviews';

CREATE TABLE IF NOT EXISTS reviews (
  order_id   TEXT PRIMARY KEY,
  artwork_id TEXT NOT NULL,
  artist_id  TEXT NOT NULL,
  buyer_id   TEXT NOT NULL,
  stars      INTEGER NOT NULL,
  body       TEXT DEFAULT '',
  show_name  INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reviews_artist ON reviews (artist_id, created_at);
CREATE INDEX IF NOT EXISTS idx_reviews_buyer  ON reviews (buyer_id);
