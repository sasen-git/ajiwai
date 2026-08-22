-- v23: per-piece shipping destinations and buyer-paid shipping prices.
--
-- The artist decides, per piece (or in bulk from the Studio shipping page),
-- whether it ships US-only or US+Canada, and what the buyer pays for shipping
-- to each. NULL price means "use the estimator's safe default at checkout"
-- (functions/lib/shipping-estimate.js), so pieces whose artist never visits
-- the shipping page still charge a protective amount rather than $0.
--
--   * artworks.ships_to      — 'us' (default, safe) | 'us_ca'
--   * artworks.ship_us_cents — buyer-paid shipping to a US address (NULL = estimator max)
--   * artworks.ship_ca_cents — buyer-paid shipping to Canada       (NULL = estimator max)
--   * orders.shipping_cents  — what the buyer actually paid for shipping on this
--                              order; passes through to the artist in full on
--                              payout (commission applies to the artwork only).
--   * orders.ship_country    — 'US' | 'CA', locked at checkout.
--
-- Additive only. Apply LOCAL first, verify, then remote once approved:
--   npx wrangler d1 execute ajiwai --local  --file=schema_v23.sql
--   npx wrangler d1 execute ajiwai --remote --file=schema_v23.sql
-- Verify:
--   SELECT name FROM pragma_table_info('artworks')
--     WHERE name IN ('ships_to','ship_us_cents','ship_ca_cents');
--   SELECT name FROM pragma_table_info('orders')
--     WHERE name IN ('shipping_cents','ship_country');

ALTER TABLE artworks ADD COLUMN ships_to TEXT DEFAULT 'us';
ALTER TABLE artworks ADD COLUMN ship_us_cents INTEGER;
ALTER TABLE artworks ADD COLUMN ship_ca_cents INTEGER;
ALTER TABLE orders ADD COLUMN shipping_cents INTEGER;
ALTER TABLE orders ADD COLUMN ship_country TEXT;

-- Numbering note: authored as v21, renumbered to v23 the same hour — v21 was
-- already users.studio, applied to production that morning. Fourth collision
-- of the day; the directory AND remote sqlite_master must both be checked.
