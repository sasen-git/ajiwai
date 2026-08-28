# Refunds and transfer reversals: states and recovery

Every Stripe write here carries an `Idempotency-Key`, which is what stops a
retry creating a second object. **Stripe expires those keys after about 24
hours.** So the sequence that costs real money is:

1. we call Stripe, and Stripe creates the refund
2. the D1 write that records `refund_id` is lost — crash, eviction, timeout
3. more than a day later, something retries
4. the key matches nothing, and Stripe creates a **second** refund

Reading `refund_id` back from the row cannot help, because the entire failure is
that `refund_id` was never written. Nothing in the row points at the object that
exists.

So each operation carries a **correlation id we choose**, written to D1 *before*
Stripe is called and attached to the Stripe object as `metadata.ajiwai_ref`.
After that the row can always find its object: the pointer was persisted first,
and the object carries it back. Recovery lists the refunds on the payment intent
(or the reversals on the transfer) and matches that exact string.

Matching on amount instead would be wrong. Two legitimate partial reversals of
the same size are indistinguishable by amount, and adopting the wrong one
silently under-reverses.

## Refund states

```
        (double sale detected)
                 │
                 ▼
          refund_pending ──────────────┐
                 │                     │  reconcile finds a SUCCEEDED object
     claim (mints refund_ref)          │  carrying our refund_ref
                 ▼                     │
            refunding                  │
       ┌─────────┼─────────┐           │
   succeeded  pending    error         │
       │         │         │           │
       ▼         ▼         ▼           │
   refunded  refund_pending ◀──────────┘
             (retryable)
```

- `refund_pending` is durable and retryable. `refund_pending_since` records when
  it *first* entered trouble and is not reset by later attempts. The clock is
  written in the claim before Stripe is called, so a worker loss leaves a
  queryable `refunding` row rather than an invisible operation.
- The claim from `refund_pending` → `refunding` increments `refund_attempts` and
  mints a **new** `refund_ref`, because a terminally failed refund needs a
  genuinely new Stripe object.
- Taking over a *stale* `refunding` row keeps the existing ref, because that is
  the attempt whose object may already exist.
- **Reconciliation runs before the claim**, against the ref the row already
  holds. It has to: the claim rotates the ref, and a new ref cannot match an
  object created under the old one.
- `refunded` clears `refund_pending_since`.

## Reversal states

```
   paid_out ──claim (mints payout_reversal_ref = trr_<order>_<target>)──▶ reversing
                                   │
                    ┌──────────────┼──────────────┐
              reversal created            Stripe error
                    │                           │
        target ≥ transfer? ──yes──▶ reversed    ▼
                    │                    reversal_pending
                    no                    (retryable)
                    ▼
                 paid_out
             (partially reversed)
```

The ref is keyed to the **cumulative target**, not the order, and
`payout_reversal_target_cents` records the target owned by that ref, so:

- a retry of the same target reuses the ref and adopts whatever exists
- if a larger target arrives while an older target is unresolved, the older
  ref is reconciled first; only after its result is durable in D1 does the
  larger target get a new ref and send the remaining delta
- a larger target after that is a different operation and creates a second
  reversal — which is correct, because partial reversals accumulate

`transfer_reversed_cents` is the running total. The amount sent to Stripe is
always the **delta** (`target − already`), and `target` is clamped so it can
never exceed the transfer nor move backwards. The stuck clock is also written
in the pre-Stripe claim, so both `reversing` and `reversal_pending` failures are
visible to the same operational query.

## Recovery procedure

**Find anything stuck.** Both clocks are indexed:

```sql
SELECT id, payment_status, payout_status,
       refund_pending_since, payout_reversal_pending_since,
       refund_error, payout_reversal_error
  FROM orders
 WHERE (refund_pending_since IS NOT NULL
        AND refund_pending_since < strftime('%s','now','-20 hours') * 1000)
    OR (payout_reversal_pending_since IS NOT NULL
        AND payout_reversal_pending_since < strftime('%s','now','-20 hours') * 1000);
```

Twenty hours is deliberate: it is inside the idempotency window, so anything
this query returns can still be resolved by the cheap path before the expensive
one is needed. An empty result is the normal state.

**To resolve one**, re-run the ordinary path rather than touching Stripe by
hand. A refund retries by confirming the order again; a reversal retries by
calling `reversePayout` with the same target. Both reconcile first, so a retry
is safe however many times it runs, and however long it has been.

**If you must look at Stripe directly**, the correlation id is in the row:
`refund_ref` or `payout_reversal_ref`. Find the object by that value in
`metadata.ajiwai_ref` — never by amount. For reversals,
`payout_reversal_target_cents` is the cumulative target that must be completed
before advancing to a newer one.

**What never to do:** do not clear `refund_ref`, `payout_reversal_ref`, or its
`payout_reversal_target_cents` to "start clean". Those fields identify the
operation that must be reconciled before another one can begin; clearing them
re-opens the window this design exists to close.

## Why a truncated list refuses

The reconciliation lists ask Stripe for 100 objects and do not paginate. If the
object being looked for were past that boundary, a search returning nothing
would be indistinguishable from "never created", and the caller would send the
money again — the exact failure the correlation id exists to prevent.

So `findByRef` throws when Stripe reports `has_more`. That is safe in a way
answering is not: every caller has a durable pending state to land in and will
retry, whereas a wrong answer is irreversible. A hundred partial reversals
against one order is not a realistic sequence; the point is the failure
*direction*, not the likelihood.

## What is still not covered

If Stripe succeeds and the D1 write is lost *and* the reconciliation read also
fails, the operation stays `*_pending` and is retried later — correct, but it
stays stuck until a read succeeds. The query above is how that becomes visible
rather than silent.
