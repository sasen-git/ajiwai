import { currentUser, json } from '../lib/session.js';
import { createCheckoutSession, StripeError } from '../lib/stripe.js';
import { estimateMaxCents } from '../lib/shipping-estimate.js';
import { tooMany, clientIp } from '../lib/invites.js';
import { effectiveFeeBps } from '../lib/fees.js';
import { sellingDetailsReady } from '../../js/listing-readiness.js';

// Single-item checkout for a one-of-one artwork. The reservation + partial
// unique index guarantee two buyers can't both purchase the same original.
// A verified webhook — never this response — is what marks an order paid.
const RESERVATION_MINUTES = 15;
// 13% total commission: 10% platform + ~3% Stripe processing (platform is
// merchant of record and pays the processing fee out of this). A per-artist
// override lives on connected_accounts.fee_bps (dormant — a manual hook for a
// future perk); NULL falls back to this default, which every artist takes today.

// Claim one of three database-enforced buyer slots. Exported so the concurrency
// invariant can be regression-tested without constructing a Stripe checkout.
export async function claimCheckoutReservation(db, {
  reservationId, artworkId, userId, now, expiresAt,
}) {
  // Holds created by the immediately previous deploy do not have a numbered
  // slot. They expire in 15 minutes, but still consume capacity during that
  // compatibility window. New code never creates another NULL-slot hold.
  const legacy = await db.prepare(
    `SELECT COUNT(*) AS n FROM checkout_reservations
     WHERE user_id = ? AND status = 'active' AND user_slot IS NULL`)
    .bind(userId).first();
  const firstSlot = Math.min(4, Number(legacy?.n || 0) + 1);
  if (firstSlot > 3) return 'user_limit';

  for (let slot = firstSlot; slot <= 3; slot++) {
    try {
      await db.prepare(
        `INSERT INTO checkout_reservations
           (id, artwork_id, user_id, status, expires_at, created_at, user_slot)
         VALUES (?,?,?,?,?,?,?)`)
        .bind(reservationId, artworkId, userId, 'active', expiresAt, now, slot).run();
      return 'reserved';
    } catch { /* try another user slot; artwork conflicts are classified below */ }
  }

  const artworkHeld = await db.prepare(
    `SELECT 1 AS held FROM checkout_reservations
     WHERE artwork_id = ? AND status = 'active' LIMIT 1`)
    .bind(artworkId).first();
  return artworkHeld ? 'artwork_held' : 'user_limit';
}

