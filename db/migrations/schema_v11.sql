-- v11: artist-invite drive (~100 artists).
--   * per-artist invite codes that can be tracked, capped, expired and revoked
--     (replaces the single shared INVITE_CODE string in wrangler.toml)
--   * email sign-in codes, so artists without a Google account can still join
--   * terms acceptance stamped per user (audit trail for the training-use clause)
--   * artwork fields artists actually need: substrate, depth, provenance
--   * artwork_media gains a role (front / angle / detail / scale / back) plus the
--     archival-original key and real pixel dimensions
--   * a throttle table so the invite gate and email codes cannot be brute-forced
--
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   node scripts/apply-schema-remote.mjs schema_v11.sql --local
--   node scripts/apply-schema-remote.mjs schema_v11.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)
-- Verify:
--   SELECT name FROM sqlite_master WHERE type='table'
--     AND name IN ('invites','invite_redemptions','email_codes','rate_limits','media_uploads');
--   SELECT name FROM pragma_table_info('artworks') WHERE name IN ('substrate','depth_cm','provenance');

-- ---------------------------------------------------------------- invites --
-- One row per invited artist. `code` is what you send them. Single-use by
-- default (max_uses = 1) so a forwarded code cannot open the door to everyone.
CREATE TABLE IF NOT EXISTS invites (
  code        TEXT PRIMARY KEY,          -- e.g. AJW-K7Q2-M4XP (uppercase, unambiguous alphabet)
  label       TEXT DEFAULT '',           -- who it is for, free text: "Mika Tanaka"
  email       TEXT DEFAULT '',           -- optional: pin the code to one address
  role        TEXT DEFAULT 'artist',     -- role granted on redemption: artist | buyer
  max_uses    INTEGER NOT NULL DEFAULT 1,
  uses        INTEGER NOT NULL DEFAULT 0,
  expires_at  INTEGER,                   -- epoch ms, NULL = no expiry
  revoked_at  INTEGER,                   -- epoch ms, non-NULL = dead immediately
  note        TEXT DEFAULT '',
  created_by  TEXT DEFAULT '',           -- admin users.id
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invites_email ON invites (email);
CREATE INDEX IF NOT EXISTS idx_invites_created ON invites (created_at DESC);

-- Append-only: who redeemed what, when. Survives invite deletion for audit.
CREATE TABLE IF NOT EXISTS invite_redemptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  code       TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  email      TEXT DEFAULT '',
  country    TEXT DEFAULT '',            -- coarse, from Cloudflare edge; never an IP
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_redemptions_code ON invite_redemptions (code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_redemptions_user ON invite_redemptions (user_id);

-- ------------------------------------------------------------ email codes --
-- Six-digit sign-in codes for artists without Google. Only the hash is stored,
-- so a database read cannot be replayed as a login.
CREATE TABLE IF NOT EXISTS email_codes (
  email       TEXT PRIMARY KEY,
  code_hash   TEXT NOT NULL,              -- SHA-256 of the code + SESSION_SECRET
  invite_code TEXT DEFAULT '',            -- invite validated at send time and bound here,
                                          -- so verify cannot be handed a different one
  expires_at  INTEGER NOT NULL,
  tries       INTEGER NOT NULL DEFAULT 0, -- wrong guesses; burn the code at 5
  sent_at     INTEGER NOT NULL
);

-- -------------------------------------------------------------- throttling --
-- Generic fixed-window counter. bucket is like 'invite:<ip>' or 'emailcode:<email>'.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket      TEXT PRIMARY KEY,
  count       INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL
);

-- ------------------------------------------------------------------ users --
-- Terms acceptance, stamped so the training-use clause is provable per account.
ALTER TABLE users ADD COLUMN tos_version TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN tos_at INTEGER;
ALTER TABLE users ADD COLUMN invite_code TEXT DEFAULT '';   -- which invite let them in

-- --------------------------------------------------------------- artworks --
ALTER TABLE artworks ADD COLUMN substrate TEXT DEFAULT '';      -- stretched canvas, panel, paper…
ALTER TABLE artworks ADD COLUMN depth_cm REAL;                  -- canvas/panel depth
ALTER TABLE artworks ADD COLUMN unit_pref TEXT DEFAULT 'in';    -- in | cm — how the artist entered it
ALTER TABLE artworks ADD COLUMN signed TEXT DEFAULT '';         -- '', front, back, both, unsigned
ALTER TABLE artworks ADD COLUMN provenance TEXT DEFAULT 'artist';
  -- artist | met | demo | stock  — anything not 'artist' is seeded content and
  -- carries a badge on Explore so it can be pulled later without guesswork.

-- ---------------------------------------------------------- artwork_media --
ALTER TABLE artwork_media ADD COLUMN role TEXT DEFAULT 'front';
  -- front | angle | detail | scale | back | other
ALTER TABLE artwork_media ADD COLUMN orig_key TEXT DEFAULT '';  -- archival original in R2
ALTER TABLE artwork_media ADD COLUMN thumb_key TEXT DEFAULT ''; -- small grid variant
ALTER TABLE artwork_media ADD COLUMN crop TEXT DEFAULT '';      -- JSON {x,y,w,h} applied to orig

-- ---------------------------------------------------------- media_uploads --
-- Binds every R2 object to the artist who uploaded it, so a listing can only
-- attach keys it actually owns, and so orphans can be swept later.
CREATE TABLE IF NOT EXISTS media_uploads (
  r2_key      TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  artwork_id  TEXT DEFAULT '',           -- filled in when attached to a listing
  kind        TEXT DEFAULT 'display',    -- display | orig | thumb
  bytes       INTEGER,
  px_w        INTEGER,
  px_h        INTEGER,
  content_type TEXT DEFAULT '',
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_uploads_user ON media_uploads (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_uploads_artwork ON media_uploads (artwork_id);
