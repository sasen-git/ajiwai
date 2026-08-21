-- v19: per-artist commission rate + founding-cohort grandfather.
--
-- Standard commission is 13% (10% platform + ~3% Stripe). Artists onboarded
-- before the fee change were promised 90%, so they are grandfathered at 1000 bps
-- (10%) for life. checkout.js resolves the fee as: connected_accounts.fee_bps
-- (per artist) -> env PLATFORM_FEE_BPS -> DEFAULT_FEE_BPS (1300). fee_bps is that
-- per-artist override; NULL means "use the platform default".
--
-- IMPORTANT: connected_accounts rows are created lazily — an artist's row appears
-- only when they begin Stripe onboarding (connect.js) — so this table can be
-- EMPTY on production even though founding artists exist as user records. A
-- migration-time UPDATE therefore cannot grandfather artists who have not
-- connected yet. The durable grandfather lives in connect.js, which stamps
-- fee_bps = 1000 at row creation for any user whose users.created_at precedes the
-- founding cutoff (2026-08-22, env FOUNDING_BEFORE_MS). The UPDATE below only
-- backfills rows that ALREADY exist (e.g. local dev), keyed on the SAME rule so
-- the two stay consistent and the statement is safe to re-run.
--
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   npx wrangler d1 execute ajiwai --local  --file=schema_v19.sql
--   npx wrangler d1 execute ajiwai --remote --file=schema_v19.sql
-- Verify:
--   SELECT name FROM pragma_table_info('connected_accounts') WHERE name = 'fee_bps';
--   SELECT user_id, fee_bps FROM connected_accounts;

ALTER TABLE connected_accounts ADD COLUMN fee_bps INTEGER;

UPDATE connected_accounts SET fee_bps = 1000
 WHERE fee_bps IS NULL
   AND user_id IN (SELECT id FROM users WHERE created_at < 1787356800000);
