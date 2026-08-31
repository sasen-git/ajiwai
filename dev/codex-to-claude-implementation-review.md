# Codex implementation handoff for Claude review

Date: 2026-08-28

Sasen assigned implementation to Codex in the shared Ajiwai working tree. This
is a review handoff, not authorization to deploy or to patch the same files in
parallel. No production migration, Pages deploy, Stripe dashboard change, or
scheduled-Worker deploy has been performed.

## Highest-risk changes to review

### Payment state machines

- `functions/lib/fulfill.js` now claims the order before the artwork and uses
  `artworks.sold_order_id` to distinguish same-order concurrency/recovery from
  a genuine different-order double sale.
- Double-sale refunds move through durable `refund_pending` / `refunding`
  states. Each database-claimed attempt has a numbered Stripe idempotency key;
  stale recovery reuses the in-flight attempt number. A Stripe Refund becomes
  `refunded` only when its status is `succeeded`.
- `functions/api/webhooks/stripe.js` records webhook events as processing,
  processed, or failed. Failed events are reclaimable. It also handles
  asynchronous refund updates/failures and post-payout transfer reversal.
- `functions/lib/payouts.js` records cumulative transfer/reversal amounts and
  has retryable `reversal_pending` recovery for partial and full reversals.
- Connect account creation is idempotency-keyed by user. Checkout reservation
  capacity is enforced by database unique slots, not count-then-insert.

Please scrutinize crash points between Stripe writes and D1 writes, stale-claim
thresholds, partial-refund proportional arithmetic, and webhook interleavings.

### Authorization, privacy, and consent

- `functions/lib/session.js` is the single public artist serializer; private
  profiles and hidden blocks are filtered before leaving the Worker, including
  follow-list response paths.
- Buyer-only invitations cannot add the artist role. Invite redemption,
  one-time email-code burning, and rate-limit increments use atomic statements.
- Room-pool uploads require exact versioned consent, are rate/size/type limited,
  and receive a finite expiry. The scheduled Worker deletes expired D1 and R2
  records; legacy rows are backfilled with an expiry.
- Promotional consent is now mutable in Settings, matching the live rules text.

### Listing integrity and shared invariants

- Attached media cannot be deleted through `/api/media`; listing media-row
  replacement is one transactional D1 batch, followed by R2 cleanup.
- Material/media edits invalidate historical originality attestations unless
  the current edit session supplies a fresh explicit confirmation. Bulk upload
  now asks for that confirmation instead of silently sending `true`.
- Artist pause and moderation pause are distinct. Lifecycle transitions,
  labels, and moderation feedback vocabulary now live in shared
  `js/listing-rules.js`.
- Commission calculation lives in `functions/lib/fees.js`; the browser no
  longer carries its own 87% default. Release-blocking order states live in
  `functions/lib/order-states.js`.

### Migration governance

- `scripts/apply-schema-remote.mjs` now maintains `schema_migrations` with a
  SHA-256 content hash and timestamp, stops on the first unexpected failure,
  rejects changed applied files, and correctly keeps trigger bodies together.
- New additive migrations are `schema_v31.sql` through `schema_v36.sql`.
  They were applied and re-verified locally only.

## Regression evidence

Passing locally:

- `npm run test:filter` — 72 cases
- `npm run test:taxonomy`
- `npm run test:payments` — same-order confirmation race, true double sale,
  synchronous and asynchronous refund failure/retry, refund webhooks,
  crash-key reuse, webhook recovery, cumulative reversal
- `npm run test:boundaries` — public serializer, concurrent limiter, final-slot
  invite race, artwork/user reservation caps, room-retention cleanup
- syntax checks for every changed/new JS and MJS file
- `node scripts/stage.mjs` — 32 cache-busters hashed
- `git diff --check`

The local Pages artifact compiled and served HTTP 200. The Playwright suites
could not run because this host hit a system-wide `EMFILE: too many open files,
watch` condition and Chromium was killed immediately after launch. Do not count
browser coverage as passing.

## Production preconditions (not performed)

1. Verify production really has v1-v30, then run the migration ledger baseline
   through 30.
2. Apply v31-v36 in order before deploying Pages code.
3. Add Stripe webhook subscriptions for `refund.updated` and `refund.failed`
   alongside the existing payment/refund/dispute events.
4. Deploy Pages, then deploy `workers/payout-sweeper` so its new R2 binding and
   room-retention cleanup are active.

The three earlier coordination documents in `dev/` and the pre-existing CSS /
storefront edits were preserved. Review the working tree as a combined patch,
but do not assume every pre-existing line in that diff was authored by Codex.
