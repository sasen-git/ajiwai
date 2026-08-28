# Ajiw.ai — Artist Payouts Architecture

Design authored 2026-08-21. Supersedes the immediate destination-charge payout that
shipped with `schema_v5`. Model chosen: **hold funds on the platform, release to the
artist after delivery plus a return window** (Stripe separate charges and transfers).

## 1. Why this model

The marketplace sells one-of-one physical originals shipped by individual artists. In the
original design (destination charges via `transfer_data.destination` plus
`application_fee_amount`), the artist's share landed in their Stripe balance the instant
the buyer paid, before anything shipped. The platform is merchant of record and holds loss
liability, so a "never arrived" dispute or a no-ship artist left the platform paying out of
pocket with the money already gone.

Holding the funds on the platform until delivery removes that exposure for the entire
pre-release window, which is where the large majority of disputes occur. The residual tail
(disputes after release) is handled by transfer reversal, see section 8.

## 2. Money flow

```
Buyer pays (Checkout)          -> full amount CAPTURED to PLATFORM balance
                                  (plain charge: no transfer_data, no application_fee)
Artist marks shipped + tracking-> orders.shipped_at recorded
Delivery recorded              -> orders.delivered_at
                                  (buyer confirms receipt, OR auto after IN_TRANSIT_DAYS)
delivered_at + RETURN_WINDOW   -> Transfer (total - fee) to artist connected account
                                  -> Stripe pays the artist's bank on their schedule
Refund / dispute BEFORE release-> refund the buyer; no transfer ever made; nothing to claw back
Refund / dispute AFTER release -> reverse the transfer to reclaim from the artist
```

The platform keeps `application_fee_cents`; the artist receives `total_cents - application_fee_cents`.
Stripe processing fees come out of the platform's share, since the platform is merchant of record.

## 3. payout_status state machine

`orders.payout_status`, previously `none -> transferred` at sale, becomes:

```
none -> held -> releasing -> paid_out
                   |
   refund/dispute  +-> canceled     (before release: no transfer was ever made)
   post-payout dispute:  paid_out   -> reversed
```

- `held`: buyer paid, funds on platform balance. Set by the webhook on `checkout.session.completed`.
- `releasing`: the sweeper claimed the row and the Transfer is in flight. A guard so two
  sweeper runs cannot double-pay.
- `paid_out`: Transfer succeeded, `orders.transfer_id` stored.
- `canceled` / `reversed`: refund or dispute outcomes.

## 4. Release trigger

Cloudflare Pages Functions cannot run cron, so the release engine is a **separate scheduled
Worker** (`workers/payout-sweeper/`, `crons = ["0 * * * *"]`) bound to the same D1 database
and the Stripe secret. Once an hour it runs one query and issues the due transfers. A manual
`POST /api/admin { action: 'run_payouts' }` calls the same shared lib for testing and for a
"release now" override.

Release policy, all overridable by vars:

- `orders.delivered_at` is set when the buyer confirms receipt (a new buyer action), or auto
  assumed at `shipped_at + IN_TRANSIT_DAYS` (default 7) when the buyer stays silent.
- Insured shipping is REQUIRED on every sale (declared value = sale price).
  This is what protects the ARTIST: a damage refund before release costs the
  platform nothing (the charge was never transferred) and the buyer is whole,
  but without insurance the artist alone eats a piece destroyed in transit.
  With it, the destroyed piece is the carrier's claim. Decided 2026-08-23.
- The Transfer fires at `delivered_at + RETURN_WINDOW_DAYS` (default 7). This matches the
  buyer's 7-day change-of-mind window, so a return almost always lands before the artist is
  paid and no clawback is needed.
- Silent buyer therefore means release around shipped + 14 days; a confirming buyer is faster.
  Artists are never stuck waiting on a passive buyer.
- The sweeper skips any order in `disputed` / `refunded` / `canceled`, and requires the
  artist's `transfers_status = 'active'` at transfer time.
- Payout requires proof of delivery: a tracking number (mandatory to mark a piece shipped)
  OR the buyer having confirmed receipt (the hand-delivered / couriered path, no tracking).
  An order with neither never auto-releases. The buyer sees a note stating the automatic
  release date, so a silent buyer is never surprised.

The artist marking an order delivered does not release funds on its own (they would be
releasing their own money). Delivery comes from the buyer or the timer.

## 5. Stripe mechanics

- `createCheckoutSession`: drop `application_fee_amount` and `transfer_data`; add
  `payment_intent_data.transfer_group = orderId`. The charge lands fully on the platform.
  `on_behalf_of` stays off so the platform remains merchant of record and holds the funds.
