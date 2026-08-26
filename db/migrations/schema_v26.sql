-- v26: bug reports from beta testers.
--
-- A bug report is worth having only if it can be diagnosed, and the person
-- filing it is the worst-placed to describe their own environment. So the note
-- is the smallest part of the row: everything around it is captured for them at
-- the moment they hit send, because "it looked wrong on my phone" and
-- "iPhone 13, Safari, 390x844, on /app?tab=artist, app.js v=96914170" are the
-- same report and only one of them can be acted on.
--
-- Columns are the things worth FILTERING or SORTING by. Everything else that
-- might help goes in `meta` as JSON, because the useful long tail (locale,
-- timezone, colour scheme, reduced motion, connection type, storage access,
-- the last JS error seen) changes faster than a schema should.
--
--   * user_email is denormalised on purpose. A report is read weeks later, and
--     joining to users to find out who filed it fails exactly when it matters
--     most: after the account is deleted or the email changed. The row should
--     stay legible on its own.
--   * page and view are separate. The URL says where the browser was; `view`
--     says which of the SPA's sections was actually on screen, and the two
--     disagree constantly in a single-page app.
--   * app_version is the content hash from the ?v= cache-buster, so a report
--     can be tied to the exact bundle that produced it. A returning browser can
--     be running a build several deploys old, and that is frequently the bug.
--   * status lets backstage close one without deleting it. Reports are
--     evidence; the closed ones are how you notice a bug came back.
--
-- Additive: CREATE IF NOT EXISTS only, so it can be applied ahead of the deploy
-- that uses it, per db/migrations/README.md.
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v26.sql --local
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v26.sql
-- Verify:
--   SELECT name FROM sqlite_master WHERE type='table' AND name='bug_reports';

CREATE TABLE IF NOT EXISTS bug_reports (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  user_email  TEXT DEFAULT '',
  user_name   TEXT DEFAULT '',
  note        TEXT NOT NULL,
  page        TEXT DEFAULT '',       -- pathname + search at the moment of filing
  view        TEXT DEFAULT '',       -- the SPA section actually on screen
  device      TEXT DEFAULT '',       -- 'mobile' | 'desktop', by the app's own test
  viewport    TEXT DEFAULT '',       -- e.g. 390x844
  screen      TEXT DEFAULT '',       -- physical screen, which viewport is not
  ua          TEXT DEFAULT '',
  app_version TEXT DEFAULT '',       -- ?v= content hash of the running bundle
  meta        TEXT DEFAULT '{}',     -- JSON: the long tail, see header
  status      TEXT NOT NULL DEFAULT 'open',
  created_at  INTEGER NOT NULL
);

-- backstage reads open reports newest first; that is the only query there is
CREATE INDEX IF NOT EXISTS idx_bug_reports_open ON bug_reports (status, created_at);
