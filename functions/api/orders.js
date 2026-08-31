import { currentUser, json } from '../lib/session.js';
import { RELEASE_BLOCKED_ORDER_STATUSES } from '../lib/order-states.js';

// A buyer's purchases (and, for artists, their sales) with live status. Only
// orders that progressed past an abandoned checkout are shown.
const parse = (s, f) => { try { return JSON.parse(s || ''); } catch { return f; } };

function shape(o, { forArtist = false } = {}) {
  const snap = parse(o.artwork_snapshot, {});
  // Where to send it — the address Checkout collected. Artist-only: the buyer
  // already knows where they live, and their address is nobody else's business.
  const shipTo = forArtist ? parse(o.shipping, null) : null;
  return {
    ...(shipTo && (shipTo.address || shipTo.name) ? { shipTo } : {}),
    id: o.id,
    artworkId: o.artwork_id,
    title: snap.title || 'Untitled',
    artistName: snap.artist_name || '',
    priceCents: o.total_cents,
    currency: o.currency || 'USD',
    orderStatus: o.order_status,
    paymentStatus: o.payment_status,
    fulfillmentStatus: o.fulfillment_status,
    // payout lifecycle so the buyer can see "confirm received" and the artist
    // can see when their money releases (hold-until-delivered)
    payoutStatus: o.payout_status,
    payoutReleaseAt: o.payout_release_at || null,
    shippedAt: o.shipped_at || null,
    deliveredAt: o.delivered_at || null,
    // artist take-home for this specific sale (respects per-artist fee_bps);
    // shipping passes through in full on top of the net
    feeCents: o.application_fee_cents ?? null,
    netCents: (o.total_cents != null && o.application_fee_cents != null)
      ? o.total_cents - o.application_fee_cents : null,
    shippingCents: o.shipping_cents ?? null,
    shipCountry: o.ship_country || null,
    tracking: o.tracking || '',
    createdAt: o.created_at,
    cover: o.cover ? `/api/media/${o.cover}` : '',
    // whatever the artist photographed, not just the cover, so a sale opens the
    // same way a listing does
    media: parse(o.media, []).sort((x, y) => (x.sort ?? 0) - (y.sort ?? 0)).map((m) => ({
      thumb: `/api/media/${m.thumb || m.key}`,
      full: `/api/media/${m.key}`,
      role: m.role || '',
    })),
    widthCm: snap.width_cm ?? null,
    heightCm: snap.height_cm ?? null,
    medium: snap.medium || '',
  };
}

export async function onRequestGet(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  const db = context.env.DB;
  const cover = `(SELECT r2_key FROM artwork_media m
     WHERE m.artwork_id = o.artwork_id AND COALESCE(m.status, 'approved') = 'approved' ORDER BY sort LIMIT 1)`;
  const media = `(SELECT json_group_array(json_object('key', m.r2_key, 'sort', m.sort,
       'role', m.role, 'thumb', m.thumb_key))
     FROM artwork_media m WHERE m.artwork_id = o.artwork_id AND COALESCE(m.status, 'approved') = 'approved')`;

  const { results: purchases } = await db.prepare(
    `SELECT o.*, ${cover} AS cover, ${media} AS media FROM orders o
     WHERE o.buyer_id = ? AND o.order_status != 'pending_checkout'
     ORDER BY o.created_at DESC`).bind(user.id).all();

  let sales = [];
  if ((user.roles || '').includes('artist')) {
    const r = await db.prepare(
      `SELECT o.*, ${cover} AS cover, ${media} AS media FROM orders o
       WHERE o.artist_id = ? AND o.order_status != 'pending_checkout'
       ORDER BY o.created_at DESC`).bind(user.id).all();
    sales = r.results;
  }
  return json({
    purchases: purchases.map((o) => shape(o)),
    sales: sales.map((o) => shape(o, { forArtist: true })),
  });
}

// Artist fulfillment: advance a paid order through preparing → shipped → delivered.
// Only the selling artist may act, and only along the allowed transitions.
// Shipping starts the payout clock (see the hold-until-delivered model in
// docs/PAYOUTS_ARCHITECTURE.md); the artist marking 'delivered' is cosmetic for
// money, because only the buyer or the timer may release funds.
const FULFILL = {
  prepare: { from: ['paid'], to: 'preparing' },
  ship: { from: ['paid', 'preparing'], to: 'shipped' },
  deliver: { from: ['shipped'], to: 'delivered' },
};

