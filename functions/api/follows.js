import { currentUser, artistCard, json } from '../lib/session.js';

export async function onRequestGet(context) {
  const user = await currentUser(context);
  if (!user) return json({ following: [] });
  const { results } = await context.env.DB.prepare(
    `SELECT u.* FROM follows f JOIN users u ON u.id = f.artist_id
     WHERE f.follower_id = ? ORDER BY f.created_at DESC`)
    .bind(user.id).all();
  return json({ following: results.map((u) => artistCard(u)) });
}

export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in to follow artists' }, 401);
  let body = {};
  try { body = await context.request.json(); } catch { /* 400 below */ }
  const artistId = String(body.artistId ?? '');
  if (!artistId || artistId === user.id) return json({ error: 'bad artistId' }, 400);
  const db = context.env.DB;
  const artist = await db.prepare(
    "SELECT id FROM users WHERE id = ? AND roles LIKE '%artist%'")
    .bind(artistId).first();
  if (!artist) return json({ error: 'no such artist' }, 404);
  const existing = await db.prepare(
    'SELECT 1 AS x FROM follows WHERE follower_id = ? AND artist_id = ?')
    .bind(user.id, artistId).first();
  if (existing) {
    await db.prepare('DELETE FROM follows WHERE follower_id = ? AND artist_id = ?')
      .bind(user.id, artistId).run();
    return json({ following: false });
  }
  await db.prepare(
    'INSERT INTO follows (follower_id, artist_id, created_at) VALUES (?,?,?)')
    .bind(user.id, artistId, Date.now()).run();
  return json({ following: true });
}
