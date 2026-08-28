import { createRefund, retrieveRefund, listRefunds, findByRef } from './stripe.js';
import { notifySale, background } from './notify.js';

// A caller that dies after claiming an order must not strand it forever. The
// artwork records sold_order_id, so a stale claimant can safely resume and tell
// recovery of this order apart from a genuinely different order.
const STALE_CONFIRMING_MS = 10 * 60 * 1000;
const STALE_REFUNDING_MS = 10 * 60 * 1000;

const logEvent = (db, orderId, kind, detail, now = Date.now()) => db.prepare(
  'INSERT INTO financial_events (order_id, kind, detail, created_at) VALUES (?,?,?,?)')
  .bind(orderId, kind, JSON.stringify(detail || {}), now).run();

async function readOrder(db, orderId) {
  return db.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
}

async function finishPaidOrder(env, db, order, { paymentIntent, sessionId, shipping, ctx, now }) {
  const paid = await db.prepare(
    `UPDATE orders SET payment_status = 'paid', order_status = 'paid',
       payout_status = 'held', payment_intent_id = COALESCE(payment_intent_id, ?),
       shipping = COALESCE(?, shipping), refund_error = '', updated_at = ?
     WHERE id = ? AND payment_status = 'confirming'`)
    .bind(paymentIntent || null, shipping, now, order.id).run();

  if (!paid.meta?.changes) {
    const current = await readOrder(db, order.id);
    if (current?.payment_status === 'paid') return { result: 'already_paid' };
    return { result: 'confirmation_in_progress' };
  }

  await db.prepare(
    `UPDATE checkout_reservations SET status = 'converted'
     WHERE artwork_id = ? AND user_id = ? AND status = 'active'`)
    .bind(order.artwork_id, order.buyer_id).run();
  await logEvent(db, order.id, 'payment_confirmed', { sessionId, paymentIntent }, now);

  // Only the caller that commits confirming -> paid sends the notification.
  // Competing confirmation paths either see confirming and retry later or see
  // paid and return already_paid, so no legitimate order enters the refund path.
  background(ctx, notifySale(env, db, order));
  return { result: 'confirmed' };
}

// Entering (or staying in) refund_pending, in one place so the clock that says
// "this has been stuck" is always started. refund_pending_since is left alone
// once set: it marks when the trouble BEGAN, not when it was last retried.
async function markRefundPending(db, order, refund, message) {
  const at = Date.now();
  await db.prepare(
    `UPDATE orders SET payment_status = 'refund_pending', refund_id = COALESCE(?, refund_id),
       refund_error = ?, refund_updated_at = ?, updated_at = ?,
       refund_pending_since = COALESCE(refund_pending_since, ?)
     WHERE id = ? AND payment_status IN ('refunding','refund_pending')`)
    .bind(refund?.id || null, String(message || '').slice(0, 500), at, at, at, order.id).run();
  return { result: 'refund_pending', refundId: refund?.id || null,
    refundStatus: refund?.status, refundError: message };
}

async function finishDoubleSaleRefund(db, order, refund, { paymentIntent, sessionId }) {
  const doneAt = Date.now();
  const done = await db.prepare(
    `UPDATE orders SET payment_status = 'refunded', order_status = 'refunded',
       payout_status = 'canceled', payment_intent_id = ?, refund_id = ?,
       refund_error = '', refund_updated_at = ?, updated_at = ?,
       refund_pending_since = NULL
     WHERE id = ? AND payment_status IN ('refunding','refund_pending')`)
    .bind(paymentIntent, refund?.id || order.refund_id || null,
      doneAt, doneAt, order.id).run();
  if (done.meta?.changes) {
    await logEvent(db, order.id, 'double_sale_refunded',
      { sessionId, paymentIntent, refundId: refund?.id || order.refund_id || null }, doneAt);
    return { result: 'double_sale_refunded', refundId: refund?.id || order.refund_id || null };
  }
  const current = await readOrder(db, order.id);
  return current?.payment_status === 'refunded'
    ? { result: 'already_refunded', refundId: current.refund_id }
    : { result: 'confirmation_in_progress' };
}

