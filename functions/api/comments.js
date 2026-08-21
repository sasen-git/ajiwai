import { currentUser, isAdmin, json } from '../lib/session.js';
import { tooMany, clientIp } from '../lib/invites.js';
import { checkComment } from '../../js/contact-filter.js';
import { notifyComment, notifyCommentLike, background } from '../lib/notify.js';

// Public conversation under a piece. Anyone can read; signed-in people can post
// one level of replies and reference an artist with @.
//
// The contact filter is imported from the same file the composer uses, and it
// runs HERE as the authority: the browser copy only exists so the writer finds
// out before pressing post. A comment that reaches this endpoint with an email
// or a phone number in it is rejected whatever the client thought.

const MAX_PER_WORK = 200;   // returned per piece, oldest first
const uid = () => crypto.randomUUID();
const displayName = (u) => u.artist_display || u.name || 'someone';

async function listFor(env, workId, viewer, admin) {
  // The like columns are a left join so a database without v17 applied still
  // lists comments; they simply come back as zero and false.
  let results = [];
  const withLikes =
    `SELECT c.id, c.parent_id, c.body, c.mentions, c.created_at, c.user_id,
            u.name, u.artist_display, u.avatar, u.roles, u.email,
            (SELECT COUNT(*) FROM comment_likes l WHERE l.comment_id = c.id) AS likes,
            (SELECT COUNT(*) FROM comment_likes l WHERE l.comment_id = c.id AND l.user_id = ?) AS mine
       FROM comments c JOIN users u ON u.id = c.user_id
      WHERE c.work_id = ? AND c.status = 'live'
      ORDER BY c.created_at LIMIT ${MAX_PER_WORK}`;
  try {
    ({ results } = await env.DB.prepare(withLikes).bind(viewer?.id ?? '', workId).all());
  } catch {
    ({ results } = await env.DB.prepare(
      `SELECT c.id, c.parent_id, c.body, c.mentions, c.created_at, c.user_id,
              u.name, u.artist_display, u.avatar, u.roles, u.email
         FROM comments c JOIN users u ON u.id = c.user_id
        WHERE c.work_id = ? AND c.status = 'live'
        ORDER BY c.created_at LIMIT ${MAX_PER_WORK}`).bind(workId).all());
  }

  // One lookup for every artist named across the whole thread.
  const ids = new Set();
  for (const r of results) {
    try { for (const id of JSON.parse(r.mentions || '[]')) ids.add(id); } catch { /* none */ }
  }
  const names = {};
  if (ids.size) {
    const list = [...ids];
    const { results: us } = await env.DB.prepare(
      `SELECT id, name, artist_display FROM users WHERE id IN (${list.map(() => '?').join(',')})`)
      .bind(...list).all();
    for (const u of us || []) names[u.id] = displayName(u);
  }

  return results.map((r) => ({
    id: r.id,
    parentId: r.parent_id || null,
    body: r.body,
    at: r.created_at,
    author: {
      id: r.user_id,
      name: displayName(r),
      avatar: r.avatar || '',
      isArtist: (r.roles || '').includes('artist'),
      // Resolved from the ADMIN_EMAILS allowlist. The address itself is read
      // for this and never leaves the Worker; only the boolean is published.
      isAdmin: isAdmin(env, { email: r.email }),
    },
    mentions: (() => {
      try {
        return JSON.parse(r.mentions || '[]')
          .filter((id) => names[id]).map((id) => ({ id, name: names[id] }));
      } catch { return []; }
    })(),
    canRemove: !!viewer && (admin || viewer.id === r.user_id),
    likes: Number(r.likes || 0),
    likedByMe: !!Number(r.mine || 0),
  }));
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const workId = new URL(request.url).searchParams.get('work');
  if (!workId) return json({ error: 'bad work' }, 400);
  const viewer = await currentUser(context);
  return json({ comments: await listFor(env, String(workId).slice(0, 60), viewer, isAdmin(env, viewer)) });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in to comment' }, 401);

  let body = {};
  try { body = await request.json(); } catch { /* handled below */ }

  // A like is a different act on the same resource, so it shares the route
  // rather than earning its own. It never touches the contact filter or the
  // posting rate limit, because there is no text in it.
  if (body.action === 'like') return likeComment(context, user, body);

  const workId = String(body.workId ?? '').slice(0, 60);
  if (!workId) return json({ error: 'bad work' }, 400);

  // The one rule this feature exists to enforce.
  const verdict = checkComment(body.body);
  if (!verdict.ok) return json({ error: verdict.message, reason: verdict.reason }, 422);

  // Bursts, not volume: someone working through a gallery leaving thoughts is
  // fine, someone pasting the same line under forty pieces is not.
  if (await tooMany(env, `cmt:${user.id}`, 12, 10 * 60_000)
    || await tooMany(env, `cmtip:${clientIp(request)}`, 40, 10 * 60_000)) {
    return json({ error: 'slow down a moment, then try again' }, 429);
  }

  // Replies go one level deep: a reply to a reply attaches to its parent.
  let parentId = null;
  if (body.parentId) {
    const parent = await env.DB.prepare(
      "SELECT id, parent_id FROM comments WHERE id = ? AND work_id = ? AND status = 'live'")
      .bind(String(body.parentId).slice(0, 60), workId).first();
    if (!parent) return json({ error: 'that comment is gone' }, 404);
    parentId = parent.parent_id || parent.id;
  }

  // A mention is only kept when the id really is a public artist AND the body
  // actually names them. Without the second half, a comment could quietly tag
  // an artist it never mentions and show up on their page for nothing.
  let mentions = [];
  const claimed = Array.isArray(body.mentions) ? body.mentions.slice(0, 10).map(String) : [];
  if (claimed.length) {
    const { results } = await env.DB.prepare(
      `SELECT id, name, artist_display FROM users
        WHERE id IN (${claimed.map(() => '?').join(',')})
          AND roles LIKE '%artist%' AND public_profile != 0`).bind(...claimed).all();
    const lower = verdict.text.toLowerCase();
    mentions = (results || [])
      .filter((u) => lower.includes(`@${displayName(u).toLowerCase()}`))
      .map((u) => u.id);
  }

  const id = uid();
  await env.DB.prepare(
    `INSERT INTO comments (id, work_id, user_id, parent_id, body, mentions, status, created_at)
     VALUES (?,?,?,?,?,?,'live',?)`)
    .bind(id, workId, user.id, parentId, verdict.text, JSON.stringify(mentions), Date.now()).run();

  // Behind the response: the note is already saved, and whoever wrote it should
  // not wait on a mail provider to see it appear.
  background(context, notifyComment(env, env.DB, {
    commentId: id, workId, body: verdict.text, author: user, parentId, mentions,
  }));

  return json({ id, comments: await listFor(env, workId, user, isAdmin(env, user)) });
}

