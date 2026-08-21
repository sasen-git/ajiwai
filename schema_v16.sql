-- v16: notifications you can read in the app, not just mail that already left.
--
-- v15 gave us notification_log, but that is a record of what we *sent* — an
-- audit trail and the thing that stops a busy piece firing fifty emails. It has
-- no notion of read or unread, and it deliberately has gaps in it: a second
-- note inside the suppression window writes no row, because no email went.
--
-- A bell needs the opposite. Every event gets a row here whether or not mail
-- went out, because showing a badge costs the reader nothing. The two tables
-- answer different questions and neither can be derived from the other:
--
--   notification_log  did we email this person about this, recently?
--   notifications     what has happened that this person has not looked at?
--
--   * href — where tapping it goes, decided when the event happens rather than
--     reconstructed in the client from kind and subject_id.
--   * read_at NULL = unread. The badge is a count of these.
--
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   node scripts/apply-schema-remote.mjs schema_v16.sql --local
--   node scripts/apply-schema-remote.mjs schema_v16.sql
-- Verify:
--   SELECT name FROM sqlite_master WHERE type='table' AND name='notifications';

CREATE TABLE IF NOT EXISTS notifications (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL,        -- sale | comment | reply | mention
  subject_id  TEXT DEFAULT '',      -- the work or order it concerns
  title       TEXT NOT NULL,        -- one line, already written for display
  body        TEXT DEFAULT '',      -- the note itself, or the price
  href        TEXT DEFAULT '',      -- where tapping it goes
  read_at     INTEGER,              -- NULL until they have seen it
  created_at  INTEGER NOT NULL
);

-- the badge count and the panel list are both "this person, newest first"
CREATE INDEX IF NOT EXISTS idx_notif_user
  ON notifications (user_id, created_at);
