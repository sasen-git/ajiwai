-- ajiw.ai accounts — applied with:
--   npx wrangler d1 execute ajiwai --local --file=schema.sql   (dev)
--   npx wrangler d1 execute ajiwai --remote --file=schema.sql  (production)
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
