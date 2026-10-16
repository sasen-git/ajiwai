import { artistCard, json } from '../lib/session.js';
import { pubShows } from '../../js/pub-sections.js';
import { discoveryQuery, DISCOVERY_PAGE_SIZE } from '../lib/discovery.js';

// Explore rail + single-artist detail (?id=). Public sections (likes,
// following) appear only when that artist opted in via privacy settings.
export async function onRequestGet(context) {
  const env = context.env;
  const params = new URL(context.request.url).searchParams;
  const id = params.get('id');

  if (!id && params.get('discovery') === '1') {
    let filter;
    try { filter = discoveryQuery(params); }
    catch { return json({ error: 'Invalid discovery filter' }, 400); }
    // Search only public names here. Biography/identity free-text search would
    // need to repeat their visibility rules, not search raw database columns.
    const search = (params.get('search') || '').toLowerCase();
    if (search.length > 300) return json({ error: 'Search is too long' }, 400);
    const terms = search.split(/\s+/).filter(Boolean).slice(0, 8);
    const nameWhere = terms.map(() => "instr(lower(COALESCE(NULLIF(u.artist_display, ''), u.name, '')), ?) > 0");
    const { results } = await env.DB.prepare(`SELECT u.*,
        (SELECT COUNT(*) FROM follows f WHERE f.artist_id = u.id) AS fc
      FROM users u WHERE ${filter.where}${nameWhere.length ? ' AND ' + nameWhere.join(' AND ') : ''}
      ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`)
      .bind(...filter.args, ...terms, DISCOVERY_PAGE_SIZE + 1, filter.page * DISCOVERY_PAGE_SIZE).all();
    return json({ artists: results.slice(0, DISCOVERY_PAGE_SIZE).map((u) => artistCard(u, u.fc)).filter(Boolean),
      hasMore: results.length > DISCOVERY_PAGE_SIZE });
  }

  // Mention picker: the short list behind "@" in a comment. Names only, so it
  // stays cheap and gives away nothing a visitor cannot already see.
  const q = params.get('q');
  if (q !== null) {
    const term = `%${q.toLowerCase().replace(/[%_\\]/g, '').slice(0, 40)}%`;
    const { results } = await env.DB.prepare(
      `SELECT id, name, artist_display, avatar FROM users
        WHERE roles LIKE '%artist%' AND public_profile != 0
          AND lower(COALESCE(NULLIF(artist_display, ''), name)) LIKE ?
        ORDER BY length(COALESCE(NULLIF(artist_display, ''), name)) LIMIT 8`).bind(term).all();
    return json({
      artists: (results || []).map((u) => ({
        id: u.id, name: u.artist_display || u.name, avatar: u.avatar || '',
      })),
    });
  }

  if (id) {
    const u = await env.DB.prepare(
      `SELECT u.*, (SELECT COUNT(*) FROM follows f WHERE f.artist_id = u.id) AS fc,
              (SELECT COUNT(*) FROM follows f2 WHERE f2.follower_id = u.id) AS fn
       FROM users u WHERE u.id = ? AND u.public_profile != 0`).bind(id).first();
    if (!u) return json({ error: 'not found' }, 404);
    let pub = {};
    try { pub = JSON.parse(u.pub_sections || '{}'); } catch { /* none */ }
    const detail = { artist: artistCard(u, u.fc), sections: {} };
    // Counts are public even where the lists are private — the storefront head
    // shows both numbers to everyone, signed in or not.
    detail.artist.followers = Number(u.fc || 0);
    detail.artist.following = Number(u.fn || 0);
    // how their room is dressed — public presentation data, validated on write
    try { detail.studio = JSON.parse(u.studio || '{}'); } catch { detail.studio = {}; }
    if (pub.follows) {
      const { results } = await env.DB.prepare(
        `SELECT COALESCE(NULLIF(x.artist_display, ''), x.name) AS n FROM follows f
         JOIN users x ON x.id = f.artist_id
         WHERE f.follower_id = ? AND x.public_profile != 0 LIMIT 12`).bind(id).all();
      detail.sections.following = results.map((r) => r.n);
    }
    if (pub.likes) {
      const { results } = await env.DB.prepare(
        'SELECT work_id FROM likes WHERE user_id = ? ORDER BY created_at DESC LIMIT 24')
        .bind(id).all();
      detail.sections.likedIds = results.map((r) => String(r.work_id));
    }
    if (pub.purchases) {
      // What they have COLLECTED, for the storefront's second ledger section.
      // Gated on pub_sections.purchases exactly as the count was: purchases are
      // private by default everywhere else, and a page that lists them without
      // the toggle would undo a decision someone made deliberately rather than
      // fill a gap someone forgot. Signed-out and un-opted-in callers get
      // neither the list nor the count, which is why the whole block is inside
      // the gate rather than the list alone.
      const cover = `(SELECT r2_key FROM artwork_media m
                       WHERE m.artwork_id = o.artwork_id AND COALESCE(m.status, 'approved') = 'approved'
                       ORDER BY sort LIMIT 1)`;
      const { results } = await env.DB.prepare(
        `SELECT o.id AS order_id, o.artwork_id, o.created_at, ${cover} AS cover,
                a.title AS title,
                COALESCE(NULLIF(s.artist_display, ''), s.name) AS seller,
                o.artist_id AS seller_id
           FROM orders o
           LEFT JOIN artworks a ON a.id = o.artwork_id
           LEFT JOIN users s ON s.id = o.artist_id
          WHERE o.buyer_id = ? AND o.payment_status = 'paid'
          ORDER BY o.created_at DESC LIMIT 60`).bind(id).all();
      const rows = results || [];
      detail.sections.purchases = rows.length;
      detail.sections.collected = rows.map((r) => ({
        orderId: r.order_id,
        artworkId: r.artwork_id,
        title: r.title || 'untitled',
        cover: r.cover || '',
        seller: (r.seller || '').trim(),
        sellerId: r.seller_id || '',
        at: r.created_at,
      }));
    }
    return json(detail);
  }
  const { results } = await env.DB.prepare(
    `SELECT u.*, (SELECT COUNT(*) FROM follows f WHERE f.artist_id = u.id) AS fc
     FROM users u
     WHERE u.roles LIKE '%artist%' AND u.public_profile != 0 AND u.avatar != ''
     ORDER BY u.created_at DESC LIMIT 48`).all();
  return json({ artists: results.map((u) => artistCard(u, u.fc)).filter(Boolean) });
}
