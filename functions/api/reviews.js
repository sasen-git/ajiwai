import { currentUser, json } from '../lib/session.js';
import { checkComment } from '../../js/contact-filter.js';

// Reviews of one order, by either party. A sale has two people in it, so it has
// two things that can be said about it: the buyer on the seller, and the seller
// on the buyer. Stars 1–5, optional note, one review per person per order.
//
//   GET  ?of=<userId>   everything said ABOUT that person, split by direction:
//                       asSeller (what buyers said) and asBuyer (what sellers
//                       said), each with its own count and average. Public,
//                       because the storefront that shows it is public.
//   GET  ?artist=<id>   the v24 shape, kept so a page loaded before this deploy
//                       keeps working after it. Identical to ?of=<id>.asSeller.
//   GET  ?mine=1        what the CALLER has written, keyed "<orderId>:<role>" —
//                       the orders page and the Studio's sales rows use it to
//                       know which side still owes a review.
//   POST {orderId, stars, body?, showName?}
//                       the role is DERIVED from the order, never taken from
//                       the request: buyer of the order writes as 'buyer',
//                       artist writes as 'seller', anyone else is refused. The
//                       note passes the same contact filter as comments, since
//                       a review must not become a channel for off-platform
//                       deals in either direction.

const AUTHOR_LABEL = { buyer: 'a collector', seller: 'the artist' };

// The author's name, or their alias. Applied HERE, server-side: an author who
// did not tick "show my name" never has their id or real name leave the
// database, so the checkbox is a promise rather than a rendering preference.
const aliasFor = (row) => (row.show_name
  ? ((row.author_display || row.author_name || '').trim() || AUTHOR_LABEL[row.author_role])
  : AUTHOR_LABEL[row.author_role]);

const shape = (rows) => ({
  count: rows.length,
  average: rows.length
    ? Math.round((rows.reduce((s, r) => s + r.stars, 0) / rows.length) * 10) / 10
    : 0,
  reviews: rows.map((r) => ({
    orderId: r.order_id,
    role: r.author_role,
    artworkId: r.artwork_id,
    artworkTitle: r.artwork_title || '',
    stars: r.stars,
    body: r.body || '',
    by: aliasFor(r),
    at: r.created_at,
  })),
});

const SELECT_ABOUT = `
  SELECT r.order_id, r.author_role, r.artwork_id, r.stars, r.body, r.show_name,
         r.created_at, a.title AS artwork_title,
         u.name AS author_name, u.artist_display AS author_display
    FROM order_reviews r
    LEFT JOIN artworks a ON a.id = r.artwork_id
    LEFT JOIN users u ON u.id = r.author_id
   WHERE r.subject_id = ?
   ORDER BY r.created_at DESC LIMIT 200`;

export async function onRequestGet(context) {
  const db = context.env.DB;
  const url = new URL(context.request.url);
  const of = url.searchParams.get('of') || url.searchParams.get('artist');
  const legacy = !url.searchParams.get('of') && !!url.searchParams.get('artist');

  if (of) {
    try {
      const { results } = await db.prepare(SELECT_ABOUT).bind(String(of)).all();
      const rows = results || [];
      // what buyers said about them as a seller, and what sellers said about
      // them as a buyer. The row's author_role names its direction.
      const asSeller = shape(rows.filter((r) => r.author_role === 'buyer'));
      const asBuyer = shape(rows.filter((r) => r.author_role === 'seller'));
      if (legacy) return json({ ...asSeller, asSeller, asBuyer });
      return json({ asSeller, asBuyer });
    } catch {
      const empty = { count: 0, average: 0, reviews: [] };
      return json({ ...empty, asSeller: empty, asBuyer: empty, unavailable: true });
    }
  }

  const user = await currentUser(context);
  // signed out returns an empty list, not an error — and no UI may read that
  // emptiness as "nothing to review", which is the notifications precedent
  if (!user) return json({ mine: [] });
  try {
    const { results } = await db.prepare(
      'SELECT order_id, author_role, stars, body, show_name FROM order_reviews WHERE author_id = ?')
      .bind(user.id).all();
    return json({
      mine: (results || []).map((r) => ({
        orderId: r.order_id,
        role: r.author_role,
        stars: r.stars,
        body: r.body || '',
        showName: !!r.show_name,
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

  // payment_status is the money truth; order_status wanders and 'refunded'
  // flips payment_status too, so a refunded sale stops being reviewable
  const order = await db.prepare(
    "SELECT id, buyer_id, artist_id, artwork_id FROM orders WHERE id = ? AND payment_status = 'paid'")
    .bind(orderId).first();
  if (!order) return json({ error: 'no such order' }, 404);

  // The role is a fact about the order, not a claim in the request. A caller
  // who is neither party cannot review it, and neither party can write the
  // other's side by asking for it.
  let role = null;
  let subject = null;
  if (order.buyer_id === user.id) { role = 'buyer'; subject = order.artist_id; }
  else if (order.artist_id === user.id) { role = 'seller'; subject = order.buyer_id; }
  if (!role) return json({ error: 'not your order' }, 403);
  if (!subject) return json({ error: 'that order has nobody to review' }, 409);

  const now = Date.now();
  await db.prepare(
    `INSERT INTO order_reviews (order_id, author_role, artwork_id, artist_id, buyer_id,
                          author_id, subject_id, stars, body, show_name, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(order_id, author_role) DO UPDATE SET
       stars = excluded.stars, body = excluded.body,
       show_name = excluded.show_name, updated_at = excluded.updated_at`)
    .bind(order.id, role, order.artwork_id, order.artist_id, order.buyer_id,
      user.id, subject, stars, note, body.showName ? 1 : 0, now, now).run();
  return json({ ok: true, stars, role });
}
