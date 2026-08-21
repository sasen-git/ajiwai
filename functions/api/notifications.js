import { currentUser, json } from '../lib/session.js';

// The bell.
//
//   GET                      -> { unread, items: [...] }   newest 30
//   POST { read: 'all' }     -> mark everything read
//   POST { ids: [...] }      -> mark those read
//
// Signed out, this is an empty list rather than a 401: the header asks for it
// on every load and a stream of 401s in the console is noise, not information.

const LIMIT = 30;

export async function onRequestGet(context) {
  const user = await currentUser(context);
  if (!user) return json({ unread: 0, items: [] });

  try {
    const { results } = await context.env.DB.prepare(
      `SELECT id, kind, subject_id, title, body, href, read_at, created_at
         FROM notifications WHERE user_id = ?
        ORDER BY created_at DESC LIMIT ?`).bind(user.id, LIMIT).all();

    const row = await context.env.DB.prepare(
      'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
      .bind(user.id).first();

    return json({
      unread: row?.n || 0,
      items: (results || []).map((r) => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        body: r.body || '',
        href: r.href || '',
        read: r.read_at != null,
        at: r.created_at,
      })),
    });
  } catch {
    // pre-v16: no table yet. An empty bell is the honest answer and keeps the
    // header working rather than failing the whole account row.
    return json({ unread: 0, items: [] });
  }
}

export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);

  let body = {};
  try { body = await context.request.json(); } catch { /* treated as no-op */ }
  const now = Date.now();
  const db = context.env.DB;

  try {
    if (body.read === 'all') {
      await db.prepare(
        'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
        .bind(now, user.id).run();
    } else if (Array.isArray(body.ids) && body.ids.length) {
      // Bounded, and scoped to the caller: an id belonging to someone else
      // simply matches nothing.
      const ids = body.ids.map(String).slice(0, LIMIT);
      await db.prepare(
        `UPDATE notifications SET read_at = ?
          WHERE user_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`)
        .bind(now, user.id, ...ids).run();
    } else {
      return json({ error: 'nothing to mark' }, 400);
    }
  } catch {
    return json({ error: 'notifications unavailable' }, 503);
  }

  const row = await db.prepare(
    'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
    .bind(user.id).first().catch(() => null);
  return json({ ok: true, unread: row?.n || 0 });
}
