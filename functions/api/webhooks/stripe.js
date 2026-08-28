import { json } from '../../lib/session.js';
import { confirmOrderPayment } from '../../lib/fulfill.js';
import { reversePayout } from '../../lib/payouts.js';

// Stripe webhook processing is both signature-verified and recoverable. A
// delivery is `processing` while its handler runs, `processed` only after every
// durable transition succeeds, and `failed` when Stripe should retry it.

const STALE_PROCESSING_MS = 10 * 60 * 1000;

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyStripeSignature(payload, header, secret) {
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
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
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

async function claimWebhookEvent(db, event) {
  const now = Date.now();
  try {
    await db.prepare(
      `INSERT INTO webhook_events
         (provider_event_id, provider, kind, received_at, status, attempts, updated_at, last_error)
       VALUES (?,?,?,?,'processing',1,?,'')`)
      .bind(event.id, 'stripe', event.type, now, now).run();
    return { claimed: true };
  } catch (e) {
    if (!/UNIQUE constraint/i.test(String(e?.message))) throw e;
  }

  const prior = await db.prepare(
    'SELECT status, updated_at FROM webhook_events WHERE provider_event_id = ?')
    .bind(event.id).first();
  if (prior?.status === 'processed') return { claimed: false, duplicate: true };

  const reclaimed = await db.prepare(
    `UPDATE webhook_events SET status = 'processing', attempts = attempts + 1,
       updated_at = ?, last_error = ''
     WHERE provider_event_id = ? AND (
       status = 'failed' OR (status = 'processing' AND COALESCE(updated_at, received_at) < ?)
     )`)
    .bind(now, event.id, now - STALE_PROCESSING_MS).run();
  return { claimed: !!reclaimed.meta?.changes, duplicate: false };
}

async function failWebhookEvent(db, eventId, error) {
  const message = String(error?.message || error || 'webhook handler failed').slice(0, 500);
  await db.prepare(
    `UPDATE webhook_events SET status = 'failed', last_error = ?, updated_at = ?
     WHERE provider_event_id = ? AND status = 'processing'`)
    .bind(message, Date.now(), eventId).run();
  return message;
}

async function completeWebhookEvent(db, eventId) {
  const now = Date.now();
  await db.prepare(
    `UPDATE webhook_events SET status = 'processed', processed_at = ?,
       updated_at = ?, last_error = ''
     WHERE provider_event_id = ? AND status = 'processing'`)
    .bind(now, now, eventId).run();
}

function transferAmountFor(order) {
  return Number(order.transfer_amount_cents)
    || ((order.total_cents || 0) - (order.application_fee_cents || 0) + (order.shipping_cents || 0));
}

function refundReversalTarget(order, charge, full) {
  const transferAmount = Math.max(0, transferAmountFor(order));
  if (full) return transferAmount;
  const chargeAmount = Number(charge.amount) || 0;
  const refunded = Number(charge.amount_refunded) || 0;
  if (chargeAmount <= 0) return Math.min(transferAmount, refunded);
  // Partial refunds return the same proportion of the artist transfer. The
  // cumulative target lets later partial-refund events reverse only the delta.
  return Math.min(transferAmount, Math.round((transferAmount * refunded) / chargeAmount));
}

async function handleStripeEvent(context, event) {
  const db = context.env.DB;
  const obj = event.data?.object || {};
  const now = Date.now();

  if (event.type === 'checkout.session.completed') {
    const orderId = obj.metadata?.order_id || obj.client_reference_id;
    const order = orderId
      ? await db.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first() : null;
    if (orderId && !order) throw new Error(`order ${orderId} not found`);
    if (order) {
      const result = await confirmOrderPayment(context.env, db, order,
        { paymentIntent: obj.payment_intent, sessionId: obj.id, session: obj, ctx: context });
      if (result.result === 'confirmation_in_progress' || result.result === 'refund_pending') {
        throw new Error(result.refundError || result.result);
      }
    }
    return;
  }

  if (event.type === 'checkout.session.expired') {
    const orderId = obj.metadata?.order_id || obj.client_reference_id;
    const order = orderId
      ? await db.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first() : null;
    if (order) {
      const expired = await db.prepare(
        `UPDATE orders SET order_status = 'cancelled', payment_status = 'canceled', updated_at = ?
         WHERE id = ? AND order_status = 'pending_checkout'
           AND payment_status IN ('pending','processing')`)
        .bind(now, orderId).run();
      if (expired.meta?.changes) {
        await db.prepare(
          `UPDATE checkout_reservations SET status = 'released'
           WHERE artwork_id = ? AND user_id = ? AND status = 'active'`)
          .bind(order.artwork_id, order.buyer_id).run();
        await logEvent(db, orderId, 'checkout_expired', { stripeSession: obj.id });
      }
    }
    return;
  }

  if (event.type === 'charge.refunded') {
    const order = obj.payment_intent
      ? await db.prepare('SELECT * FROM orders WHERE payment_intent_id = ?').bind(obj.payment_intent).first() : null;
    if (order) {
      const full = Number(obj.amount_refunded) >= Number(obj.amount);
      await db.prepare(
        `UPDATE orders SET payment_status = ?, order_status = ?,
           payout_status = CASE
             WHEN payout_status IN ('paid_out','reversing','reversal_pending','reversed')
             THEN payout_status ELSE 'canceled' END,
           refund_error = '', refund_updated_at = ?, refund_pending_since = NULL,
           updated_at = ? WHERE id = ?`)
        .bind(full ? 'refunded' : 'partially_refunded',
          full ? 'refunded' : order.order_status, now, now, order.id).run();
      await logEvent(db, order.id, 'refund',
        { charge: obj.id, amountRefunded: obj.amount_refunded, full });

      if (order.transfer_id) {
        const reversal = await reversePayout(context.env, db, order,
          { targetCents: refundReversalTarget(order, obj, full) });
        if (reversal.result === 'failed' || reversal.result === 'in_progress') {
          throw new Error(reversal.reason || reversal.result);
        }
      }
    }
    return;
  }

  if (event.type === 'charge.dispute.created') {
    const order = obj.payment_intent
      ? await db.prepare('SELECT * FROM orders WHERE payment_intent_id = ?').bind(obj.payment_intent).first() : null;
    if (order) {
      await db.prepare("UPDATE orders SET order_status = 'disputed', updated_at = ? WHERE id = ?")
        .bind(now, order.id).run();
      await logEvent(db, order.id, 'dispute_opened', { dispute: obj.id, reason: obj.reason });
      if (order.transfer_id) {
        const reversal = await reversePayout(context.env, db, order);
        if (reversal.result === 'failed' || reversal.result === 'in_progress') {
          throw new Error(reversal.reason || reversal.result);
        }
      }
    }
    return;
  }

  if (event.type === 'refund.failed' || event.type === 'refund.updated') {
    const order = obj.id
      ? await db.prepare('SELECT * FROM orders WHERE refund_id = ?').bind(obj.id).first() : null;
    if (order && obj.status === 'succeeded') {
      await db.prepare(
        `UPDATE orders SET payment_status = 'refunded', order_status = 'refunded',
           payout_status = CASE WHEN transfer_id IS NULL THEN 'canceled' ELSE payout_status END,
           refund_error = '', refund_updated_at = ?, refund_pending_since = NULL, updated_at = ?
         WHERE id = ? AND payment_status IN ('refund_pending','refunding')`)
        .bind(now, now, order.id).run();
      await logEvent(db, order.id, 'refund_succeeded', { refundId: obj.id });
    } else if (order && (obj.status === 'failed' || obj.status === 'canceled')) {
      const message = String(obj.failure_reason || `refund ${obj.status}`).slice(0, 500);
      await db.prepare(
        `UPDATE orders SET payment_status = 'refund_pending', refund_error = ?,
           refund_updated_at = ?, refund_pending_since = COALESCE(refund_pending_since, ?),
           updated_at = ?
         WHERE id = ? AND payment_status IN ('refund_pending','refunding')`)
        .bind(message, now, now, now, order.id).run();
      await logEvent(db, order.id, 'refund_failed',
        { refundId: obj.id, status: obj.status, message });
    }
    return;
  }

  if (event.type === 'account.updated') {
    const acctId = obj.id;
    if (acctId) {
      await db.prepare(
        `UPDATE connected_accounts SET transfers_status = ?,
           details_submitted = CASE WHEN ? = 1 THEN 1 ELSE details_submitted END,
           updated_at = ? WHERE stripe_account_id = ?`)
        .bind(obj.capabilities?.transfers || 'pending', obj.details_submitted ? 1 : 0, now, acctId).run();
    }
  }
}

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

  let claim;
  try {
    claim = await claimWebhookEvent(db, event);
  } catch {
    return json({ error: 'transient, retry' }, 500);
  }
  if (claim.duplicate) return json({ ok: true, duplicate: true });
  if (!claim.claimed) return json({ error: 'event already processing; retry' }, 500);

  try {
    await handleStripeEvent(context, event);
    await completeWebhookEvent(db, event.id);
    return json({ ok: true });
  } catch (e) {
    let message = String(e?.message || 'webhook handler failed').slice(0, 500);
    try { message = await failWebhookEvent(db, event.id, e); } catch { /* Stripe will retry the 500. */ }
    return json({ error: 'transient, retry', detail: message }, 500);
  }
}
