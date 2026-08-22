-- v22: site_config — one small key/value table for site-wide state that is
-- neither a user's nor a listing's.
--
-- First tenant: 'demo_studio', the canonical dressing of the Van Gogh demo
-- room. Visitors can redress the demo in their own session (sessionStorage,
-- never the server); this row is what every fresh session resets to, and only
-- an admin can write it (functions/api/demo-studio.js).
--
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v22.sql --local
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v22.sql
-- Verify:
--   SELECT name FROM sqlite_master WHERE type='table' AND name='site_config';

CREATE TABLE IF NOT EXISTS site_config (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_by TEXT DEFAULT '',
  updated_at INTEGER NOT NULL
);
