import { artistCard, json } from '../lib/session.js';

// Explore rail + single-artist detail (?id=). Public sections (likes,
// following) appear only when that artist opted in via privacy settings.
export async function onRequestGet(context) {
  const env = context.env;
  const params = new URL(context.request.url).searchParams;
  const id = params.get('id');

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
         JOIN users x ON x.id = f.artist_id WHERE f.follower_id = ? LIMIT 12`).bind(id).all();
      detail.sections.following = results.map((r) => r.n);
    }
    if (pub.likes) {
      const { results } = await env.DB.prepare(
        'SELECT work_id FROM likes WHERE user_id = ? ORDER BY created_at DESC LIMIT 24')
        .bind(id).all();
      detail.sections.likedIds = results.map((r) => String(r.work_id));
    }
    if (pub.purchases) {
      const n = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM orders WHERE buyer_id = ? AND payment_status = 'paid'")
        .bind(id).first();
      detail.sections.purchases = n.n;
    }
    return json(detail);
  }
  const { results } = await env.DB.prepare(
    `SELECT u.*, (SELECT COUNT(*) FROM follows f WHERE f.artist_id = u.id) AS fc
     FROM users u
     WHERE u.roles LIKE '%artist%' AND u.public_profile != 0 AND u.avatar != ''
     ORDER BY u.created_at DESC LIMIT 48`).all();
  return json({ artists: results.map((u) => artistCard(u, u.fc)) });
}