export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in to buy' }, 401);
  let body = {};
  try { body = await context.request.json(); } catch { /* handled below */ }
  const db = context.env.DB;
  const now = Date.now();
  const origin = new URL(context.request.url).origin;
  if (await tooMany(context.env, `checkout:${user.id}`, 10, 15 * 60 * 1000)
      || await tooMany(context.env, `checkout-ip:${clientIp(context.request)}`, 30, 15 * 60 * 1000)) {
    return json({ error: 'too_many', message: 'too many checkout attempts; try again shortly' }, 429);
  }

  const art = await db.prepare(
    `SELECT a.*, u.artist_display AS artist_name FROM artworks a
     JOIN users u ON u.id = a.artist_id WHERE a.id = ?`)
    .bind(String(body.artworkId ?? '')).first();
  if (!art || art.status !== 'live') return json({ error: 'this piece isn’t available' }, 409);
  if (art.artist_id === user.id) return json({ error: 'that’s your own listing' }, 400);
  if (!art.price_cents) return json({ error: 'this piece has no price set' }, 409);
  if (!sellingDetailsReady(art)) return json({
    error: 'selling_details_required',
    message: 'This piece is on display. Purchases open once the artist adds its size and shipping details.',
  }, 409);

  // Destination is decided before Stripe: the buyer's chosen country, validated
  // against where the artist ships. The buyer pays the artist's set price for
  // that destination, or the estimator's protective max when none was set.
  const shipCountry = body.shipCountry === 'CA' ? 'CA' : 'US';
  if (shipCountry === 'CA' && (art.ships_to || 'us') !== 'us_ca') {
    return json({ error: 'no_ship_ca', message: 'This piece doesn’t ship to Canada.' }, 409);
  }
  const shippingCents = shipCountry === 'CA'
    ? (art.ship_ca_cents ?? estimateMaxCents(art, 'CA'))
    : (art.ship_us_cents ?? estimateMaxCents(art, 'US'));

  if (!context.env.STRIPE_SECRET_KEY) {
    await db.prepare(
      'INSERT INTO financial_events (order_id, kind, detail, created_at) VALUES (?,?,?,?)')
      .bind(null, 'checkout_attempt_unconfigured',
        JSON.stringify({ artworkId: art.id, userId: user.id }), now).run();
    return json({
      error: 'payments_not_configured',
      message: 'Checkout isn’t live yet; Stripe keys are pending. Your interest was noted.',
    }, 501);
  }

  // Payout gate: the artist must be able to receive funds. (Admin approval also
  // enforces this before a listing goes live; re-checked here as the authority.)
  const ca = await db.prepare('SELECT * FROM connected_accounts WHERE user_id = ?')
    .bind(art.artist_id).first();
  if (!ca || ca.transfers_status !== 'active') {
    return json({
      error: 'artist_not_payout_ready',
      message: 'This piece isn’t quite ready for checkout: the artist is finishing payout setup.',
    }, 409);
  }

  // Sweep stale holds, then take the single active slot. The partial unique
  // index makes double-booking a one-of-one impossible at the database level.
  await db.prepare(
    `UPDATE checkout_reservations SET status = 'expired'
     WHERE artwork_id = ? AND status = 'active' AND expires_at < ?`)
    .bind(art.id, now).run();
  await db.prepare(
    `UPDATE checkout_reservations SET status = 'expired'
     WHERE user_id = ? AND status = 'active' AND expires_at < ?`)
    .bind(user.id, now).run();
  const reservationId = crypto.randomUUID();
  const reservationResult = await claimCheckoutReservation(db, {
    reservationId, artworkId: art.id, userId: user.id, now,
    expiresAt: now + RESERVATION_MINUTES * 60 * 1000,
  });
  if (reservationResult === 'user_limit') {
    return json({ error: 'too_many_reservations',
      message: 'finish or release one of your current checkouts before starting another' }, 429);
  }
  if (reservationResult === 'artwork_held') {
    return json({ error: 'someone else is checking out this piece, try again shortly' }, 409);
  }

  // Create the order up front so the webhook has an id to confirm against.
  const orderId = crypto.randomUUID();
  // Per-artist rate wins (founding cohort = 1000); else the env override; else default.
  const feeBps = effectiveFeeBps(context.env, ca);
  const feeCents = Math.round((art.price_cents * feeBps) / 10000);
  const snapshot = JSON.stringify({
    title: art.title, price_cents: art.price_cents, currency: art.currency,
    width_cm: art.width_cm, height_cm: art.height_cm, artist_name: art.artist_name,
  });
  await db.prepare(
    `INSERT INTO orders
       (id, buyer_id, artist_id, artwork_id, artwork_snapshot, order_status, payment_status,
        total_cents, currency, application_fee_cents, shipping_cents, ship_country,
        created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(orderId, user.id, art.artist_id, art.id, snapshot,
      'pending_checkout', 'processing', art.price_cents, art.currency || 'USD',
      feeCents, shippingCents, shipCountry, now, now).run();

  try {
    // Separate charges and transfers: the session is a plain platform charge.
    // feeCents is recorded on the order for accounting and drives the artist's
    // eventual transfer amount; it is NOT applied to the charge itself.
    // Commission applies to the artwork alone — shipping passes through to the
    // artist in full at payout.
    const session = await createCheckoutSession(context.env, {
      currency: art.currency, name: art.title || 'Artwork',
      unitAmount: art.price_cents,
      shippingCents, shipCountry,
      orderId,
      successUrl: `${origin}/?checkout=success&order=${orderId}`,
      cancelUrl: `${origin}/?checkout=cancel&order=${orderId}`,
    });
    await db.prepare('UPDATE orders SET stripe_session_id = ?, updated_at = ? WHERE id = ?')
      .bind(session.id, Date.now(), orderId).run();
    await db.prepare(
      'INSERT INTO financial_events (order_id, kind, detail, created_at) VALUES (?,?,?,?)')
      .bind(orderId, 'checkout_session_created',
        JSON.stringify({ sessionId: session.id, feeCents, shippingCents, shipCountry,
          destination: ca.stripe_account_id }), Date.now()).run();
    return json({ url: session.url });
  } catch (e) {
    // roll back so the piece frees up immediately
    await db.prepare("UPDATE checkout_reservations SET status = 'released' WHERE id = ?")
      .bind(reservationId).run();
    await db.prepare(
      "UPDATE orders SET order_status = 'cancelled', payment_status = 'canceled', updated_at = ? WHERE id = ?")
      .bind(Date.now(), orderId).run();
    await db.prepare(
      'INSERT INTO financial_events (order_id, kind, detail, created_at) VALUES (?,?,?,?)')
      .bind(orderId, 'checkout_session_failed', JSON.stringify({ message: e.message }), Date.now()).run();
    const status = e instanceof StripeError ? e.status : 502;
    return json({ error: 'checkout_failed', message: 'Checkout couldn’t start, and no charge was made. Please try again.' }, status);
  }
}
