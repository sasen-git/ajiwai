import { currentUser, json } from '../lib/session.js';
import { tooMany } from '../lib/invites.js';

// Artwork media upload → R2.
//
// Every object is bound to the uploading artist in `media_uploads`, so a
// listing can only attach keys it actually owns and orphans can be swept later.
//
// Keys carry a one-letter kind prefix inside a single path segment, because
// /api/media/[key] routes on one segment and a "/" would break it:
//   o_<uuid>  archival original, exactly the bytes the artist chose  (private)
//   d_<uuid>  display variant, long edge 2000                       (public)
//   t_<uuid>  thumbnail, long edge 600                              (public)
// A bare <uuid> is a pre-v11 display image and stays readable.
//
// The client produces d_ and t_ with a canvas and sends o_ untouched, so no
// server-side image library or Cloudflare Images subscription is needed.

const SNIFF = [
  { type: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { type: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { type: 'image/webp', bytes: [0x52, 0x49, 0x46, 0x46] }, // RIFF….WEBP
];

const LIMITS = {
  o: 30 * 1024 * 1024,   // archival original — phone and DSLR files are big
  d: 10 * 1024 * 1024,
  t: 2 * 1024 * 1024,
};

export async function onRequestPost(context) {
  const { request, env } = context;
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  if (!(user.roles || '').includes('artist')) return json({ error: 'artists only' }, 403);

  // A signed-in artist could otherwise fill the bucket. 400 objects covers a
  // very prolific session (5 photos x 3 variants x 26 works) and stops a script.
  if (await tooMany(env, `upload:${user.id}`, 400, 60 * 60 * 1000)) {
    return json({ error: 'too_many', message: 'upload limit reached, try again later' }, 429);
  }

  const url = new URL(request.url);
  const kind = ({ orig: 'o', display: 'd', thumb: 't' })[url.searchParams.get('kind')] || 'd';
  const pxW = Math.max(0, Math.min(60000, Number(url.searchParams.get('w')) || 0)) || null;
  const pxH = Math.max(0, Math.min(60000, Number(url.searchParams.get('h')) || 0)) || null;

  const buf = await request.arrayBuffer();
  if (buf.byteLength < 100) return json({ error: 'empty upload' }, 400);
  if (buf.byteLength > LIMITS[kind]) {
    return json({ error: `that file is too large (max ${Math.round(LIMITS[kind] / 1048576)} MB)` }, 400);
  }

  const head = new Uint8Array(buf.slice(0, 12));
  const hit = SNIFF.find((s) => s.bytes.every((b, i) => head[i] === b));
  if (!hit) return json({ error: 'JPEG, PNG or WebP only' }, 400);
  if (hit.type === 'image/webp'
    && !(head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50)) {
    return json({ error: 'JPEG, PNG or WebP only' }, 400);
  }

  const key = `${kind}_${crypto.randomUUID()}`;
  await env.MEDIA.put(key, buf, { httpMetadata: { contentType: hit.type } });
  await env.DB.prepare(
    `INSERT INTO media_uploads (r2_key, user_id, kind, bytes, px_w, px_h, content_type, created_at)
       VALUES (?,?,?,?,?,?,?,?)`)
    .bind(key, user.id, kind === 'o' ? 'orig' : kind === 't' ? 'thumb' : 'display',
      buf.byteLength, pxW, pxH, hit.type, Date.now())
    .run();

  return json({ key, url: `/api/media/${key}`, contentType: hit.type, bytes: buf.byteLength });
}

// Remove an image the artist owns only while it is unattached. Attached media
// is detached by /api/listings first and deleted after that database update;
// deleting R2 here beforehand can leave a listing pointing at a missing image
// when its later save fails.
export async function onRequestDelete(context) {
  const { env } = context;
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  const key = new URL(context.request.url).searchParams.get('key') || '';
  const own = await env.DB.prepare('SELECT * FROM media_uploads WHERE r2_key = ? AND user_id = ?')
    .bind(key, user.id).first();
  if (!own) return json({ error: 'not yours' }, 403);
  if (own.artwork_id) {
    return json({ error: 'media_attached',
      message: 'save the listing without this image before deleting it' }, 409);
  }
  try {
    await env.MEDIA.delete(key);
  } catch {
    return json({ error: 'storage_delete_failed', message: 'could not delete that image; try again' }, 502);
  }
  await env.DB.prepare('DELETE FROM media_uploads WHERE r2_key = ?').bind(key).run();
  return json({ ok: true });
}
