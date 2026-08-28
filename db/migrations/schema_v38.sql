-- v38: correlation ids so a lost D1 write cannot become a second refund.
--
-- THE HOLE THIS CLOSES. Every Stripe write carries an Idempotency-Key, which
-- is what stops a retry inside the window creating a second object. Stripe
-- expires those keys after about 24 hours. So the dangerous sequence is:
--
--   1. we call Stripe; Stripe creates the refund and succeeds
--   2. the D1 write recording refund_id is lost (crash, eviction, timeout)
--   3. more than 24 hours later something retries
--   4. the key no longer matches anything, and Stripe creates a SECOND refund
--
-- The existing recovery reads `refund_id` and asks Stripe about it, which is
-- correct and useless here: the whole failure is that refund_id was never
-- written. Nothing in the row points at the object that exists.
--
-- The fix is a correlation id we choose, persist BEFORE calling Stripe, and
-- attach to the Stripe object as metadata. After that the row always points at
-- its object even when the id write was lost, because the pointer was written
-- first and the object carries it back. Recovery lists the refunds on the
-- payment intent (or the reversals on the transfer) and matches that exact
-- string.
--
-- Matching on amount instead would be wrong: two legitimate partial reversals
-- of the same size are indistinguishable by amount, and adopting the wrong one
-- silently under-reverses.
--
--   refund_ref / payout_reversal_ref
--       the correlation id for the attempt in flight. A NEW logical attempt
--       gets a new id; a retry of the same attempt reuses it, which is what
--       makes the match exact rather than approximate.
--   payout_reversal_target_cents
--       the cumulative target owned by payout_reversal_ref. Keeping both lets
--       recovery finish an older partial before advancing to a newer, larger
--       target; otherwise the newer claim could overwrite the only pointer to
--       a reversal Stripe created but D1 did not record.
--   refund_pending_since / payout_reversal_pending_since
--       written in the pre-Stripe claim, so even a worker loss after Stripe
--       succeeds leaves a clock. "Stuck for hours" is then a query rather than
--       a thing someone has to notice. Cleared at a terminal state.
--
-- Additive, so it applies before the deploy that writes these columns.
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v38.sql --local
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v38.sql
-- Verify:
--   SELECT COUNT(*) FROM pragma_table_info('orders')
--    WHERE name IN ('refund_ref','refund_pending_since',
--                   'payout_reversal_ref','payout_reversal_target_cents',
--                   'payout_reversal_pending_since');  -- 5

ALTER TABLE orders ADD COLUMN refund_ref                    TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN refund_pending_since          INTEGER;
ALTER TABLE orders ADD COLUMN payout_reversal_ref           TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN payout_reversal_target_cents  INTEGER;
ALTER TABLE orders ADD COLUMN payout_reversal_pending_since INTEGER;

-- "what has been pending too long", the operational read
CREATE INDEX IF NOT EXISTS idx_orders_refund_pending
  ON orders (refund_pending_since);
CREATE INDEX IF NOT EXISTS idx_orders_reversal_pending
  ON orders (payout_reversal_pending_since);
