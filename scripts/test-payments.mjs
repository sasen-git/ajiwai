import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { confirmOrderPayment } from '../functions/lib/fulfill.js';
import { reversePayout } from '../functions/lib/payouts.js';
import { onRequestPost as stripeWebhook } from '../functions/api/webhooks/stripe.js';

const mf = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("ok") } }',
  compatibilityDate: '2026-05-03',
  d1Databases: { DB: `payments-${crypto.randomUUID()}` },
});
const db = await mf.getD1Database('DB');

const schema = `
  CREATE TABLE artworks (
    id TEXT PRIMARY KEY, status TEXT NOT NULL, sold_order_id TEXT, updated_at INTEGER
  );
  CREATE TABLE orders (
    id TEXT PRIMARY KEY, buyer_id TEXT, artist_id TEXT, artwork_id TEXT,
    artwork_snapshot TEXT DEFAULT '{}', order_status TEXT, payment_status TEXT,
    payout_status TEXT, total_cents INTEGER, application_fee_cents INTEGER,
    shipping_cents INTEGER, currency TEXT, payment_intent_id TEXT, shipping TEXT,
    refund_id TEXT, refund_error TEXT DEFAULT '', refund_updated_at INTEGER,
    refund_attempts INTEGER DEFAULT 0,
    transfer_id TEXT, transfer_amount_cents INTEGER,
    transfer_reversed_cents INTEGER DEFAULT 0, payout_reversal_error TEXT DEFAULT '',
    updated_at INTEGER
  );
  CREATE TABLE checkout_reservations (
    id TEXT PRIMARY KEY, artwork_id TEXT, user_id TEXT, status TEXT
  );
  CREATE TABLE financial_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT, kind TEXT, detail TEXT, created_at INTEGER
  );
  CREATE TABLE webhook_events (
    provider_event_id TEXT PRIMARY KEY, provider TEXT, kind TEXT, received_at INTEGER,
    status TEXT DEFAULT 'processed', attempts INTEGER DEFAULT 1, updated_at INTEGER,
    processed_at INTEGER, last_error TEXT DEFAULT ''
  );
  CREATE TABLE users (id TEXT PRIMARY KEY);
`;
await db.batch(schema.split(';').map((sql) => sql.trim()).filter(Boolean)
  .map((sql) => db.prepare(sql)));

const insertArtwork = (id, status = 'live', soldOrderId = null) => db.prepare(
  'INSERT INTO artworks (id, status, sold_order_id, updated_at) VALUES (?,?,?,?)')
  .bind(id, status, soldOrderId, Date.now()).run();

const insertOrder = ({ id, artworkId, buyerId = `buyer-${id}`, payment = 'processing',
  payout = 'none', transferId = null, transferAmount = null }) => db.prepare(
  `INSERT INTO orders
    (id, buyer_id, artist_id, artwork_id, order_status, payment_status, payout_status,
     total_cents, application_fee_cents, shipping_cents, currency, transfer_id,
     transfer_amount_cents, transfer_reversed_cents, updated_at)
   VALUES (?,?,?,?,'pending_checkout',?,?,10000,1300,1000,'USD',?,?,0,?)`)
  .bind(id, buyerId, 'artist-1', artworkId, payment, payout,
    transferId, transferAmount, Date.now()).run();

const waits = [];
const workerContext = (env) => ({
  env,
  waitUntil(promise) { waits.push(Promise.resolve(promise)); },
});

