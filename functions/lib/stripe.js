// Minimal Stripe REST client for Cloudflare Workers — no SDK, just fetch.
// v1 endpoints take form-encoded bodies; v2 (Accounts) takes JSON plus a
// preview Stripe-Version. Every write carries an Idempotency-Key so a retried
// request never creates a second charge/session/account.

const V2_VERSION = '2026-07-29.preview';

export class StripeError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status || 502;
  }
}

// Encode nested objects/arrays the way Stripe's v1 API expects:
//   { a: { b: 'c' } }   -> a[b]=c
//   { a: [{ b: 'c' }] } -> a[0][b]=c   (arrays are objects with numeric keys)
export function formEncode(obj, prefix = '', out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') formEncode(v, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
  }
  return out.join('&');
}

async function request(env, { version = 1, method = 'POST', path, form, query, idempotencyKey }) {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeError('payments_not_configured', 'STRIPE_SECRET_KEY is not set', 501);
  }
  const headers = { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` };
  if (version === 2) headers['stripe-version'] = V2_VERSION;
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  let body;
  if (method !== 'GET') {
    if (version === 2) { headers['content-type'] = 'application/json'; body = JSON.stringify(form ?? {}); }
    else { headers['content-type'] = 'application/x-www-form-urlencoded'; body = formEncode(form ?? {}); }
  }
  const url = `https://api.stripe.com${path}${query ? `?${query}` : ''}`;
  const res = await fetch(url, { method, headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data.error || data || {};
    throw new StripeError(e.code || e.type || 'stripe_error', e.message || `Stripe HTTP ${res.status}`, res.status);
  }
  return data;
}

// --- Connect (Accounts v1, controller properties — the standard flow) -------

// A connected account for destination charges: platform is merchant of record,
// pays Stripe fees, and owns loss liability (controller properties). Only the
// transfers capability is requested — faster onboarding for sellers. Express
// dashboard so Stripe hosts payout management.
export function createConnectedAccount(env, { userId, email, displayName }) {
  return request(env, {
    path: '/v1/accounts',
    idempotencyKey: `acct_${userId}`,
    form: {
      email,
      controller: {
        fees: { payer: 'application' },
        losses: { payments: 'application' },
        stripe_dashboard: { type: 'express' },
      },
      capabilities: { transfers: { requested: true } },
      business_profile: displayName ? { name: displayName.slice(0, 250) } : undefined,
    },
  });
}

export function retrieveConnectedAccount(env, accountId) {
  return request(env, { method: 'GET', path: `/v1/accounts/${accountId}` });
}

// Hosted onboarding link.
export function createAccountLink(env, { accountId, refreshUrl, returnUrl }) {
  return request(env, {
    path: '/v1/account_links',
    form: {
      account: accountId,
      refresh_url: refreshUrl,
      return_url: returnUrl,
      type: 'account_onboarding',
      collection_options: { fields: 'eventually_due' },
    },
  });
}

// The one signal that matters for "can this artist be paid": is the transfers
// capability active? (v1: 'active' | 'inactive' | 'pending')
export function transfersStatus(account) {
  return account?.capabilities?.transfers || 'pending';
}

// --- Checkout (separate charges and transfers: hold-until-delivered) ---------

// Plain platform charge: the FULL amount settles on the platform balance and
// stays there. No transfer_data and no application_fee here — the artist's
// share is moved later, once delivered, by createTransfer(). transfer_group
// ties this charge to that eventual transfer for reporting. See
// docs/PAYOUTS_ARCHITECTURE.md.
export async function createCheckoutSession(env, {
  currency, name, unitAmount, orderId, successUrl, cancelUrl,
  shippingCents = 0, shipCountry = 'US',
}) {
  const session = await request(env, {
    path: '/v1/checkout/sessions',
    idempotencyKey: `co_${orderId}`,
    form: {
      mode: 'payment',
      // NB: no payment_method_types — that enables dynamic payment methods.
      line_items: [{
        price_data: {
          currency: (currency || 'usd').toLowerCase(),
          product_data: { name: (name || 'Artwork').slice(0, 250) },
          unit_amount: unitAmount,
        },
        quantity: 1,
      }],
      // The buyer-paid shipping line. One fixed rate per session: the price for
      // the destination the buyer chose is decided BEFORE checkout, and the
      // address form below is locked to that one country so the cheap-US-rate/
      // Canadian-address mismatch cannot happen inside hosted Checkout.
      shipping_options: shippingCents > 0 ? [{
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: 'Packaged & shipped',
          fixed_amount: { amount: shippingCents, currency: (currency || 'usd').toLowerCase() },
        },
      }] : undefined,
      payment_intent_data: { transfer_group: orderId },
      // The artist has to ship somewhere: collect the buyer's address here,
      // locked to the destination priced above.
      shipping_address_collection: { allowed_countries: [shipCountry === 'CA' ? 'CA' : 'US'] },
      // Die with the reservation instead of outliving it by a day. 30 minutes is
      // Stripe's minimum; the reservation lasts 15 — a buyer who pays on a stale
      // session in the 15-minute gap still lands in the double-sale refund path,
      // but this closes the other 23.5 hours of that window.
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
      client_reference_id: orderId,
      metadata: { order_id: orderId },
      success_url: successUrl,
      cancel_url: cancelUrl,
    },
  });
  return session;
}