const DAY = 86400 * 1000;
export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  let body = {};
  try { body = await context.request.json(); } catch { /* 400 below */ }
  const db = context.env.DB;
  const now = Date.now();

  const order = await db.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(String(body.id ?? '')).first();
  if (!order) return json({ error: 'no such order' }, 404);

  // Buyer confirms the piece arrived. This starts the return window: the payout
  // releases at delivered + RETURN_WINDOW_DAYS, which is sooner than the
  // shipped-based fallback. Buyer-only — the artist cannot confirm delivery of
  // their own sale and so cannot accelerate their own payout.
  if (body.action === 'confirm_received') {
    if (order.buyer_id !== user.id) return json({ error: 'not your order' }, 403);
    if (order.payment_status !== 'paid') return json({ error: 'order not paid' }, 400);
    if (RELEASE_BLOCKED_ORDER_STATUSES.includes(order.order_status)) {
      return json({ error: 'order not active' }, 400);
    }
    // Only once fulfillment has started. Confirming a raw 'paid' order would
    // wedge the artist's prepare/ship transitions (their `from` lists no longer
    // match) and start the release clock on a piece nobody has touched.
    if (!['preparing', 'shipped', 'delivered'].includes(order.order_status)) {
      return json({ error: 'not_yet', message: 'the artist hasn’t started preparing this order yet' }, 400);
    }
    const windowDays = Number(context.env.RETURN_WINDOW_DAYS) || 7;
    const releaseAt = now + windowDays * DAY;
    // never push release later than a fallback that shipping already set
    const nextRelease = order.payout_release_at
      ? Math.min(order.payout_release_at, releaseAt) : releaseAt;
    const confirmed = await db.prepare(
      `UPDATE orders SET fulfillment_status = 'delivered',
         order_status = CASE WHEN order_status IN ('paid','preparing','shipped')
                             THEN 'delivered' ELSE order_status END,
         delivered_at = ?, buyer_confirmed_at = ?, payout_release_at = ?, updated_at = ?
       WHERE id = ? AND buyer_id = ? AND payment_status = 'paid'
         AND order_status IN ('preparing','shipped','delivered')
         AND buyer_confirmed_at IS NULL`)
      .bind(now, now, nextRelease, now, order.id, user.id).run();
    if (!confirmed.meta?.changes) {
      const current = await db.prepare(
        'SELECT buyer_confirmed_at, payout_release_at FROM orders WHERE id = ?')
        .bind(order.id).first();
      if (current?.buyer_confirmed_at) {
        return json({ ok: true, status: 'delivered', releaseAt: current.payout_release_at });
      }
      return json({ error: 'order_changed', message: 'the order changed; refresh and try again' }, 409);
    }
    await db.prepare(
      'INSERT INTO financial_events (order_id, kind, detail, created_at) VALUES (?,?,?,?)')
      .bind(order.id, 'buyer_confirmed_receipt', JSON.stringify({ releaseAt: nextRelease }), now).run();
    return json({ ok: true, status: 'delivered', releaseAt: nextRelease });
  }

  // Artist fulfillment transitions.
  const t = FULFILL[body.action];
  if (!t) return json({ error: 'unknown action' }, 400);
  if (order.artist_id !== user.id) return json({ error: 'not your sale' }, 403);
  if (!t.from.includes(order.order_status)) {
    return json({ error: `can't mark ${t.to} from ${order.order_status}` }, 400);
  }

  const tracking = body.action === 'ship'
    ? String(body.tracking ?? '').slice(0, 120) : (order.tracking || '');

  // Tracking is required to mark a piece shipped, because a tracked shipment is
  // what lets the timer release payout automatically. A hand-delivered piece
  // with no tracking takes the other route: the buyer confirms receipt.
  if (body.action === 'ship' && !tracking) {
    return json({ error: 'tracking_required',
      message: 'Add a tracking number to mark this shipped. Tracking is required before payout; for a hand-delivered piece, have the buyer confirm receipt instead.' }, 400);
  }

  const marks = t.from.map(() => '?').join(',');
  let moved;
  if (body.action === 'ship') {
    // Shipping sets the fallback payout clock: if the buyer never confirms, the
    // funds release at shipped + IN_TRANSIT_DAYS + RETURN_WINDOW_DAYS. COALESCE
    // so a buyer who somehow confirmed first keeps the earlier time.
    const inTransit = Number(context.env.IN_TRANSIT_DAYS) || 7;
    const windowDays = Number(context.env.RETURN_WINDOW_DAYS) || 7;
    const fallbackRelease = now + (inTransit + windowDays) * DAY;
    moved = await db.prepare(
      `UPDATE orders SET order_status = ?, fulfillment_status = ?, tracking = ?,
         shipped_at = ?, payout_release_at = COALESCE(payout_release_at, ?), updated_at = ?
       WHERE id = ? AND artist_id = ? AND payment_status = 'paid'
         AND order_status IN (${marks})`)
      .bind(t.to, t.to, tracking, now, fallbackRelease, now,
        order.id, user.id, ...t.from).run();
  } else {
    moved = await db.prepare(
      `UPDATE orders SET order_status = ?, fulfillment_status = ?, tracking = ?, updated_at = ?
       WHERE id = ? AND artist_id = ? AND payment_status = 'paid'
         AND order_status IN (${marks})`)
      .bind(t.to, t.to, tracking, now, order.id, user.id, ...t.from).run();
  }
  if (!moved.meta?.changes) {
    return json({ error: 'order_changed', message: 'the order changed; refresh and try again' }, 409);
  }
  await db.prepare(
    'INSERT INTO financial_events (order_id, kind, detail, created_at) VALUES (?,?,?,?)')
    .bind(order.id, `fulfillment_${t.to}`, JSON.stringify({ tracking }), now).run();
  return json({ ok: true, status: t.to });
}
