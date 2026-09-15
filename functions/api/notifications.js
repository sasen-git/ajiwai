import { currentUser, json } from '../lib/session.js';
import { artistProfileSetupPending, profileSetupRecord } from '../../js/profile-setup.js';

// The bell.
//
//   GET                      -> { unread, items: [...] }   newest 30
//   POST { read: 'all' }     -> mark everything read
//   POST { ids: [...] }      -> mark those read
//
// Signed out, this is an empty list rather than a 401: the header asks for it
// on every load and a stream of 401s in the console is noise, not information.

const LIMIT = 30;

const profileSetupNotice = (user) => {
  if (!artistProfileSetupPending(user)) return null;
  const setup = profileSetupRecord(user);
  return {
    id: `profile-setup-${user.id}`,
    kind: 'profile_setup',
    title: 'Finish your artist profile',
    body: 'Add the details that help visitors understand your practice and discover your work.',
    href: '/app?tab=studio&profile=finish-profile',
    read: false,
    at: setup.deferredAt,
  };
};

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

    const setupNotice = profileSetupNotice(user);
    const items = (results || []).map((r) => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        body: r.body || '',
        href: r.href || '',
        read: r.read_at != null,
        at: r.created_at,
      }));
    if (setupNotice) items.unshift(setupNotice);
    return json({
      unread: (row?.n || 0) + (setupNotice ? 1 : 0),
      items: items.slice(0, LIMIT),
    });
  } catch (e) {
    // A missing table is expected before v16, and for that an empty bell is
    // the honest answer. Everything else must not render the same way: a D1
    // outage or a statement broken by a later migration would show as "you
    // have no notifications", which is pixel-identical to the truth, so
    // nobody would ever report it and we would never find out.
    //
    // (v16 is applied now, so the branch this catch was written for cannot
    // happen any more — leaving it swallowing everything else was the bug.)
    const missing = /no such table|no such column/i.test(e?.message || '');
    if (!missing) console.log('notifications read failed', e?.message);
    return json({ unread: 0, items: [], unavailable: !missing });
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
  return json({
    ok: true,
    unread: (row?.n || 0) + (artistProfileSetupPending(user) ? 1 : 0),
  });
}
