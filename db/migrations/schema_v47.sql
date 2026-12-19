-- Only the random code appears in a shared URL. Labels stay in Backstage.
CREATE TABLE IF NOT EXISTS private_links (
  code TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  target TEXT,
  created INTEGER NOT NULL,
  revoked INTEGER,
  opens INTEGER NOT NULL DEFAULT 0,
  last_open INTEGER
);
