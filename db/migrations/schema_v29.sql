-- v29: what a person agreed to when they joined, recorded separately.
--
-- Four columns rather than one "accepted terms" flag, because they are four
-- different promises and only three of them are conditions of joining. A single
-- flag cannot answer "did this artist consent to training?" a year later, which
-- is the question most likely to be asked and the one a boolean called
-- `terms_ok` would answer misleadingly.
--
--   terms_at        when they agreed. NULL means they never have: everyone who
--                   joined before this migration, which is why the app asks
--                   again rather than assuming.
--   terms_version   which wording they agreed TO. The rules will be reworded,
--                   and "they accepted the terms" is worth nothing without
--                   saying which terms. Bump TERMS_VERSION in js/app.js when
--                   the wording changes materially and everyone is asked again.
--   consent_match   their work may be ANALYSED to match it to rooms. Named for
--                   what it permits rather than "training", because those are
--                   different promises: this one covers reading an image for
--                   colour, scale and mood so the matcher can place it, and
--                   explicitly not generating art from it. A column called
--                   consent_train would have been read, correctly, as the
--                   broader thing. A condition of listing, and stored as its
--                   own answer so that if it ever becomes optional it can be
--                   honoured per artist without a migration.
--   consent_promo   OPTIONAL. Their work may be shared with credit on Ajiwai's
--                   own channels. Defaults to 0, so silence is a no: an opt-in
--                   that defaults to yes is not an opt-in.
--
-- All four are ADD COLUMN, so the deployed code keeps working while this lands.
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v29.sql --local
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v29.sql
-- Verify:
--   SELECT COUNT(*) FROM pragma_table_info('users')
--    WHERE name IN ('terms_at','terms_version','consent_match','consent_promo');  -- 4

ALTER TABLE users ADD COLUMN terms_at      INTEGER;
ALTER TABLE users ADD COLUMN terms_version TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN consent_match INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN consent_promo INTEGER DEFAULT 0;
