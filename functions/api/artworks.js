import { currentUser, json } from '../lib/session.js';
import { checkoutReady } from '../../js/listing-readiness.js';
import { discoveryQuery, DISCOVERY_PAGE_SIZE } from '../lib/discovery.js';

// Public artwork feed + detail. Only LIVE (or sold, for provenance) listings
// are visible to anyone but their owner.
function shapePublic(a) {
  let media = [];
  try { media = JSON.parse(a.media || '[]').sort((x, y) => x.sort - y.sort); } catch { /* none */ }
  let styles = [];
  try { styles = JSON.parse(a.styles || '[]'); } catch { /* none */ }
  let tags = [];
  try { tags = JSON.parse(a.tags || '[]'); } catch { /* none */ }
  return {
    id: a.id,
    title: a.title,
    description: a.description,
    year: a.year,
    workType: a.work_type,
    editionInfo: a.edition_info,
    medium: a.medium,
    materials: a.materials,
    styles,
    tags,
    widthCm: a.width_cm,
    heightCm: a.height_cm,
    depthCm: a.depth_cm,
    unitPref: a.unit_pref || 'in',
    substrate: a.substrate || '',
    signed: a.signed || '',
    orientation: a.orientation,
    framed: a.framed,
    priceCents: a.price_cents,
    currency: a.currency,
    quantity: a.quantity,
    status: a.status,
    checkoutReady: checkoutReady(a),
    shipFrom: a.ship_from,
    // destination + buyer-paid shipping price, so the buy panel can show the
    // exact cost before Stripe (null price = estimator default, resolved by
    // /api/checkout — the panel shows "calculated at checkout" for those)
    shipsTo: a.ships_to || 'us',
    shipUsCents: a.ship_us_cents,
    shipCaCents: a.ship_ca_cents,
    leadTime: a.lead_time,
    publishedAt: a.published_at,
    humanMade: !!a.ai_confirm_at,
    // where the image came from: 'artist' for real uploads, otherwise seeded
    // content that carries a badge on Explore and can be pulled cleanly later
    provenance: a.provenance || 'artist',
    // public engagement — likes and notes are visible to everyone, signed out
    // included (Sasen: "make comments/likes visible too"); the cost is not
    likeCount: a.like_count ?? 0,
    commentCount: a.comment_count ?? 0,
    // when the piece sold, for the storefront's provenance line; null until a
    // paid order exists (a listing hand-marked sold has no order to date it)
    soldAt: a.sold_at ?? null,
    media: media.map((m) => `/api/media/${m.key}`),
    photos: media.map((m) => ({
      url: `/api/media/${m.key}`,
      thumbUrl: `/api/media/${m.thumb || m.key}`,
      role: m.role || 'front',
      pxW: m.pxW || null,
      pxH: m.pxH || null,
    })),
    // the shape of the lead photo, for reserving its tile without cropping it
    pxW: media[0]?.pxW || null,
    pxH: media[0]?.pxH || null,
    artist: { id: a.artist_id, name: a.artist_name || a.user_name || '' },
  };
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const id = url.searchParams.get('id');
  const artistId = url.searchParams.get('artist');
  const db = context.env.DB;

  // px_w/px_h come from media_uploads, which has recorded them for every
  // upload since v3. artwork_media has the columns too but nothing ever fills
  // them, so the join is what makes the real photo size available. The grid
  // needs it: without it the tile falls back to the artwork's physical size,
  // which is not the photograph's shape.
  const base = `SELECT a.*, u.artist_display AS artist_name, u.name AS user_name,
      (SELECT ca.transfers_status FROM connected_accounts ca WHERE ca.user_id = a.artist_id) AS transfers_status,
      (SELECT COUNT(*) FROM likes l WHERE l.work_id = a.id) AS like_count,
      (SELECT MAX(o.created_at) FROM orders o
        WHERE o.artwork_id = a.id AND o.payment_status = 'paid') AS sold_at,
      (SELECT COUNT(*) FROM comments c
        WHERE c.work_id = a.id AND c.status = 'live') AS comment_count,
      (SELECT json_group_array(json_object(
          'key', m.r2_key, 'sort', m.sort, 'role', m.role, 'thumb', m.thumb_key,
          'pxW', COALESCE(m.px_w, mu.px_w), 'pxH', COALESCE(m.px_h, mu.px_h)))
       FROM artwork_media m
       LEFT JOIN media_uploads mu ON mu.r2_key = m.r2_key
      WHERE m.artwork_id = a.id AND COALESCE(m.status, 'approved') = 'approved') AS media
    FROM artworks a JOIN users u ON u.id = a.artist_id`;

  if (id) {
    const a = await db.prepare(`${base} WHERE a.id = ?`).bind(id).first();
    if (!a) return json({ error: 'not found' }, 404);
    if (!['live', 'sold', 'reserved'].includes(a.status)) {
      const user = await currentUser(context);
      if (!user || user.id !== a.artist_id) return json({ error: 'not found' }, 404);
    }
    return json({ artwork: shapePublic(a) });
  }

  if (url.searchParams.get('discovery') === '1') {
    let filter;
    try { filter = discoveryQuery(url.searchParams, { artwork: true }); }
    catch { return json({ error: 'Invalid discovery filter' }, 400); }
    const { results } = await db.prepare(`${base} WHERE ${filter.where}
      ORDER BY a.published_at DESC, a.id DESC LIMIT ? OFFSET ?`)
      .bind(...filter.args, DISCOVERY_PAGE_SIZE + 1, filter.page * DISCOVERY_PAGE_SIZE).all();
    return json({ artworks: results.slice(0, DISCOVERY_PAGE_SIZE).map(shapePublic),
      hasMore: results.length > DISCOVERY_PAGE_SIZE });
  }

  const where = artistId
    ? "a.status IN ('live','sold') AND a.artist_id = ?"
    : "a.status = 'live'";
  const stmt = artistId
    ? db.prepare(`${base} WHERE ${where} ORDER BY a.published_at DESC LIMIT 60`).bind(artistId)
    : db.prepare(`${base} WHERE ${where} ORDER BY a.published_at DESC LIMIT 60`);
  const { results } = await stmt.all();
  return json({ artworks: results.map(shapePublic) });
}
