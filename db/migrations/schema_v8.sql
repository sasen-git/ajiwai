-- v8: record device class (mobile/desktop) on each analytics event, so the
-- admin panel can see mobile attempts (the app is desktop-only for now).
-- Apply with:
--   node scripts/apply-schema-remote.mjs schema_v8.sql --local
--   node scripts/apply-schema-remote.mjs schema_v8.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)

ALTER TABLE analytics_events ADD COLUMN device TEXT;
