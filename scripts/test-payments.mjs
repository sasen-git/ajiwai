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
    refund_ref TEXT DEFAULT '', refund_pending_since INTEGER,
    transfer_id TEXT, transfer_amount_cents INTEGER,
    transfer_reversed_cents INTEGER DEFAULT 0, payout_reversal_error TEXT DEFAULT '',
    payout_reversal_ref TEXT DEFAULT '', payout_reversal_target_cents INTEGER,
    payout_reversal_pending_since INTEGER,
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
let inspectRefundClaimOrder = null;
let inspectReversalClaimOrder = null;
let refundClockAtStripe = null;
let reversalClockAtStripe = null;

// Stripe REMEMBERS what it created, which is the whole point of these tests.
// The dangerous sequence is "Stripe succeeded, our write was lost": the object
// exists on Stripe's side and our row does not know its id. A stub that forgets
// cannot express that, and would let a double-refund bug pass.
const stripeRefunds = [];      // { id, status, payment_intent, metadata }
const stripeReversals = [];    // { id, transfer, amount, metadata }
// Idempotency keys expire. Emptying this set is how a test says "more than 24
// hours have passed" without waiting.
let honouredKeys = new Map();
// Stripe pages its lists. A recovery that searches one page and finds nothing
// must not conclude the object does not exist.
let truncateLists = false;
const expireIdempotencyKeys = () => { honouredKeys = new Map(); };

const parseForm = (body) => Object.fromEntries(new URLSearchParams(body || ''));

globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const method = init.method || 'GET';
  stripeCalls.push({ url, init });
  const key = init.headers?.['idempotency-key'];

  const refundHit = url.match(/\/v1\/refunds\/(re_[^/?]+)$/);
  if (refundHit && method === 'GET') {
    const status = refundStatuses.get(refundHit[1]) || 'pending';
    return Response.json({ id: refundHit[1], status,
      ...(status === 'failed' ? { failure_reason: 'bank rejected refund' } : {}) });
  }
  // list refunds for a payment intent
  if (url.includes('/v1/refunds?') && method === 'GET') {
    const pi = new URL(url).searchParams.get('payment_intent');
    return Response.json({ has_more: truncateLists,
      data: truncateLists ? [] : stripeRefunds.filter((r) => r.payment_intent === pi) });
  }
  if (url.endsWith('/v1/refunds') && method === 'POST') {
    if (inspectRefundClaimOrder) {
      const row = await db.prepare(
        'SELECT payment_status, refund_pending_since FROM orders WHERE id = ?')
        .bind(inspectRefundClaimOrder).first();
      refundClockAtStripe = row?.payment_status === 'refunding' ? row.refund_pending_since : null;
      inspectRefundClaimOrder = null;
    }
    if (failNextRefund) {
      failNextRefund = false;
      return new Response(JSON.stringify({ error: { message: 'temporary refund outage' } }),
        { status: 503, headers: { 'content-type': 'application/json' } });
    }
    if (key && honouredKeys.has(key)) return Response.json(honouredKeys.get(key));
    const form = parseForm(init.body);
    const id = `re_${stripeCalls.length}`;
    const status = nextRefundStatus;
    nextRefundStatus = 'succeeded';
    refundStatuses.set(id, status);
    const obj = { id, status, payment_intent: form.payment_intent,
      metadata: form['metadata[ajiwai_ref]'] ? { ajiwai_ref: form['metadata[ajiwai_ref]'] } : {},
      ...(status === 'failed' ? { failure_reason: 'bank rejected refund' } : {}) };
    stripeRefunds.push(obj);
    if (key) honouredKeys.set(key, obj);
    return Response.json(obj);
  }
  // list reversals on a transfer
  if (/\/v1\/transfers\/[^/]+\/reversals\?/.test(url) && method === 'GET') {
    const transfer = url.match(/\/v1\/transfers\/([^/]+)\/reversals/)[1];
    return Response.json({ has_more: truncateLists,
      data: truncateLists ? [] : stripeReversals.filter((r) => r.transfer === transfer) });
  }
  if (/\/v1\/transfers\/[^/]+\/reversals$/.test(url) && method === 'POST') {
    if (inspectReversalClaimOrder) {
      const row = await db.prepare(
        'SELECT payout_status, payout_reversal_pending_since FROM orders WHERE id = ?')
        .bind(inspectReversalClaimOrder).first();
      reversalClockAtStripe = row?.payout_status === 'reversing'
        ? row.payout_reversal_pending_since : null;
      inspectReversalClaimOrder = null;
    }
    if (failNextReversal) {
      failNextReversal = false;
      return new Response(JSON.stringify({ error: { message: 'temporary reversal outage' } }),
        { status: 503, headers: { 'content-type': 'application/json' } });
    }
    if (key && honouredKeys.has(key)) return Response.json(honouredKeys.get(key));
    const form = parseForm(init.body);
    const transfer = url.match(/\/v1\/transfers\/([^/]+)\/reversals/)[1];
    const obj = { id: `trr_${stripeCalls.length}`, transfer,
      amount: Number(form.amount) || 0,
      metadata: form['metadata[ajiwai_ref]'] ? { ajiwai_ref: form['metadata[ajiwai_ref]'] } : {} };
    stripeReversals.push(obj);
    if (key) honouredKeys.set(key, obj);
    return Response.json(obj);
  }
  throw new Error(`unexpected Stripe request: ${method} ${url}`);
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
// POSTs only: recovery now also GETs /reversals to look for an object it may
// have created and failed to record, and a list call has no amount.
const reversalAmounts = stripeCalls
  .filter((c) => c.url.endsWith('/reversals') && (c.init.method || 'GET') === 'POST')
  .map((c) => new URLSearchParams(c.init.body).get('amount'));
