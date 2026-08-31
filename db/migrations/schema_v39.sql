-- v39: browsers that belong to the people running the site.
--
-- WHAT WAS WRONG. /api/track already refuses to record a hit while an admin is
-- signed in, resolved from the session cookie rather than a localStorage flag,
-- so it holds across devices. But it only knows who you are from the moment you
-- sign in, and a visit does not start there. The real shape of a working
-- session is: land on the home page, read the gallery, open a storefront,
-- THEN sign in to check something. Everything before the sign-in was recorded
-- as an anonymous stranger, and stayed that way for good, because identity
-- arrived after the rows did.
--
-- Worse in a private window on a phone, where localStorage dies with the
-- window: every visit mints a brand new visitor id, so the same person reads as
-- a fresh unique visitor every single time.
--
-- WHAT THIS TABLE IS. The durable link between a browser and the fact that it
-- is ours. When a hit arrives carrying a session cookie for one of our own
-- accounts, the visitor id in that same payload is written here, once. From
-- then on:
--
--   * every LATER hit from that browser is dropped at ingest, signed in or not,
--     which is what makes "start signed out, sign in later" work on the next
--     visit as well as this one;
--   * every EARLIER hit from that browser disappears from the admin readout,
--     because the analytics queries filter on this table rather than on
--     user_id. The claim is retroactive by construction: no backfill, no delete,
--     and nothing to re-run when a new device shows up.
--
-- WHY A CLAIM AND NOT A DELETE. Deleting the visitor's rows on sign-in would
-- also be retroactive, and irreversible for the case where one of us signs in
-- on someone else's machine to demo something. Rows kept and filtered can be
-- unclaimed; rows deleted cannot. "Remove my own hits" in backstage still
-- deletes, and now deletes by this table, so the destructive version stays a
-- deliberate button press rather than a side effect of signing in.
--
-- WHY NOT REUSE hidden_visitors (v10). That table is a human judgement call
-- ("this one is an undetected bot"), unhidden by the same hand that hid it.
-- This one is derived automatically and would be re-derived on the next hit, so
-- an unhide would silently fight the tracker. Separate tables keep the two
-- counts separate in the summary as well: bots you dismissed, versus you.
--
--   * user_id is the account that proved it, kept for reading later ("which of
--     my accounts was this?"). Not a foreign key: the row must stay legible if
--     the account is deleted, same reasoning as bug_reports.user_email in v26.
--   * at is when the browser was claimed, not when it was first seen.
--
-- Additive: CREATE IF NOT EXISTS only, so it can be applied ahead of the deploy
-- that uses it, per db/migrations/README.md. The code that reads it tolerates
-- the table being absent, so the two orderings are both safe.
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v39.sql --local
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v39.sql
-- Verify (table present, and empty until the first signed-in hit):
--   SELECT name FROM sqlite_master WHERE type='table' AND name='own_visitors';
--   SELECT COUNT(*) FROM own_visitors;

CREATE TABLE IF NOT EXISTS own_visitors (
  visitor TEXT PRIMARY KEY,
  user_id TEXT DEFAULT '',
  at      INTEGER NOT NULL
);