const stripeCalls = [];
let failNextRefund = false;
let failNextReversal = false;
let nextRefundStatus = 'succeeded';
const refundStatuses = new Map();
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  stripeCalls.push({ url, init });
  const refundHit = url.match(/\/v1\/refunds\/(re_[^/?]+)$/);
  if (refundHit && (init.method || 'GET') === 'GET') {
    const status = refundStatuses.get(refundHit[1]) || 'pending';
    return Response.json({ id: refundHit[1], status,
      ...(status === 'failed' ? { failure_reason: 'bank rejected refund' } : {}) });
  }
  if (url.endsWith('/v1/refunds')) {
    if (failNextRefund) {
      failNextRefund = false;
      return new Response(JSON.stringify({ error: { message: 'temporary refund outage' } }),
        { status: 503, headers: { 'content-type': 'application/json' } });
    }
    const id = `re_${stripeCalls.length}`;
    const status = nextRefundStatus;
    nextRefundStatus = 'succeeded';
    refundStatuses.set(id, status);
    return Response.json({ id, status,
      ...(status === 'failed' ? { failure_reason: 'bank rejected refund' } : {}) });
  }
  if (/\/v1\/transfers\/[^/]+\/reversals$/.test(url)) {
    if (failNextReversal) {
      failNextReversal = false;
      return new Response(JSON.stringify({ error: { message: 'temporary reversal outage' } }),
        { status: 503, headers: { 'content-type': 'application/json' } });
    }
    return Response.json({ id: `trr_${stripeCalls.length}` });
  }
  throw new Error(`unexpected Stripe request: ${url}`);
};

const env = { DB: db, STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: 'whsec_test' };

// The exact TOCTOU regression: two callers carry the same stale order snapshot.
await insertArtwork('art-same');
await insertOrder({ id: 'order-same', artworkId: 'art-same' });
const sameSnapshot = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-same').first();
const beforeSameCalls = stripeCalls.length;
const sameResults = await Promise.all([
  confirmOrderPayment(env, db, sameSnapshot,
    { paymentIntent: 'pi_same', sessionId: 'cs_same', ctx: workerContext(env) }),
  confirmOrderPayment(env, db, sameSnapshot,
    { paymentIntent: 'pi_same', sessionId: 'cs_same', ctx: workerContext(env) }),
]);
assert.equal(sameResults.filter((r) => r.result === 'confirmed').length, 1);
assert.equal(stripeCalls.length, beforeSameCalls, 'same-order race must not call Stripe refund');
assert.equal((await db.prepare('SELECT payment_status FROM orders WHERE id = ?')
  .bind('order-same').first()).payment_status, 'paid');
assert.equal((await db.prepare('SELECT sold_order_id FROM artworks WHERE id = ?')
  .bind('art-same').first()).sold_order_id, 'order-same');
console.log('PASS  concurrent confirmation of one order never refunds the winner');

// A genuinely different order still enters the refund path.
await insertOrder({ id: 'order-other', artworkId: 'art-same' });
const other = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-other').first();
const otherResult = await confirmOrderPayment(env, db, other,
  { paymentIntent: 'pi_other', sessionId: 'cs_other' });
assert.equal(otherResult.result, 'double_sale_refunded');
assert.equal((await db.prepare('SELECT payment_status FROM orders WHERE id = ?')
  .bind('order-other').first()).payment_status, 'refunded');
console.log('PASS  a different paid order for the sold artwork is refunded');

// A failed refund remains pending and a later call retries the same idempotent refund.
await insertOrder({ id: 'order-retry', artworkId: 'art-same' });
const retryOrder = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-retry').first();
failNextRefund = true;
const failedRefund = await confirmOrderPayment(env, db, retryOrder,
  { paymentIntent: 'pi_retry', sessionId: 'cs_retry' });
assert.equal(failedRefund.result, 'refund_pending');
assert.equal((await db.prepare('SELECT payment_status FROM orders WHERE id = ?')
  .bind('order-retry').first()).payment_status, 'refund_pending');
const retriedRefund = await confirmOrderPayment(env, db, retryOrder,
  { paymentIntent: 'pi_retry', sessionId: 'cs_retry' });
assert.equal(retriedRefund.result, 'double_sale_refunded');
console.log('PASS  failed double-sale refund stays durable and retryable');

// Stripe may accept a refund before it settles. Pending must stay pending, and
// the exact Refund is checked again rather than creating a second one.
await insertOrder({ id: 'order-async', artworkId: 'art-same' });
const asyncOrder = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-async').first();
nextRefundStatus = 'pending';
const pendingRefund = await confirmOrderPayment(env, db, asyncOrder,
  { paymentIntent: 'pi_async', sessionId: 'cs_async' });
