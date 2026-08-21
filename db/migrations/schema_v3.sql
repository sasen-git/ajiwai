-- Marketplace core: listings, reservations, orders, taste, moderation.
-- Additive only. Verify after running (see bottom query in docs).
--   node scripts/apply-schema-remote.mjs schema_v3.sql --local
--   node scripts/apply-schema-remote.mjs schema_v3.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)
CREATE TABLE IF NOT EXISTS artworks (
  id TEXT PRIMARY KEY,
  artist_id TEXT NOT NULL,
  title TEXT DEFAULT '',
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
    -- draft | submitted | changes_requested | live | reserved | paused | archived | sold
  year TEXT DEFAULT '',
  work_type TEXT DEFAULT 'original',      -- original | edition | print
  edition_info TEXT DEFAULT '',
  medium TEXT DEFAULT '',
  materials TEXT DEFAULT '',
  styles TEXT DEFAULT '[]',
  width_cm REAL,
  height_cm REAL,
  orientation TEXT DEFAULT '',
  framed TEXT DEFAULT 'unframed',         -- unframed | framed | framing_optional
  price_cents INTEGER,
  currency TEXT DEFAULT 'USD',
  quantity INTEGER DEFAULT 1,
  ship_from TEXT DEFAULT '',
  ship_note TEXT DEFAULT '',
  lead_time TEXT DEFAULT '',
  ai_confirm_version TEXT DEFAULT '',
  ai_confirm_at INTEGER,
  moderation_note TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_artworks_artist ON artworks (artist_id, status);
CREATE INDEX IF NOT EXISTS idx_artworks_status ON artworks (status, published_at);

CREATE TABLE IF NOT EXISTS artwork_media (
  id TEXT PRIMARY KEY,
  artwork_id TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  sort INTEGER DEFAULT 0,
  px_w INTEGER,
  px_h INTEGER,
  content_type TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_artwork ON artwork_media (artwork_id, sort);

CREATE TABLE IF NOT EXISTS checkout_reservations (
  id TEXT PRIMARY KEY,
  artwork_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',  -- active | expired | converted | released
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
-- one ACTIVE reservation per one-of-one artwork (partial unique index)
CREATE UNIQUE INDEX IF NOT EXISTS idx_res_one_active
  ON checkout_reservations (artwork_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  buyer_id TEXT NOT NULL,
  artist_id TEXT NOT NULL,
  artwork_id TEXT NOT NULL,
  artwork_snapshot TEXT NOT NULL,          -- JSON: title/price/dims at purchase time
  order_status TEXT NOT NULL DEFAULT 'pending_checkout',
  payment_status TEXT NOT NULL DEFAULT 'pending',
  fulfillment_status TEXT NOT NULL DEFAULT 'none',
  payout_status TEXT NOT NULL DEFAULT 'none',
  total_cents INTEGER,
  currency TEXT DEFAULT 'USD',
  stripe_session_id TEXT,
  shipping TEXT DEFAULT '{}',
  tracking TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_buyer ON orders (buyer_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_artist ON orders (artist_id, created_at);

CREATE TABLE IF NOT EXISTS financial_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,   -- append-only audit
  order_id TEXT,
  kind TEXT NOT NULL,
  detail TEXT DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_events (
  provider_event_id TEXT PRIMARY KEY,     -- idempotency: seen once, acted once
  provider TEXT NOT NULL,
  kind TEXT DEFAULT '',
  received_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS taste_votes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  left_id TEXT NOT NULL,                  -- met:<id> or art:<uuid>
  right_id TEXT NOT NULL,
  choice TEXT NOT NULL,                   -- left | right | both | neither | skip
  reasons TEXT DEFAULT '[]',
  undone INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_taste_user ON taste_votes (user_id, created_at);

CREATE TABLE IF NOT EXISTS taste_profiles (
  user_id TEXT PRIMARY KEY,
  summary TEXT DEFAULT '',
  features TEXT DEFAULT '{}',
  version INTEGER DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS moderation_cases (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                     -- listing | tag | profile
  subject_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  note TEXT DEFAULT '',
  actor TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