assert.deepEqual(reversalAmounts, ['500', '500', '500']); // failed 500, retried 500, remaining 500
console.log('PASS  partial transfer reversals retry and reconcile cumulatively');

// ---------------------------------------------------------------------------
// The idempotency window. Every Stripe write carries an Idempotency-Key, and
// Stripe expires those after about 24 hours. So the dangerous sequence is:
// Stripe succeeds, our D1 write recording the id is lost, and a retry arrives
// after the key has expired. Without a durable correlation id that retry
// creates a SECOND refund. `expireIdempotencyKeys()` is how these tests say
// "more than a day has passed".
// ---------------------------------------------------------------------------

const refundsFor = (pi) => stripeRefunds.filter((r) => r.payment_intent === pi);
// A retry is just another confirmation: a row in refund_pending routes into the
// refund recovery path, which is exactly how the webhook and the sweeper reach it.
const retryDouble = (row, pi) =>
  confirmOrderPayment(env, db, row, { paymentIntent: pi, sessionId: `cs_${row.id}` });
const postCount = (match) => stripeCalls
  .filter((c) => c.url.endsWith(match) && (c.init.method || 'GET') === 'POST').length;

// --- 1 & 2: Stripe succeeded, our write was lost, and the key has expired ---
await insertArtwork('art-lost', 'sold', 'order-lost-winner');
await insertOrder({ id: 'order-lost', artworkId: 'art-lost', payment: 'processing' });
let lost = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-lost').first();
const beforeLost = postCount('/v1/refunds');
inspectRefundClaimOrder = 'order-lost';
await confirmOrderPayment(env, db, lost, { paymentIntent: 'pi_lost', sessionId: 'cs_lost' });
assert.equal(postCount('/v1/refunds'), beforeLost + 1, 'the first attempt creates one refund');
assert.ok(refundClockAtStripe, 'the refund stuck clock is durable before Stripe is called');
assert.equal(refundsFor('pi_lost').length, 1);
const lostRef = refundsFor('pi_lost')[0].metadata.ajiwai_ref;
assert.ok(lostRef, 'the refund carries our correlation id');

// simulate the lost write: Stripe has the refund, the row has forgotten its id
await db.prepare(
  `UPDATE orders SET payment_status = 'refund_pending', refund_id = NULL,
     refund_error = 'simulated lost write', updated_at = ? WHERE id = ?`)
  .bind(Date.now() - 60_000, 'order-lost').run();

// within the window first: the key alone would still protect us
lost = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-lost').first();
await retryDouble(lost, 'pi_lost');
assert.equal(refundsFor('pi_lost').length, 1, 'reconciliation inside 24h creates nothing new');

// now past the window, where the key no longer exists
await db.prepare(
  `UPDATE orders SET payment_status = 'refund_pending', refund_id = NULL, updated_at = ?
   WHERE id = ?`).bind(Date.now() - 60_000, 'order-lost').run();
expireIdempotencyKeys();
lost = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-lost').first();
await retryDouble(lost, 'pi_lost');
assert.equal(refundsFor('pi_lost').length, 1,
  'reconciliation AFTER the key expires still creates nothing new');
const lostFinal = await db.prepare(
  'SELECT payment_status, refund_id, refund_pending_since FROM orders WHERE id = ?')
  .bind('order-lost').first();
assert.equal(lostFinal.payment_status, 'refunded');
assert.equal(lostFinal.refund_id, refundsFor('pi_lost')[0].id, 'the row adopts the object that exists');
assert.equal(lostFinal.refund_pending_since, null, 'and the stuck-clock is cleared');
console.log('PASS  a lost write does not become a second refund, inside or outside 24h');

