import { currentUser, isAdmin } from '../../lib/session.js';

// Image delivery. The bucket itself stays private; everything is served here.
//
// Display and thumbnail variants are public and heavily cached — they are the
// same pixels a visitor sees on Explore, and an auth lookup on every tile would
// cost a D1 read per image. Archival ORIGINALS are different: they are the
// artist's full-resolution asset, so they require a session and ownership.
const KEY_RE = /^(?:[odt]_)?[a-f0-9-]{36}$/;

export async function onRequestGet(context) {
  const { params, env, request } = context;
  const key = String(params.key || '');
  if (!KEY_RE.test(key)) return new Response('bad key', { status: 400 });

  if (key.startsWith('o_')) {
    const user = await currentUser(context);
    if (!user) return new Response('sign in first', { status: 401 });
    const own = await env.DB.prepare('SELECT user_id FROM media_uploads WHERE r2_key = ?')
      .bind(key).first();
    if (!own || (own.user_id !== user.id && !isAdmin(env, user))) {
      return new Response('not found', { status: 404 });
    }
  }

  const obj = await env.MEDIA.get(key);
  if (!obj) return new Response('not found', { status: 404 });

  // Keys are minted per upload and never rewritten, so the etag is stable and a
  // revalidating client can be answered with an empty 304 instead of the bytes.
  const etag = `"${obj.etag || key}"`;
  if (request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { etag } });
  }

  const private_ = key.startsWith('o_');
  return new Response(obj.body, {
    headers: {
      'content-type': obj.httpMetadata?.contentType ?? 'application/octet-stream',
      'cache-control': private_
        ? 'private, max-age=3600'
        : 'public, max-age=31536000, immutable',
      etag,
      'x-content-type-options': 'nosniff',
    },
  });
}