assert.equal(pendingRefund.result, 'refund_pending');
const asyncPendingRow = await db.prepare(
  'SELECT payment_status, refund_id FROM orders WHERE id = ?').bind('order-async').first();
assert.equal(asyncPendingRow.payment_status, 'refund_pending');
refundStatuses.set(asyncPendingRow.refund_id, 'succeeded');
assert.equal((await confirmOrderPayment(env, db, asyncOrder,
  { paymentIntent: 'pi_async', sessionId: 'cs_async' })).result, 'double_sale_refunded');
console.log('PASS  an asynchronous refund is not called complete until Stripe says succeeded');

// A terminally failed Refund needs a NEW idempotency key; two live callers to
// one attempt still share the database claim.
await insertOrder({ id: 'order-asyncfail', artworkId: 'art-same' });
const asyncFailedOrder = await db.prepare('SELECT * FROM orders WHERE id = ?')
  .bind('order-asyncfail').first();
nextRefundStatus = 'failed';
assert.equal((await confirmOrderPayment(env, db, asyncFailedOrder,
  { paymentIntent: 'pi_asyncfail', sessionId: 'cs_asyncfail' })).result, 'refund_pending');
assert.equal((await confirmOrderPayment(env, db, asyncFailedOrder,
  { paymentIntent: 'pi_asyncfail', sessionId: 'cs_asyncfail' })).result, 'double_sale_refunded');
const asyncKeys = stripeCalls.filter((call) => call.url.endsWith('/v1/refunds'))
  .map((call) => call.init.headers?.['idempotency-key'])
  .filter((key) => key?.startsWith('rf_order-asyncfail_'));
assert.deepEqual(asyncKeys, ['rf_order-asyncfail_1', 'rf_order-asyncfail_2']);
console.log('PASS  an asynchronously failed refund retries once under a new durable attempt');

// A crash after Stripe accepted an attempt but before D1 stored the response
// must reuse that attempt's key; incrementing here could issue a second refund.
await insertOrder({ id: 'order-stale-refund', artworkId: 'art-same', payment: 'refunding' });
await db.prepare(
  `UPDATE orders SET refund_attempts = 4, payment_intent_id = 'pi_stale_refund', updated_at = ?
   WHERE id = 'order-stale-refund'`).bind(Date.now() - 11 * 60 * 1000).run();
const staleRefundOrder = await db.prepare('SELECT * FROM orders WHERE id = ?')
  .bind('order-stale-refund').first();
assert.equal((await confirmOrderPayment(env, db, staleRefundOrder,
  { paymentIntent: 'pi_stale_refund', sessionId: 'cs_stale_refund' })).result, 'double_sale_refunded');
const staleKey = stripeCalls.filter((call) => call.url.endsWith('/v1/refunds'))
  .map((call) => call.init.headers?.['idempotency-key'])
  .find((key) => key?.startsWith('rf_order-stale-refund_'));
assert.equal(staleKey, 'rf_order-stale-refund_4');
console.log('PASS  crash recovery reuses the in-flight refund idempotency key');

