-- v30: agreements, as evidence rather than as a flag.
--
-- users.terms_at (v29) answers "has this person agreed" quickly, which is what
-- the gate needs on every request. It cannot answer the question that actually
-- gets asked later, which is "agreed to WHAT, when, and how do you know". It is
-- one mutable cell: agreeing again overwrites it, and it records neither the
-- words shown nor any evidence that a person, rather than a script, ticked
-- anything.
--
-- So acceptances are APPEND-ONLY rows here, and users.terms_at becomes a
-- denormalised convenience derived from them. Nothing updates or deletes this
-- table. A person who agrees to a new version gets a second row; the first one
-- stays, because it is the record of what they agreed to at the time.
--
-- WHAT MAKES A CLICKWRAP AGREEMENT STAND UP, and which column carries it:
--
--   the exact document shown  ->  text_sha256, over js/terms-text.js's
--                                 termsDocument(). A version label alone proves
--                                 nothing: the words behind the label live in a
--                                 file that can be edited afterwards. A digest
--                                 pins them. Keep superseded wordings in git.
--   affirmative action        ->  clauses, the per-tick answers as JSON. Not
--                                 "they continued using the site", which is not
--                                 assent; four boxes that start unticked and
--                                 must each be ticked.
--   who                       ->  user_id, and user_email as it was at the
--                                 time, denormalised on purpose so the row
--                                 stays legible after an address changes.
--   when                      ->  created_at.
--   from where                ->  ip and user_agent. Weak evidence alone,
--                                 corroborating evidence together, and the
--                                 thing whose absence gets noticed.
--
-- No UNIQUE on user_id: more than one row per person is the intended shape.
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v30.sql --local
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v30.sql
-- Verify:
--   SELECT name FROM sqlite_master WHERE type='table' AND name='agreements';

CREATE TABLE IF NOT EXISTS agreements (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  user_email   TEXT DEFAULT '',
  version      TEXT NOT NULL,        -- TERMS_VERSION as presented
  text_sha256  TEXT NOT NULL,        -- digest of the exact document
  clauses      TEXT NOT NULL,        -- {"rules":true,"original":true,...}
  ip           TEXT DEFAULT '',
  user_agent   TEXT DEFAULT '',
  created_at   INTEGER NOT NULL
);

-- "what has this person agreed to", newest first: the only read there is
CREATE INDEX IF NOT EXISTS idx_agreements_user ON agreements (user_id, created_at);
