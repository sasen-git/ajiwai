-- v43: named invitation-email template library.
--
-- The singleton in invite_email_settings remains the current editor contents,
-- so existing behavior and drafts keep working. Named templates are reusable
-- library entries. Editing or deleting one never rewrites an artist's prepared
-- invitation email.

CREATE TABLE IF NOT EXISTS invite_email_templates (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL COLLATE NOCASE UNIQUE,
  subject_template TEXT NOT NULL DEFAULT '',
  body_template    TEXT NOT NULL DEFAULT '',
  created_by       TEXT DEFAULT '',
  created_at       INTEGER NOT NULL,
  updated_by       TEXT DEFAULT '',
  updated_at       INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invite_email_templates_updated
  ON invite_email_templates (updated_at DESC);

-- Carry the editor that existed before the library into the library once.
INSERT OR IGNORE INTO invite_email_templates
  (id, name, subject_template, body_template, created_by, created_at, updated_by, updated_at)
SELECT 'legacy-current', 'Current template', subject_template, body_template,
       updated_by, updated_at, updated_by, updated_at
  FROM invite_email_settings
 WHERE id = 1 AND (TRIM(subject_template) != '' OR TRIM(body_template) != '');
