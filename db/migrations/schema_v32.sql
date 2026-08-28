-- v32: explicit, versioned consent and bounded retention for room-pool photos.
--
-- The endpoint historically created this table at request time. CREATE first
-- supports a fresh database; the ALTERs upgrade an existing production table.
-- Duplicate columns are safe to skip when CREATE supplied the full new shape.
CREATE TABLE IF NOT EXISTS room_pool (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  r2_key TEXT NOT NULL,
  user_id TEXT,
  content_type TEXT,
  bytes INTEGER,
  consent_version TEXT NOT NULL DEFAULT '',
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);

ALTER TABLE room_pool ADD COLUMN consent_version TEXT NOT NULL DEFAULT '';
ALTER TABLE room_pool ADD COLUMN expires_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_room_pool_expiry ON room_pool (expires_at);

