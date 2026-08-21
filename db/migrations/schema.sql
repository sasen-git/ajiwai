-- ajiw.ai accounts — applied with:
--   node scripts/apply-schema-remote.mjs schema.sql --local   (dev)
--   node scripts/apply-schema-remote.mjs schema.sql            (production)
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT DEFAULT '',
  google_sub TEXT UNIQUE,
  roles TEXT DEFAULT '',            -- comma list: buyer,artist
  country TEXT DEFAULT '',
  artist_display TEXT DEFAULT '',
  artist_bio TEXT DEFAULT '',
  artist_link TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
