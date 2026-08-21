-- v15: email notifications for the two things an artist actually needs to know
-- about — someone bought a piece, someone left a note on one.
--
-- Until now the only mail the system ever sent was a sign-in code. An artwork
-- could sell and nobody was told: confirmOrderPayment updated the row and wrote
-- a financial event, and that was the whole of it.
--
--   * users.notify_sales / notify_comments — per-person switches, both on by
--     default. Sales mail is the point of the platform, so turning it off is
--     deliberate rather than assumed; comment mail is the one people tire of.
--   * notification_log — one row per message we tried to send. It does two
--     jobs: an audit trail, and the thing that stops a busy piece firing fifty
--     emails. Before sending we look for a recent row with the same
--     (user, kind, subject) and skip if one is there.
--
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   node scripts/apply-schema-remote.mjs schema_v15.sql --local
--   node scripts/apply-schema-remote.mjs schema_v15.sql
-- Verify:
--   SELECT name FROM sqlite_master WHERE type='table' AND name='notification_log';

ALTER TABLE users ADD COLUMN notify_sales INTEGER DEFAULT 1;
ALTER TABLE users ADD COLUMN notify_comments INTEGER DEFAULT 1;

CREATE TABLE IF NOT EXISTS notification_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL,        -- sale | receipt | comment | reply | mention
  subject_id  TEXT NOT NULL,        -- the order id, or the work the note is on
  channel     TEXT NOT NULL DEFAULT 'email',
  delivered   INTEGER DEFAULT 0,    -- 0 = attempted but the provider refused it
  detail      TEXT DEFAULT '',
  created_at  INTEGER NOT NULL
);

-- the suppression lookup: newest first for one person, kind and subject
CREATE INDEX IF NOT EXISTS idx_notif_dedup
  ON notification_log (user_id, kind, subject_id, created_at);
