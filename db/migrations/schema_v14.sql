-- v14: comments on artwork.
--
--   * comments — one row per remark. Threading is exactly one level deep:
--     parent_id NULL is a top-level comment, anything else is a reply to one.
--     Deeper trees turn a conversation under a painting into a forum.
--   * mentions — JSON array of users.id the body references with @. Verified
--     server-side against the artists table before it is stored, so a comment
--     cannot claim to reference someone it does not name.
--   * status — live | removed. Removal is soft: the row stays so a repeat
--     offender is still visible in moderation.
--
-- Contact details (emails, phone numbers) are rejected at write time by
-- js/contact-filter.js, which both the browser and the Worker import. Nothing
-- about that lives in the schema: a blocked comment is never stored.
--
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   node scripts/apply-schema-remote.mjs schema_v14.sql --local
--   node scripts/apply-schema-remote.mjs schema_v14.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)
-- Verify:
--   SELECT name FROM sqlite_master WHERE type='table' AND name='comments';

CREATE TABLE IF NOT EXISTS comments (
  id          TEXT PRIMARY KEY,
  work_id     TEXT NOT NULL,              -- artworks.id (uuid) or a Met catalogue id
  user_id     TEXT NOT NULL,
  parent_id   TEXT,                       -- NULL = top level, else the comment replied to
  body        TEXT NOT NULL,
  mentions    TEXT DEFAULT '[]',          -- JSON array of users.id, verified on write
  status      TEXT NOT NULL DEFAULT 'live', -- live | removed
  removed_by  TEXT DEFAULT '',            -- admin users.id, for the audit trail
  removed_at  INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_work ON comments (work_id, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_user ON comments (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments (parent_id);
