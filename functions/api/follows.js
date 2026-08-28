import { currentUser, artistCard, json } from '../lib/session.js';

// GET               -> your own following + followers, always visible to you
// GET ?artist=<id>   -> that artist's, honouring their two privacy switches
//
// Counts are always returned even when a list is private: the number is the
// public fact ("1.2k followers"), the names are the private one. Hiding the
// count as well would make a private list indistinguishable from having none.
const LIST_LIMIT = 200;

async function listFollowing(db, id) {
  const { results } = await db.prepare(
    `SELECT u.* FROM follows f JOIN users u ON u.id = f.artist_id
      WHERE f.follower_id = ? AND u.public_profile != 0
      ORDER BY f.created_at DESC LIMIT ?`)
    .bind(id, LIST_LIMIT).all();
  return results || [];
}

async function listFollowers(db, id) {
  const { results } = await db.prepare(
    `SELECT u.* FROM follows f JOIN users u ON u.id = f.follower_id
      WHERE f.artist_id = ? AND u.public_profile != 0
      ORDER BY f.created_at DESC LIMIT ?`)
    .bind(id, LIST_LIMIT).all();
  return results || [];
}

const countFollowing = (db, id) => db.prepare(
  'SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?').bind(id).first();
const countFollowers = (db, id) => db.prepare(
  'SELECT COUNT(*) AS n FROM follows WHERE artist_id = ?').bind(id).first();

const parse = (v, fb) => { try { return JSON.parse(v || ''); } catch { return fb; } };

export async function onRequestGet(context) {
  const user = await currentUser(context);
  const db = context.env.DB;
  const who = new URL(context.request.url).searchParams.get('artist');

  // Someone else's profile: counts always, names only if they allow it.
  if (who && who !== user?.id) {
    const target = await db.prepare(
      'SELECT * FROM users WHERE id = ? AND public_profile != 0').bind(who).first();
    if (!target) return json({ error: 'no such artist' }, 404);
    const pub = parse(target.pub_sections, {});
    const [ing, ers] = await Promise.all([countFollowing(db, who), countFollowers(db, who)]);
    return json({
      following: pub.follows ? (await listFollowing(db, who)).map((u) => artistCard(u)).filter(Boolean) : [],
      followers: pub.followers ? (await listFollowers(db, who)).map((u) => artistCard(u)).filter(Boolean) : [],
      followingCount: ing?.n || 0,
      followersCount: ers?.n || 0,
      followingPrivate: !pub.follows,
      followersPrivate: !pub.followers,
    });
  }

  if (!user) return json({ following: [], followers: [], followingCount: 0, followersCount: 0 });

  const [following, followers, ing, ers] = await Promise.all([
    listFollowing(db, user.id), listFollowers(db, user.id),
    countFollowing(db, user.id), countFollowers(db, user.id),
  ]);
  return json({
    following: following.map((u) => artistCard(u)).filter(Boolean),
    followers: followers.map((u) => artistCard(u)).filter(Boolean),
    followingCount: ing?.n || 0,
    followersCount: ers?.n || 0,
    followingPrivate: false,   // your own lists are never hidden from you
    followersPrivate: false,
  });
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
    "SELECT id FROM users WHERE id = ? AND roles LIKE '%artist%' AND public_profile != 0")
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
