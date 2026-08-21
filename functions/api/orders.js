import { currentUser, json } from '../lib/session.js';

// A buyer's purchases (and, for artists, their sales) with live status. Only
// orders that progressed past an abandoned checkout are shown.
const parse = (s, f) => { try { return JSON.parse(s || ''); } catch { return f; } };

function shape(o) {
  const snap = parse(o.artwork_snapshot, {});
  return {
    id: o.id,
    artworkId: o.artwork_id,
    title: snap.title || 'Untitled',
    artistName: snap.artist_name || '',
    priceCents: o.total_cents,
    currency: o.currency || 'USD',
    orderStatus: o.order_status,
    paymentStatus: o.payment_status,
    fulfillmentStatus: o.fulfillment_status,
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
  const cover = `(SELECT r2_key FROM artwork_media m WHERE m.artwork_id = o.artwork_id ORDER BY sort LIMIT 1)`;
  const media = `(SELECT json_group_array(json_object('key', m.r2_key, 'sort', m.sort,
       'role', m.role, 'thumb', m.thumb_key))
     FROM artwork_media m WHERE m.artwork_id = o.artwork_id)`;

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
  return json({ purchases: purchases.map(shape), sales: sales.map(shape) });
}

// Artist fulfillment: advance a paid order through preparing → shipped → delivered.
// Only the selling artist may act, and only along the allowed transitions.
const FULFILL = {
  prepare: { from: ['paid'], to: 'preparing' },
  ship: { from: ['paid', 'preparing'], to: 'shipped' },
  deliver: { from: ['shipped'], to: 'delivered' },
};

export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  let body = {};
  try { body = await context.request.json(); } catch { /* 400 below */ }
  const db = context.env.DB;

  const t = FULFILL[body.action];
  if (!t) return json({ error: 'unknown action' }, 400);
  const order = await db.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(String(body.id ?? '')).first();
  if (!order) return json({ error: 'no such order' }, 404);
  if (order.artist_id !== user.id) return json({ error: 'not your sale' }, 403);
  if (!t.from.includes(order.order_status)) {
    return json({ error: `can't mark ${t.to} from ${order.order_status}` }, 400);
  }

  const now = Date.now();
  const tracking = body.action === 'ship'
    ? String(body.tracking ?? '').slice(0, 120) : (order.tracking || '');
  await db.prepare(
    'UPDATE orders SET order_status = ?, fulfillment_status = ?, tracking = ?, updated_at = ? WHERE id = ?')
    .bind(t.to, t.to, tracking, now, order.id).run();
  await db.prepare(
    'INSERT INTO financial_events (order_id, kind, detail, created_at) VALUES (?,?,?,?)')
    .bind(order.id, `fulfillment_${t.to}`, JSON.stringify({ tracking }), now).run();
  return json({ ok: true, status: t.to });
}