// --- 3: several workers retry the same stuck refund at once ----------------
await insertArtwork('art-race', 'sold', 'order-race-winner');
await insertOrder({ id: 'order-race', artworkId: 'art-race', payment: 'processing' });
let race = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-race').first();
nextRefundStatus = 'pending';
await confirmOrderPayment(env, db, race, { paymentIntent: 'pi_race', sessionId: 'cs_race' });
await db.prepare(
  `UPDATE orders SET payment_status = 'refund_pending', refund_id = NULL, updated_at = ?
   WHERE id = ?`).bind(Date.now() - 60_000, 'order-race').run();
expireIdempotencyKeys();
race = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-race').first();
await Promise.all([
  retryDouble(race, 'pi_race'), retryDouble(race, 'pi_race'), retryDouble(race, 'pi_race'),
]);
assert.equal(refundsFor('pi_race').length, 1,
  'three concurrent retries still leave exactly one refund');
console.log('PASS  concurrent workers retrying a stuck refund create only one');

// --- 4: several legitimate partial reversals are not collapsed -------------
await insertOrder({ id: 'order-partials', artworkId: 'art-lost', payment: 'paid',
  payout: 'paid_out', transferId: 'tr_partials', transferAmount: 900 });
const partialsBefore = postCount('/reversals');
for (const target of [300, 600, 900]) {
  const row = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-partials').first();
  await reversePayout(env, db, row, { targetCents: target });
}
const partialAmounts = stripeReversals.filter((r) => r.transfer === 'tr_partials').map((r) => r.amount);
assert.deepEqual(partialAmounts, [300, 300, 300], 'each partial reverses only its delta');
assert.equal(postCount('/reversals') - partialsBefore, 3, 'three real reversals, not one');
const refs = new Set(stripeReversals.filter((r) => r.transfer === 'tr_partials')
  .map((r) => r.metadata.ajiwai_ref));
assert.equal(refs.size, 3, 'and each carries its own correlation id');
console.log('PASS  legitimate partial reversals stay distinct and cumulative');

// --- 5 & 6: a reversal whose write was lost is adopted, not repeated -------
await insertOrder({ id: 'order-revlost', artworkId: 'art-lost', payment: 'paid',
  payout: 'paid_out', transferId: 'tr_revlost', transferAmount: 400 });
let revlost = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-revlost').first();
inspectReversalClaimOrder = 'order-revlost';
await reversePayout(env, db, revlost, { targetCents: 400 });
assert.ok(reversalClockAtStripe, 'the reversal stuck clock is durable before Stripe is called');
assert.equal(stripeReversals.filter((r) => r.transfer === 'tr_revlost').length, 1);
// lose the write and expire the key
await db.prepare(
  `UPDATE orders SET payout_status = 'reversal_pending', transfer_reversed_cents = 0,
     updated_at = ? WHERE id = ?`).bind(Date.now() - 60_000, 'order-revlost').run();
expireIdempotencyKeys();
revlost = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-revlost').first();
const again = await reversePayout(env, db, revlost, { targetCents: 400 });
assert.equal(stripeReversals.filter((r) => r.transfer === 'tr_revlost').length, 1,
  'no second reversal is created for the same target');
assert.equal(again.recovered, true, 'it reports that it adopted the existing one');
const revFinal = await db.prepare(
  'SELECT payout_status, transfer_reversed_cents, payout_reversal_pending_since FROM orders WHERE id = ?')
  .bind('order-revlost').first();
assert.deepEqual(
  { s: revFinal.payout_status, c: revFinal.transfer_reversed_cents, p: revFinal.payout_reversal_pending_since },
  { s: 'reversed', c: 400, p: null });
console.log('PASS  a lost reversal write is adopted rather than reversed twice');

// A newer refund can arrive before the event that recovers an earlier partial.
// Finish the durable 300 target first, then send only the next 300 — never 600
// from the stale database total.
await insertOrder({ id: 'order-target-jump', artworkId: 'art-lost', payment: 'paid',
  payout: 'paid_out', transferId: 'tr_target_jump', transferAmount: 1000 });
let targetJump = await db.prepare('SELECT * FROM orders WHERE id = ?')
  .bind('order-target-jump').first();
await reversePayout(env, db, targetJump, { targetCents: 300 });
await db.prepare(
  `UPDATE orders SET payout_status = 'reversal_pending', transfer_reversed_cents = 0,
     updated_at = ? WHERE id = ?`).bind(Date.now() - 60_000, 'order-target-jump').run();