async function stripeSignature(payload) {
  const timestamp = Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(env.STRIPE_WEBHOOK_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const raw = await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${payload}`));
  const hex = [...new Uint8Array(raw)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `t=${timestamp},v1=${hex}`;
}

async function deliver(event) {
  const payload = JSON.stringify(event);
  return stripeWebhook({
    ...workerContext(env),
    request: new Request('https://ajiw.ai/api/webhooks/stripe', {
      method: 'POST', body: payload,
      headers: { 'stripe-signature': await stripeSignature(payload) },
    }),
  });
}

await insertOrder({ id: 'order-refund-failed-event', artworkId: 'art-same',
  payment: 'refund_pending' });
await db.prepare(
  `UPDATE orders SET refund_id = 're_failed_event', payment_intent_id = 'pi_failed_event'
   WHERE id = 'order-refund-failed-event'`).run();
assert.equal((await deliver({
  id: 'evt_refund_failed', type: 'refund.failed',
  data: { object: { id: 're_failed_event', status: 'failed',
    failure_reason: 'bank rejected refund' } },
})).status, 200);
const failedEventOrder = await db.prepare(
  'SELECT payment_status, refund_error FROM orders WHERE id = ?')
  .bind('order-refund-failed-event').first();
assert.equal(failedEventOrder.payment_status, 'refund_pending');
assert.match(failedEventOrder.refund_error, /bank rejected/);

await insertOrder({ id: 'order-refund-success-event', artworkId: 'art-same',
  payment: 'refund_pending' });
await db.prepare(
  `UPDATE orders SET refund_id = 're_success_event', payment_intent_id = 'pi_success_event'
   WHERE id = 'order-refund-success-event'`).run();
assert.equal((await deliver({
  id: 'evt_refund_success', type: 'refund.updated',
  data: { object: { id: 're_success_event', status: 'succeeded' } },
})).status, 200);
assert.equal((await db.prepare('SELECT payment_status FROM orders WHERE id = ?')
  .bind('order-refund-success-event').first()).payment_status, 'refunded');
console.log('PASS  asynchronous refund webhooks preserve failure and finalize success');

// The marker must become failed, not processed, when handling fails; the same
// Stripe event then reclaims it and completes on retry.
await insertOrder({ id: 'order-webhook', artworkId: 'art-same' });
const webhookEvent = {
  id: 'evt_retry', type: 'checkout.session.completed',
  data: { object: {
    id: 'cs_webhook', payment_intent: 'pi_webhook', client_reference_id: 'order-webhook',
    metadata: { order_id: 'order-webhook' },
  } },
};
failNextRefund = true;
assert.equal((await deliver(webhookEvent)).status, 500);
assert.equal((await db.prepare('SELECT status FROM webhook_events WHERE provider_event_id = ?')
  .bind('evt_retry').first()).status, 'failed');
assert.equal((await deliver(webhookEvent)).status, 200);
const marker = await db.prepare(
  'SELECT status, attempts FROM webhook_events WHERE provider_event_id = ?').bind('evt_retry').first();
assert.deepEqual(marker, { status: 'processed', attempts: 2 });
console.log('PASS  failed webhook handling is reclaimed by the same event retry');

// Reversals are cumulative and durable across an outage: 500 cents, then the
// remaining 500, never the first 500 twice.
await insertArtwork('art-payout', 'sold', 'order-payout');
await insertOrder({ id: 'order-payout', artworkId: 'art-payout', payment: 'paid',
  payout: 'paid_out', transferId: 'tr_test', transferAmount: 1000 });
let payout = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-payout').first();
failNextReversal = true;
assert.equal((await reversePayout(env, db, payout, { targetCents: 500 })).result, 'failed');
assert.equal((await db.prepare('SELECT payout_status FROM orders WHERE id = ?')
  .bind('order-payout').first()).payout_status, 'reversal_pending');
payout = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-payout').first();
assert.equal((await reversePayout(env, db, payout, { targetCents: 500 })).result, 'partially_reversed');
payout = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-payout').first();
assert.equal((await reversePayout(env, db, payout, { targetCents: 1000 })).result, 'reversed');
const payoutDone = await db.prepare(
  'SELECT payout_status, transfer_reversed_cents FROM orders WHERE id = ?').bind('order-payout').first();
assert.deepEqual(payoutDone, { payout_status: 'reversed', transfer_reversed_cents: 1000 });
const reversalAmounts = stripeCalls
  .filter((c) => c.url.includes('/reversals'))
  .map((c) => new URLSearchParams(c.init.body).get('amount'));
assert.deepEqual(reversalAmounts, ['500', '500', '500']); // failed 500, retried 500, remaining 500
console.log('PASS  partial transfer reversals retry and reconcile cumulatively');

await Promise.allSettled(waits);
await mf.dispose();
console.log('\nall payment state-machine checks pass');
