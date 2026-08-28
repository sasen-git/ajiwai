-- v31: durable payment processing and refund/reversal recovery.
--
-- Every column is additive so this migration can be applied while the previous
-- deploy is still serving. Old code ignores the new columns; new code requires
-- them, so apply local first and production before deploying the matching code.
--
-- sold_order_id records which order owns a sold one-of-one. `status = 'sold'`
-- alone cannot distinguish a concurrent confirmation of the SAME order from a
-- genuinely different order that must be refunded.
ALTER TABLE artworks ADD COLUMN sold_order_id TEXT;

-- Existing webhook rows were acknowledged by the old handler, so the additive
-- default deliberately treats them as processed. New deliveries explicitly
-- insert `processing`, then move to `processed` only after handling succeeds.
ALTER TABLE webhook_events ADD COLUMN status TEXT NOT NULL DEFAULT 'processed';
ALTER TABLE webhook_events ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1;
ALTER TABLE webhook_events ADD COLUMN updated_at INTEGER;
ALTER TABLE webhook_events ADD COLUMN processed_at INTEGER;
ALTER TABLE webhook_events ADD COLUMN last_error TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_webhook_events_status
  ON webhook_events (status, updated_at);

-- A failed Stripe refund stays visible and retryable instead of being recorded
-- as refunded. Stripe's refund id is retained for reconciliation.
ALTER TABLE orders ADD COLUMN refund_id TEXT;
ALTER TABLE orders ADD COLUMN refund_error TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN refund_updated_at INTEGER;

-- Separate charges and transfers require an explicit reversal when a refund or
-- dispute happens after payout. Store cumulative cents so partial refunds can
-- be reconciled repeatedly without reversing the same money twice.
ALTER TABLE orders ADD COLUMN transfer_amount_cents INTEGER;
ALTER TABLE orders ADD COLUMN transfer_reversed_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN payout_reversal_error TEXT DEFAULT '';

