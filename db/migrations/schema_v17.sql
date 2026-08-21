-- v17: likes on comments, and the actor behind a notification.
--
--   * comment_likes — one row per person per comment, so the count is a COUNT
--     and "did I like this" is a lookup. Unliking deletes the row; there is no
--     soft state to keep, and the notification has already been sent.
--   * notifications.actor_id — who caused it. "X liked your note" should ring
--     once per person per comment, and without the actor there is nothing to
--     dedupe on: like, unlike, like would ring the bell three times.
--
-- A comment like raises an in-app notification and never an email, so nothing
-- here touches notification_log (v15), which is by definition the record of
-- mail that actually went out.
--
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   node scripts/apply-schema-remote.mjs schema_v17.sql --local
--   node scripts/apply-schema-remote.mjs schema_v17.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)
-- Verify:
--   SELECT name FROM sqlite_master WHERE type='table' AND name='comment_likes';
--   SELECT name FROM pragma_table_info('notifications') WHERE name = 'actor_id';

CREATE TABLE IF NOT EXISTS comment_likes (
  comment_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (comment_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_comment_likes_comment ON comment_likes (comment_id);

-- Older databases have no actor_id; push() falls back to the shape without it,
-- so applying this late degrades to a duplicate bell rather than a failed
-- insert that would silence every notification.
ALTER TABLE notifications ADD COLUMN actor_id TEXT;
