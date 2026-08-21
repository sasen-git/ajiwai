-- Profile fields + likes/follows.
--   node scripts/apply-schema-remote.mjs schema_v2.sql --local
--   node scripts/apply-schema-remote.mjs schema_v2.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)
ALTER TABLE users ADD COLUMN avatar TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN pronouns TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN full_name TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN show_full_name INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN dob TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN show_age TEXT DEFAULT 'private'; -- private | range | year
ALTER TABLE users ADD COLUMN city TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN show_city INTEGER DEFAULT 1;     -- 0 = country only
ALTER TABLE users ADD COLUMN bio TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN links TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN languages TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN practice TEXT DEFAULT '{}';      -- artist practice JSON
ALTER TABLE users ADD COLUMN identity TEXT DEFAULT '{}';      -- sensitive, each field carries vis
ALTER TABLE users ADD COLUMN tags TEXT DEFAULT '[]';          -- featured tags, max 5
ALTER TABLE users ADD COLUMN prefs TEXT DEFAULT '{}';         -- buyer preferences (never public)
ALTER TABLE users ADD COLUMN public_profile INTEGER DEFAULT 1;

CREATE TABLE IF NOT EXISTS likes (
  user_id TEXT NOT NULL,
  work_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, work_id)
);

CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL,
  artist_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (follower_id, artist_id)
);
