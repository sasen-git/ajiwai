-- Public-profile section visibility (likes / follows / purchases).
-- Apply with:
--   node scripts/apply-schema-remote.mjs schema_v4.sql --local
--   node scripts/apply-schema-remote.mjs schema_v4.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)

ALTER TABLE users ADD COLUMN pub_sections TEXT DEFAULT '{}';
