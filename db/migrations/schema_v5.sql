-- Stripe Connect: per-artist connected accounts + order payment identifiers.
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   node scripts/apply-schema-remote.mjs schema_v5.sql --local
--   node scripts/apply-schema-remote.mjs schema_v5.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)
-- Verify:
--   SELECT name FROM sqlite_master WHERE type='table' AND name='connected_accounts';
--   SELECT name FROM pragma_table_info('orders')
--     WHERE name IN ('payment_intent_id','application_fee_cents');

CREATE TABLE IF NOT EXISTS connected_accounts (
  user_id TEXT PRIMARY KEY,              -- the artist (users.id)
  stripe_account_id TEXT NOT NULL,       -- acct_… (Accounts v2)
  transfers_status TEXT NOT NULL DEFAULT 'pending',
    -- pending | active | disabled  (mirror of stripe_balance.stripe_transfers.status)
  details_submitted INTEGER DEFAULT 0,   -- onboarding form completed at least once
  dashboard TEXT DEFAULT 'express',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_connected_stripe
  ON connected_accounts (stripe_account_id);

-- Payment identifiers on the order (Stripe ids only — never card data).
ALTER TABLE orders ADD COLUMN payment_intent_id TEXT;
ALTER TABLE orders ADD COLUMN application_fee_cents INTEGER;