// Toggle: liked becomes unliked, and the count that comes back is the truth
// whatever the client believed. Notifying is bell-only and happens once per
// person per comment — see notifyCommentLike.
async function likeComment(context, user, body) {
  const { request, env } = context;
  const id = String(body.id ?? '').slice(0, 60);
  if (!id) return json({ error: 'bad comment' }, 400);

  // Generous, since a like is one tap and reading a long thread means many.
  if (await tooMany(env, `clike:${user.id}`, 120, 10 * 60_000)
    || await tooMany(env, `clikeip:${clientIp(request)}`, 400, 10 * 60_000)) {
    return json({ error: 'slow down a moment, then try again' }, 429);
  }

  const comment = await env.DB.prepare(
    "SELECT id, user_id, work_id, body FROM comments WHERE id = ? AND status = 'live'")
    .bind(id).first();
  if (!comment) return json({ error: 'that comment is gone' }, 404);

  const want = body.liked !== false;   // default: like it
  let liked = want;
  try {
    if (want) {
      const r = await env.DB.prepare(
        'INSERT OR IGNORE INTO comment_likes (comment_id, user_id, created_at) VALUES (?,?,?)')
        .bind(id, user.id, Date.now()).run();
      // Only a genuinely new row is worth a notification.
      if ((r.meta?.changes ?? 0) > 0) {
        background(context, notifyCommentLike(env, env.DB, {
          comment, liker: user, workId: comment.work_id,
        }));
      }
    } else {
      await env.DB.prepare('DELETE FROM comment_likes WHERE comment_id = ? AND user_id = ?')
        .bind(id, user.id).run();
    }
  } catch {
    return json({ error: 'likes are not switched on yet' }, 503);
  }

  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM comment_likes WHERE comment_id = ?').bind(id).first();
  return json({ ok: true, id, liked, likes: Number(row?.n || 0) });
}

export async function onRequestDelete(context) {
  const { request, env } = context;
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return json({ error: 'bad id' }, 400);

  const row = await env.DB.prepare('SELECT user_id, work_id FROM comments WHERE id = ?')
    .bind(String(id).slice(0, 60)).first();
  if (!row) return json({ ok: true });
  const admin = isAdmin(env, user);
  if (row.user_id !== user.id && !admin) return json({ error: 'not yours' }, 403);

  // Soft delete: replies keep their anchor and moderation keeps its history.
  await env.DB.prepare(
    "UPDATE comments SET status = 'removed', removed_by = ?, removed_at = ? WHERE id = ?")
    .bind(user.id, Date.now(), String(id).slice(0, 60)).run();
  return json({ ok: true, comments: await listFor(env, row.work_id, user, admin) });
}
