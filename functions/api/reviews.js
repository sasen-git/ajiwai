import { currentUser, json } from '../lib/session.js';
import { checkComment } from '../../js/contact-filter.js';

// Buyer reviews of purchases. One per order, stars 1–5, optional note.
//
//   GET  ?artist=<id>   that artist's reviews + average — public, since the
//                       storefront that shows them is public. The buyer's name
//                       appears only when they chose it at review time;
//                       everyone else is "a collector".
//   GET  ?mine=1        the caller's own reviews, keyed by order — the orders
//                       page uses this to know what still wants rating.
//   POST {orderId, stars, body?, showName?}
//                       upsert by the buyer of a PAID order. The note passes
//                       the same contact filter as comments — a review must
//                       not become a side-channel for off-platform deals.

export async function onRequestGet(context) {
  const db = context.env.DB;
  const url = new URL(context.request.url);
  const artist = url.searchParams.get('artist');

  if (artist) {
    try {
      const { results } = await db.prepare(
        `SELECT r.order_id, r.artwork_id, r.stars, r.body, r.show_name, r.created_at,
                a.title AS artwork_title,
                u.name AS buyer_name, u.artist_display AS buyer_display
           FROM reviews r
           LEFT JOIN artworks a ON a.id = r.artwork_id
           LEFT JOIN users u ON u.id = r.buyer_id
          WHERE r.artist_id = ?
          ORDER BY r.created_at DESC LIMIT 100`).bind(String(artist)).all();
      const rows = results || [];
      const avg = rows.length
        ? rows.reduce((s, r) => s + r.stars, 0) / rows.length : 0;
      return json({
        count: rows.length,
        average: Math.round(avg * 10) / 10,
        reviews: rows.map((r) => ({
          artworkId: r.artwork_id,
          artworkTitle: r.artwork_title || '',
          stars: r.stars,
          body: r.body || '',
          // the alias is applied HERE, server-side — the buyer's id and real
          // name never reach the page unless they opted in
          by: r.show_name ? ((r.buyer_display || r.buyer_name || '').trim() || 'a collector')
            : 'a collector',
          at: r.created_at,
        })),
      });
    } catch {
      return json({ count: 0, average: 0, reviews: [], unavailable: true });
    }
  }

  const user = await currentUser(context);
  if (!user) return json({ mine: [] });
  try {
    const { results } = await db.prepare(
      'SELECT order_id, stars, body, show_name FROM reviews WHERE buyer_id = ?')
      .bind(user.id).all();
    return json({
      mine: (results || []).map((r) => ({
        orderId: r.order_id, stars: r.stars, body: r.body || '', showName: !!r.show_name,
      })),
    });
  } catch {
    return json({ mine: [], unavailable: true });
  }
}

export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  let body = {};
  try { body = await context.request.json(); } catch { /* 400 below */ }
  const db = context.env.DB;

  const orderId = String(body.orderId ?? '').slice(0, 60);
  const stars = Math.round(Number(body.stars));
  if (!orderId || !(stars >= 1 && stars <= 5)) {
    return json({ error: 'pick 1 to 5 stars' }, 400);
  }
  const note = String(body.body ?? '').trim().slice(0, 600);
  if (note) {
    const v = checkComment(note);
    if (!v.ok) return json({ error: v.message, reason: v.reason }, 422);
  }

  // the review belongs to the buyer of a genuinely paid order, nobody else
  const order = await db.prepare(
    "SELECT id, buyer_id, artist_id, artwork_id FROM orders WHERE id = ? AND payment_status = 'paid'")
    .bind(orderId).first();
  if (!order) return json({ error: 'no such order' }, 404);
  if (order.buyer_id !== user.id) return json({ error: 'not your order' }, 403);

  const now = Date.now();
  await db.prepare(
    `INSERT INTO reviews (order_id, artwork_id, artist_id, buyer_id, stars, body, show_name, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(order_id) DO UPDATE SET
       stars = excluded.stars, body = excluded.body,
       show_name = excluded.show_name, updated_at = excluded.updated_at`)
    .bind(order.id, order.artwork_id, order.artist_id, user.id,
      stars, note, body.showName ? 1 : 0, now, now).run();
  return json({ ok: true, stars });
}
