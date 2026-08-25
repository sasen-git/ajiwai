-- v25: reviews become two-sided. A completed sale has two people in it, so it
-- has two things that can be said about it: the buyer on the seller, and the
-- seller on the buyer.
--
-- WHY A NEW TABLE RATHER THAN A REWRITE OF `reviews`.
--
-- v24 made order_id the PRIMARY KEY, which is precisely the constraint that
-- permits one review per order. Two directions need (order_id, author_role),
-- and SQLite cannot alter a primary key in place — the usual answer is
-- create-insert-drop-rename.
--
-- That answer is wrong here, and not for data reasons. The deployed writer at
-- functions/api/reviews.js says `ON CONFLICT(order_id) DO UPDATE`. A conflict
-- target must match a uniqueness constraint exactly, so the moment `reviews`
-- has a composite key that statement stops matching anything and SQLite
-- refuses it outright: not a wrong answer, a hard error on every POST. This
-- repo applies schema BEFORE the deploy that needs it (db/migrations/README.md,
-- ARTIST_DRIVE_RUNBOOK §Step 4), and that order is only safe while the new
-- schema is backward compatible with the code already running. A rewrite of
-- `reviews` would not be, and would 500 every review for the length of the gap
-- between the two commands.
--
-- Leaving `reviews` alone and putting the two-sided model in a new table keeps
-- the migration additive, so the documented order still holds and the currently
-- deployed code keeps working untouched right up to the moment it is replaced.
-- The window disappears rather than being shrunk and apologised for.
--
-- `reviews` is left in place DELIBERATELY, empty and unread by the new code. It
-- is not garbage: it is the rollback. Drop it in a later migration once this
-- one has been live long enough that nothing wants to go back, and not before.
--
-- That rollback HAS A SHELF LIFE, and it expires quietly. `reviews` is a
-- snapshot from before the deploy, not a mirror of what came after: the moment
-- the first review is written post-deploy it lands in order_reviews, and
-- reverting the code then means reverting to a reader that cannot see it. So
-- the revert is clean for the window you would actually use it in — the minutes
-- after deploying, while checking it works — and silently lossy after that.
-- Past that point, going back means moving rows, not just moving code.
--
--   * author_role — 'buyer' (a buyer reviewing the seller) or 'seller' (a
--     seller reviewing the buyer). With order_id it is the primary key: two
--     reviews per order, never three.
--   * author_id / subject_id — who wrote it, who it is about. Every "reviews OF
--     this person" query reads subject_id and does not care which direction it
--     came from, which is what makes the storefront's two sections one query
--     shape rather than two.
--   * show_name keeps its v24 meaning in both directions: the author decides
--     whether their name appears, default off. A seller's review of a buyer
--     reads "a collector" by default exactly as the reverse does.
--   * index names say subject/author, not buyer/artist. With two directions
--     "buyer" names a party rather than a role, and an index name outlives the
--     reasoning that produced it.
--
-- The backfill is a no-op today (production `reviews` holds 0 rows, verified
-- immediately before writing this) and stays correct if a row lands between
-- now and the apply.
--
-- Apply LOCAL first, verify, then remote once approved:
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v25.sql --local
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v25.sql
-- Verify (both tables present, counts agree, every carried row a buyer's):
--   SELECT name FROM sqlite_master WHERE type='table' AND name IN ('reviews','order_reviews');
--   SELECT author_role, COUNT(*) FROM order_reviews GROUP BY author_role;

CREATE TABLE IF NOT EXISTS order_reviews (
  order_id    TEXT NOT NULL,
  author_role TEXT NOT NULL,            -- 'buyer' | 'seller'
  artwork_id  TEXT NOT NULL,
  artist_id   TEXT NOT NULL,
  buyer_id    TEXT NOT NULL,
  author_id   TEXT NOT NULL,
  subject_id  TEXT NOT NULL,
  stars       INTEGER NOT NULL,
  body        TEXT DEFAULT '',
  show_name   INTEGER DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (order_id, author_role)
);

-- carry anything v24 collected; every such row is a buyer reviewing the seller
INSERT OR IGNORE INTO order_reviews
  (order_id, author_role, artwork_id, artist_id, buyer_id,
   author_id, subject_id, stars, body, show_name, created_at, updated_at)
SELECT order_id, 'buyer', artwork_id, artist_id, buyer_id,
       buyer_id, artist_id, stars, body, show_name, created_at, updated_at
  FROM reviews;

-- "everything said about this person", either direction: the storefront's query
CREATE INDEX IF NOT EXISTS idx_order_reviews_subject ON order_reviews (subject_id, created_at);
-- "what have I written": the orders page and the Studio's sales rows
CREATE INDEX IF NOT EXISTS idx_order_reviews_author  ON order_reviews (author_id);
