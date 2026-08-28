import { currentUser, json } from '../lib/session.js';
import { tooMany } from '../lib/invites.js';

// Tune My Taste: raw votes are stored verbatim; the derived summary lives in
// taste_profiles with a version, so ranking can be recalculated later.
export async function onRequestGet(context) {
  const user = await currentUser(context);
  if (!user) return json({ votes: 0, profile: null });
  const db = context.env.DB;
  const n = await db.prepare(
    'SELECT COUNT(*) AS n FROM taste_votes WHERE user_id = ? AND undone = 0')
    .bind(user.id).first();
  const profile = await db.prepare('SELECT * FROM taste_profiles WHERE user_id = ?')
    .bind(user.id).first();
  // Every pick, newest first, so Explore can show them back chronologically.
  // taste_votes already records this — a vote names both sides and which one
  // was chosen — so there is nothing new to store, only a read. 'both' yields
  // two picks from one vote; 'neither' and 'skip' yield none.
  let picks = [];
  try {
    const { results } = await db.prepare(
      `SELECT left_id, right_id, choice, created_at FROM taste_votes
        WHERE user_id = ? AND undone = 0 AND choice IN ('left','right','both')
        ORDER BY created_at DESC LIMIT 200`).bind(user.id).all();
    const seen = new Set();
    for (const v of results || []) {
      for (const id of v.choice === 'both' ? [v.left_id, v.right_id]
        : [v.choice === 'left' ? v.left_id : v.right_id]) {
        if (id && !seen.has(id)) { seen.add(id); picks.push({ id: String(id), at: v.created_at }); }
      }
    }
  } catch { /* older schema: no picks rather than a failed page */ }

  return json({
    votes: n.n,
    picks,
    profile: profile
      ? { summary: profile.summary, features: JSON.parse(profile.features || '{}'),
          version: profile.version }
      : null,
  });
}

export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in to save your taste' }, 401);
  let body = {};
  try { body = await context.request.json(); } catch { /* 400 below */ }
  const db = context.env.DB;
  const now = Date.now();
  if (await tooMany(context.env, `taste:${user.id}`, 120, 10 * 60 * 1000)) {
    return json({ error: 'too_many', message: 'too many taste updates; try again shortly' }, 429);
  }

  if (body.action === 'vote') {
    const choice = ['left', 'right', 'both', 'neither', 'skip'].includes(body.choice)
      ? body.choice : null;
    if (!choice || !body.leftId || !body.rightId) return json({ error: 'bad vote' }, 400);
    const kind = body.kind === 'room' ? 'room' : 'taste';
    const roomId = kind === 'room' ? String(body.roomId ?? '').slice(0, 60) : null;
    const r = await db.prepare(
      `INSERT INTO taste_votes (user_id, left_id, right_id, choice, reasons, kind, room_id, created_at)
       VALUES (?,?,?,?,?,?,?,?)`)
      .bind(user.id, String(body.leftId).slice(0, 60), String(body.rightId).slice(0, 60),
        choice, JSON.stringify((Array.isArray(body.reasons) ? body.reasons : [])
          .slice(0, 4).map((reason) => String(reason).slice(0, 80))), kind, roomId, now).run();
    return json({ ok: true, voteId: r.meta.last_row_id });
  }

  if (body.action === 'undo') {
    // undo the last vote, optionally scoped to one signal (taste | room)
    const kind = body.kind === 'room' ? 'room' : body.kind === 'taste' ? 'taste' : null;
    const where = kind ? 'AND kind = ?' : '';
    const stmt = db.prepare(
      `UPDATE taste_votes SET undone = 1 WHERE id =
        (SELECT id FROM taste_votes WHERE user_id = ? AND undone = 0 ${where}
         ORDER BY id DESC LIMIT 1)`);
    await (kind ? stmt.bind(user.id, kind) : stmt.bind(user.id)).run();
    return json({ ok: true });
  }

  if (body.action === 'reset') {
    await db.prepare('UPDATE taste_votes SET undone = 1 WHERE user_id = ?').bind(user.id).run();
    await db.prepare('DELETE FROM taste_profiles WHERE user_id = ?').bind(user.id).run();
    return json({ ok: true });
  }

  if (body.action === 'profile') {
    const features = body.features && typeof body.features === 'object'
      && !Array.isArray(body.features) ? body.features : {};
    const encoded = JSON.stringify(features);
    if (encoded.length > 12_000) return json({ error: 'taste profile is too large' }, 413);
    await db.prepare(
      `INSERT INTO taste_profiles (user_id, summary, features, version, updated_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT (user_id) DO UPDATE SET summary = excluded.summary,
         features = excluded.features, version = taste_profiles.version + 1,
         updated_at = excluded.updated_at`)
      .bind(user.id, String(body.summary ?? '').slice(0, 400),
        encoded, 1, now).run();
    return json({ ok: true });
  }

  return json({ error: 'unknown action' }, 400);
}
