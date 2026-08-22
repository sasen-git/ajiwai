import { json } from '../../lib/session.js';
import { confirmOrderPayment } from '../../lib/fulfill.js';
import { reversePayout } from '../../lib/payouts.js';

// Stripe webhook: signature-verified and idempotent from day one. The browser
// can NEVER confirm a payment — only this endpoint can. Every financial state
// transition is recorded in the append-only financial_events log.

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyStripeSignature(payload, header, secret) {
  // Parse `t=...,v1=...,v1=...` — ignore v0 and any non-v1 scheme (downgrade
  // guard). Multiple v1 signatures occur while an endpoint secret is rolling.
  let t = null;
  const v1 = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i);
    const v = part.slice(i + 1);
    if (k === 't') t = v;
    else if (k === 'v1') v1.push(v);
  }
  if (!t || !v1.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // 5-min tolerance
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${t}.${payload}`));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return v1.some((candidate) => timingSafeEqual(hex, candidate));
}

const logEvent = (db, orderId, kind, detail) => db.prepare(
  'INSERT INTO financial_events (order_id, kind, detail, created_at) VALUES (?,?,?,?)')
  .bind(orderId, kind, JSON.stringify(detail || {}), Date.now()).run();

export async function onRequestPost(context) {
  const secret = context.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return json({ error: 'webhooks not configured' }, 501);
  const payload = await context.request.text();
  const header = context.request.headers.get('stripe-signature') || '';
  if (!(await verifyStripeSignature(payload, header, secret))) {
    return json({ error: 'bad signature' }, 401);
  }
  let event;
  try { event = JSON.parse(payload); } catch { return json({ error: 'bad payload' }, 400); }
  const db = context.env.DB;

  // idempotency: first delivery wins, replays are acknowledged and ignored.
  // Only a genuine duplicate gets the 200 — any other insert failure (a
  // transient D1 error, say) must 500 so Stripe retries; acknowledging it
  // would silently drop the event and strand the order it was confirming.
  try {
    await db.prepare(
      'INSERT INTO webhook_events (provider_event_id, provider, kind, received_at) VALUES (?,?,?,?)')
      .bind(event.id, 'stripe', event.type, Date.now()).run();
  } catch (e) {
    if (/UNIQUE constraint/i.test(String(e?.message))) {
      return json({ ok: true, duplicate: true });
    }
    return json({ error: 'transient — retry' }, 500);
  }

  const obj = event.data?.object || {};
  const now = Date.now();

  if (event.type === 'checkout.session.completed') {
    const orderId = obj.metadata?.order_id || obj.client_reference_id;
    const order = orderId
      ? await db.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first() : null;
    if (order) {
      // atomically confirm (or refund a double-sale) — same logic as reconcile.
      // The full session rides along so the buyer's shipping address is stored.
      await confirmOrderPayment(context.env, db, order,
        { paymentIntent: obj.payment_intent, sessionId: obj.id, session: obj, ctx: context });
    }
  } else if (event.type === 'checkout.session.expired') {
    const orderId = obj.metadata?.order_id || obj.client_reference_id;
    const order = orderId
      ? await db.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first() : null;
    if (order && order.payment_status !== 'paid') {
      await db.prepare(
        "UPDATE orders SET order_status = 'cancelled', payment_status = 'canceled', updated_at = ? WHERE id = ?")
        .bind(now, orderId).run();
      await db.prepare(
        `UPDATE checkout_reservations SET status = 'released'
         WHERE artwork_id = ? AND user_id = ? AND status = 'active'`)
        .bind(order.artwork_id, order.buyer_id).run();
      await logEvent(db, orderId, 'checkout_expired', { stripeSession: obj.id });
    }
  } else if (event.type === 'charge.refunded') {
    const order = obj.payment_intent
      ? await db.prepare('SELECT * FROM orders WHERE payment_intent_id = ?').bind(obj.payment_intent).first() : null;
    if (order) {
      const full = obj.amount_refunded >= obj.amount;
      // A refund while funds are still held cancels the pending payout so the
      // sweeper never pays out a refunded order. An already paid_out (or
      // reversed) payout is left alone — that unwind goes through the dispute
      // reversal path, not here.
      await db.prepare(
        `UPDATE orders SET payment_status = ?, order_status = ?,
           payout_status = CASE WHEN payout_status IN ('paid_out','reversed')
                                THEN payout_status ELSE 'canceled' END,
           updated_at = ? WHERE id = ?`)
        .bind(full ? 'refunded' : 'partially_refunded', full ? 'refunded' : order.order_status, now, order.id).run();
      await logEvent(db, order.id, 'refund',
        { charge: obj.id, amountRefunded: obj.amount_refunded, full });
    }
  } else if (event.type === 'charge.dispute.created') {
    const order = obj.payment_intent
      ? await db.prepare('SELECT * FROM orders WHERE payment_intent_id = ?').bind(obj.payment_intent).first() : null;
    if (order) {
      await db.prepare("UPDATE orders SET order_status = 'disputed', updated_at = ? WHERE id = ?")
        .bind(now, order.id).run();
      await logEvent(db, order.id, 'dispute_opened', { dispute: obj.id, reason: obj.reason });
      // If the artist was already paid, claw the transfer back so the platform
      // is not left covering the disputed amount alone.
      if (order.payout_status === 'paid_out') {
        await reversePayout(context.env, db, order);
      }
    }
  } else if (event.type === 'account.updated') {
    // Connect account status changed at Stripe. Keep our cached transfers
    // capability fresh so /api/checkout and the payout sweeper read the truth
    // without waiting for the artist to reopen their payout settings.
    const acctId = obj.id;
    if (acctId) {
      await db.prepare(
        `UPDATE connected_accounts SET transfers_status = ?,
           details_submitted = CASE WHEN ? = 1 THEN 1 ELSE details_submitted END,
           updated_at = ? WHERE stripe_account_id = ?`)
        .bind(obj.capabilities?.transfers || 'pending', obj.details_submitted ? 1 : 0, now, acctId).run();
    }
  }

  return json({ ok: true });
}