expireIdempotencyKeys();
targetJump = await db.prepare('SELECT * FROM orders WHERE id = ?')
  .bind('order-target-jump').first();
const advanced = await reversePayout(env, db, targetJump, { targetCents: 600 });
const targetJumpAmounts = stripeReversals
  .filter((r) => r.transfer === 'tr_target_jump').map((r) => r.amount);
assert.deepEqual(targetJumpAmounts, [300, 300],
  'a recovered earlier target is recorded before the larger target sends its delta');
assert.equal(targetJumpAmounts.reduce((sum, amount) => sum + amount, 0), 600);
assert.equal(advanced.totalReversed, 600);
console.log('PASS  a lost smaller reversal cannot over-reverse a later cumulative target');

// --- a truncated Stripe page must not read as "nothing exists" -------------
// The lists ask for 100 and do not paginate. If the object we are looking for
// is past that boundary, a search that returns null is indistinguishable from
// "never created" and the caller sends the money again — the exact failure the
// correlation id exists to prevent. Truncation has to refuse, not answer.
await insertArtwork('art-trunc', 'sold', 'order-trunc-winner');
await insertOrder({ id: 'order-trunc', artworkId: 'art-trunc', payment: 'processing' });
let trunc = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-trunc').first();
nextRefundStatus = 'pending';
await confirmOrderPayment(env, db, trunc, { paymentIntent: 'pi_trunc', sessionId: 'cs_trunc' });
const truncCreated = refundsFor('pi_trunc').length;
assert.equal(truncCreated, 1);
await db.prepare(
  `UPDATE orders SET payment_status = 'refund_pending', refund_id = NULL, updated_at = ?
   WHERE id = ?`).bind(Date.now() - 60_000, 'order-trunc').run();
expireIdempotencyKeys();
truncateLists = true;
trunc = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-trunc').first();
const truncResult = await retryDouble(trunc, 'pi_trunc');
truncateLists = false;
assert.equal(refundsFor('pi_trunc').length, truncCreated,
  'a truncated page does not become a second refund');
assert.equal(truncResult.result, 'refund_pending',
  'it stays in a retryable state instead of guessing');
const truncRow = await db.prepare(
  'SELECT refund_error, refund_pending_since FROM orders WHERE id = ?').bind('order-trunc').first();
assert.match(truncRow.refund_error, /truncated/, 'and says why');
assert.ok(truncRow.refund_pending_since, 'with the stuck clock running');
// the same hazard on the reversal side
await insertOrder({ id: 'order-trunc-rev', artworkId: 'art-lost', payment: 'paid',
  payout: 'paid_out', transferId: 'tr_trunc', transferAmount: 500 });
let truncRev = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-trunc-rev').first();
await reversePayout(env, db, truncRev, { targetCents: 500 });
const truncRevCount = stripeReversals.filter((r) => r.transfer === 'tr_trunc').length;
await db.prepare(
  `UPDATE orders SET payout_status = 'reversal_pending', transfer_reversed_cents = 0,
     updated_at = ? WHERE id = ?`).bind(Date.now() - 60_000, 'order-trunc-rev').run();
expireIdempotencyKeys();
truncateLists = true;
truncRev = await db.prepare('SELECT * FROM orders WHERE id = ?').bind('order-trunc-rev').first();
const truncRevResult = await reversePayout(env, db, truncRev, { targetCents: 500 });
truncateLists = false;
assert.equal(stripeReversals.filter((r) => r.transfer === 'tr_trunc').length, truncRevCount,
  'a truncated page does not become a second reversal either');
assert.equal(truncRevResult.result, 'failed', 'it refuses instead of guessing');
console.log('PASS  a truncated Stripe page refuses rather than double-sending');

// --- the operational read: what has been stuck, and for how long -----------
await db.prepare(
  `UPDATE orders SET payment_status = 'refund_pending',
     refund_pending_since = ? WHERE id = ?`)
  .bind(Date.now() - 25 * 60 * 60 * 1000, 'order-race').run();
const stuck = await db.prepare(
  `SELECT id FROM orders
    WHERE (refund_pending_since IS NOT NULL AND refund_pending_since < ?)
       OR (payout_reversal_pending_since IS NOT NULL AND payout_reversal_pending_since < ?)`)
  .bind(Date.now() - 20 * 60 * 60 * 1000, Date.now() - 20 * 60 * 60 * 1000).all();
assert.deepEqual((stuck.results || []).map((r) => r.id), ['order-race'],
  'anything approaching the window is one query away');
console.log('PASS  operations approaching 24 hours are queryable');

await Promise.allSettled(waits);
await mf.dispose();
console.log('\nall payment state-machine checks pass');
