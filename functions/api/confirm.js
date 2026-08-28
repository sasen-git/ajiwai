import { currentUser, json } from '../lib/session.js';
import { retrieveCheckoutSession } from '../lib/stripe.js';
import { confirmOrderPayment } from '../lib/fulfill.js';
import { tooMany, clientIp } from '../lib/invites.js';

// Belt-and-suspenders reconciliation. On returning from Checkout, the server
// (never the browser) retrieves the Session from Stripe and, only if it's
// genuinely paid, applies the same transition the webhook would. The order is
// claimed before the artwork, so a concurrent webhook returns in-progress (and
// retries) instead of mistaking the same order for a double sale. Only ever
// touches the signed-in buyer's own orders.
export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  if (!context.env.STRIPE_SECRET_KEY) return json({ reconciled: 0 });
  if (await tooMany(context.env, `confirm:${user.id}`, 15, 15 * 60 * 1000)
      || await tooMany(context.env, `confirm-ip:${clientIp(context.request)}`, 30, 15 * 60 * 1000)) {
    return json({ error: 'too_many', message: 'too many payment checks; try again shortly' }, 429);
  }
  const db = context.env.DB;

  const { results } = await db.prepare(
    `SELECT * FROM orders
     WHERE buyer_id = ? AND stripe_session_id IS NOT NULL
       AND (
         (order_status = 'pending_checkout'
          AND payment_status IN ('pending','processing','confirming','canceled'))
         OR payment_status IN ('refund_pending','refunding')
       )
     ORDER BY created_at DESC LIMIT 20`).bind(user.id).all();

  let reconciled = 0;
  let refunded = 0;
  let pending = 0;
  for (const order of results) {
    let session;
    try { session = await retrieveCheckoutSession(context.env, order.stripe_session_id); }
    catch { continue; }
    if (session.payment_status !== 'paid') continue;
    const r = await confirmOrderPayment(context.env, db, order,
      { paymentIntent: session.payment_intent, sessionId: session.id, session, ctx: context });
    if (r.result === 'confirmed') reconciled++;
    else if (r.result === 'double_sale_refunded') refunded++;
    else if (r.result === 'confirmation_in_progress' || r.result === 'refund_pending') pending++;
  }
  return json({ reconciled, refunded, pending });
}
