-- v7: first-party, anonymous analytics.
-- One row per event. `visitor` is a random id kept in the browser's localStorage,
-- so it's stable across revisits; `session` is minted fresh on each page load.
-- Geo (city/region/country) is stamped server-side from Cloudflare's edge
-- (request.cf) — coarse only, and we never store the IP address.
-- Apply with:
--   node scripts/apply-schema-remote.mjs schema_v7.sql --local
--   node scripts/apply-schema-remote.mjs schema_v7.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)

CREATE TABLE IF NOT EXISTS analytics_events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts       INTEGER NOT NULL,   -- server receive time (epoch ms) — used for windows/geo
  ct       INTEGER,            -- client event time (epoch ms) — used to order a timeline
  visitor  TEXT NOT NULL,      -- stable per-browser id (persists across visits)
  session  TEXT NOT NULL,      -- per-visit id (new on each load)
  type     TEXT NOT NULL,      -- 'pageview' | 'click' | 'end'
  name     TEXT,               -- tab/page name, or click label
  frm      TEXT,               -- where it came from (previous tab) for pageviews/clicks
  path     TEXT,               -- location hash/path at the time
  ref      TEXT,               -- referrer (first event of a session only)
  city     TEXT,
  region   TEXT,
  country  TEXT,
  dur      INTEGER,            -- ms on site (only on 'end' events)
  newv     INTEGER DEFAULT 0   -- 1 if this was the visitor's first-ever visit
);
CREATE INDEX IF NOT EXISTS idx_ae_visitor ON analytics_events(visitor, ct);
CREATE INDEX IF NOT EXISTS idx_ae_ts ON analytics_events(ts);
CREATE INDEX IF NOT EXISTS idx_ae_session ON analytics_events(session);