export function retrieveCheckoutSession(env, sessionId) {
  return request(env, { method: 'GET', path: `/v1/checkout/sessions/${sessionId}` });
}

// Resolve the charge id (ch_...) behind a PaymentIntent — needed as the Transfer
// source_transaction so release draws from that specific charge.
export function retrievePaymentIntent(env, paymentIntentId) {
  return request(env, { method: 'GET', path: `/v1/payment_intents/${paymentIntentId}` });
}

// Release the artist's share. source_transaction pins the transfer to the
// artwork's charge, so it is permitted even before the platform's general
// balance has settled and the two reconcile cleanly. Idempotency-keyed on the
// order so a retried or re-run sweep can never pay an artist twice.
export function createTransfer(env, { amountCents, currency, destination, orderId, chargeId }) {
  return request(env, {
    path: '/v1/transfers',
    idempotencyKey: `tr_${orderId}`,
    form: {
      amount: amountCents,
      currency: (currency || 'usd').toLowerCase(),
      destination,
      transfer_group: orderId,
      source_transaction: chargeId || undefined,
      metadata: { order_id: orderId },
    },
  });
}

// Reclaim a released transfer from the artist — the post-payout dispute path.
export function reverseTransfer(env, { transferId, orderId, amountCents, targetCents, ref }) {
  return request(env, {
    path: `/v1/transfers/${transferId}/reversals`,
    // Key the request to the cumulative target, not just the order. A sequence
    // of partial refunds must be able to create more than one reversal, while a
    // crash retry for the same target must return the original Stripe object.
    //
    // The key only covers about 24 hours. `ref` is the durable half: it is
    // persisted before this call and comes back on the object, so recovery
    // after the key expires can still find what was created. See
    // db/migrations/schema_v38.sql.
    idempotencyKey: `trr_${orderId}_${targetCents ?? 'full'}`,
    form: {
      amount: amountCents || undefined,
      refund_application_fee: false,
      ...(ref ? { metadata: { ajiwai_ref: ref } } : {}),
    },
  });
}

// Reversals already created against a transfer. Read-only, used by recovery to
// find an object whose id we failed to record.
export function listTransferReversals(env, transferId) {
  return request(env, {
    method: 'GET',
    path: `/v1/transfers/${transferId}/reversals`,
    query: 'limit=100',
  });
}

// Refund the buyer from the platform balance. Each durable attempt has its own
// key; recovery of an in-flight attempt reuses its number and Stripe response.
export function createRefund(env, { paymentIntent, orderId, attempt = 1, ref }) {
  return request(env, {
    path: '/v1/refunds',
    idempotencyKey: `rf_${orderId || paymentIntent}_${attempt}`,
    form: {
      payment_intent: paymentIntent,
      ...(ref ? { metadata: { ajiwai_ref: ref } } : {}),
    },
  });
}

// Refunds already created against a payment intent. Read-only, used by
// recovery to find an object whose id we failed to record.
export function listRefunds(env, paymentIntent) {
  return request(env, {
    method: 'GET',
    path: '/v1/refunds',
    query: `payment_intent=${encodeURIComponent(paymentIntent)}&limit=100`,
  });
}

// Find the object this order already created, by the id WE chose and stored
// before calling Stripe. Matching on amount instead would be wrong: two
// legitimate partial reversals of the same size are indistinguishable that way.
//
// A TRUNCATED LIST THROWS rather than returning null. The lists above ask for
// 100 and do not paginate, and "not on this page" is indistinguishable from
// "does not exist" to a caller: it would conclude nothing had been created and
// send the money again, which is the exact failure this whole mechanism exists
// to prevent. Refusing to answer is safe here because every caller has a
// durable pending state to land in and will retry; answering wrongly is not.
// (ajiwai-ea's catch.)
export function findByRef(list, ref) {
  if (!ref) return null;
  if (list?.has_more) {
    throw new StripeError('list_truncated',
      'Stripe list was truncated; refusing to reconcile from a partial page', 500);
  }
  const rows = Array.isArray(list?.data) ? list.data : [];
  return rows.find((o) => o?.metadata?.ajiwai_ref === ref) || null;
}

export function retrieveRefund(env, refundId) {
  return request(env, { method: 'GET', path: `/v1/refunds/${refundId}` });
}
