import { currentUser, json } from '../lib/session.js';
import { retrieveCheckoutSession } from '../lib/stripe.js';
import { confirmOrderPayment } from '../lib/fulfill.js';

// Belt-and-suspenders reconciliation. On returning from Checkout, the server
// (never the browser) retrieves the Session from Stripe and, only if it's
// genuinely paid, applies the same transition the webhook would. Idempotent and
// safe to run alongside the webhook — whichever confirms first wins. Only ever
// touches the signed-in buyer's own orders.
export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  if (!context.env.STRIPE_SECRET_KEY) return json({ reconciled: 0 });
  const db = context.env.DB;

  const { results } = await db.prepare(
    `SELECT * FROM orders
     WHERE buyer_id = ? AND payment_status != 'paid'
       AND stripe_session_id IS NOT NULL AND order_status = 'pending_checkout'
     ORDER BY created_at DESC LIMIT 20`).bind(user.id).all();

  let reconciled = 0;
  let refunded = 0;
  for (const order of results) {
    let session;
    try { session = await retrieveCheckoutSession(context.env, order.stripe_session_id); }
    catch { continue; }
    if (session.payment_status !== 'paid') continue;
    const r = await confirmOrderPayment(context.env, db, order,
      { paymentIntent: session.payment_intent, sessionId: session.id, session, ctx: context });
    if (r.result === 'confirmed') reconciled++;
    else if (r.result === 'double_sale_refunded') refunded++;
  }
  return json({ reconciled, refunded });
}
