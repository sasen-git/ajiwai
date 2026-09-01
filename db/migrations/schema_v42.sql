-- v42: editable, reviewable invitation emails and Outlook draft bookkeeping.
--
-- The invitation code is still owned by `invites`. These tables add the words
-- around that code: one reusable template and one editable final message per
-- invite. Outlook access tokens are deliberately NOT represented here. The
-- browser holds a short-lived delegated token only while creating drafts.
--
-- `outlook_draft_id` is not a credential. It lets a later edit update the same
-- Outlook draft instead of creating duplicates. `outlook_fingerprint` records
-- which exact subject/body/recipient version was last copied to Outlook, so the
-- UI can say when a saved draft needs updating.
--
-- Additive and inert until the matching admin UI is deployed. Apply schema
-- before code, per db/migrations/README.md.
--   node scripts/apply-schema-remote.mjs schema_v42.sql --local
--   node scripts/apply-schema-remote.mjs schema_v42.sql
-- Verify:
--   SELECT name FROM sqlite_master WHERE type='table'
--     AND name IN ('invite_email_settings','invite_email_drafts');
--   SELECT COUNT(*) FROM invite_email_drafts
--     WHERE review_state NOT IN ('editing','approved');

CREATE TABLE IF NOT EXISTS invite_email_settings (
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  subject_template TEXT NOT NULL DEFAULT '',
  body_template    TEXT NOT NULL DEFAULT '',
  updated_by       TEXT DEFAULT '',
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS invite_email_drafts (
  invite_code         TEXT PRIMARY KEY,
  personal_note       TEXT NOT NULL DEFAULT '',
  subject             TEXT NOT NULL DEFAULT '',
  body                TEXT NOT NULL DEFAULT '',
  review_state        TEXT NOT NULL DEFAULT 'editing'
                       CHECK (review_state IN ('editing','approved')),
  outlook_draft_id    TEXT DEFAULT '',
  outlook_fingerprint TEXT DEFAULT '',
  outlook_drafted_at  INTEGER,
  updated_by          TEXT DEFAULT '',
  updated_at          INTEGER NOT NULL,
  FOREIGN KEY (invite_code) REFERENCES invites(code)
);

CREATE INDEX IF NOT EXISTS idx_invite_email_review
  ON invite_email_drafts (review_state, updated_at);