async function retryDoubleSaleRefund(env, db, order, { paymentIntent, sessionId }) {
  let current = await readOrder(db, order.id) || order;
  const intent = paymentIntent || current.payment_intent_id || null;
  if (!intent) {
    const message = 'missing payment intent for required double-sale refund';
    return markRefundPending(db, current, null, message);
  }

  // A previous attempt may still be settling asynchronously. Read that exact
  // Refund rather than creating another. Only a terminal failure opens a new
  // numbered attempt.
  if (current.refund_id) {
    try {
      const prior = await retrieveRefund(env, current.refund_id);
      if (prior.status === 'succeeded') {
        return finishDoubleSaleRefund(db, current, prior,
          { paymentIntent: intent, sessionId });
      }
      if (prior.status === 'pending' || prior.status === 'requires_action') {
        return markRefundPending(db, current, prior, `refund ${prior.status}`);
      }
      await logEvent(db, current.id, 'double_sale_refund_failed', {
        sessionId, paymentIntent: intent, refundId: prior.id,
        status: prior.status, message: prior.failure_reason || `refund ${prior.status}`,
      });
    } catch (e) {
      const message = String(e?.message || 'could not check refund').slice(0, 500);
      return markRefundPending(db, current, null, message);
    }
  }

  // RECONCILE BEFORE MUTATING, against the correlation id this row already
  // holds. If an earlier attempt reached Stripe but lost the write recording
  // refund_id, the refund exists and the row does not know its id; the
  // idempotency key covers that for about a day and then stops. The ref does
  // not expire, so ask Stripe what already carries it.
  //
  // This has to happen BEFORE the claim below, because the claim mints a new
  // ref for a new attempt, and a new ref cannot match an object created under
  // the old one. A terminal failure falls through, which is correct: that
  // attempt is finished and the next one is genuinely a new refund.
  if (current.refund_ref && !current.refund_id) {
    try {
      const priorByRef = findByRef(await listRefunds(env, intent), current.refund_ref);
      if (priorByRef) {
        await logEvent(db, current.id, 'refund_recovered_by_ref', {
          sessionId, paymentIntent: intent, refundId: priorByRef.id,
          ref: current.refund_ref, status: priorByRef.status,
        });
        if (!priorByRef.status || priorByRef.status === 'succeeded') {
          return finishDoubleSaleRefund(db, current, priorByRef,
            { paymentIntent: intent, sessionId });
        }
        if (priorByRef.status === 'pending' || priorByRef.status === 'requires_action') {
          return markRefundPending(db, current, priorByRef, `refund ${priorByRef.status}`);
        }
      }
    } catch (e) {
      // A read failure must not become a second refund: stay pending and retry.
      const message = String(e?.message || 'could not reconcile refund').slice(0, 500);
      return markRefundPending(db, current, null, message);
    }
  }

  const claimAt = Date.now();
  // The correlation id is written in the SAME statement that claims the
  // attempt, so it is durable before Stripe is called. A new logical attempt
  // (coming from refund_pending) mints a fresh one; taking over a stale
  // `refunding` keeps the existing one, because that is the attempt whose
  // object may already exist. See db/migrations/schema_v38.sql.
  const freshRef = `rf_${current.id}_${crypto.randomUUID()}`;
  const claimed = await db.prepare(
    `UPDATE orders SET
       refund_attempts = COALESCE(refund_attempts, 0)
         + CASE WHEN payment_status = 'refund_pending' THEN 1 ELSE 0 END,
       refund_id = CASE WHEN payment_status = 'refund_pending' THEN NULL ELSE refund_id END,
       refund_ref = CASE
         WHEN payment_status = 'refund_pending' OR COALESCE(refund_ref, '') = ''
         THEN ? ELSE refund_ref END,
       payment_status = 'refunding',
       refund_error = '', refund_updated_at = ?, updated_at = ?,
       refund_pending_since = COALESCE(refund_pending_since, ?)
     WHERE id = ? AND (
       payment_status = 'refund_pending'
       OR (payment_status = 'refunding' AND updated_at < ?)
     )`)
    .bind(freshRef, claimAt, claimAt, claimAt,
      current.id, claimAt - STALE_REFUNDING_MS).run();
  if (!claimed.meta?.changes) {
    current = await readOrder(db, current.id);
    if (current?.payment_status === 'refunded') return { result: 'already_refunded' };
    return { result: 'confirmation_in_progress' };
  }
  current = await readOrder(db, current.id) || current;

  let refund = null;
  try {
    refund = await createRefund(env, {
      paymentIntent: intent, orderId: current.id,
      attempt: Number(current.refund_attempts) || 1,
      ref: current.refund_ref,
    });
    // Older Stripe API versions always returned a completed card refund but
    // did not consistently include status; treat absence as that legacy shape.
    if (!refund.status || refund.status === 'succeeded') {
      return await finishDoubleSaleRefund(db, current, refund,
        { paymentIntent: intent, sessionId });
    }
    const message = refund.failure_reason
      || (refund.status === 'requires_action' ? 'refund requires action' : `refund ${refund.status}`);
    return await markRefundPending(db, current, refund, message);
  } catch (e) {
    const message = String(e?.message || 'refund failed').slice(0, 500);
    const failedAt = Date.now();
    const pending = await markRefundPending(db, current, refund, message);
    await logEvent(db, current.id, 'double_sale_refund_failed',
      { sessionId, paymentIntent: intent, refundId: refund?.id || null, message }, failedAt);
    return pending;
  }
}