- `createTransfer` (new): `amount = total - application_fee_cents`, `destination = artist acct`,
  `source_transaction = <charge id>` (draws from that specific charge, permitted before the
  platform's general balance settles), `transfer_group = orderId`, idempotency key `tr_${orderId}`.
- `reverseTransfer` (new): reclaims from the artist on a post-payout dispute.
- `createRefund` (kept): the pre-release refund path; the buyer is refunded from the platform
  balance and no transfer is involved.
- Webhook additions: `account.updated` keeps `transfers_status` fresh (today it is pull-only
  via `GET /api/connect` and can go stale); `charge.dispute.created` now branches on whether
  the payout already happened.

## 6. Schema (additive, `db/migrations/schema_v18.sql`)

New columns on `orders`:

| Column | Purpose |
|---|---|
| `charge_id` | `ch_...`, resolved from the PaymentIntent, used as Transfer `source_transaction` |
| `shipped_at` | set by the artist `ship` action |
| `delivered_at` | buyer confirm, or auto from `shipped_at + IN_TRANSIT_DAYS` |
| `buyer_confirmed_at` | buyer pressed "confirm received" |
| `payout_release_at` | computed target release time |
| `transfer_id` | `tr_...`, set once paid out |
| `transfer_group` | ties charge and transfer for reporting |

No destructive changes. Existing `application_fee_cents` and `payment_intent_id` stay.

## 7. Files

| File | Change |
|---|---|
| `functions/lib/stripe.js` | platform charge (not destination); `createTransfer`; `reverseTransfer`; `retrievePaymentIntent` |
| `functions/api/checkout.js` | remove fee/destination from the session; set `transfer_group`; keep computing `application_fee_cents` |
| `functions/lib/fulfill.js` | set `payout_status='held'` at sale instead of `transferred` |
| `functions/api/webhooks/stripe.js` | record `charge_id`; handle `account.updated`; dispute branches on payout state |
| `functions/api/orders.js` | capture `shipped_at`; buyer "confirm received" action; surface held/paid_out |
| `functions/lib/payouts.js` | new: `releaseDuePayouts()` shared by sweeper and admin |
| `workers/payout-sweeper/` | new: hourly cron Worker |
| `db/migrations/schema_v18.sql` | new columns above |

## 8. Residual risk

Card disputes can arrive up to roughly 120 days after the charge, so a payout released at
day 10 can still be disputed afterward. That is what `reverseTransfer` is for, and it is the
one path that can push an artist's balance negative. Holding until delivered shrinks this to
the long tail; it does not eliminate it. This is inherent to the model and is standard for
marketplaces selling shipped physical goods.

## 9. Phasing

1. **Hold correctly.** `schema_v18` + `stripe.js` charge/transfer changes + `checkout.js`
   flip to a platform charge + `fulfill.js` set `held`. After this, money holds on the
   platform and nothing auto-pays.
2. **Release by hand.** `payouts.js` + admin `run_payouts` endpoint. Release works, triggered
   manually, fully testable in Stripe test mode.
3. **Automate.** Sweeper Worker + buyer "confirm received" + `account.updated` sync.
4. **Go live.** See the runbook below.

## 10. Go-live runbook

Coordination note: `npm run deploy` ships every session's Pages Functions at once, and
production is at `schema_v17`. Apply every pending migration to remote in number order
*before* deploying, or another session's code 500s on the missing columns. As of writing the
pending set is `v18` (payouts, this doc), `v19` (per-artist `fee_bps`), `v20` (`artworks.tags`).

```bash
# 1. Remote migrations, in order (additive, safe to run while v17 code is live).
#    The D1 remote API can throw a transient auth error (code 10000) mid-run; it
#    succeeds on a straight retry. Verify each with pragma_table_info rather than
#    trusting the exit, e.g.:
#    npx wrangler d1 execute ajiwai --remote --command \
#      "SELECT name FROM pragma_table_info('orders') WHERE name='payout_release_at';"
npx wrangler d1 execute ajiwai --remote --file=db/migrations/schema_v18.sql
npx wrangler d1 execute ajiwai --remote --file=db/migrations/schema_v19.sql
npx wrangler d1 execute ajiwai --remote --file=db/migrations/schema_v20.sql

# 2. Pages secrets (interactive — paste the value when prompted)
npx wrangler pages secret put STRIPE_SECRET_KEY   --project-name ajiwai   # live sk_...
npx wrangler pages secret put STRIPE_WEBHOOK_SECRET --project-name ajiwai  # whsec_... from step 4

# 3. Deploy the app (ships ALL sessions' functions — coordinate first)
npm run deploy

# 4. Register the webhook in the Stripe dashboard for https://ajiw.ai/api/webhooks/stripe
#    events: checkout.session.completed, checkout.session.expired, charge.refunded,
#            charge.dispute.created, refund.updated, refund.failed, account.updated
#    then put its signing secret into step 2's STRIPE_WEBHOOK_SECRET.

# 5. Deploy the payout sweeper (separate Worker, its own Stripe secret)
cd workers/payout-sweeper
npx wrangler deploy
npx wrangler secret put STRIPE_SECRET_KEY   # same live key
```

`PLATFORM_FEE_BPS`, `IN_TRANSIT_DAYS`, `RETURN_WINDOW_DAYS` ship as `[vars]` in `wrangler.toml`,
so they need no secret step. To grandfather a founding artist to 10%, after they onboard:
`UPDATE connected_accounts SET fee_bps = 1000 WHERE user_id = '<id>'`.
</content>
