-- v18: hold-until-delivered payouts (separate charges and transfers).
--
-- The marketplace moves off immediate destination-charge payouts. Funds now sit
-- on the PLATFORM balance from checkout until the artist has delivered and a
-- return window has elapsed; only then is the artist's share transferred. These
-- columns carry the timing and the Stripe transfer identifiers that release
-- needs. See docs/PAYOUTS_ARCHITECTURE.md.
--
--   * charge_id          — ch_..., resolved from the PaymentIntent; used as the
--                          Transfer source_transaction at release time.
--   * shipped_at         — set by the artist 'ship' action.
--   * delivered_at       — buyer confirm, or auto from shipped_at + IN_TRANSIT_DAYS.
--   * buyer_confirmed_at — buyer pressed "confirm received".
--   * payout_release_at  — computed target time the transfer becomes due.
--   * transfer_id        — tr_..., set once the artist has been paid.
--   * transfer_group     — ties the charge and the transfer for reporting.
--
-- payout_status values change meaning (no migration needed, additive column
-- already exists): none -> held -> releasing -> paid_out, with canceled (refund
-- before release) and reversed (dispute after release). Older rows that read
-- 'transferred' predate this model and are left untouched.
--
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v18.sql --local
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v18.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)
-- Verify:
--   SELECT name FROM pragma_table_info('orders')
--     WHERE name IN ('charge_id','shipped_at','delivered_at','buyer_confirmed_at',
--                    'payout_release_at','transfer_id','transfer_group');

ALTER TABLE orders ADD COLUMN charge_id TEXT;
ALTER TABLE orders ADD COLUMN shipped_at INTEGER;
ALTER TABLE orders ADD COLUMN delivered_at INTEGER;
ALTER TABLE orders ADD COLUMN buyer_confirmed_at INTEGER;
ALTER TABLE orders ADD COLUMN payout_release_at INTEGER;
ALTER TABLE orders ADD COLUMN transfer_id TEXT;
ALTER TABLE orders ADD COLUMN transfer_group TEXT;

-- The sweeper scans for held orders whose release time has arrived. A partial
-- index keeps that hourly query cheap as the orders table grows.
CREATE INDEX IF NOT EXISTS idx_orders_payout_due
  ON orders (payout_status, payout_release_at);
