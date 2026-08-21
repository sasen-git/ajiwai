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
export function createConnectedAccount(env, { email, displayName }) {
  return request(env, {
    path: '/v1/accounts',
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

// --- Checkout (destination charge with platform application fee) ------------

export async function createCheckoutSession(env, {
  currency, name, unitAmount, feeCents, destination, orderId, successUrl, cancelUrl,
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
      // destination charge: full amount lands on the artist's account, the
      // platform fee is pulled back, Stripe's processing fee comes out of it.
      payment_intent_data: {
        application_fee_amount: feeCents,
        transfer_data: { destination },
      },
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

// Full unwind of a destination charge: pull the transfer back from the artist
// and return the platform fee. Used to undo a double-sale.
export function createRefund(env, { paymentIntent, reverseTransfer = true, refundApplicationFee = true }) {
  return request(env, {
    path: '/v1/refunds',
    idempotencyKey: `rf_${paymentIntent}`,
    form: {
      payment_intent: paymentIntent,
      reverse_transfer: reverseTransfer,
      refund_application_fee: refundApplicationFee,
    },
  });
}
