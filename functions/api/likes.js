import { currentUser, json } from '../lib/session.js';

export async function onRequestGet(context) {
  const user = await currentUser(context);
  if (!user) return json({ likes: [] });
  const { results } = await context.env.DB
    .prepare('SELECT work_id FROM likes WHERE user_id = ? ORDER BY created_at DESC')
    .bind(user.id).all();
  return json({ likes: results.map((r) => r.work_id) });
}

export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in to like pieces' }, 401);
  let body = {};
  try { body = await context.request.json(); } catch { /* 400 below */ }
  // met works use integer ids; artist listings use uuids — both are fine
  const workId = String(body.workId ?? '').slice(0, 60);
  if (!workId) return json({ error: 'bad workId' }, 400);
  const db = context.env.DB;
  const existing = await db.prepare(
    'SELECT 1 AS x FROM likes WHERE user_id = ? AND work_id = ?')
    .bind(user.id, workId).first();
  if (existing) {
    await db.prepare('DELETE FROM likes WHERE user_id = ? AND work_id = ?')
      .bind(user.id, workId).run();
    return json({ liked: false });
  }
  await db.prepare('INSERT INTO likes (user_id, work_id, created_at) VALUES (?,?,?)')
    .bind(user.id, workId, Date.now()).run();
  return json({ liked: true });
}