async function beginDoubleSaleRefund(env, db, order, details) {
  const now = details.now ?? Date.now();
  const intent = details.paymentIntent || order.payment_intent_id || null;
  const pending = await db.prepare(
    `UPDATE orders SET payment_status = 'refund_pending', order_status = 'refund_pending',
       payout_status = 'canceled', payment_intent_id = COALESCE(payment_intent_id, ?),
       refund_error = '', refund_updated_at = ?, updated_at = ?,
       refund_pending_since = COALESCE(refund_pending_since, ?)
     WHERE id = ? AND payment_status = 'confirming'`)
    .bind(intent, now, now, now, order.id).run();

  if (pending.meta?.changes) {
    await db.prepare(
      `UPDATE checkout_reservations SET status = 'released'
       WHERE artwork_id = ? AND user_id = ? AND status = 'active'`)
      .bind(order.artwork_id, order.buyer_id).run();
    await logEvent(db, order.id, 'double_sale_refund_pending',
      { sessionId: details.sessionId, paymentIntent: intent }, now);
  }

  const current = await readOrder(db, order.id);
  if (current?.payment_status === 'refunded') return { result: 'already_refunded' };
  if (current?.payment_status !== 'refund_pending') {
    return { result: 'confirmation_in_progress' };
  }
  return retryDoubleSaleRefund(env, db, current, { ...details, paymentIntent: intent });
}

// Confirm a genuinely paid Checkout Session. The order is claimed BEFORE the
// artwork, closing the webhook/success-return TOCTOU window. sold_order_id then
// makes the artwork claim recoverable: if a retry finds the artwork sold to this
// same order it finishes the order; only a different owner is a double sale.
export async function confirmOrderPayment(env, db, order, {
  paymentIntent, sessionId, session, ctx,
} = {}) {
  let current = await readOrder(db, order.id) || order;
  if (current.payment_status === 'paid') return { result: 'already_paid' };
  if (current.payment_status === 'refunded') return { result: 'already_refunded' };
  if (current.payment_status === 'refund_pending') {
    return retryDoubleSaleRefund(env, db, current, { paymentIntent, sessionId });
  }
  if (current.payment_status === 'refunding') {
    return retryDoubleSaleRefund(env, db, current, { paymentIntent, sessionId });
  }

  const now = Date.now();
  const ship = session?.collected_information?.shipping_details
    ?? session?.shipping_details ?? null;
  const shipping = (ship || session?.customer_details) ? JSON.stringify({
    name: ship?.name || session?.customer_details?.name || '',
    address: ship?.address || null,
    email: session?.customer_details?.email || '',
  }) : null;

  // `canceled` is claimable because Stripe's paid Session is authoritative. It
  // covers the narrow expiry/completion race; if the artwork has since sold to
  // another order, the durable owner check below sends this payment to refund.
  const claim = await db.prepare(
    `UPDATE orders SET payment_status = 'confirming',
       payment_intent_id = COALESCE(payment_intent_id, ?),
       shipping = COALESCE(?, shipping), updated_at = ?
     WHERE id = ? AND (
       payment_status IN ('pending','processing','canceled')
       OR (payment_status = 'confirming' AND updated_at < ?)
     )`)
    .bind(paymentIntent || null, shipping, now, order.id, now - STALE_CONFIRMING_MS).run();

  if (!claim.meta?.changes) {
    current = await readOrder(db, order.id);
    if (current?.payment_status === 'paid') return { result: 'already_paid' };
    if (current?.payment_status === 'refunded') return { result: 'already_refunded' };
    if (current?.payment_status === 'refund_pending') {
      return retryDoubleSaleRefund(env, db, current, { paymentIntent, sessionId });
    }
    if (current?.payment_status === 'refunding') {
      return retryDoubleSaleRefund(env, db, current, { paymentIntent, sessionId });
    }
    return { result: 'confirmation_in_progress' };
  }

  current = {
    ...current,
    payment_status: 'confirming',
    payment_intent_id: paymentIntent || current.payment_intent_id,
  };

  const artworkClaim = await db.prepare(
    `UPDATE artworks SET status = 'sold', sold_order_id = ?, updated_at = ?
     WHERE id = ? AND status != 'sold'`)
    .bind(order.id, now, order.artwork_id).run();

  if (artworkClaim.meta?.changes) {
    return finishPaidOrder(env, db, current,
      { paymentIntent, sessionId, shipping, ctx, now });
  }

  const artwork = await db.prepare('SELECT status, sold_order_id FROM artworks WHERE id = ?')
    .bind(order.artwork_id).first();
  if (artwork?.sold_order_id === order.id) {
    // Recovery after a crash between the artwork claim and the order update.
    return finishPaidOrder(env, db, current,
      { paymentIntent, sessionId, shipping, ctx, now });
  }

  return beginDoubleSaleRefund(env, db, current,
    { paymentIntent, sessionId, now });
}
