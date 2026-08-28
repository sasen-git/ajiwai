-- v36: durable, idempotent retries for asynchronously failed refunds.
-- Each claimed attempt gets its own Stripe idempotency key; concurrent callers
-- still share one database claim and cannot create two refund attempts.
ALTER TABLE orders ADD COLUMN refund_attempts INTEGER NOT NULL DEFAULT 0;
