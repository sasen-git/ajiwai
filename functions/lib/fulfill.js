import { createRefund } from './stripe.js';
import { notifySale, background } from './notify.js';

// Confirm a paid checkout for `order`, atomically claiming the one-of-one
// artwork. Exactly one order can flip the artwork to 'sold'; if another order
// already claimed it, this payment is a double-sale — we refund it and mark the
// order refunded, honoring the first. In the hold-until-delivered model the
// artist has NOT been paid at this point (the funds sit on the platform), so
// the refund is a plain buyer refund with no transfer to reverse.
// Idempotent: replaying an already-paid order is a no-op. Shared by the webhook
// and the success-return reconcile so both behave identically.
export async function confirmOrderPayment(env, db, order, { paymentIntent, sessionId, session, ctx } = {}) {
  if (order.payment_status === 'paid') return { result: 'already_paid' };
  const now = Date.now();

  // The address Checkout collected — the artist needs somewhere to ship. Newer
  // Stripe API versions move it under collected_information; read both. The
  // buyer's email rides along so the artist can reach them about the shipment.
  const ship = session?.collected_information?.shipping_details
    ?? session?.shipping_details ?? null;
  const shipping = (ship || session?.customer_details) ? JSON.stringify({
    name: ship?.name || session?.customer_details?.name || '',
    address: ship?.address || null,
    email: session?.customer_details?.email || '',
  }) : null;

  // atomic claim — only one order wins the artwork
  const claim = await db.prepare(
    "UPDATE artworks SET status = 'sold', updated_at = ? WHERE id = ? AND status != 'sold'")
    .bind(now, order.artwork_id).run();

  if (claim.meta?.changes) {
    await db.prepare(
      `UPDATE orders SET payment_status = 'paid', order_status = 'paid',
         payout_status = 'held', payment_intent_id = ?,
         shipping = COALESCE(?, shipping), updated_at = ?
       WHERE id = ? AND payment_status != 'paid'`)
      .bind(paymentIntent || null, shipping, now, order.id).run();
    await db.prepare(
      `UPDATE checkout_reservations SET status = 'converted'
       WHERE artwork_id = ? AND user_id = ? AND status = 'active'`)
      .bind(order.artwork_id, order.buyer_id).run();
    await db.prepare(
      'INSERT INTO financial_events (order_id, kind, detail, created_at) VALUES (?,?,?,?)')
      .bind(order.id, 'payment_confirmed', JSON.stringify({ sessionId, paymentIntent }), now).run();
    // This is the one branch that wins the atomic claim, so it runs exactly
    // once per order no matter how often the webhook and the success-return
    // both arrive. Mail goes out behind the response: Stripe wants a prompt
    // ack, and a slow provider must never turn a confirmed payment into a
    // retried webhook.
    background(ctx, notifySale(env, db, order));
    return { result: 'confirmed' };
  }

  // couldn't claim → the piece is already sold to another order: double-sale.
  let refundError = null;
  if (paymentIntent) {
    try { await createRefund(env, { paymentIntent }); }
    catch (e) { refundError = e.message; }
  }
  await db.prepare(
    `UPDATE orders SET payment_status = 'refunded', order_status = 'refunded',
       payout_status = 'canceled', payment_intent_id = ?, updated_at = ? WHERE id = ?`)
    .bind(paymentIntent || null, now, order.id).run();
  await db.prepare(
    `UPDATE checkout_reservations SET status = 'released'
     WHERE artwork_id = ? AND user_id = ? AND status = 'active'`)
    .bind(order.artwork_id, order.buyer_id).run();
  await db.prepare(
    'INSERT INTO financial_events (order_id, kind, detail, created_at) VALUES (?,?,?,?)')
    .bind(order.id, 'double_sale_refunded', JSON.stringify({ sessionId, paymentIntent, refundError }), now).run();
  return { result: 'double_sale_refunded', refundError };
}
