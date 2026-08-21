-- v19: per-artist commission override (connected_accounts.fee_bps).
--
-- Standard commission is 13% (10% platform + ~3% Stripe); every artist takes it,
-- so the artist receives 87%. checkout.js resolves the fee as:
--   connected_accounts.fee_bps (per artist) -> env PLATFORM_FEE_BPS -> 1300 default.
-- fee_bps is that per-artist override. It is currently left NULL for everyone
-- (no automatic grandfather — the artist drive had not launched, so there was no
-- founding cohort to protect). The column is kept as a manual override for a
-- future founding/loyalty perk: set a single artist to 1000 (90%) with
--   UPDATE connected_accounts SET fee_bps = 1000 WHERE user_id = '<id>';
--
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   npx wrangler d1 execute ajiwai --local  --file=schema_v19.sql
--   npx wrangler d1 execute ajiwai --remote --file=schema_v19.sql
-- Verify:
--   SELECT name FROM pragma_table_info('connected_accounts') WHERE name = 'fee_bps';
-- (Already applied to remote on 2026-08-21; the column exists in production.)

ALTER TABLE connected_accounts ADD COLUMN fee_bps INTEGER;
